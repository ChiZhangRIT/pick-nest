// @ts-check
// 成品图的编辑（第 22 步）里不碰 DOM 的部分：
//   - 编辑参数 edit 的形状和整理（normalizeEdit：store.js 的 normalizePhoto 整理 recipe.photo.edit 时用）；
//   - 裁剪的几何：先按 rotate 转 90° 的整数倍（转好的原图叫「画框」frame，宽高可能对调），再绕画框中心拉直 straighten 度；
//     裁剪框 crop 是画框里的一块（像素），必须整个落在拉直以后的图里——不然角上是空的（clampCrop / fits / maxSize，挪照片 panCrop、放大缩小 zoomCrop、
//     拉边和角 resizeCrop、换比例 aspectCrop、转 90° rotateLeft；编辑器里最小 minCrop）；画到 canvas 上用的变换 editMatrix（预览、做成图同一个，看到的就是做出来的）；
//   - 编辑器的「照片」模式（照 iPhone 的「照片」）：裁剪框一直摆在预览区中间、按比例能多大就多大（fitFrame），照片在框下面挪、放大（stageView / toFrame / baseMatrix）；
//   - 完成时的参数 finishEdit（还是「一键裁成 4:3」那个框、别的没动才记 auto）；
//   - 颜色：滤镜预设是一组参数（FILTER_PRESETS，按强度缩放）加上手动的亮度、对比、饱和度、色温（editParams），逐像素改 adjustPixels；
//   - 「一键裁成 4:3」autoCrop：在缩小的一份上给每个像素打分（和四边的几种背景色差得多，再加颜色鲜艳、亮度的边，靠近中间一点），用积分图找分数最多的 4:3 的框
//     （2026-12-11 起是 4:3，以前是正方形：比例是参数，测试里两种都试）。
// 画、解码、编 JPEG 在 ui/photoEditor.js（要浏览器）。这里的函数都不改传进来的对象。
import { isObj } from './util.js';
import { fitSize, PHOTO_MAX } from './photo.js';

/**
 * @typedef {{ x: number, y: number, w: number, h: number }} Rect     画框里的一块（像素，左上角为原点）
 * @typedef {{ w: number, h: number }} Size
 * @typedef {'square' | 'r4x3' | 'r3x4' | 'r16x9' | 'orig' | 'free'} AspectKey
 * @typedef {'none' | 'vivid' | 'warm' | 'fresh' | 'mono' | 'vintage'} FilterKey
 * @typedef {{ brightness: number, contrast: number, saturation: number, warmth: number }} Adjust
 * @typedef {{ brightness: number, contrast: number, saturation: number, warmth: number, fade: number }} ColorParams
 * @typedef {{ crop: Rect, rotate: 0 | 90 | 180 | 270, straighten: number, aspect: AspectKey, filter: FilterKey, strength: number, adjust: Adjust, auto?: true }} PhotoEdit
 *   作用在原图上的编辑：rotate 顺时针转 90° 的整数倍，straighten 再顺时针拉直几度（±15），crop 是转好、拉直以后画框里的一块；
 *   aspect 只是编辑时选的比例（下次打开还是那个），不另外约束 crop；filter 滤镜、strength 强度 0–100；adjust 四样手动的 −100–100；
 *   auto：是「新加的照片自动裁成 4:3」（2026-12-11 以前是正方形）或「一键裁成 4:3」做出来的、没再动过（编辑页写「已自动裁成 4:3」，aspect 是 square 的是以前裁的，写「已自动裁成正方形」），手动改过就没有
 * @typedef {{ data: Uint8ClampedArray | Uint8Array | number[], w: number, h: number }} Pixels   RGBA，一行一行
 */

export const ROTATIONS = /** @type {const} */ ([0, 90, 180, 270]);
/** 拉直最多几度：再多就是照片本身歪了，转 90° 解决 */
export const STRAIGHTEN_MAX = 15;
/**
 * 编辑器里裁剪框最小多少（画框的像素）：短边的 30%，做出来至少 400 px（图本身的短边比 400 小就是整个短边）。
 * 再小放大成一张图就全是马赛克，卡片、大图上都看不清；整理存着的数据不管它（别的设备、以前的版本可能存得更小）
 * @param {Size} F 画框 @returns {number}
 */
export function minCrop(F) {
  const short = Math.min(F.w, F.h);
  return Math.min(short, Math.max(0.3 * short, 400));
}
/** 比例的几个选项（编辑器里的先后） */
export const ASPECTS = /** @type {const} */ (['square', 'r4x3', 'r3x4', 'r16x9', 'orig', 'free']);
export const FILTERS = /** @type {const} */ (['none', 'vivid', 'warm', 'fresh', 'mono', 'vintage']);
export const ADJUSTMENTS = /** @type {const} */ (['brightness', 'contrast', 'saturation', 'warmth']);
/** 手动调整的范围：−100 到 100，0 是不动 */
export const ADJUST_MAX = 100;
/** 「一键裁成 4:3」在多大的一份上算：够看出盘子在哪，算一遍不到几毫秒（全尺寸的照片逐像素算要几百毫秒） */
export const SALIENCY_SIZE = 112;

/**
 * 滤镜：强度 100 时的参数（和手动的四样同一套，外加 fade 把暗部提亮一点、像褪了色）。按强度线性缩放再加上手动的，
 * 所以「复古」调到 50% 就是一半的效果，手动的亮度照样能再加
 * @type {Record<FilterKey, Partial<ColorParams>>}
 */
export const FILTER_PRESETS = Object.freeze({
  none: {},
  vivid: { brightness: 4, contrast: 18, saturation: 35 },
  warm: { brightness: 4, saturation: 8, warmth: 45 },
  fresh: { brightness: 12, contrast: -12, saturation: -8, warmth: -22, fade: 8 },
  mono: { contrast: 12, saturation: -100 },
  vintage: { contrast: -14, saturation: -35, warmth: 28, fade: 28 },
});

const DANGER = new Set(['__proto__', 'constructor', 'prototype']);
/** 复制自有字段（不认识的字段原样留着），去掉 __proto__ 之类 @param {Record<string, any>} o */
function copySafe(o) {
  /** @type {Record<string, any>} */
  const out = {};
  for (const k of Object.keys(o)) if (!DANGER.has(k)) out[k] = o[k];
  return out;
}
/** @param {number} v @param {number} lo @param {number} hi */
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
/** 数或能读成数的字符串 → 数；别的 → null @param {unknown} v */
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && v.trim() && Number.isFinite(Number(v)) ? Number(v) : null);
/** @param {number} v @param {number} digits */
const round = (v, digits) => { const k = 10 ** digits; return Math.round(v * k) / k + 0; };   // + 0：-0 写成 0
const RAD = Math.PI / 180;

