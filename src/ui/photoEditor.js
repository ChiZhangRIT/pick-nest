// 编辑成品图（第 22 步）：
//   photoEditor(ctx, { photo, onDone, onClose })  全屏的「编辑照片」（编辑食谱页「成品图」那一栏的「编辑」「调整裁剪」打开）：
//       顶上「取消 · 编辑照片 · 完成」；中间是预览（底是黑的，不管浅色深色：照片在上面最显眼，浅色的盘子也看得清框），照 iPhone 的「照片」：
//       裁剪框一直摆在中间、按比例能多大就多大，拖动挪的是框下面的照片，双指张开 / 滚轮 / 触控板捏合是放大照片（框里的那一块变小）；
//       拉四条边、四个角改框的大小（拖的时候照片不动、有三分线），松手以后框连着照片回到中间、能多大就多大（减少动态效果时直接到）。
//       框外面的照片压暗，框里一点空白也不会有（拉直了照片自己放大一点：core/photoEdit.js 的 clampCrop）；最小是短边的 30%、做出来至少 400 px（minCrop）。
//       裁剪框有焦点时方向键挪照片、+ − 放大缩小。下面三页「裁剪 | 滤镜 | 调整」：比例（正方形、4:3、3:4、16:9、原比例、自由）、「一键裁成 4:3」、
//       向左转 90°、拉直（±15°）、重设；滤镜（原图、鲜明、暖色、清新、黑白、复古，每个一张小图）和强度；亮度、对比、饱和度、色温四条滑杆，各自能重设。
//       有原图的还有「还原原图」（自动裁的写「用原图」，和编辑页一样；改了没完成先问）。
//       编辑的一直是原图（photo.orig；没编辑过的图自己就是原图）：本机没有就马上下载（ctx.photos.fetch）；拿不到（离线、没开同步、云端还没有）
//       不改成编辑现在这张——那样原图就换掉了——说一声、给「再试一次」，工具和「完成」都不能点，「还原原图」只改记录照样能用。
//       预览：拖的时候贴一份转好、拉直、改好颜色的整个画框（长边缩到约 120 万像素，baseMatrix），一帧最多贴一次；停下来再从原图画一遍清楚的
//       （和做成图同一个 editMatrix、同一个 adjustPixels，看到的就是做出来的）。只改颜色时不重画几何（转好的那份像素留着）。
//       「完成」从原图做：转、拉直 → 裁剪 → 颜色 → JPEG 0.82 → ctx.photos.put，交回 onDone(新的 photo（带 orig、edit）, 'edit')；什么也没改就直接关上，
//       改回了原样（整张、没转、颜色没动）交回原图。「还原原图」交回 onDone(原图, 'restore')。这里不改数据：编辑食谱页拿去换工作副本的 photo，点「保存」才算。
//       改了没完成就「取消」、Esc 先问「放弃没保存的修改？」（App 里同一句；sheet 的 beforeClose，焦点先给「继续编辑」）
//   autoCropPhoto(ctx, orig, blob)  新加的照片（编辑页选的、AI 导入的截图）自动裁成 4:3（用户定的：在设备上找菜在哪，不用 AI；2026-12-11 以前是正方形）→ 带 orig、edit.auto 的 photo
//   canvasKit  解码、画、编 JPEG（要浏览器的 canvas）；测试给假的（deps.kit），core 的几何、颜色在 Node 里另外测
// iPhone 上：canvas 的大小、所有 canvas 加起来的内存都有上限——原图本来就不超过 1600 px，预览和贴的那一份都不超过约 120 万像素，
// 关上时所有的 canvas 宽高设成 0、原图放掉（<img> 的 object URL / ImageBitmap）。用户的图只经过 canvas、Blob，不拼 HTML
import { h, icon } from './dom.js';
import { t } from '../i18n.js';
import { composing } from './form.js';
import { plainPhoto, editedPhoto } from '../core/store.js';
import { fitSize } from '../core/photo.js';
import {
  frameOf, aspectRatio, clampCrop, panCrop, zoomCrop, resizeCrop, aspectCrop, rotateLeft, defaultEdit, normalizeEdit, isIdentity, sameEdit, finishEdit,
  outputSize, editMatrix, editParams, neutralParams, adjustPixels, autoCrop, nearAspect, minCrop, fitFrame, stageView, toFrame, baseMatrix,
  ASPECTS, FILTERS, ADJUSTMENTS, STRAIGHTEN_MAX, ADJUST_MAX, SALIENCY_SIZE, AUTO_RATIO, AUTO_ASPECT,
} from '../core/photoEdit.js';
import { decodeImage, shrinkCanvas, canvasJpeg, PhotoError } from './photo.js';

/** @typedef {import('../core/store.js').Photo} Photo */
/** @typedef {import('../core/photoEdit.js').PhotoEdit} PhotoEdit */
/** @typedef {import('../core/photoEdit.js').Rect} Rect */
/** @typedef {import('../core/photoEdit.js').ColorParams} ColorParams */
/**
 * 打开的图：source 能画到 canvas 上，w、h 是原图的像素；close 放掉
 * @typedef {{ source: any, w: number, h: number, close: () => void }} Opened
 * 转好、拉直的整个画框（没改颜色），长边缩过：canvas 是它、data 是它的像素（只改颜色时不用再画一遍）、scale 是一个画框像素几个这里的像素
 * @typedef {{ canvas: any, data: any, w: number, h: number, scale: number, key?: string }} Geo
 */

/** 预览、拖的时候贴的那一份最多多少像素：一次逐像素改一遍颜色，再多 iPhone 上拖滑杆会卡 */
const PREVIEW_PIXELS = 1.2e6;
/** 滤镜小图的边长（CSS 像素） */
const TILE = 52;
/** 框离预览区的边至少多远（CSS 像素）：四个角按的地方（44 × 44）一半伸在框外面 */
const PAD = 22;
/** 拉边、拉角时框在屏幕上最小多大：再小四个角按的地方就叠在一起了 */
const FRAME_MIN_PX = 120;

// ---------- 画 ----------
/** 能读回像素的 canvas（找菜在哪、转好的画框、滤镜小图）：浏览器按常读回来的准备，getImageData 不慢 @param {any} c */
const readable = (c) => c.getContext('2d', { willReadFrequently: true });

