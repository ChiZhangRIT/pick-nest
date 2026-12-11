// @ts-check
// 食谱的成品图（第 12 步）里不碰 DOM 的部分：压缩到多大（fitSize）、一步步缩小的每一步（resizeSteps）、仓库里的文件名（photoPath）、
// 哪些图有食谱在用（recipePhotos：上传、后台下载按它；photoInUse：编辑页放弃时能不能删掉刚加的那张；第 22 步编辑过的图还有原图，photoShas）、
// 占了多少地方怎么写（fmtBytes）。编辑（裁剪、滤镜、自动裁成 4:3）不碰 DOM 的部分在 core/photoEdit.js。
// 解码、画到 canvas、编成 JPEG 在 ui/photo.js（要浏览器）；图片本身存在 core/blobStore.js，同步在 core/sync.js。
// recipe.photo 的整理（normalizePhoto）在 store.js，和别的字段的整理放在一起。
import { isObj, own } from './util.js';
import { extForMime } from './blobStore.js';

/** @typedef {import('./store.js').State} State */
/** @typedef {import('./store.js').Photo} Photo */

/** 长边最多多少像素：手机上整屏看够清楚，一张 JPEG 大约 200–500 KB（同步仓库、本机空间都不大） */
export const PHOTO_MAX = 1600;
/** JPEG 质量：0.82 看不出压缩的痕迹，比 0.92 小一半左右 */
export const PHOTO_QUALITY = 0.82;
export const PHOTO_MIME = 'image/jpeg';
/** 选来的图片太大（解码出来几百 MB）的不收：一张 1 亿像素的图在 iPhone 上会直接把页面弄崩 */
export const PHOTO_MAX_PIXELS = 100e6;

export const SHA_RE = /^[0-9a-f]{64}$/;

/**
 * JPEG 有多大（从 SOF 段读宽高，不解码）→ { w, h }；不是 JPEG、找不到 SOF → null。
 * 收件匣（第 23 步）显示缩略图、交给 AI 导入之前先看一眼：捷径漏了缩小那一步的原图（几千万像素）在 iPhone 的 Safari 上一解码就会把页面弄崩
 * @param {Uint8Array} b
 */
export function jpegSize(b) {
  if (!b || b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
  let i = 2;
  while (i + 3 < b.length) {
    if (b[i] !== 0xff) { i++; continue; }                     // 段和段之间不该有别的字节：往后找下一个 FF
    const m = b[i + 1];
    if (m === 0xff) { i++; continue; }                        // 填充的 FF
    if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; }   // 没有长度的标记
    if (m === 0xd9 || m === 0xda) return null;                // 图像数据开始了还没见到 SOF
    const len = (b[i + 2] << 8) | b[i + 3];
    // SOF0–SOF15（C4 是 DHT、C8 是保留的、CC 是 DAC，不是 SOF）：FF Cx 长度(2) 精度(1) 高(2) 宽(2)
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
      if (i + 8 >= b.length) return null;
      const h = (b[i + 5] << 8) | b[i + 6], w = (b[i + 7] << 8) | b[i + 8];
      return w && h ? { w, h } : null;
    }
    if (len < 2) return null;
    i += 2 + len;
  }
  return null;
}

/**
 * 压缩后的尺寸：长边超过 max 时等比缩到 max（四舍五入到整像素，最小 1），不放大；宽高认不出 → null
 * @param {number} w @param {number} h @param {number} [max] @returns {{ w: number, h: number } | null}
 */
export function fitSize(w, h, max = PHOTO_MAX) {
  if (!(Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0)) return null;
  const s = Math.min(1, max / Math.max(w, h));
  return { w: Math.max(1, Math.round(w * s)), h: Math.max(1, Math.round(h * s)) };
}