// ---------- 画框和比例 ----------
/** 原图转 rotate 度以后的画框：转 90° / 270° 宽高对调 @param {number} w @param {number} h @param {number} rotate @returns {Size} */
export const frameOf = (w, h, rotate) => (rotate % 180 ? { w: h, h: w } : { w, h });

/**
 * 比例的选项 → 宽 / 高；「原比例」是画框的（转过 90° 的就是竖的），「自由」→ null（不约束）
 * @param {AspectKey | string} key @param {Size} frame @returns {number | null}
 */
export function aspectRatio(key, frame) {
  switch (key) {
    case 'square': return 1;
    case 'r4x3': return 4 / 3;
    case 'r3x4': return 3 / 4;
    case 'r16x9': return 16 / 9;
    case 'orig': return frame.w / frame.h;
    default: return null;
  }
}

/** 角度的 |cos|、|sin|：正好是 0 度时用整数（避免 6e-17 这种零头让「正好放得下」变成放不下） @param {number} deg */
function cs(deg) {
  if (!deg) return { c: 1, s: 0 };
  return { c: Math.abs(Math.cos(deg * RAD)), s: Math.abs(Math.sin(deg * RAD)) };
}
/** w×h 的框转 deg 度以后在图的两个方向上各伸出去多少（一半） @param {number} w @param {number} h @param {number} deg */
function extents(w, h, deg) {
  const { c, s } = cs(deg);
  return { ex: (w * c + h * s) / 2, ey: (w * s + h * c) / 2 };
}
/** 画框里的点 → 图自己的坐标（以中心为原点、跟着图转回去） @param {number} x @param {number} y @param {Size} F @param {number} deg */
function toImage(x, y, F, deg) {
  const a = deg * RAD, dx = x - F.w / 2, dy = y - F.h / 2;
  if (!deg) return { u: dx, v: dy };
  return { u: dx * Math.cos(a) + dy * Math.sin(a), v: -dx * Math.sin(a) + dy * Math.cos(a) };
}
/** 图自己的坐标 → 画框里的点 @param {number} u @param {number} v @param {Size} F @param {number} deg */
function fromImage(u, v, F, deg) {
  const a = deg * RAD;
  if (!deg) return { x: F.w / 2 + u, y: F.h / 2 + v };
  return { x: F.w / 2 + u * Math.cos(a) - v * Math.sin(a), y: F.h / 2 + u * Math.sin(a) + v * Math.cos(a) };
}

/**
 * 裁剪框整个在拉直以后的图里吗（四个角都在）：图绕画框中心转了 deg 度，转回去看，框的四个角都在 [-W/2, W/2]×[-H/2, H/2] 里。
 * 等价于框的中心（转回去以后）离边至少「框转过去以后伸出去的那么多」。eps：差一点点（四舍五入）也算
 * @param {Rect} r @param {Size} F @param {number} deg @param {number} [eps]
 */
export function fits(r, F, deg, eps = 0.01) {
  const { ex, ey } = extents(r.w, r.h, deg);
  const { u, v } = toImage(r.x + r.w / 2, r.y + r.h / 2, F, deg);
  return Math.abs(u) <= F.w / 2 - ex + eps && Math.abs(v) <= F.h / 2 - ey + eps;
}

/**
 * 宽高比是 ratio 的框，在拉直 deg 度的图里最大能多大（放在中间正好放得下）
 * @param {number} ratio @param {Size} F @param {number} deg @returns {Size}
 */
export function maxSize(ratio, F, deg) {
  const { c, s } = cs(deg);
  const h = Math.min(F.w / (ratio * c + s), F.h / (ratio * s + c));
  return { w: ratio * h, h };
}

/** w×h 的框中心尽量放在 (cx, cy)，挪到整个在图里的最近的位置（转回去以后中心能待的地方是一个长方形，夹进去就是最近的） */
function placeAt(/** @type {number} */ cx, /** @type {number} */ cy, /** @type {number} */ w, /** @type {number} */ h, /** @type {Size} */ F, /** @type {number} */ deg) {
  const { ex, ey } = extents(w, h, deg);
  const p = toImage(cx, cy, F, deg);
  const lu = Math.max(0, F.w / 2 - ex), lv = Math.max(0, F.h / 2 - ey);
  const q = fromImage(clamp(p.u, -lu, lu), clamp(p.v, -lv, lv), F, deg);
  return { x: q.x - w / 2, y: q.y - h / 2, w, h };
}

/** 认得的框（四个有限的数、宽高是正的）→ Rect；认不出 → null @param {unknown} r @returns {Rect | null} */
export function readRect(r) {
  if (!isObj(r)) return null;
  const x = num(r.x), y = num(r.y), w = num(r.w), h = num(r.h);
  return x != null && y != null && w != null && h != null && w > 0 && h > 0 ? { x, y, w, h } : null;
}

/** 最大的、和画框一样比例的框，放在中间（拉直了就比画框小一圈，角上不空） @param {Size} F @param {number} deg @returns {Rect} */
export function fullCrop(F, deg) {
  const m = maxSize(F.w / F.h, F, deg);
  return placeAt(F.w / 2, F.h / 2, m.w, m.h, F, deg);
}

/**
 * 夹进图里：太大的照原来的比例缩到放得下（中心不动），太小的放大到 min（不超过放得下的），再挪到整个在图里
 * @param {Rect} r @param {Size} F @param {number} deg @param {number} [min] @returns {Rect}
 */
export function clampCrop(r, F, deg, min = minCrop(F)) {
  let { w, h } = r;
  const m = maxSize(w / h, F, deg);
  if (w > m.w || h > m.h) { w = m.w; h = m.h; }
  const lo = Math.min(min, m.w, m.h);
  if (Math.min(w, h) < lo) { const k = Math.min(lo / Math.min(w, h), m.w / w); w *= k; h *= k; }
  return placeAt(r.x + r.w / 2, r.y + r.h / 2, w, h, F, deg);
}

/** 整个框挪 (dx, dy)（画框的像素），到边就停。编辑器里手指往右拖照片 = 框往左挪：dx 是 −手指挪的 / 放大倍数 @param {Rect} r @param {number} dx @param {number} dy @param {Size} F @param {number} deg */
export const panCrop = (r, dx, dy, F, deg) => placeAt(r.x + r.w / 2 + dx, r.y + r.h / 2 + dy, r.w, r.h, F, deg);