/** 浏览器的 canvas：解码、画、编 JPEG */
export const canvasKit = {
  /** 能不能编辑（有 canvas 2D）：别的 App 里的浏览器、测试的假 DOM 没有就不给「编辑」，新照片也不自动裁 */
  supported() {
    try { const c = document.createElement('canvas'); return typeof c.getContext === 'function' && !!c.getContext('2d'); } catch (e) { return false; }
  },
  /** @param {Blob} blob @returns {Promise<Opened>} */
  open: (blob) => decodeImage(blob),
  /**
   * 转好 rotate 度以后、长边 max 的像素（「一键裁成 4:3」、新照片自动裁用）：先一步步缩小（一次缩太多 Safari 有锯齿），再转
   * @param {Opened} img @param {number} max @param {number} rotate @returns {{ data: Uint8ClampedArray, w: number, h: number }}
   */
  pixels(img, max, rotate) {
    const F = frameOf(img.w, img.h, rotate);
    const size = /** @type {{ w: number, h: number }} */ (fitSize(F.w, F.h, max));
    const shrunk = fitSize(img.w, img.h, max * 2);
    const small = shrunk && shrunk.w < img.w ? shrinkCanvas(img.source, img.w, img.h, shrunk) : null;
    const c = document.createElement('canvas');
    try {
      c.width = size.w; c.height = size.h;
      const g = readable(c);
      g.setTransform(...editMatrix({ ...defaultEdit(img.w, img.h), rotate: /** @type {any} */ (rotate) }, img.w, img.h, { x: 0, y: 0, ...F }, size.w / F.w));
      g.drawImage(small || img.source, 0, 0, img.w, img.h);
      const d = g.getImageData(0, 0, c.width, c.height);
      return { data: d.data, w: c.width, h: c.height };
    } finally { if (small) { small.width = 0; small.height = 0; } c.width = 0; c.height = 0; }
  },
  /**
   * 转好、拉直的整个画框（不改颜色），一个画框像素是 scale 个像素
   * @param {Opened} img @param {PhotoEdit} edit @param {number} scale @returns {Geo}
   */
  geo(img, edit, scale) {
    const F = frameOf(img.w, img.h, edit.rotate);
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(F.w * scale)); c.height = Math.max(1, Math.round(F.h * scale));
    const g = readable(c);
    g.imageSmoothingEnabled = true;
    g.imageSmoothingQuality = 'high';
    g.setTransform(...editMatrix(edit, img.w, img.h, { x: 0, y: 0, ...F }, c.width / F.w));
    g.drawImage(img.source, 0, 0, img.w, img.h);
    g.setTransform(1, 0, 0, 1, 0, 0);
    return { canvas: c, data: g.getImageData(0, 0, c.width, c.height), w: c.width, h: c.height, scale: c.width / F.w };
  },
  /** 转好的画框改好颜色，画进 target（一样大）：颜色没动就直接贴 @param {any} target @param {Geo} geo @param {ColorParams} params */
  colour(target, geo, params) {
    if (target.width !== geo.w) target.width = geo.w;
    if (target.height !== geo.h) target.height = geo.h;
    const g = target.getContext('2d');
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, geo.w, geo.h);
    if (neutralParams(params)) { g.drawImage(geo.canvas, 0, 0); return; }
    const d = new ImageData(new Uint8ClampedArray(geo.data.data), geo.w, geo.h);
    adjustPixels(d.data, params);
    g.putImageData(d, 0, 0);
  },
  /** 把 source 照变换 m 贴到 target（cw × ch）上：拖的时候一帧一次，只有贴图，不逐像素算 @param {any} target @param {any} source @param {number[]} m @param {number} cw @param {number} ch */
  blit(target, source, m, cw, ch) {
    if (target.width !== cw) target.width = cw;
    if (target.height !== ch) target.height = ch;
    const g = target.getContext('2d');
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, cw, ch);
    g.imageSmoothingEnabled = true;
    g.imageSmoothingQuality = 'high';
    g.setTransform(.../** @type {[number, number, number, number, number, number]} */ (m));
    g.drawImage(source, 0, 0);
    g.setTransform(1, 0, 0, 1, 0, 0);
  },
  /** 滤镜的小图：转好的画框里 view 那一块（画框的像素）缩成 size × size，按 params 改颜色 @param {any} target @param {Geo} geo @param {Rect} view @param {number} size @param {ColorParams} params */
  tile(target, geo, view, size, params) {
    if (target.width !== size) target.width = size;
    if (target.height !== size) target.height = size;
    const g = readable(target);
    g.clearRect(0, 0, size, size);
    g.drawImage(geo.canvas, view.x * geo.scale, view.y * geo.scale, view.w * geo.scale, view.h * geo.scale, 0, 0, size, size);
    if (neutralParams(params)) return;
    const d = g.getImageData(0, 0, size, size);
    adjustPixels(d.data, params);
    g.putImageData(d, 0, 0);
  },
  /** @param {Geo | null} geo */
  release(geo) { if (geo && geo.canvas) { geo.canvas.width = 0; geo.canvas.height = 0; } },
  /**
   * 从原图画清楚的：画框里 view 那一块、放大 scale 倍（canvas 的大小跟着改），颜色参数不是全 0 才逐像素改；background：先铺的底（做 JPEG 时铺白）。
   * 停下来时的预览、做成图都用它（同一个 editMatrix）
   * @param {any} canvas @param {Opened} img @param {PhotoEdit} edit
   * @param {{ view: Rect, scale: number, params?: ColorParams, background?: string }} o
   */
  draw(canvas, img, edit, { view, scale, params, background }) {
    const cw = Math.max(1, Math.round(view.w * scale)), ch = Math.max(1, Math.round(view.h * scale));
    if (canvas.width !== cw) canvas.width = cw;
    if (canvas.height !== ch) canvas.height = ch;
    const g = canvas.getContext('2d');
    if (!g) throw new PhotoError('encode');
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, cw, ch);
    if (background) { g.fillStyle = background; g.fillRect(0, 0, cw, ch); }
    g.imageSmoothingEnabled = true;
    g.imageSmoothingQuality = 'high';
    g.setTransform(...editMatrix(edit, img.w, img.h, view, scale));
    g.drawImage(img.source, 0, 0, img.w, img.h);
    g.setTransform(1, 0, 0, 1, 0, 0);
    if (params && !neutralParams(params)) {
      const d = g.getImageData(0, 0, cw, ch);
      adjustPixels(d.data, params);
      g.putImageData(d, 0, 0);
    }
  },
  /**
   * 照 edit 从原图做成一张 JPEG：转、拉直 → 裁剪 → 颜色（core/photoEdit.js 的 outputSize：不放大）
   * @param {Opened} img @param {PhotoEdit} edit @returns {Promise<{ blob: Blob, w: number, h: number }>}
   */
  async bake(img, edit) {
    const size = outputSize(edit.crop);
    const c = document.createElement('canvas');
    try {
      canvasKit.draw(c, img, edit, { view: edit.crop, scale: size.w / edit.crop.w, params: editParams(edit), background: '#fff' });
      const blob = await canvasJpeg(c);
      if (!blob || !blob.size) throw new PhotoError('encode');
      return { blob, w: c.width, h: c.height };
    } finally { c.width = 0; c.height = 0; }
  },
};