/**
 * 从原图缩到目标大小的每一步（最后一步就是目标）：一次缩小超过一半时，浏览器（尤其 Safari）的 drawImage 只取很少几个像素，
 * 细节（米粒、葱花）会变成锯齿和摩尔纹；每次最多缩一半，最后一步正好到目标。第一步就比原图小一半，大照片也不用开一张原图那么大的 canvas
 * （iOS 的 canvas 最大约 1670 万像素，2400 万像素的照片放不下）
 * @param {number} w @param {number} h @param {number} tw @param {number} th @returns {{ w: number, h: number }[]}
 */
export function resizeSteps(w, h, tw, th) {
  const steps = [];
  let cw = w, ch = h;
  while (cw / 2 > tw && ch / 2 > th) {
    cw = Math.round(cw / 2); ch = Math.round(ch / 2);
    steps.push({ w: cw, h: ch });
  }
  steps.push({ w: tw, h: th });
  return steps;
}

/** 仓库里的路径：images/<sha256>.<扩展名>（按内容命名：同一张图只传一次，换图是另一个文件） @param {string} sha @param {unknown} [mime] */
export const photoPath = (sha, mime) => `images/${sha}.${extForMime(mime || PHOTO_MIME)}`;

/** @param {State} state */
const recipesOf = (state) => (isObj(own(state && state.data, 'recipes')) ? Object.values(state.data.recipes) : []);

/** 一张成品图记录用着的图片（sha256）：显示的这张，编辑过的还有原图（第 22 步） @param {unknown} p @returns {string[]} */
export function photoShas(p) {
  if (!isObj(p) || typeof p.sha256 !== 'string' || !SHA_RE.test(p.sha256)) return [];
  const o = isObj(p.orig) && typeof p.orig.sha256 === 'string' && SHA_RE.test(p.orig.sha256) && p.orig.sha256 !== p.sha256 ? [p.orig.sha256] : [];
  return [p.sha256, ...o];
}
/** @param {any} p @returns {string} */
const mimeOf = (p) => (typeof p.mime === 'string' && p.mime ? p.mime : PHOTO_MIME);

/**
 * 有食谱在用的图：sha256 → mime，改得晚的食谱的图在前（后台下载先下新的）。
 * includeDeleted：删掉的食谱（在「最近删除」里，能恢复）的也算——上传时要算：在这台设备上删了、别的设备恢复了，图得在云端；后台下载不算（不为看不到的食谱占流量）。
 * originals（第 22 步）：编辑过的图的原图也算（排在所有显示的图后面）——上传、「还有没有食谱用着」要算：原图在才能再编辑、还原；
 * 后台下载不算：原图只在编辑的时候用，到时候再下（ctx.photos.fetch），不为每道食谱多下一张
 * @param {State} state @param {{ includeDeleted?: boolean, originals?: boolean }} [opts] @returns {Map<string, string>}
 */
export function recipePhotos(state, { includeDeleted = false, originals = false } = {}) {
  const list = recipesOf(state).filter(r => isObj(r) && isObj(r.photo) && typeof r.photo.sha256 === 'string' && SHA_RE.test(r.photo.sha256) && (includeDeleted || !r.deleted));
  list.sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0));
  /** @type {Map<string, string>} */
  const out = new Map();
  for (const r of list) if (!out.has(r.photo.sha256)) out.set(r.photo.sha256, mimeOf(r.photo));
  if (originals) {
    for (const r of list) {
      const [, o] = photoShas(r.photo);
      if (o && !out.has(o)) out.set(o, mimeOf(r.photo.orig));
    }
  }
  return out;
}

/** 有没有哪道食谱（删掉了的也算）用着这张图（原图也算） @param {State} state @param {string} sha */
export const photoInUse = (state, sha) => recipePhotos(state, { includeDeleted: true, originals: true }).has(sha);

/**
 * 占了多少地方：不到 1 MB 写 KB（至少 1 KB），10 MB 以下一位小数，再大写整数。三种语言都写 KB / MB（中文界面里也这么写）
 * @param {number} bytes
 */
export function fmtBytes(bytes) {
  const n = Number(bytes) > 0 ? Number(bytes) : 0;
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
  const mb = n / (1024 * 1024);
  return `${mb < 10 ? Math.round(mb * 10) / 10 : Math.round(mb)} MB`;
}