/**
 * 放大缩小：框变成 k 倍（比例不变；照片放大 = 框变小，k < 1），anchor（画框里的点：双指的中点、滚轮的指针）在框里的相对位置不变——
 * 手指下面的那一点一直在手指下面；默认是框的中心。不小于 min、不大于放得下的
 * @param {Rect} r @param {number} k @param {Size} F @param {number} deg @param {{ anchor?: { x: number, y: number }, min?: number }} [o]
 */
export function zoomCrop(r, k, F, deg, { anchor, min = minCrop(F) } = {}) {
  const m = maxSize(r.w / r.h, F, deg);
  const lo = Math.min(min, m.w, m.h) / Math.min(r.w, r.h);
  const kk = clamp(k, lo, m.w / r.w);
  const a = anchor || { x: r.x + r.w / 2, y: r.y + r.h / 2 };
  const cx = a.x + (r.x + r.w / 2 - a.x) * kk, cy = a.y + (r.y + r.h / 2 - a.y) * kk;
  return placeAt(cx, cy, r.w * kk, r.h * kk, F, deg);
}

/** @typedef {'nw' | 'ne' | 'sw' | 'se' | 'n' | 's' | 'e' | 'w'} Handle 四个角、四条边 */
/**
 * 拉边、拉角：对面的边不动，拉的这条（这两条）挪 (dx, dy)；拉一条边时另一个方向不动（锁着比例时跟着变、以中线为准）。
 * ratio 给了就锁着比例（拉角按挪得多的那个方向算）。不小于 min（宽、高都不小于；放不下那么大时以放得下的为准）、不翻过去。
 * 挪出图了：锁着比例的宽高一起往回收（在原来的框和想要的框之间二分，找放得下的最大的：拉直以后能放到哪儿不是一条直线）；
 * 不锁比例的先一起收，再各自往外放到放得下为止（往右拉出了图、往下还有地方的，高照样拉到底）
 * @param {Rect} r @param {Handle} handle @param {number} dx @param {number} dy @param {Size} F @param {number} deg
 * @param {{ ratio?: number | null, min?: number }} [o] @returns {Rect}
 */
export function resizeCrop(r, handle, dx, dy, F, deg, { ratio = null, min = minCrop(F) } = {}) {
  if (!fits(r, F, deg)) return clampCrop(r, F, deg, min);
  const hx = handle.includes('w') ? -1 : handle.includes('e') ? 1 : 0, hy = handle.includes('n') ? -1 : handle.includes('s') ? 1 : 0;
  const big = maxSize(r.w / r.h, F, deg);
  const lo = Math.min(min, ratio ? Math.min(big.w, big.h) : Math.min(F.w, F.h));
  let w = hx ? Math.max(lo, r.w + hx * dx) : r.w, h = hy ? Math.max(lo, r.h + hy * dy) : r.h;
  if (ratio) {
    const k = hx && hy ? Math.max(w / r.w, h / r.h) : hx ? w / r.w : h / r.h;
    w = r.w * k; h = r.h * k;
    if (Math.min(w, h) < lo) { const g = lo / Math.min(w, h); w *= g; h *= g; }
  }
  // 宽高是 ww、hh 时的框：对面的边不动，没拉的方向以中线为准
  const box = (/** @type {number} */ ww, /** @type {number} */ hh) => ({
    x: hx > 0 ? r.x : hx < 0 ? r.x + r.w - ww : r.x + (r.w - ww) / 2,
    y: hy > 0 ? r.y : hy < 0 ? r.y + r.h - hh : r.y + (r.h - hh) / 2, w: ww, h: hh });
  /** 从 (w0, h0) 往 (w1, h1) 走，放得下的最远那一步 */
  const reach = (/** @type {number} */ w0, /** @type {number} */ h0, /** @type {number} */ w1, /** @type {number} */ h1) => {
    const at = (/** @type {number} */ t) => box(w0 + (w1 - w0) * t, h0 + (h1 - h0) * t);
    // 找的时候不留余量（eps 0）：到边就是到边，不多出 0.01 像素
    if (fits(at(1), F, deg, 0)) return at(1);
    let a = 0, b = 1;
    for (let i = 0; i < 26; i++) { const t = (a + b) / 2; if (fits(at(t), F, deg, 0)) a = t; else b = t; }
    return at(a);
  };
  const joint = reach(r.w, r.h, w, h);
  if (ratio) return joint;
  const wide = reach(joint.w, joint.h, w, joint.h);
  return reach(wide.w, wide.h, wide.w, h);
}

/**
 * 换比例：这个比例最大能放多大就多大，中心照原来的框（再挪进图里）；「自由」不改框，只夹进图里
 * @param {Rect} r @param {number | null} ratio @param {Size} F @param {number} deg
 */
export function aspectCrop(r, ratio, F, deg) {
  if (!ratio) return clampCrop(r, F, deg, 1);
  const m = maxSize(ratio, F, deg);
  return placeAt(r.x + r.w / 2, r.y + r.h / 2, m.w, m.h, F, deg);
}

// ---------- 编辑器：框不动、照片在下面挪（照 iPhone 的「照片」） ----------
/**
 * 预览区里摆裁剪框的地方：宽高比是 ratio、四周留 pad、居中、能多大就多大（CSS 像素，以预览区左上角为原点）
 * @param {number} ratio @param {Size} box 预览区 @param {number} pad @returns {Rect}
 */
export function fitFrame(ratio, box, pad) {
  const bw = Math.max(1, box.w - 2 * pad), bh = Math.max(1, box.h - 2 * pad);
  const w = Math.min(bw, bh * ratio), h = w / ratio;
  return { x: (box.w - w) / 2, y: (box.h - h) / 2, w, h };
}
/**
 * 屏幕上的框 R 显示的是裁剪框 crop：预览区（box）里看得到画框的哪一块、每个画框像素是几个 CSS 像素（框外面的照片也画出来，压暗）
 * @param {Rect} crop @param {Rect} R @param {Size} box @returns {{ view: Rect, scale: number }}
 */