/**
 * 新加的照片自动裁成 4:3（第 22 步，用户定的：选好就裁、在设备上找菜在哪；2026-12-11 起是横的 4:3，卡片、日历上的图都一样，以前裁成正方形的照旧）。
 * orig 是已经存进本机的原图记录（压好的，长边不超过 1600），blob 是它的内容。
 * → 带 orig、edit（aspect 4:3、auto: true）的新 photo（做出来的那张也存进本机）；本来就差不多是 4:3 的（手机横着拍的）→ null（照原图用）；
 * 处理不了的抛出来（编辑页照原图用，什么也不说：原图本身是好的）
 * @param {any} ctx @param {Photo} orig @param {Blob} blob @param {typeof canvasKit} [kit] @returns {Promise<Photo | null>}
 */
export async function autoCropPhoto(ctx, orig, blob, kit = canvasKit) {
  if (!orig.w || !orig.h || nearAspect(orig.w, orig.h, AUTO_RATIO)) return null;
  const img = await kit.open(blob);
  try {
    if (nearAspect(img.w, img.h, AUTO_RATIO)) return null;
    const crop = autoCrop(kit.pixels(img, SALIENCY_SIZE, 0), { w: img.w, h: img.h }, AUTO_RATIO);
    const edit = normalizeEdit({ crop, aspect: AUTO_ASPECT, auto: true }, img.w, img.h);
    const out = await kit.bake(img, edit);
    return editedPhoto(await ctx.photos.put(out.blob), out, orig, img, edit);
  } finally {
    try { img.close(); } catch (e) { /* 已经放掉了 */ }
  }
}

/**
 * 下一帧再做：requestAnimationFrame，离屏、被系统压着的页面它可能一直不来（开发用的截图工具里就是），最多等 ms 毫秒照样做；返回取消的函数
 * @param {() => void} fn @param {number} [ms]
 */