export function stageView(crop, R, box) {
  const s = R.w / crop.w;
  return { view: { x: crop.x - R.x / s, y: crop.y - R.y / s, w: box.w / s, h: box.h / s }, scale: s };
}
/** 预览区里的一点（CSS 像素）→ 画框里的点 @param {{ x: number, y: number }} p @param {Rect} crop @param {Rect} R */
export function toFrame(p, crop, R) {
  const s = R.w / crop.w;
  return { x: crop.x + (p.x - R.x) / s, y: crop.y + (p.y - R.y) / s };
}
/**
 * 拖的时候预览直接贴缩小的那一份（转好、拉直、改好颜色的整个画框，长边按 baseScale 缩过）：那一份上的像素 → 预览 canvas 上的像素的变换
 * （c 是预览 canvas 一个 CSS 像素几个像素）。和 editMatrix 是同一个摆法，只是从已经转好的那一份贴
 * @param {Rect} crop @param {Rect} R @param {number} baseScale @param {number} c @returns {[number, number, number, number, number, number]}
 */
export function baseMatrix(crop, R, baseScale, c) {
  const s = R.w / crop.w, k = s / baseScale * c;
  return [k, 0, 0, k, (R.x - crop.x * s) * c, (R.y - crop.y * s) * c];
}

/** 什么也没改的编辑：整张原图（画框就是原图），没有滤镜、调整 @param {number} w @param {number} h @returns {PhotoEdit} */
export function defaultEdit(w, h) {
  return { crop: { x: 0, y: 0, w, h }, rotate: 0, straighten: 0, aspect: 'free', filter: 'none', strength: 100,
    adjust: { brightness: 0, contrast: 0, saturation: 0, warmth: 0 } };
}

/**
 * 向左转 90°（和 iPhone 的「照片」一样逆时针）：画框宽高对调，裁剪框跟着图一起转（转过去以后还是图里同一块）；拉直的角度不变（是相对画框的）。
 * 4:3 和 3:4 互换；16:9 转过去是 9:16，没有这个选项，变成「自由」
 * @param {PhotoEdit} e @param {number} w 原图的宽 @param {number} h 原图的高 @returns {PhotoEdit}
 */
export function rotateLeft(e, w, h) {
  const F = frameOf(w, h, e.rotate);
  const c = e.crop;
  /** @type {Record<string, AspectKey>} */
  const swap = { r4x3: 'r3x4', r3x4: 'r4x3', r16x9: 'free' };
  return { ...e, rotate: /** @type {PhotoEdit['rotate']} */ ((e.rotate + 270) % 360), crop: { x: c.y, y: F.w - c.x - c.w, w: c.h, h: c.w },
    aspect: swap[e.aspect] || e.aspect };
}

// ---------- 整理（存进 recipe.photo.edit 的） ----------
/** @param {unknown} v @returns {PhotoEdit['rotate']} */
function readRotate(v) {
  const n = num(v);
  if (n == null) return 0;
  return /** @type {PhotoEdit['rotate']} */ ((((Math.round(n / 90) * 90) % 360) + 360) % 360);
}
/** @param {Rect} r */
const roundRect = (r) => ({ x: round(r.x, 2), y: round(r.y, 2), w: round(r.w, 2), h: round(r.h, 2) });
/** 往里取整到两位小数：左上角往右下取、右下角往左上取，取完还在原来的框里（原来的框放得下，里面的一块也放得下） @param {Rect} r */
function roundIn(r) {
  const x = Math.ceil(r.x * 100 - 1e-6) / 100 + 0, y = Math.ceil(r.y * 100 - 1e-6) / 100 + 0;
  const w = Math.floor((r.x + r.w - x) * 100 + 1e-6) / 100, h = Math.floor((r.y + r.h - y) * 100 + 1e-6) / 100;
  return { x, y, w: Math.max(0.01, w), h: Math.max(0.01, h) };
}

/**
 * 整理编辑参数（w、h 是原图的像素）：rotate 取最近的 90° 的整数倍；straighten 夹到 ±15、一位小数；crop 认不出的是最大的整张，
 * 跑到图外面的（差得超过 0.75 像素）夹进来，两位小数（再整理一次结果一样：差的那一点在 0.75 以内）；比例、滤镜认不出是「自由」「原图」；
 * 强度 0–100 整数（没写是 100）；四样调整 −100–100 整数（没写是 0）；auto 只有 true 留着；别的字段（新版加的）原样留着
 * @param {unknown} e @param {number} w @param {number} h @returns {PhotoEdit}
 */
export function normalizeEdit(e, w, h) {
  const src = isObj(e) ? e : {};
  const out = copySafe(src);
  const rotate = readRotate(src.rotate);
  const F = frameOf(w, h, rotate);
  const st = num(src.straighten);
  let straighten = st == null ? 0 : round(clamp(st, -STRAIGHTEN_MAX, STRAIGHTEN_MAX), 1);
  const r = readRect(src.crop);
  // 先四舍五入再看放不放得下（看的就是存下的那个数：再整理一次一样）；放不下的、小于 1 像素的夹进图里，再往里取整（框只会变小一点，还在图里）
  const rr = r && roundRect(r);
  // （夹的时候最小 2 像素：往里取整最多少 0.01，还是不小于 1，再整理一次照样收下）
  let crop = rr && rr.w >= 1 && rr.h >= 1 && fits(rr, F, straighten, 0.75) ? rr : roundIn(r ? clampCrop(r, F, straighten, 2) : fullCrop(F, straighten));
  // 细得放不下 1 像素的框（几个像素高的图又拉直了、比例差得离谱的框——坏数据）：不拉直、整张，再整理一次一样
  if (crop.w < 1 || crop.h < 1) { straighten = 0; crop = { x: 0, y: 0, w: F.w, h: F.h }; }
  const adj = isObj(src.adjust) ? src.adjust : {};
  const sn = num(src.strength);
  Object.assign(out, {
    crop, rotate, straighten,
    aspect: ASPECTS.includes(src.aspect) ? src.aspect : 'free',
    filter: FILTERS.includes(src.filter) ? src.filter : 'none',
    strength: sn == null ? 100 : Math.round(clamp(sn, 0, 100)),
    adjust: { ...copySafe(adj), ...Object.fromEntries(ADJUSTMENTS.map(k => { const n = num(adj[k]); return [k, n == null ? 0 : Math.round(clamp(n, -ADJUST_MAX, ADJUST_MAX))]; })) },
  });
  if (src.auto === true) out.auto = true; else delete out.auto;
  return /** @type {PhotoEdit} */ (out);
}

/** 颜色上什么也没动（没有滤镜或强度是 0、四样都是 0） @param {PhotoEdit} e */
export const plainColors = (e) => (e.filter === 'none' || !e.strength) && ADJUSTMENTS.every(k => !e.adjust[k]);

/**
 * 这样编辑等于什么也没做：没转、没拉直、颜色没动、裁剪框是整张（差不到半个像素）。完成时是这样的，就直接用原图（不另做一张一样的）
 * @param {PhotoEdit} e @param {number} w @param {number} h
 */
export function isIdentity(e, w, h) {
  const c = e.crop;
  return !e.rotate && !e.straighten && plainColors(e) && Math.abs(c.x) < 0.5 && Math.abs(c.y) < 0.5 && Math.abs(c.w - w) < 0.5 && Math.abs(c.h - h) < 0.5;
}

/** 两份编辑看起来一样吗（编辑器里有没有改过：裁剪框差不到 0.01 像素的算一样） @param {PhotoEdit} a @param {PhotoEdit} b */
export function sameEdit(a, b) {
  const key = (/** @type {PhotoEdit} */ e) => JSON.stringify([roundRect(e.crop), e.rotate, round(e.straighten, 1), e.aspect, e.filter, e.strength, ADJUSTMENTS.map(k => e.adjust[k])]);
  return key(a) === key(b);
}

/**
 * 「完成」时存的参数：整理好（w、h 是原图的像素）；auto 只在还是 autoRect（「一键裁成 4:3」/ 自动裁的那个框，差不到半个像素）、
 * 没转、没拉直、颜色没动时记——编辑页才写「已自动裁成 4:3」，手动改过的不冒充
 * @param {PhotoEdit} e @param {Rect | null} autoRect @param {number} w @param {number} h @returns {PhotoEdit}
 */
export function finishEdit(e, autoRect, w, h) {
  const out = normalizeEdit(e, w, h), a = autoRect, c = out.crop;
  if (a && !out.rotate && !out.straighten && plainColors(out) && Math.abs(c.x - a.x) < 0.5 && Math.abs(c.y - a.y) < 0.5 && Math.abs(c.w - a.w) < 0.5 && Math.abs(c.h - a.h) < 0.5) out.auto = true;
  else delete out.auto;
  return out;
}

/** 做出来的图多大：就是裁剪框的像素（原图本来长边就不超过 1600，不放大），万一超过照样缩到 1600 @param {Rect} crop @returns {Size} */
export function outputSize(crop) {
  return /** @type {Size} */ (fitSize(Math.max(1, Math.round(crop.w)), Math.max(1, Math.round(crop.h)), PHOTO_MAX));
}

/**
 * 画到 canvas 上的变换：canvas.setTransform(...m) 以后 drawImage(原图, 0, 0, w, h)，画出来就是画框里 view 那一块、放大 scale 倍
 * （预览：view 是整个画框；做成图：view 是裁剪框；滤镜的小图：裁剪框中间的一块）。原图的点 q 落在 scale·(画框中心 + R(转角)·(q − 原图中心) − view 的左上角)
 * @param {PhotoEdit} e @param {number} w 原图的宽 @param {number} h 原图的高 @param {Rect} view @param {number} scale
 * @returns {[number, number, number, number, number, number]} a, b, c, d, e, f（canvas 的顺序）
 */
export function editMatrix(e, w, h, view, scale) {
  const F = frameOf(w, h, e.rotate);
  let c, s;
  if (e.straighten) { const a = (e.rotate + e.straighten) * RAD; c = Math.cos(a); s = Math.sin(a); }
  else [c, s] = /** @type {[number, number]} */ ({ 0: [1, 0], 90: [0, 1], 180: [-1, 0], 270: [0, -1] })[e.rotate];
  const ox = F.w / 2 - view.x - (w / 2 * c - h / 2 * s), oy = F.h / 2 - view.y - (w / 2 * s + h / 2 * c);
  return [scale * c, scale * s, -scale * s, scale * c, scale * ox, scale * oy];
}

// ---------- 颜色 ----------
/**
 * 这次要用的颜色参数：滤镜的按强度缩放，再加上手动的四样（各自夹在 −100–100）；fade 只有滤镜有
 * @param {PhotoEdit} e @param {FilterKey} [filter] 换一个滤镜看看（滤镜的小图）@param {number} [strength] @returns {ColorParams}
 */
export function editParams(e, filter = e.filter, strength = e.strength) {
  const p = FILTER_PRESETS[filter] || {}, k = (filter === 'none' ? 0 : strength) / 100;
  /** @param {keyof ColorParams} key */
  const val = (key) => (p[key] || 0) * k;
  return {
    brightness: clamp(val('brightness') + (e.adjust.brightness || 0), -100, 100),
    contrast: clamp(val('contrast') + (e.adjust.contrast || 0), -100, 100),
    saturation: clamp(val('saturation') + (e.adjust.saturation || 0), -100, 100),
    warmth: clamp(val('warmth') + (e.adjust.warmth || 0), -100, 100),
    fade: clamp(val('fade'), 0, 100),
  };
}
/** @param {ColorParams} p */
export const neutralParams = (p) => !p.brightness && !p.contrast && !p.saturation && !p.warmth && !p.fade;

/**
 * 逐像素改颜色（RGBA，就地改；透明度不动）：亮度按伽马（黑的还是黑、白的还是白，只是中间调亮暗）→ 对比（以 128 为中心拉开 / 收拢，±100 是 2 倍 / 一半）→
 * 色温（红加、蓝减，±100 是 ±30）→ 饱和度（−100 是灰的：R = G = B）→ 褪色（暗部提亮）。前三样每个通道各一张 256 格的表，饱和度、褪色才逐像素算。
 * 参数都是 0 时一个字节也不动
 * @param {Uint8ClampedArray} data @param {ColorParams} p @returns {Uint8ClampedArray}
 */
export function adjustPixels(data, p) {
  if (neutralParams(p)) return data;
  const gamma = Math.pow(2, -p.brightness / 100), k = Math.pow(2, p.contrast / 100), warm = p.warmth * 0.3;
  const lr = new Float32Array(256), lg = new Float32Array(256), lb = new Float32Array(256);
  for (let i = 0; i < 256; i++) {
    const v = (255 * Math.pow(i / 255, gamma) - 128) * k + 128;
    lr[i] = clamp(v + warm, 0, 255); lg[i] = clamp(v, 0, 255); lb[i] = clamp(v - warm, 0, 255);
  }
  const sat = 1 + p.saturation / 100;
  const lift = p.fade / 100 * 40, keep = 1 - lift / 255;
  for (let i = 0; i < data.length; i += 4) {
    let r = lr[data[i]], g = lg[data[i + 1]], b = lb[data[i + 2]];
    if (sat !== 1) {
      const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      r = y + (r - y) * sat; g = y + (g - y) * sat; b = y + (b - y) * sat;
    }
    if (lift) { r = lift + clamp(r, 0, 255) * keep; g = lift + clamp(g, 0, 255) * keep; b = lift + clamp(b, 0, 255) * keep; }
    data[i] = r; data[i + 1] = g; data[i + 2] = b;   // Uint8ClampedArray 自己夹到 0–255、四舍五入
  }
  return data;
}