function nextFrame(fn, ms = 40) {
  let done = false, id = 0;
  const run = () => { if (done) return; done = true; if (id && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(id); clearTimeout(timer); fn(); };
  if (typeof requestAnimationFrame === 'function') id = requestAnimationFrame(run);
  const timer = setTimeout(run, ms);
  return () => { done = true; if (id && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(id); clearTimeout(timer); };
}
/** 用户要减少动态效果（没有 matchMedia 的当成要：测试里、老浏览器直接到位） */
const reducedMotion = () => { try { return typeof matchMedia !== 'function' || matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) { return true; } };
const now = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now());
const TABS = /** @type {const} */ (['crop', 'filter', 'adjust']);
const HANDLES = /** @type {const} */ (['nw', 'ne', 'sw', 'se', 'n', 's', 'e', 'w']);
let seq = 0;
/** 滑杆上的数：调整写 +12 / −12，拉直写 3.5°，强度写 80% @param {string} key @param {number} v */
function fmtVal(key, v) {
  if (key === 'straighten') return `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v)}°`;
  if (key === 'strength') return `${v}%`;
  return `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v)}`;
}
/** @param {Rect} a @param {Rect} b */
const sameRect = (a, b) => Math.abs(a.x - b.x) < 0.5 && Math.abs(a.y - b.y) < 0.5 && Math.abs(a.w - b.w) < 0.5 && Math.abs(a.h - b.h) < 0.5;

/**
 * 全屏的「编辑照片」
 * @param {any} ctx
 * @param {{ photo: Photo, onDone: (next: Photo, how: 'edit' | 'restore') => void, onClose?: () => void, deps?: { kit?: typeof canvasKit } }} o
 * @returns {{ close: () => void }}
 */
export function photoEditor(ctx, { photo, onDone, onClose = () => {}, deps = {} }) {
  const kit = deps.kit || canvasKit;
  const id = ++seq;
  const orig = photo.orig || null;
  const autoPhoto = !!(photo.edit && photo.edit.auto);
  /** @type {Opened | null} */
  let img = null;
  /** @type {Geo | null} */
  let geo = null;
  let baseKey = '';
  /** @type {PhotoEdit | null} */
  let st = null;
  /** @type {PhotoEdit | null} */
  let start = null;
  /** @type {Rect | null} 「一键裁成 4:3」（或者自动裁的，以前的正方形也是）那个框：完成时还是它、别的都没动 → 记 auto（core 的 finishEdit） */
  let autoRect = null;
  /** @type {Rect | null} 开始拉直前的裁剪框：拉直时从它夹，拉回去框又变回原来那么大 */
  let tiltFrom = null;
  /** @type {typeof TABS[number]} */
  let tab = 'crop';
  let busy = false, blocked = true, closed = false, finished = false;
  let box = { w: 360, h: 360 };
  /** @type {Rect} 屏幕上的框（CSS 像素，以预览区左上角为原点）：平时在中间、能多大就多大；拉边拉角时跟着手 */
  let R = { x: PAD, y: PAD, w: 316, h: 316 };

  const F = () => frameOf(/** @type {Opened} */ (img).w, /** @type {Opened} */ (img).h, /** @type {PhotoEdit} */ (st).rotate);
  const dirty = () => !!(st && start && !sameEdit(st, start));

  // ---------- 顶栏 ----------
  const title = h('h2.nb-title.pe-title', { tabindex: -1, dataset: { fid: 'pe-title' } }, t('pe.title'));
  const cancelBtn = h('button.back.text.pe-cancel', { type: 'button', dataset: { fid: 'pe-cancel' }, onclick: () => s.tryClose() }, t('common.cancel'));
  const doneBtn = h('button.tb-btn.pe-done', { type: 'button', disabled: true, dataset: { fid: 'pe-done' }, onclick: () => finish() }, t('pe.done'));

  // ---------- 预览和裁剪框 ----------
  const canvas = h('canvas.pe-canvas', { role: 'img', 'aria-label': t('pe.preview'), width: 1, height: 1 });
  const base = h('canvas');           // 转好、拉直、改好颜色的整个画框（不在页面上，拖的时候从它贴）
  const helpId = `pe-help-${id}`;
  const handles = HANDLES.map(c => h('div.pe-handle.pe-' + c, { 'aria-hidden': 'true', dataset: { handle: c } }));
  const frame = h('div.pe-frame', { tabindex: 0, role: 'group', 'aria-describedby': helpId, hidden: true, dataset: { fid: 'pe-frame' }, onkeydown: frameKey },
    h('div.pe-grid', { 'aria-hidden': 'true' }, h('i'), h('i'), h('i'), h('i')), handles);
  const noteText = h('span.pe-note-text');
  const retryBtn = h('button.btn.small.pe-retry', { type: 'button', hidden: true, dataset: { fid: 'pe-retry' }, onclick: () => load() }, t('pe.retry'));
  const note = h('div.pe-note', { role: 'status', hidden: true }, noteText, retryBtn);
  // 读屏：键盘挪了、换了比例、一键裁剪、转了以后念一下框现在多大（停一会儿再念，连着按只念最后一次）
  const live = h('p.sr-only', { role: 'status', 'aria-live': 'polite' });
  const stage = h('div.pe-stage', null, canvas, frame, note, h('p.sr-only', { id: helpId }, t('pe.frameHelp')), live);
  const sizeEl = h('span.pe-size');
  const restoreBtn = orig ? h('button.link-btn.pe-restore', { type: 'button', dataset: { fid: 'pe-restore' }, onclick: () => restore() }, t(autoPhoto ? 'pe.useOrig' : 'pe.restore')) : null;
  const strip = h('div.pe-strip', null, sizeEl, restoreBtn);

  /** @type {HTMLElement[]} 原图打开以前、做图的时候、拿不到原图时不能点的 */
  const tools = [];
  /**
   * 一条滑杆：标题（下面写着数）、滑杆、重设（回到 zero；已经是了就藏起来，Tab 也不停在上面）
   * @param {string} key @param {{ label: string, min: number, max: number, step: number, zero?: number, get: () => number, set: (v: number) => void }} o
   */
  function slider(key, { label, min, max, step, zero = 0, get, set }) {
    const inputId = `pe-r-${key}-${id}`;
    // min / max / step 先写，再写 value：不然 value 先按默认的 0–100 夹（拉直的 −5 变成 0）
    const input = /** @type {HTMLInputElement} */ (h('input.pe-range', { type: 'range', id: inputId, min, max, step, value: String(get()), dataset: { fid: 'pe-r-' + key },
      oninput: () => { set(Number(input.value)); paint(); } }));
    const val = h('span.pe-val', { 'aria-hidden': 'true' });
    const reset = h('button.icon-btn.pe-zero', { type: 'button', 'aria-label': t('pe.resetOne', { name: label }), dataset: { fid: 'pe-zero-' + key },
      onclick: () => { set(zero); paint(); input.focus(); } }, icon('undo'));
    tools.push(input, reset);
    function paint() {
      const v = get();
      input.value = String(v);
      val.textContent = fmtVal(key, v);
      input.setAttribute('aria-valuetext', fmtVal(key, v));
      reset.classList.toggle('is-zero', v === zero);
    }
    // 数写在标题下面（不另占一栏）：滑杆长一点，手指好拖
    return { row: h('div.pe-slider', null, h('label.pe-label', { for: inputId }, h('span.pe-label-name', null, label), val), input, reset), paint, input };
  }

  // 裁剪：比例、一键裁成 4:3、转 90°、重设、拉直
  const aspectBtns = ASPECTS.map(k => h('button.chip.pe-aspect', { type: 'button', 'aria-pressed': 'false', dataset: { fid: 'pe-aspect-' + k, k }, onclick: () => setAspect(k) }, t('pe.aspect.' + k)));
  const autoBtn = h('button.btn.small.pe-auto', { type: 'button', dataset: { fid: 'pe-auto' }, onclick: () => oneTapCrop() }, t('pe.autoCrop'));
  const rotateBtn = h('button.btn.small.pe-rotate', { type: 'button', 'aria-label': t('pe.rotateLabel'), dataset: { fid: 'pe-rotate' }, onclick: () => rotate() }, icon('rotate'), h('span', null, t('pe.rotate')));
  const resetBtn = h('button.btn.small.pe-reset', { type: 'button', 'aria-label': t('pe.resetCrop'), dataset: { fid: 'pe-reset' }, onclick: () => resetGeometry() }, t('pe.reset'));
  tools.push(...aspectBtns, autoBtn, rotateBtn, resetBtn);
  const tilt = slider('straighten', { label: t('pe.straighten'), min: -STRAIGHTEN_MAX, max: STRAIGHTEN_MAX, step: 0.5, get: () => (st ? st.straighten : 0), set: (v) => setStraighten(v) });
  // 滤镜：每个一张小图（裁剪框中间的一块，按这个滤镜画）、强度（「原图」时不显示）
  const tiles = FILTERS.map(f => {
    const c = h('canvas.pe-tile-img', { width: 1, height: 1, 'aria-hidden': 'true' });
    const btn = h('button.pe-tile', { type: 'button', 'aria-pressed': 'false', dataset: { fid: 'pe-filter-' + f, f }, onclick: () => setFilter(f) }, c, h('span.pe-tile-name', null, t('pe.filter.' + f)));
    tools.push(btn);
    return { f, c, btn };
  });
  const strength = slider('strength', { label: t('pe.strength'), min: 0, max: 100, step: 1, zero: 100, get: () => (st ? st.strength : 100), set: (v) => { if (st) { st.strength = v; changed('color'); } } });
  // 调整：四条
  const adjusters = ADJUSTMENTS.map(k => slider(k, { label: t('pe.adj.' + k), min: -ADJUST_MAX, max: ADJUST_MAX, step: 1, get: () => (st ? st.adjust[k] : 0),
    set: (v) => { if (st) { st.adjust = { ...st.adjust, [k]: v }; changed('color'); } } }));

  const paneId = (/** @type {string} */ k) => `pe-pane-${k}-${id}`, tabId = (/** @type {string} */ k) => `pe-tab-${k}-${id}`;
  const chipRow = h('div.chips.pe-chips', { role: 'group', 'aria-label': t('pe.aspect') }, aspectBtns);
  const tileRow = h('div.pe-tiles', { role: 'group', 'aria-label': t('pe.tab.filter') }, tiles.map(x => x.btn));
  const panes = {
    crop: h('div.pe-pane', { role: 'tabpanel', id: paneId('crop'), 'aria-labelledby': tabId('crop') },
      chipRow, h('div.pe-acts', null, autoBtn, rotateBtn, resetBtn), tilt.row),
    filter: h('div.pe-pane', { role: 'tabpanel', id: paneId('filter'), 'aria-labelledby': tabId('filter'), hidden: true }, tileRow, strength.row),
    adjust: h('div.pe-pane', { role: 'tabpanel', id: paneId('adjust'), 'aria-labelledby': tabId('adjust'), hidden: true }, adjusters.map(a => a.row)),
  };
  const tabBtns = TABS.map(k => h('button.pe-tab', { type: 'button', role: 'tab', id: tabId(k), 'aria-controls': paneId(k), 'aria-selected': String(k === tab), tabindex: k === tab ? 0 : -1,
    dataset: { fid: 'pe-tab-' + k, k }, onclick: () => setTab(k), onkeydown: tabKey }, t('pe.tab.' + k)));

  // DOM 里「裁剪 | 滤镜 | 调整」在三页前面（读屏、Tab 先到它，再到这一页的工具）；看起来在最下面（CSS 的 order），横放的手机上两栏
  const body = h('div.pe-body', null,
    h('header.pe-bar', null, cancelBtn, title, doneBtn),
    h('div.pe-main', null, stage,
      h('div.pe-side', null, strip,
        h('div.pe-tabs', { role: 'tablist', 'aria-label': t('pe.tabs'), dataset: { toastAvoid: '1' } }, tabBtns),
        h('div.pe-panel', null, panes.crop, panes.filter, panes.adjust))));

  // 面板：「取消」、Esc 走 tryClose → 改了先问；做图的时候不关（做好了会自己关）
  const s = ctx.sheet(body, {
    title: t('pe.title'), cls: 'pe',
    beforeClose: () => {
      if (busy) return false;
      if (!dirty()) return true;
      askDiscard().then((/** @type {boolean} */ ok) => { if (ok) s.close(); });
      return false;
    },
    onClose: () => { cleanup(); onClose(); },
  });
  if (title.focus) title.focus({ preventScroll: true });
  const askDiscard = () => ctx.confirm({ message: t('item.discardQ'), cancelLabel: t('common.keepEditing'), confirmLabel: t('item.discard'), danger: true });

  // ---------- 打开原图 ----------
  /** @param {string} key @param {'center' | 'error' | 'blocked'} [kind] */
  function say(key, kind = 'center') {
    noteText.textContent = key ? t(key) : '';
    note.hidden = !key;
    note.className = 'pe-note' + (key ? ' is-' + kind : '');
    retryBtn.hidden = kind !== 'blocked';
  }
  function setBusy() {
    const off = busy || blocked || !st;
    for (const el of tools) /** @type {any} */ (el).disabled = off;
    /** @type {any} */ (doneBtn).disabled = busy || blocked;
    if (restoreBtn) /** @type {any} */ (restoreBtn).disabled = busy;
    paintAll();
  }
  /** 本机有就用，没有就下载（开着同步时）；拿不到 → null @param {string} sha @param {boolean} isOrig */
  async function getBlob(sha, isOrig) {
    try {
      let b = await ctx.photos.local(sha);
      if (!b && ctx.photos.canFetch()) {
        if (isOrig && !closed) say('pe.fetchingOrig');
        b = await ctx.photos.fetch(sha);
      }
      return b || null;
    } catch (e) { return null; }
  }
  async function load() {
    blocked = true;
    setBusy();
    say('pe.loading');
    // 有原图的只编辑原图：拿不到就等（改成编辑现在这张的话，原图就被换掉了）；没编辑过的图自己就是原图
    const blob = await getBlob(orig ? orig.sha256 : photo.sha256, !!orig);
    if (closed) return;
    if (!blob) { say(orig ? 'pe.noOrig' : 'pe.noPhoto', 'blocked'); return; }
    let opened;
    try { opened = await kit.open(blob); } catch (e) { if (!closed) say('pe.err.decode', 'blocked'); return; }
    if (closed) { opened.close(); return; }
    img = opened;
    // 编辑过的从上次的参数接着改（原图的大小对不上——不该有——就只留颜色和转角，裁剪框从整张开始）；别的从整张开始
    if (orig && photo.edit) {
      const same = orig.w === img.w && orig.h === img.h;
      st = normalizeEdit(same ? photo.edit : { ...photo.edit, crop: null }, img.w, img.h);
      if (st.auto) autoRect = { ...st.crop };
    } else st = defaultEdit(img.w, img.h);
    delete st.auto;
    start = clone(st);
    blocked = false;
    say('');
    frame.hidden = false;
    setBusy();
    layout();
    showPressed();
  }
  const clone = (/** @type {PhotoEdit} */ e) => /** @type {PhotoEdit} */ (JSON.parse(JSON.stringify(e)));

  // ---------- 摆放、画 ----------
  function measure() {
    const r = stage.getBoundingClientRect ? stage.getBoundingClientRect() : null;
    box = { w: (r && r.width) || 360, h: (r && r.height) || 360 };
  }
  const fitR = () => fitFrame(/** @type {PhotoEdit} */ (st).crop.w / /** @type {PhotoEdit} */ (st).crop.h, box, PAD);
  /** 量预览区、框回到中间（拉边拉角的时候不动它），重画 */
  function layout() {
    if (!st || closed) return;
    measure();
    if (!gesture || gesture.kind !== 'handle') { stopAnim(); R = fitR(); }
    place();
    paintSoon();
  }
  function place() {
    if (!st) return;
    Object.assign(frame.style, { left: R.x + 'px', top: R.y + 'px', width: R.w + 'px', height: R.h + 'px' });
    const o = outputSize(st.crop);
    sizeEl.textContent = t('pe.size', { w: o.w, h: o.h });
    frame.setAttribute('aria-label', t('pe.frame', { w: o.w, h: o.h }));
  }
  /** @type {null | (() => void)} */
  let cancelPaint = null;
  /** @type {any} */
  let sharpTimer = 0;
  /** 预览要重画：一帧最多一次 */
  function paintSoon() { if (!cancelPaint && !closed) cancelPaint = nextFrame(() => { cancelPaint = null; paint(); }); }
  const dpr = () => Math.min(2, (typeof devicePixelRatio === 'number' && devicePixelRatio) || 1);
  /** 预览 canvas 一个 CSS 像素几个像素：屏幕的，但整张不超过 PREVIEW_PIXELS */
  const canvasScale = () => Math.min(dpr(), Math.sqrt(PREVIEW_PIXELS / Math.max(1, box.w * box.h)));
  /**
   * 快的那一遍：从改好颜色的整个画框贴（转了、拉直了才重画几何，只改颜色时从留着的像素改，挪、放大只贴图）；停下来以后再画清楚的
   */
  function paint() {
    if (!st || !img || closed) return;
    const fr = F();
    try {
      const gk = `${st.rotate}|${st.straighten}`;
      if (!geo || geo.key !== gk) {
        kit.release(geo);
        geo = kit.geo(img, st, Math.min(1, Math.sqrt(PREVIEW_PIXELS / (fr.w * fr.h))));
        geo.key = gk;
        baseKey = '';
      }
      const params = editParams(st), ck = gk + JSON.stringify(params);
      if (baseKey !== ck) { kit.colour(base, geo, params); baseKey = ck; }
      const c = canvasScale();
      kit.blit(canvas, base, baseMatrix(st.crop, R, geo.scale, c), Math.round(box.w * c), Math.round(box.h * c));
    } catch (e) { /* 画不出来（内存不够）：预览先空着，做图时会说 */ }
    clearTimeout(sharpTimer);
    sharpTimer = setTimeout(sharp, 220);
  }
  /** 停下来以后：贴的那一份比屏幕糊（放大了）就从原图画一遍清楚的；滤镜那一页的小图也这时画（拖的时候不画） */
  function sharp() {
    if (!st || !img || !geo || closed) return;
    if (gesture || stopAnimFn) { sharpTimer = setTimeout(sharp, 220); return; }
    const { view, scale } = stageView(st.crop, R, box), c = canvasScale();
    try { if (scale * c > geo.scale * 1.15) kit.draw(canvas, img, st, { view, scale: scale * c, params: editParams(st) }); } catch (e) { /* 留着贴的那一份 */ }
    if (tab === 'filter') renderTiles();
  }
  /** 滤镜的小图：裁剪框中间最大的正方形，每个滤镜按强度 100 画（加上手动调的） */
  function renderTiles() {
    if (!st || !geo) return;
    const c = st.crop, side = Math.min(c.w, c.h);
    const view = { x: c.x + (c.w - side) / 2, y: c.y + (c.h - side) / 2, w: side, h: side };
    for (const x of tiles) {
      try { kit.tile(x.c, geo, view, Math.round(TILE * dpr()), editParams(st, x.f, 100)); } catch (e) { /* 小图画不出来就空着 */ }
    }
  }
  function paintAll() {
    for (const b of aspectBtns) b.setAttribute('aria-pressed', String(!!st && st.aspect === b.dataset.k));
    for (const x of tiles) x.btn.setAttribute('aria-pressed', String(!!st && st.filter === x.f));
    tilt.paint(); strength.paint();
    for (const a of adjusters) a.paint();
    strength.row.hidden = !st || st.filter === 'none';
  }
  /** 改了什么：挪、放大、换比例以后再拉直从新的框开始；框的比例变了回到中间 @param {'crop' | 'color' | 'all'} what */
  function changed(what) {
    if (what !== 'color') tiltFrom = null;
    if (what === 'all') layout(); else { place(); paintSoon(); }
    paintAll();
  }
  /** 比例、一键裁剪、转了以后：框回到中间、能多大就多大 */
  function refit() { stopAnim(); R = fitR(); changed('crop'); }
  /** @type {any} */
  let liveTimer = 0;
  function announce() {
    clearTimeout(liveTimer);
    liveTimer = setTimeout(() => { if (st && !closed) { const o = outputSize(st.crop); live.textContent = t('pe.frame', { w: o.w, h: o.h }); } }, 500);
  }
  /** 选着的比例、滤镜滚到看得见（窄的手机上一排放不下） */
  function showPressed() {
    for (const el of [...aspectBtns, ...tiles.map(x => x.btn)]) {
      if (el.getAttribute('aria-pressed') === 'true' && el.scrollIntoView && !el.closest('[hidden]')) el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }

  // ---------- 裁剪 ----------
  const ratio = () => (st ? aspectRatio(st.aspect, F()) : null);
  function setAspect(/** @type {string} */ key) {
    if (!st || busy) return;
    st.aspect = /** @type {any} */ (key);
    st.crop = aspectCrop(st.crop, ratio(), F(), st.straighten);
    refit();
    showPressed();
    announce();
  }
  /** 「一键裁成 4:3」：转好的画框里找菜在哪（拉直的角度很小，找的时候不算它），再夹进拉直以后的图里。转成竖的画框也是横的 4:3（和新照片自动裁的一样） */
  function oneTapCrop() {
    if (!st || !img || busy) return;
    const fr = F();
    let rect;
    try { rect = autoCrop(kit.pixels(img, SALIENCY_SIZE, st.rotate), fr, AUTO_RATIO); }
    catch (e) { rect = aspectCrop(st.crop, AUTO_RATIO, fr, 0); }   // 读不出像素（内存不够）：4:3 最大的框，中心照现在的框
    st.aspect = AUTO_ASPECT;
    st.crop = clampCrop(rect, fr, st.straighten);
    autoRect = { ...st.crop };
    refit();
    showPressed();
    announce();
  }
  function rotate() {
    if (!st || !img || busy) return;
    st = rotateLeft(st, img.w, img.h);
    changed('all');
    showPressed();
    announce();
  }
  function resetGeometry() {
    if (!st || !img || busy) return;
    st = { ...st, rotate: 0, straighten: 0, aspect: 'free', crop: { x: 0, y: 0, w: img.w, h: img.h } };
    changed('all');
    showPressed();
    announce();
  }
  /** 拉直：框在屏幕上不动，照片转、自己放大一点（从开始拉直前的框夹：拉回去又是原来那一块） */
  function setStraighten(/** @type {number} */ v) {
    if (!st || busy) return;
    if (!tiltFrom) tiltFrom = { ...st.crop };
    st.straighten = v;
    st.crop = clampCrop(tiltFrom, F(), v);
    place();
    paintSoon();
  }
  function setFilter(/** @type {string} */ f) {
    if (!st || busy) return;
    st.filter = /** @type {any} */ (f);
    changed('color');
    showPressed();
  }

  // ---------- 挪照片、双指、拉边拉角、滚轮、触控板、键盘 ----------
  /** @type {Map<number, { x: number, y: number }>} 按着的手指（预览区里的 CSS 像素） */
  const pointers = new Map();
  /** @type {null | { kind: 'pan' | 'handle' | 'pinch', handle?: any, start: Rect, R0: Rect, p0: { x: number, y: number }, d0?: number }} */
  let gesture = null;
  let origin = { left: 0, top: 0 };
  const at = (/** @type {any} */ e) => ({ x: e.clientX - origin.left, y: e.clientY - origin.top });
  const mid = () => { const [a, b] = [...pointers.values()]; return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }; };
  const spread = () => { const [a, b] = [...pointers.values()]; return Math.hypot(a.x - b.x, a.y - b.y) || 1; };
  /** 按着的手指变了（多按了一指、松了一指）：从现在的样子重新开始算 */
  function begin() {
    if (!st) return;
    gesture = pointers.size >= 2 ? { kind: 'pinch', start: { ...st.crop }, R0: { ...R }, p0: mid(), d0: spread() }
      : { kind: 'pan', start: { ...st.crop }, R0: { ...R }, p0: [...pointers.values()][0] };
  }
  /** @param {PointerEvent} e */
  function down(e) {
    if (!st || busy || blocked || (e.button && e.pointerType === 'mouse')) return;
    e.preventDefault();
    try { stage.setPointerCapture(e.pointerId); } catch (err) { /* 已经松开了 */ }
    if (!pointers.size) { const r = stage.getBoundingClientRect ? stage.getBoundingClientRect() : null; origin = { left: (r && r.left) || 0, top: (r && r.top) || 0 }; }
    stopAnim();
    pointers.set(e.pointerId, at(e));
    const handle = pointers.size === 1 && e.target && /** @type {any} */ (e.target).dataset ? /** @type {any} */ (e.target).dataset.handle : null;
    if (handle) gesture = { kind: 'handle', handle, start: { ...st.crop }, R0: { ...R }, p0: at(e) };
    else begin();
    frame.classList.add('is-dragging');
  }
  /** @param {PointerEvent} e */
  function move(e) {
    if (!st || !gesture || !pointers.has(e.pointerId)) return;
    e.preventDefault();
    pointers.set(e.pointerId, at(e));
    const fr = F(), deg = st.straighten, g = gesture, s0 = g.R0.w / g.start.w;
    if (g.kind === 'handle') {
      // 拉边、拉角：照片不动，框跟着手；屏幕上的框不小于 FRAME_MIN_PX
      const [p] = [...pointers.values()];
      const c = resizeCrop(g.start, g.handle, (p.x - g.p0.x) / s0, (p.y - g.p0.y) / s0, fr, deg, { ratio: ratio(), min: Math.max(minCrop(fr), FRAME_MIN_PX / s0) });
      st.crop = c;
      R = { x: g.R0.x + (c.x - g.start.x) * s0, y: g.R0.y + (c.y - g.start.y) * s0, w: c.w * s0, h: c.h * s0 };
    } else if (g.kind === 'pinch' && pointers.size >= 2) {
      // 两指张开 = 照片放大（框里那一块变小），两指中间那一点一直在两指中间
      const m = mid();
      const z = zoomCrop(g.start, /** @type {number} */ (g.d0) / spread(), fr, deg, { anchor: toFrame(g.p0, g.start, R) });
      const s1 = R.w / z.w;
      st.crop = panCrop(z, -(m.x - g.p0.x) / s1, -(m.y - g.p0.y) / s1, fr, deg);
    } else {
      const [p] = [...pointers.values()];
      st.crop = panCrop(g.start, -(p.x - g.p0.x) / s0, -(p.y - g.p0.y) / s0, fr, deg);
    }
    changed('crop');
  }
  /** @param {PointerEvent} e */
  function up(e) {
    if (!pointers.delete(e.pointerId)) return;
    if (pointers.size && gesture && gesture.kind !== 'handle') { begin(); return; }   // 两指松开一指：剩下那一指接着挪
    if (pointers.size) return;
    gesture = null;
    frame.classList.remove('is-dragging');
    settle();
  }
  /** @type {null | (() => void)} */
  let stopAnimFn = null;
  function stopAnim() { if (stopAnimFn) { stopAnimFn(); stopAnimFn = null; } }
  /** 松手以后框连着照片回到中间、能多大就多大（减少动态效果时直接到）：裁剪框（照片上的那一块）不变，只是屏幕上的框和照片一起挪、缩放 */
  function settle() {
    if (!st) return;
    const to = fitR();
    if (sameRect(R, to)) { R = to; place(); paintSoon(); return; }
    if (reducedMotion()) { R = to; place(); paintSoon(); return; }
    const from = { ...R }, t0 = now();
    let cancel = () => {};
    const step = () => {
      const k = Math.min(1, (now() - t0) / 240), e = 1 - (1 - k) ** 3;
      R = { x: from.x + (to.x - from.x) * e, y: from.y + (to.y - from.y) * e, w: from.w + (to.w - from.w) * e, h: from.h + (to.h - from.h) * e };
      place();
      paint();
      if (k < 1) cancel = nextFrame(step, 20);
      else stopAnimFn = null;
    };
    stopAnimFn = () => cancel();
    cancel = nextFrame(step, 20);
  }
  /** Mac 的触控板捏合（ctrlKey 的 wheel）、鼠标滚轮：往上 / 张开 = 照片放大（框里那一块变小），指针下面那一点不动 @param {WheelEvent} e */
  function wheel(e) {
    if (!st || busy || blocked) return;
    e.preventDefault();
    const r = stage.getBoundingClientRect ? stage.getBoundingClientRect() : null;
    const p = { x: e.clientX - ((r && r.left) || 0), y: e.clientY - ((r && r.top) || 0) };
    const inside = p.x >= R.x && p.x <= R.x + R.w && p.y >= R.y && p.y <= R.y + R.h;
    st.crop = zoomCrop(st.crop, Math.exp(e.deltaY * (e.ctrlKey ? 0.01 : 0.0015)), F(), st.straighten, { anchor: inside ? toFrame(p, st.crop, R) : undefined });
    changed('crop');
  }
  /** @type {Rect | null} */
  let pinchFrom = null;
  /**
   * Mac 上 Safari 的触控板捏合不发 ctrl 的 wheel，发它自己的 gesture 事件（e.scale：张开 > 1 = 放大）。iPhone、iPad 上手指捏合也发，那时已经按两个指针在算了，不再算一遍
   * @param {any} e
   */
  function safariPinch(e) {
    if (!st || busy || blocked || pointers.size) { pinchFrom = null; return; }
    e.preventDefault();
    if (e.type === 'gesturestart') pinchFrom = { ...st.crop };
    else if (e.type === 'gestureend') pinchFrom = null;
    else if (pinchFrom && Number.isFinite(e.scale) && e.scale > 0) { st.crop = zoomCrop(pinchFrom, 1 / e.scale, F(), st.straighten); changed('crop'); }
  }
  stage.addEventListener('pointerdown', down);
  stage.addEventListener('pointermove', move);
  stage.addEventListener('pointerup', up);
  stage.addEventListener('pointercancel', up);
  stage.addEventListener('wheel', wheel, { passive: false });
  for (const ev of ['gesturestart', 'gesturechange', 'gestureend']) stage.addEventListener(ev, safariPinch);
  /** 裁剪框有焦点：方向键挪照片（按着 Shift 挪得多），+ − 放大缩小照片 @param {KeyboardEvent} e */
  function frameKey(e) {
    if (!st || busy || blocked || composing(e)) return;
    const fr = F(), deg = st.straighten, step = (e.shiftKey ? 0.15 : 0.03) * st.crop.w;
    // 照片往左挪 = 框在照片上往右
    const moves = { ArrowLeft: [step, 0], ArrowRight: [-step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] };
    let c = null;
    if (e.key in moves) { const [dx, dy] = moves[/** @type {keyof moves} */ (e.key)]; c = panCrop(st.crop, dx, dy, fr, deg); }
    else if (e.key === '+' || e.key === '=') c = zoomCrop(st.crop, 1 / 1.08, fr, deg);
    else if (e.key === '-' || e.key === '_' || e.key === '−') c = zoomCrop(st.crop, 1.08, fr, deg);
    if (!c) return;
    e.preventDefault();
    st.crop = c;
    changed('crop');
    announce();
  }

  // ---------- 三页 ----------
  function setTab(/** @type {string} */ key) {
    tab = /** @type {any} */ (key);
    for (const b of tabBtns) {
      const on = b.dataset.k === key;
      b.setAttribute('aria-selected', String(on));
      b.tabIndex = on ? 0 : -1;
    }
    for (const kk of TABS) panes[kk].hidden = kk !== key;
    if (key === 'filter') renderTiles();
    showPressed();
  }
  /** 方向键在三页之间换（照 ARIA 的 tablist），换了焦点跟着 @param {KeyboardEvent} e */
  function tabKey(e) {
    const i = TABS.indexOf(/** @type {any} */ (tab));
    const j = e.key === 'ArrowRight' ? (i + 1) % TABS.length : e.key === 'ArrowLeft' ? (i + TABS.length - 1) % TABS.length : e.key === 'Home' ? 0 : e.key === 'End' ? TABS.length - 1 : -1;
    if (j < 0) return;
    e.preventDefault();
    setTab(TABS[j]);
    tabBtns[j].focus();
  }

  // ---------- 完成、还原、关 ----------
  async function finish() {
    if (busy || finished || blocked) return;
    if (!st || !img || !dirty()) { finished = true; s.close(); return; }
    // 原图：编辑过的就是它的原图；没编辑过的图自己就是原图
    const source = plainPhoto(orig || photo);
    // 改回了原样：就是原图本身，不另做一张一样的
    if (isIdentity(st, img.w, img.h)) { deliver(source, 'edit'); return; }
    busy = true;
    setBusy();
    say('pe.saving');
    let next;
    try {
      const edit = finishEdit(st, autoRect, img.w, img.h);
      const out = await kit.bake(img, edit);
      next = editedPhoto(await ctx.photos.put(out.blob), out, source, img, edit);
    } catch (e) {
      busy = false;
      if (closed) return;
      setBusy();
      say('pe.err.save', 'error');
      return;
    }
    busy = false;
    deliver(next, 'edit');
  }
  /** 交回去再关上（编辑页先换好、重画，关上以后 onClose 把焦点放回新画的按钮） @param {Photo} next @param {'edit' | 'restore'} how */
  function deliver(next, how) {
    finished = true;
    try { onDone(next, how); } finally { if (!closed) s.close(); }
  }
  /** 「还原原图」「用原图」：一下就换回原图（编辑页的提示条能撤销）；这里改了没完成的先问（和「取消」一样） */
  async function restore() {
    if (busy || finished || !orig) return;
    if (dirty() && !(await askDiscard())) return;
    if (closed || finished) return;
    deliver(plainPhoto(orig), 'restore');
  }
  const onResize = () => layout();
  /** @type {any} */
  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(onResize) : null;
  if (ro) ro.observe(stage); else if (typeof window !== 'undefined' && window.addEventListener) window.addEventListener('resize', onResize);
  function cleanup() {
    closed = true;
    if (cancelPaint) cancelPaint();
    cancelPaint = null;
    stopAnim();
    clearTimeout(sharpTimer);
    clearTimeout(liveTimer);
    if (ro) ro.disconnect(); else if (typeof window !== 'undefined' && window.removeEventListener) window.removeEventListener('resize', onResize);
    stage.removeEventListener('wheel', wheel);
    try { if (img) img.close(); } catch (e) { /* 已经放掉了 */ }
    img = null;
    kit.release(geo);
    geo = null;
    // iOS 所有 canvas 加起来的内存有上限：关上的这几张马上还回去
    for (const c of [canvas, base, ...tiles.map(x => x.c)]) { /** @type {any} */ (c).width = 0; /** @type {any} */ (c).height = 0; }
  }

  load();
  return { close: () => { if (!closed) { closed = true; s.close(); } } };
}