// ---------- 一键裁成 4:3 ----------
/** 「一键裁成 4:3」和新照片自动裁的比例：横的，4 宽 3 高（2026-12-11 用户定的，卡片、日历上的图都是这个比例；以前是正方形，那时裁好的照旧） */
export const AUTO_RATIO = 4 / 3;
/** 自动裁出来的 edit.aspect：编辑器里选着「4:3」 */
export const AUTO_ASPECT = /** @type {AspectKey} */ ('r4x3');

/**
 * w×h 里宽高比是 ratio 的最大的框（整数像素：贴满的那条边是整条，另一条照比例四舍五入）
 * @param {number} w @param {number} h @param {number} ratio @returns {Size}
 */
export function biggestBox(w, h, ratio) {
  return w / h >= ratio ? { w: Math.min(w, Math.round(h * ratio)), h } : { w, h: Math.min(h, Math.round(w / ratio)) };
}
/**
 * 本来就差不多是这个比例（最大的框两条边都占到 99%）：不用裁。差一两个像素（1600×1201）也算，不然为了一个像素多做一张图、多存一张原图
 * @param {number} w @param {number} h @param {number} [ratio]
 */
export function nearAspect(w, h, ratio = AUTO_RATIO) {
  const m = biggestBox(w, h, ratio);
  return m.w >= w * 0.99 && m.h >= h * 0.99;
}

/**
 * 缩小（每个格子取平均）：长边到 max；本来就不大的原样返回
 * @param {Pixels} px @param {number} max @returns {Pixels}
 */
export function downsample(px, max) {
  const { w, h } = px;
  if (Math.max(w, h) <= max) return px;
  const s = max / Math.max(w, h), tw = Math.max(1, Math.round(w * s)), th = Math.max(1, Math.round(h * s));
  const out = new Uint8ClampedArray(tw * th * 4);
  for (let y = 0; y < th; y++) {
    const y0 = Math.floor(y * h / th), y1 = Math.max(y0 + 1, Math.floor((y + 1) * h / th));
    for (let x = 0; x < tw; x++) {
      const x0 = Math.floor(x * w / tw), x1 = Math.max(x0 + 1, Math.floor((x + 1) * w / tw));
      let r = 0, g = 0, b = 0, a = 0, n = 0;
      for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) {
        const i = (yy * w + xx) * 4;
        r += px.data[i]; g += px.data[i + 1]; b += px.data[i + 2]; a += px.data[i + 3]; n++;
      }
      const o = (y * tw + x) * 4;
      out[o] = r / n; out[o + 1] = g / n; out[o + 2] = b / n; out[o + 3] = a / n;
    }
  }
  return { data: out, w: tw, h: th };
}

/** 一串数的中位数（会排序传进来的数组） @param {number[]} a */
const median = (a) => { a.sort((x, y) => x - y); const m = a.length >> 1; return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2; };
/** 四边一圈多宽：短边的 4%，至少 1 像素 @param {number} w @param {number} h */
const ringOf = (w, h) => Math.max(1, Math.round(Math.min(w, h) * 0.04));
/** 颜色分格：每个通道 32 一格 @param {number} r @param {number} g @param {number} b */
const binKey = (r, g, b) => ((r >> 5) << 6) | ((g >> 5) << 3) | (b >> 5);
/** 和一种颜色差不到这么多（RGB 的距离）就算「是这种颜色」：一格宽 32，同一块桌布、同一盘菜深一点浅一点的、被分到隔壁格子的都算进来 */
const NEAR = 40;
/** 两种颜色差这么多以上才算两样东西：差得少的是同一张桌子亮一点、暗一点的地方 */
const APART = 80;
/** @param {ArrayLike<number>} a @param {ArrayLike<number>} b */
const colorDist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/**
 * 背景有哪几种颜色（borderPalette），还有被认成「菜」扔掉的那几格（saliencyMap 退回中位数时也不算它们）。
 * 四边一圈像素按颜色分格（binKey），每格取平均色；从多到少取到占了（除了扔掉的以外的）九成为止（最多 8 种、每种至少 3%）。
 * 桌布格子、木纹、一半深一半浅的台面都是几种颜色，只取一种（中位数）的话另一种全被当成「菜」。
 * 只算在至少三条边上都有（每条边上占 5% 以上）的颜色：贴着一条边、两条边伸出画面的那盘菜不能被当成背景。贴着三条边的菜也会在三条边上，所以再看两样：
 *   - 只在三条边上的，还得占着一个角（那个角上一半以上的像素是这种颜色，深一点浅一点的也算）：圆的盘子贴着三条边也到不了角上（四个角都是桌子）；
 *     一半深一半浅的台面，两种颜色各占着两个角，照旧都是背景；
 *   - 占了中间那一块（宽、高各中间一半）的六成以上，又不占角、或者在四边一圈只占一半以下，和别的背景色还差得远：是一大盘菜（四条边都碰着了、只有角上是桌子，
 *     或者大到碰着了角），不是背景。两种颜色一边一半的台面怎么也不会这样（两种颜色各占着两个角；分界线在哪儿，中间多的那种在四边上也多），
 *     和别的背景色差不多的是同一张桌子亮一点的地方（四个角暗一点的照片），照旧算背景
 * @param {Pixels} px @returns {{ colors: number[][], dropped: Set<number>, ringPx: number[] }}
 */
function paletteOf(px) {
  const { w, h, data } = px;
  const ring = ringOf(w, h);
  /** @type {Map<number, { n: number, r: number, g: number, b: number, sides: number[] }>} */
  const bins = new Map();
  const sideN = [0, 0, 0, 0];         // 上、下、左、右各有几个像素（角上的两条边都算）
  /** @type {number[]} 四边一圈的像素（在 data 里的下标） */
  const ringPx = [];
  /** @type {number[][]} 四个角（两条边的一圈交在一起的那一小块）：左上、右上、左下、右下 */
  const corners = [[], [], [], []];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const on = [y < ring, y >= h - ring, x < ring, x >= w - ring];
    if (!on.some(Boolean)) continue;
    const i = (y * w + x) * 4, r = data[i], g = data[i + 1], b = data[i + 2];
    const key = binKey(r, g, b);
    const bin = bins.get(key) || { n: 0, r: 0, g: 0, b: 0, sides: [0, 0, 0, 0] };
    bin.n++; bin.r += r; bin.g += g; bin.b += b;
    for (let k = 0; k < 4; k++) if (on[k]) { bin.sides[k]++; sideN[k]++; }
    bins.set(key, bin);
    ringPx.push(i);
    if ((on[0] || on[1]) && (on[2] || on[3])) corners[(on[1] ? 2 : 0) + (on[3] ? 1 : 0)].push(i);
  }
  /** @type {number[]} 中间那一块 */
  const mid = [];
  for (let y = Math.floor(h / 4); y < Math.ceil(h * 3 / 4); y++) for (let x = Math.floor(w / 4); x < Math.ceil(w * 3 / 4); x++) mid.push((y * w + x) * 4);
  /** 一串像素里离颜色 c 不到 NEAR 的占几成 @param {number[]} c @param {number[]} list */
  const share = (c, list) => {
    let n = 0;
    for (const i of list) { const dr = data[i] - c[0], dg = data[i + 1] - c[1], db = data[i + 2] - c[2]; if (dr * dr + dg * dg + db * db <= NEAR * NEAR) n++; }
    return list.length ? n / list.length : 0;
  };
  const total = ringPx.length;
  /** @type {Set<number>} */
  const dropped = new Set();
  /** @type {{ key: number, n: number, c: number[], corner: boolean }[]} */
  const cand = [];
  for (const [key, bin] of [...bins].sort((a, b) => b[1].n - a[1].n)) {
    if (bin.n < total * 0.03) break;
    const sides = bin.sides.filter((n, k) => n >= sideN[k] * 0.05).length;
    if (sides < 3) continue;
    const c = [bin.r / bin.n, bin.g / bin.n, bin.b / bin.n];
    const corner = corners.some(list => share(c, list) >= 0.5);
    if (sides === 3 && !corner) { dropped.add(key); continue; }
    cand.push({ key, n: bin.n, c, corner });
  }
  const mids = cand.filter(x => share(x.c, mid) >= 0.6 && (!x.corner || share(x.c, ringPx) <= 0.5));
  for (const x of mids) {
    if (!cand.some(y => !mids.includes(y) && colorDist(x.c, y.c) < APART)) dropped.add(x.key);
  }
  let rest = total;
  for (const key of dropped) rest -= /** @type {{ n: number }} */ (bins.get(key)).n;
  /** @type {number[][]} */
  const colors = [];
  let acc = 0;
  for (const x of cand) {
    if (dropped.has(x.key)) continue;
    if (colors.length >= 8 || acc >= rest * 0.9) break;
    colors.push(x.c);
    acc += x.n;
  }
  return { colors, dropped, ringPx };
}

/**
 * 背景有哪几种颜色：[r, g, b] 的列表（怎么挑的见上面 paletteOf）
 * @param {Pixels} px @returns {number[][]}
 */
export const borderPalette = (px) => paletteOf(px).colors;

/**
 * 每个像素有多「像是菜」：先看和背景差得多不多（离背景的几种颜色里最近的那种多远，borderPalette）——桌布、台面、木纹的颜色怎么花都不算；
 * 差得多的地方，颜色鲜艳（最大减最小的通道）、亮度的边（盘子的边、食物的纹理）再加一点。平方一下让突出的更突出，再乘一点点「靠近中间」
 * （拍菜一般放在中间，一样多时取中间的），加一个很小的数（整张一个颜色时分数一样，也是取中间）
 * @param {Pixels} px @returns {Float64Array}
 */
export function saliencyMap(px) {
  const { w, h, data } = px, n = w * h;
  const lum = new Float32Array(n);
  for (let i = 0; i < n; i++) lum[i] = 0.2126 * data[i * 4] + 0.7152 * data[i * 4 + 1] + 0.0722 * data[i * 4 + 2];
  const { colors: pal, dropped, ringPx } = paletteOf(px);
  // 四边没有一种颜色在三条边上都有（满满一盘菜、四边各是各的）：退回四边像素的中位数（认成菜扔掉的那几格不算，除非四边全是它们）
  if (!pal.length) {
    const keep = ringPx.filter(i => !dropped.has(binKey(data[i], data[i + 1], data[i + 2])));
    const list = keep.length ? keep : ringPx;
    pal.push([0, 1, 2].map(k => median(list.map(i => data[i + k]))));
  }
  const out = new Float64Array(n);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = y * w + x, i = p * 4, r = data[i], g = data[i + 1], b = data[i + 2];
      let d = Infinity;
      for (const c of pal) d = Math.min(d, Math.hypot(r - c[0], g - c[1], b - c[2]));
      const far = Math.min(1, d / 110);
      const chroma = (Math.max(r, g, b) - Math.min(r, g, b)) / 255;
      const gx = lum[y * w + Math.min(w - 1, x + 1)] - lum[y * w + Math.max(0, x - 1)];
      const gy = lum[Math.min(h - 1, y + 1) * w + x] - lum[Math.max(0, y - 1) * w + x];
      const edge = Math.min(1, Math.hypot(gx, gy) / 160);
      const base = far * (0.6 + 0.2 * chroma + 0.2 * edge);
      const dx = (x + 0.5) / w - 0.5, dy = (y + 0.5) / h - 0.5;
      const center = 1 - 0.35 * 2 * (dx * dx + dy * dy);       // 正中间 1，四个角 0.65
      out[p] = (base * base + 1e-4) * center;
    }
  }
  return out;
}

/**
 * 一行分数去掉两头各 cut（占总数的比例）以后剩下的范围 [lo, hi]（格子的下标）：零星的边、噪点不算进来
 * @param {Float64Array} a @param {number} cut @returns {[number, number]}
 */
function trimmed(a, cut) {
  let total = 0;
  for (const v of a) total += v;
  const c = total * cut;
  let lo = 0, acc = 0;
  while (lo < a.length - 1 && acc + a[lo] < c) acc += a[lo++];
  let hi = a.length - 1; acc = 0;
  while (hi > lo && acc + a[hi] < c) acc += a[hi--];
  return [lo, hi];
}

/**
 * 「一键裁成 4:3」/ 新照片自动裁：在缩小的一份上（SALIENCY_SIZE）算，返回原图（full 那么大）上宽高比是 ratio 的框（整数像素）。
 * 先试这个比例最大的框（比这个比例宽的照片：高是整条、左右滑；窄的——竖的照片、正方形——宽是整条、上下滑），取分数最多的位置；
 * 分数很集中（去掉两头各 5% 以后的范围放大 1.5 倍——一个圆盘去掉两头 5% 只剩直径的八成，1.5 倍才连盘子边都留着——还比最大的框的八成小）时收紧一些，
 * 以那一块为中心，但至少是最大的框的 60%、短边不小于编辑器里的最小 minCrop（一盘菜占满更好看，太紧就裁掉了盘子边）。本来就差不多是这个比例的（nearAspect）就是整张
 * @param {Pixels} px RGBA（多大都行，先缩小） @param {Size} [full] 原图多大（px 是它缩小的一份）@param {number} [ratio] 宽 / 高 @returns {Rect}
 */
export function autoCrop(px, full = { w: px.w, h: px.h }, ratio = AUTO_RATIO) {
  if (nearAspect(full.w, full.h, ratio)) return { x: 0, y: 0, w: full.w, h: full.h };
  const M = biggestBox(full.w, full.h, ratio), wide = full.w / full.h > ratio;
  const p = downsample(px, SALIENCY_SIZE), { w, h } = p;
  const sal = saliencyMap(p);
  // 积分图：任意一块的分数加起来一次查出来
  const W1 = w + 1;
  const I = new Float64Array(W1 * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) { row += sal[y * w + x]; I[(y + 1) * W1 + x + 1] = I[y * W1 + x + 1] + row; }
  }
  const sum = (/** @type {number} */ x, /** @type {number} */ y, /** @type {number} */ bw, /** @type {number} */ bh) => I[(y + bh) * W1 + x + bw] - I[y * W1 + x + bw] - I[(y + bh) * W1 + x] + I[y * W1 + x];
  // 缩小的那份上最大的框（Lw × Lh）沿着空出来的那个方向滑
  const Lw = wide ? Math.min(w, Math.round(h * ratio)) : w, Lh = wide ? h : Math.min(h, Math.round(w / ratio));
  const span = wide ? w - Lw : h - Lh;
  const mass = (/** @type {number} */ o) => (wide ? sum(o, 0, Lw, Lh) : sum(0, o, Lw, Lh));
  // 从中间往两边试：一样多（整张一个颜色）时留在中间
  const order = Array.from({ length: span + 1 }, (_, i) => i).sort((a, b) => Math.abs(a - span / 2) - Math.abs(b - span / 2));
  let best = order[0], bestMass = -1;
  for (const o of order) {
    const m = mass(o);
    if (m > bestMass * (1 + 1e-9)) { bestMass = m; best = o; }
  }
  const colSum = new Float64Array(w), rowSum = new Float64Array(h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const v = sal[y * w + x]; colSum[x] += v; rowSum[y] += v; }
  // 框比菜大、往两边挪都整个包得住时，把菜摆到框的中间（不然一样多时留在照片中间，盘子贴着框的一边——4:3 的框宽，常常这样）。
  // 「菜」是分数高的那些格子：比前 5% 那么高的三成还低的不算（桌面的纹理、渐变一点一点的分数会把重心拉偏）；它们（去掉两头各 1%）放得进框里时，
  // 在整个包着它们的位置里挑框的中心离它们的重心最近的。放不进（两样菜隔得远）、到处一样高（整张一个颜色）的照旧取分数最多的
  const L = wide ? Lw : Lh, strong = new Float64Array(wide ? w : h);
  const tau = Float64Array.from(sal).sort()[Math.floor(sal.length * 0.95)] * 0.3;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const v = sal[y * w + x]; if (v > tau) strong[wide ? x : y] += v; }
  const [s0, s1] = trimmed(strong, 0.01);
  /** @type {number | null} 摆在中间的位置（缩小的那份上，可以是小数）；null 是照分数最多的 */
  let middle = null;
  if (s1 - s0 + 1 <= L && s1 - s0 + 1 < strong.length) {
    let m0 = 0, m1 = 0;
    for (let i = 0; i < strong.length; i++) { m0 += strong[i]; m1 += strong[i] * (i + 0.5); }
    const lo = Math.max(0, s1 + 1 - L), hi = Math.min(span, s0);
    if (m0 > 0 && lo <= hi) middle = clamp(m1 / m0 - L / 2, lo, hi);
  }
  // 小图上一格是原图的十几个像素：用左右两格的分数抛物线插一下，落到格子中间（整张一个颜色时正好在中间，不偏半格）
  let frac = 0;
  if (best > 0 && best < span) {
    const a = mass(best - 1), c = mass(best + 1), den = a - 2 * bestMass + c;
    if (den < 0) frac = clamp((a - c) / (2 * den), -0.5, 0.5);
  }
  const at = middle == null ? best + frac : middle;

  // 分数集中在一块：收紧
  const [x0, x1] = trimmed(colSum, 0.05), [y0, y1] = trimmed(rowSum, 0.05);
  // 那一块（放大 1.5 倍）要最大的框的几成才放得下
  const need = Math.max((x1 - x0 + 1) * 1.5 / Lw, (y1 - y0 + 1) * 1.5 / Lh);
  const short = Math.min(M.w, M.h);
  const k = Math.max(need, 0.6, Math.min(minCrop(full), short) / short);
  if (need < 0.8 && k < 1) {
    // 收紧的：短边先定（往上取整：不小于 minCrop），长的照比例；中心按比例换算到原图上，再挪进图里
    const s = Math.min(short, Math.ceil(short * k));
    const bw = M.w >= M.h ? Math.min(M.w, Math.round(s * ratio)) : s, bh = M.w >= M.h ? s : Math.min(M.h, Math.round(s / ratio));
    const cx = (x0 + x1 + 1) / 2 / w * full.w, cy = (y0 + y1 + 1) / 2 / h * full.h;
    return { x: Math.round(clamp(cx - bw / 2, 0, full.w - bw)), y: Math.round(clamp(cy - bh / 2, 0, full.h - bh)), w: bw, h: bh };
  }
  // 最大的框：滑到的位置按比例换算（两头正好对上原图的两头）；缩小的那份上滑不动（差得太少）就放在中间
  const room = wide ? full.w - M.w : full.h - M.h;
  const off = Math.round(span ? at / span * room : room / 2);
  return wide ? { x: off, y: 0, w: M.w, h: M.h } : { x: 0, y: off, w: M.w, h: M.h };
}
