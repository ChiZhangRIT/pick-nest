// 成品图的编辑里不碰浏览器的部分（第 22 步，src/core/photoEdit.js）：裁剪的几何（转 90°、拉直以后裁剪框不出图、比例、最小、拖动 / 缩放 / 拉角到边就停、
// 预览和做成图同一个变换）、做出来多大（不放大）、编辑参数的整理、颜色（全是 0 一个字节不动、黑白是真的灰、色温改红蓝、滤镜按强度缩放）、
// 「一键裁成 4:3」（编出来的图：纯色底上一块鲜艳的颜色在左 / 右 / 上 / 下 / 中间都要在框里，4:3 和以前的正方形都试；整张一个颜色 → 在中间；
// 贴着三条边的一盘菜不被当成背景；格子桌布、一半深一半浅的台面、木纹照样认得出背景）。全是编的数据
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  frameOf, aspectRatio, fits, maxSize, fullCrop, clampCrop, panCrop, zoomCrop, resizeCrop, aspectCrop, rotateLeft, defaultEdit, normalizeEdit,
  isIdentity, sameEdit, plainColors, outputSize, editMatrix, editParams, neutralParams, adjustPixels, downsample, autoCrop, saliencyMap,
  FILTER_PRESETS, FILTERS, ASPECTS, ADJUSTMENTS, STRAIGHTEN_MAX, SALIENCY_SIZE, minCrop, fitFrame, stageView, toFrame, baseMatrix, finishEdit, borderPalette,
  AUTO_RATIO, AUTO_ASPECT, biggestBox, nearAspect,
} from '../src/core/photoEdit.js';

const near = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;
/** 原图的点 → 画布上的点（canvas 的 setTransform 就是这么算的） */
const apply = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
/** 画布上的点 → 原图的点（反过来：检查裁剪框的四个角都在原图里） */
function inverse(m, X, Y) {
  const [a, b, c, d, e, f] = m, det = a * d - b * c;
  const x = X - e, y = Y - f;
  return [(d * x - c * y) / det, (-b * x + a * y) / det];
}
/** 简单的伪随机（固定种子，测试每次一样） */
function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32); }

/** 编一张图：底色 bg，上面几块圆的颜色；noise 给了就在底上加一点噪点（台面的纹理） */
function picture(w, h, bg, spots = [], noise = 0, seed = 7) {
  const data = new Uint8ClampedArray(w * h * 4), r = rng(seed);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4;
    let c = bg;
    for (const s of spots) if ((x - s.cx) ** 2 + (y - s.cy) ** 2 <= s.r ** 2) c = s.color;
    const n = noise && c === bg ? (r() - 0.5) * 2 * noise : 0;
    data[i] = c[0] + n; data[i + 1] = c[1] + n; data[i + 2] = c[2] + n; data[i + 3] = 255;
  }
  return { data, w, h };
}
const inside = (sq, s) => s.cx - s.r >= sq.x - 0.5 && s.cx + s.r <= sq.x + sq.w + 0.5 && s.cy - s.r >= sq.y - 0.5 && s.cy + s.r <= sq.y + sq.h + 0.5;

test('画框和比例：转 90° / 270° 宽高对调；正方形、4:3、3:4、16:9、原比例（画框的）、自由（不约束）', () => {
  assert.deepEqual(frameOf(1600, 1200, 0), { w: 1600, h: 1200 });
  assert.deepEqual(frameOf(1600, 1200, 90), { w: 1200, h: 1600 });
  assert.deepEqual(frameOf(1600, 1200, 180), { w: 1600, h: 1200 });
  assert.deepEqual(frameOf(1600, 1200, 270), { w: 1200, h: 1600 });
  const F = { w: 1200, h: 1600 };
  assert.deepEqual(ASPECTS.map(k => aspectRatio(k, F)), [1, 4 / 3, 3 / 4, 16 / 9, 0.75, null]);
});

test('没拉直：裁剪框就是画框里的一块，最大的正方形是短边；放不下的按原来的比例缩、挪进来；太小的放大到最小', () => {
  const F = { w: 1600, h: 1200 };
  assert.deepEqual(maxSize(1, F, 0), { w: 1200, h: 1200 });
  assert.deepEqual(maxSize(16 / 9, F, 0), { w: 1600, h: 900 });
  assert.deepEqual(fullCrop(F, 0), { x: 0, y: 0, w: 1600, h: 1200 });
  assert.equal(fits({ x: 0, y: 0, w: 1600, h: 1200 }, F, 0), true);
  assert.equal(fits({ x: 1, y: 0, w: 1600, h: 1200 }, F, 0), false);
  assert.deepEqual(clampCrop({ x: 1500, y: -50, w: 400, h: 400 }, F, 0), { x: 1200, y: 0, w: 400, h: 400 }, '挪进来，大小不变');
  const big = clampCrop({ x: -100, y: -100, w: 2000, h: 2000 }, F, 0);
  assert.deepEqual(big, { x: 300, y: 0, w: 1200, h: 1200 }, '太大的照原来的比例缩到放得下（中心尽量不动：还是 x = 900）');
  const tiny = clampCrop({ x: 10, y: 10, w: 10, h: 20 }, F, 0);
  assert.ok(near(Math.min(tiny.w, tiny.h), 400) && near(tiny.h / tiny.w, 2), '太小的放大到最小（比例不变）');
});

test('拉直：图转了几度，裁剪框夹进去以后四个角都在图里（角上不空）；最大的框比画框小一圈', () => {
  const W = 1600, H = 1200;
  for (const deg of [3, -7.5, 15, -15]) {
    for (const rot of [0, 90, 180, 270]) {
      const F = frameOf(W, H, rot);
      const full = fullCrop(F, deg);
      assert.ok(full.w < F.w && full.h < F.h, `${rot}° + ${deg}°：比画框小`);
      assert.ok(near(full.w / full.h, F.w / F.h, 1e-9), '和画框一样的比例');
      for (const want of [full, { x: -300, y: 800, w: 900, h: 500 }, { x: 0, y: 0, w: 4000, h: 300 }, { x: 700, y: 400, w: 30, h: 30 }]) {
        const c = clampCrop(want, F, deg);
        assert.ok(fits(c, F, deg), `${rot}° + ${deg}°：夹进去以后放得下`);
        // 用画到 canvas 上的那个变换反过来验算：裁剪框的四个角落在原图里
        const e = { ...defaultEdit(W, H), rotate: rot, straighten: deg, crop: c };
        const m = editMatrix(e, W, H, c, 1);
        for (const [X, Y] of [[0, 0], [c.w, 0], [0, c.h], [c.w, c.h]]) {
          const [x, y] = inverse(m, X, Y);
          assert.ok(x >= -0.05 && y >= -0.05 && x <= W + 0.05 && y <= H + 0.05, `${rot}° + ${deg}°：角 (${X}, ${Y}) → 原图 (${x.toFixed(2)}, ${y.toFixed(2)})`);
        }
      }
    }
  }
});

test('编辑器里最小的裁剪框：短边的 30%，做出来至少 400 px；图本身比 400 小就是整个短边', () => {
  assert.equal(minCrop({ w: 1600, h: 1200 }), 400, '30% 是 360，不到 400');
  assert.equal(minCrop({ w: 1600, h: 1600 }), 480, '30% 比 400 大');
  assert.equal(minCrop({ w: 1200, h: 1600 }), 400);
  assert.equal(minCrop({ w: 900, h: 300 }), 300, '短边不到 400：整个短边');
});

test('挪、放大缩小、拉边和角：到边就停；放大有最小（短边 30% / 400 px）、缩小有最大，以双指的中点为中心；拉角保持比例时对角不动', () => {
  const F = { w: 1600, h: 1200 };
  const c = { x: 400, y: 300, w: 400, h: 400 };
  assert.deepEqual(panCrop(c, 100, 50, F, 0), { x: 500, y: 350, w: 400, h: 400 });
  assert.deepEqual(panCrop(c, 5000, -5000, F, 0), { x: 1200, y: 0, w: 400, h: 400 }, '到边就停');
  const big = { x: 200, y: 100, w: 800, h: 800 };
  const zin = zoomCrop(big, 0.01, F, 0);
  assert.ok(near(zin.w, 400) && near(zin.h, 400), '不小于最小');
  const zout = zoomCrop(c, 100, F, 0);
  assert.deepEqual([zout.w, zout.h], [1200, 1200], '不大于放得下的');
  assert.ok(fits(zout, F, 0));
  assert.deepEqual(zoomCrop(big, 0.5, F, 0, { anchor: { x: 200, y: 100 } }), { x: 200, y: 100, w: 400, h: 400 }, '以左上角为中心缩：左上角不动');
  assert.deepEqual(zoomCrop(big, 0.5, F, 0, { anchor: { x: 1000, y: 900 } }), { x: 600, y: 500, w: 400, h: 400 }, '以右下角为中心：右下角不动（手指下面那一点不动）');
  for (const deg of [0, 10]) {
    const r = resizeCrop(c, 'se', 300, 100, F, deg);
    assert.ok(fits(r, F, deg), '拉角以后放得下');
    if (!deg) assert.deepEqual(r, { x: 400, y: 300, w: 700, h: 500 }, '自由比例：右下角跟着挪，左上角不动');
    const sq = resizeCrop(c, 'se', 300, 100, F, deg, { ratio: 1 });
    assert.ok(near(sq.w, sq.h, 1e-6), '保持比例');
    assert.ok(near(sq.x, 400) && near(sq.y, 300), '对角不动');
    const far = resizeCrop(c, 'nw', -5000, -5000, F, deg, { ratio: 1 });
    assert.ok(fits(far, F, deg) && near(far.x + far.w, 800) && near(far.y + far.h, 700), '拉出图了：停在放得下的最大的，对角还在原处');
    const flip = resizeCrop(c, 'nw', 2000, 2000, F, deg);
    assert.ok(flip.w >= 400 - 1e-9 && flip.h >= 400 - 1e-9, '不翻过去、不小于最小');
  }
});

test('拉边、拉角（自由比例）：宽、高各自夹——往右拉出了图、往下还有地方的，高照样拉到底；锁着比例的宽高一起收', () => {
  const F = { w: 1600, h: 1200 };
  const r = { x: 400, y: 300, w: 800, h: 600 };
  const a = resizeCrop(r, 'se', 2000, 200, F, 0);
  assert.ok(near(a.w, 1200, 0.02) && near(a.h, 800, 1e-6) && a.x === 400 && a.y === 300, `宽到边、高照样多 200：${JSON.stringify(a)}`);
  const b = resizeCrop(r, 'se', 2000, 200, F, 0, { ratio: 4 / 3 });
  assert.ok(near(b.w / b.h, 4 / 3, 1e-6) && b.w <= 1200 + 0.02 && fits(b, F, 0), '锁着比例：一起收');
  const e = resizeCrop(r, 'e', 300, 999, F, 0);
  assert.deepEqual(e, { x: 400, y: 300, w: 1100, h: 600 }, '拉右边：只有宽变，竖着挪的不算');
  const n = resizeCrop(r, 'n', 999, -100, F, 0);
  assert.deepEqual(n, { x: 400, y: 200, w: 800, h: 700 }, '拉上边：下边不动');
  const lockedEdge = resizeCrop(r, 'e', 200, 0, F, 0, { ratio: 4 / 3 });
  assert.ok(near(lockedEdge.w, 1000) && near(lockedEdge.h, 750) && near(lockedEdge.y + lockedEdge.h / 2, 600), '锁着比例拉一条边：高跟着变，以中线为准');
  const small = resizeCrop(r, 'w', 700, 0, F, 0);
  assert.ok(near(small.w, 400) && near(small.x + small.w, 1200), '不小于最小，右边不动');
  const tilted = resizeCrop(r, 'se', 2000, 300, F, 8);
  assert.ok(fits(tilted, F, 8) && tilted.h > r.h, '拉直以后照样夹得住、高照样往下拉');
});

test('框不动、照片在下面挪：框摆在预览区中间、按比例能多大就多大；预览区的点 ↔ 画框的点；拖的时候贴缩小的那一份，变换和 editMatrix 摆得一样', () => {
  assert.deepEqual(fitFrame(1, { w: 400, h: 500 }, 20), { x: 20, y: 70, w: 360, h: 360 });
  assert.deepEqual(fitFrame(2, { w: 400, h: 500 }, 20), { x: 20, y: 160, w: 360, h: 180 });
  assert.deepEqual(fitFrame(0.5, { w: 400, h: 300 }, 10), { x: 130, y: 10, w: 140, h: 280 });
  const crop = { x: 400, y: 0, w: 1200, h: 1200 }, R = fitFrame(1, { w: 400, h: 500 }, 20), box = { w: 400, h: 500 };
  const { view, scale } = stageView(crop, R, box);
  assert.ok(near(scale, 0.3));
  assert.ok(near(view.x, 400 - 20 / 0.3) && near(view.y, -70 / 0.3) && near(view.w, 400 / 0.3) && near(view.h, 500 / 0.3), '框外面的照片也看得到');
  assert.deepEqual(toFrame({ x: R.x, y: R.y }, crop, R), { x: 400, y: 0 }, '框的左上角是裁剪框的左上角');
  const mid = toFrame({ x: R.x + R.w / 2, y: R.y + R.h / 2 }, crop, R);
  assert.ok(near(mid.x, 1000) && near(mid.y, 600));
  // 预览：editMatrix 画 view 那一块放大 scale 倍；拖的时候贴缩小的那一份（转好的整个画框，baseScale）。同一点落在同一处
  const W = 1600, H = 1200, e = { ...defaultEdit(W, H), crop, rotate: 90, straighten: 6 };
  const c = 2, bs = 0.5;
  const m = editMatrix(e, W, H, view, scale * c);
  const bm = baseMatrix(crop, R, bs, c);
  // 原图的一点 → 画框里的点（editMatrix 的 view 从 (0,0) 开始、放大 1）→ 缩小的那一份上的点 → 预览上
  const frameM = editMatrix(e, W, H, { x: 0, y: 0, w: 1200, h: 1600 }, 1);
  for (const q of [[0, 0], [800, 600], [1600, 1200], [300, 900]]) {
    const [fx, fy] = apply(frameM, ...q);
    const [ax, ay] = apply(m, ...q), [bx, by] = apply(bm, fx * bs, fy * bs);
    assert.ok(near(ax, bx, 1e-6) && near(ay, by, 1e-6), `原图 (${q}) 两种画法落在同一处`);
  }
});

test('换比例：这个比例最大的、中心照原来的框；自由不改框', () => {
  const F = { w: 1600, h: 1200 };
  const c = { x: 1000, y: 100, w: 300, h: 300 };
  assert.deepEqual(aspectCrop(c, 1, F, 0), { x: 400, y: 0, w: 1200, h: 1200 }, '正方形：最大的 1200，挪进图里');
  const wide = aspectCrop(c, 16 / 9, F, 0);
  assert.deepEqual([wide.w, wide.h, wide.x], [1600, 900, 0]);
  assert.deepEqual(aspectCrop(c, null, F, 0), c, '自由：不动');
  const tilted = aspectCrop(c, 3 / 4, F, 12);
  assert.ok(fits(tilted, F, 12) && near(tilted.w / tilted.h, 0.75));
});

test('向左转 90°：画框对调、裁剪框跟着图转（还是图里同一块），4:3 ↔ 3:4，16:9 变成自由；转四次回到原样', () => {
  const W = 1600, H = 1200;
  let e = { ...defaultEdit(W, H), crop: { x: 100, y: 200, w: 800, h: 600 }, aspect: 'r4x3', straighten: 5 };
  e.crop = clampCrop(e.crop, frameOf(W, H, 0), 5);
  const before = e.crop;
  const r1 = rotateLeft(e, W, H);
  assert.equal(r1.rotate, 270);
  assert.equal(r1.aspect, 'r3x4');
  assert.deepEqual(r1.crop, { x: before.y, y: 1600 - before.x - before.w, w: before.h, h: before.w });
  assert.ok(fits(r1.crop, frameOf(W, H, 270), 5), '转过去照样在图里');
  // 同一个原图的点，转之前、转之后都在裁剪框里同一个相对位置
  const p = [700, 500];
  const [ax, ay] = apply(editMatrix(e, W, H, e.crop, 1), ...p), [bx, by] = apply(editMatrix(r1, W, H, r1.crop, 1), ...p);
  assert.ok(near(bx, ay, 1e-6) && near(by, e.crop.w - ax, 1e-6), '图里的东西跟着逆时针转了 90°');
  assert.equal(rotateLeft({ ...e, aspect: 'r16x9' }, W, H).aspect, 'free');
  assert.equal(rotateLeft({ ...e, aspect: 'square' }, W, H).aspect, 'square');
  let back = e;
  for (let i = 0; i < 4; i++) back = rotateLeft(back, W, H);
  assert.ok(sameEdit(back, e), '转一圈回来');
});

test('预览和做成图用同一个变换：原图中心落在画框中心；转 90° 时原图右上角到了右下角；放大倍数照给的', () => {
  const W = 400, H = 300;
  const e0 = defaultEdit(W, H);
  const F0 = frameOf(W, H, 0);
  assert.deepEqual(apply(editMatrix(e0, W, H, { x: 0, y: 0, ...F0 }, 1), 200, 150), [200, 150]);
  const e90 = { ...e0, rotate: 90 };
  const F = frameOf(W, H, 90);
  const m = editMatrix(e90, W, H, { x: 0, y: 0, ...F }, 0.5);
  assert.deepEqual(apply(m, 200, 150), [75, 100], '中心 → 画框中心（缩一半）');
  assert.deepEqual(apply(m, 400, 0), [150, 200], '右上角 → 右下角（顺时针转了 90°）');
  const crop = { x: 50, y: 60, w: 100, h: 80 };
  const mc = editMatrix({ ...e0, crop }, W, H, crop, 2);
  assert.deepEqual(apply(mc, 50, 60), [0, 0], '裁剪框的左上角是画布的原点');
  assert.deepEqual(apply(mc, 150, 140), [200, 160]);
});

test('做出来多大：就是裁剪框（四舍五入），原图本来就不超过 1600、不放大；超过的缩到 1600', () => {
  assert.deepEqual(outputSize({ x: 0, y: 0, w: 1199.6, h: 1199.6 }), { w: 1200, h: 1200 });
  assert.deepEqual(outputSize({ x: 0, y: 0, w: 300.2, h: 100 }), { w: 300, h: 100 }, '小的不放大');
  assert.deepEqual(outputSize({ x: 0, y: 0, w: 3200, h: 1600 }), { w: 1600, h: 800 });
  assert.deepEqual(outputSize({ x: 0, y: 0, w: 0.2, h: 0.2 }), { w: 1, h: 1 });
});

test('编辑参数的整理：认不出的用默认；转角取 90° 的整数倍；拉直夹到 ±15；裁剪框跑出图的夹进来；整理两次一样；新版的字段留着', () => {
  const W = 1600, H = 1200;
  assert.deepEqual(normalizeEdit(null, W, H), defaultEdit(W, H));
  assert.deepEqual(normalizeEdit('x', W, H), defaultEdit(W, H));
  const e = normalizeEdit({ rotate: '-90', straighten: 40, crop: { x: -50, y: 'x' }, aspect: 'r5x4', filter: 'sepia', strength: 250, adjust: { brightness: 300, contrast: '-12.4', future: 1 }, auto: 'yes', extra: { a: 1 }, __proto__x: 1 }, W, H);
  assert.equal(e.rotate, 270);
  assert.equal(e.straighten, STRAIGHTEN_MAX);
  assert.ok(fits(e.crop, frameOf(W, H, 270), 15, 0.75), '认不出的裁剪框：拉直以后最大的整张');
  assert.equal(e.aspect, 'free');
  assert.equal(e.filter, 'none');
  assert.equal(e.strength, 100);
  assert.deepEqual(e.adjust, { brightness: 100, contrast: -12, saturation: 0, warmth: 0, future: 1 });
  assert.equal('auto' in e, false, 'auto 只有 true 留着');
  assert.deepEqual(e.extra, { a: 1 });
  assert.equal(e.__proto__x, 1);
  assert.equal(normalizeEdit({ auto: true }, W, H).auto, true);
  assert.equal(normalizeEdit({ rotate: 450 }, W, H).rotate, 90);
  assert.equal(normalizeEdit({ rotate: 44 }, W, H).rotate, 0);
  assert.equal(normalizeEdit({ straighten: -3.14159 }, W, H).straighten, -3.1);
  const out = normalizeEdit({ crop: { x: 1500, y: 1100, w: 400, h: 400 } }, W, H);
  assert.deepEqual(out.crop, { x: 1200, y: 800, w: 400, h: 400 }, '跑出图的挪进来');
  const tilted = normalizeEdit({ straighten: 9.37, crop: { x: 3, y: 1, w: 1597, h: 1199 } }, W, H);
  assert.ok(fits(tilted.crop, frameOf(W, H, 0), 9.4, 0.75));
  for (const x of [e, out, tilted, normalizeEdit({ rotate: 90, straighten: -12, crop: { x: 10, y: 10, w: 300, h: 900 } }, W, H)]) {
    assert.deepEqual(normalizeEdit(JSON.parse(JSON.stringify(x)), W, H), x, '整理两次一样（存起来再读进来不变）');
  }
  const small = normalizeEdit({ crop: { x: 0.004, y: 0, w: 1600.3, h: 1200 } }, W, H);
  assert.deepEqual(small.crop, { x: 0, y: 0, w: 1600.3, h: 1200 }, '差一点点（四舍五入）不动');
});

test('什么也没做的编辑：整张、没转、没拉直、颜色没动；滤镜强度是 0 也算没动', () => {
  const W = 1600, H = 1200;
  const e = defaultEdit(W, H);
  assert.equal(isIdentity(e, W, H), true);
  assert.equal(isIdentity({ ...e, crop: { x: 0.2, y: 0, w: 1599.9, h: 1200 } }, W, H), true);
  assert.equal(isIdentity({ ...e, crop: { x: 200, y: 0, w: 1200, h: 1200 } }, W, H), false);
  assert.equal(isIdentity({ ...e, rotate: 180 }, W, H), false);
  assert.equal(isIdentity({ ...e, filter: 'mono' }, W, H), false);
  assert.equal(isIdentity({ ...e, filter: 'mono', strength: 0 }, W, H), true);
  assert.equal(plainColors({ ...e, adjust: { ...e.adjust, warmth: 3 } }), false);
  assert.equal(sameEdit(e, { ...e, crop: { ...e.crop, w: 1600.001 } }), true);
  assert.equal(sameEdit(e, { ...e, aspect: 'square' }), false);
});

test('颜色：全是 0 一个字节不动；黑白（强度 100）是真的灰；色温往暖红加蓝减、往冷反过来；亮度、对比方向对；结果夹在 0–255', () => {
  const src = new Uint8ClampedArray([200, 40, 30, 255, 10, 120, 240, 128, 0, 0, 0, 0, 255, 255, 255, 255, 90, 160, 70, 255]);
  const e = defaultEdit(10, 10);
  assert.ok(neutralParams(editParams(e)));
  const same = adjustPixels(src.slice(), editParams(e));
  assert.deepEqual([...same], [...src], '全是 0：原样');
  assert.deepEqual([...adjustPixels(src.slice(), editParams({ ...e, filter: 'vivid', strength: 0 }))], [...src], '强度 0：原样');
  const mono = adjustPixels(src.slice(), editParams({ ...e, filter: 'mono', strength: 100 }));
  for (let i = 0; i < mono.length; i += 4) assert.ok(mono[i] === mono[i + 1] && mono[i + 1] === mono[i + 2], `第 ${i / 4} 个像素是灰的：${mono.slice(i, i + 3)}`);
  assert.deepEqual([mono[3], mono[7], mono[11]], [255, 128, 0], '透明度不动');
  const warm = adjustPixels(src.slice(), editParams({ ...e, adjust: { ...e.adjust, warmth: 60 } }));
  const cool = adjustPixels(src.slice(), editParams({ ...e, adjust: { ...e.adjust, warmth: -60 } }));
  assert.ok(warm[4] > src[4] && warm[6] < src[6], '暖：红多、蓝少');
  assert.ok(cool[4] < src[4] && cool[6] > src[6], '冷：红少、蓝多');
  assert.equal(warm[5], src[5], '绿不动');
  const bright = adjustPixels(src.slice(), editParams({ ...e, adjust: { ...e.adjust, brightness: 50 } }));
  assert.ok(bright[16] > src[16] && bright[17] > src[17], '亮');
  assert.deepEqual([bright[8], bright[12]], [0, 255], '黑的还是黑、白的还是白');
  const flat = adjustPixels(src.slice(), editParams({ ...e, adjust: { ...e.adjust, contrast: -100 } }));
  const punchy = adjustPixels(src.slice(), editParams({ ...e, adjust: { ...e.adjust, contrast: 100 } }));
  assert.ok(Math.abs(flat[0] - flat[1]) < Math.abs(src[0] - src[1]) && Math.abs(punchy[0] - punchy[1]) > Math.abs(src[0] - src[1]), '对比：收拢 / 拉开');
  const all = adjustPixels(src.slice(), { brightness: 100, contrast: 100, saturation: 100, warmth: 100, fade: 100 });
  assert.ok([...all].every(v => v >= 0 && v <= 255 && Number.isInteger(v)), '夹在 0–255');
  const desat = adjustPixels(src.slice(), editParams({ ...e, adjust: { ...e.adjust, saturation: -100 } }));
  assert.ok(desat[0] === desat[1] && desat[1] === desat[2], '饱和度 −100 也是灰的');
});

test('滤镜：参数按强度缩放，再加上手动的；每个预设都有字；夹在 −100–100', () => {
  const e = defaultEdit(10, 10);
  assert.deepEqual(Object.keys(FILTER_PRESETS), [...FILTERS]);
  const full = editParams({ ...e, filter: 'vintage', strength: 100 });
  const half = editParams({ ...e, filter: 'vintage', strength: 50 });
  for (const k of ['contrast', 'saturation', 'warmth', 'fade']) assert.ok(near(half[k], full[k] / 2), k);
  const plus = editParams({ ...e, filter: 'warm', strength: 100, adjust: { ...e.adjust, warmth: 80 } });
  assert.equal(plus.warmth, 100, '加起来超过 100 的夹到 100');
  assert.equal(editParams({ ...e, filter: 'mono', strength: 100 }).saturation, -100);
  assert.equal(editParams(e, 'vivid', 100).saturation, 35, '换一个滤镜看看（小图）');
  assert.ok(neutralParams(editParams({ ...e, filter: 'none', strength: 70 })));
  assert.deepEqual(ADJUSTMENTS, ['brightness', 'contrast', 'saturation', 'warmth']);
});

test('缩小：每格取平均，长边到给的大小；本来就小的原样', () => {
  const px = picture(8, 4, [100, 100, 100], [{ cx: 1.5, cy: 1.5, r: 2.2, color: [200, 0, 0] }]);
  const d = downsample(px, 4);
  assert.deepEqual([d.w, d.h], [4, 2]);
  assert.ok(d.data[0] > 100 && d.data[1] < 100, '左上那格偏红');
  assert.equal(downsample(px, 8), px);
  const big = downsample(picture(1600, 1200, [10, 20, 30]), SALIENCY_SIZE);
  assert.deepEqual([big.w, big.h], [112, 84]);
  assert.deepEqual([...big.data.slice(0, 4)], [10, 20, 30, 255]);
});

test('整理裁剪框的边界：差 0.745–0.75 像素、取整以后才跑出去的，夹进来再往里取整；宽高不到 1 像素的夹大；细得放不下的不拉直、整张；随机的数整理两次一样', () => {
  const W = 1600, H = 1200;
  for (const over of [0.745, 0.749, 0.7499, 0.75, 0.751]) {
    for (const cw of [417.3188, 523.004, 999.995]) {
      const e = normalizeEdit({ crop: { x: W - cw + over, y: 10.9851, w: cw, h: 124.9374 } }, W, H);
      assert.ok(fits(e.crop, frameOf(W, H, 0), 0, 0.75), `差 ${over}：放得下`);
      assert.deepEqual(normalizeEdit(JSON.parse(JSON.stringify(e)), W, H).crop, e.crop, `差 ${over}、宽 ${cw}：再整理一次一样`);
    }
  }
  const tiny = normalizeEdit({ crop: { x: 5, y: 5, w: 0.001, h: 0.001 } }, W, H);
  assert.ok(tiny.crop.w >= 1 && tiny.crop.h >= 1, `宽高 0.001：夹大 ${JSON.stringify(tiny.crop)}`);
  assert.deepEqual(normalizeEdit(tiny, W, H).crop, tiny.crop);
  const thin = normalizeEdit({ straighten: 10, crop: { x: 0, y: 0, w: 1200, h: 3 } }, 1200, 3);
  assert.deepEqual([thin.straighten, thin.crop], [0, { x: 0, y: 0, w: 1200, h: 3 }], '3 像素高的图又拉直了：不拉直、整张');
  let seed = 4242;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  for (let i = 0; i < 4000; i++) {
    const w = [1600, 1200, 1067, 900, 5, 64][i % 6], h = [1200, 1600, 900, 3, 64][i % 5];
    const e = normalizeEdit({ crop: { x: (rnd() - 0.3) * w, y: (rnd() - 0.3) * h, w: rnd() * w * 1.2 + 0.0001, h: rnd() * h * 1.2 + 0.0001 }, rotate: [0, 90, 180, 270][i % 4], straighten: (rnd() - 0.5) * 32 }, w, h);
    assert.deepEqual(normalizeEdit(JSON.parse(JSON.stringify(e)), w, h), e, `第 ${i} 个：整理两次一样`);
  }
});

test('完成时的参数（finishEdit）：还是自动裁的那个框、没转没拉直、颜色没动才记 auto；整理好', () => {
  const W = 1600, H = 1200, auto = { x: 400, y: 0, w: 1200, h: 1200 };
  const e = { ...defaultEdit(W, H), crop: { ...auto }, aspect: 'square' };
  assert.equal(finishEdit(e, auto, W, H).auto, true);
  assert.equal(finishEdit({ ...e, crop: { ...auto, x: 400.3 } }, auto, W, H).auto, true, '差不到半个像素算同一个');
  for (const [name, x] of [['挪了', { crop: { ...auto, x: 300 } }], ['转了', { rotate: 90 }], ['拉直了', { straighten: 2 }], ['加了滤镜', { filter: 'warm' }], ['调了亮度', { adjust: { ...e.adjust, brightness: 5 } }]]) {
    assert.equal('auto' in finishEdit({ ...e, ...x }, auto, W, H), false, name);
  }
  assert.equal('auto' in finishEdit({ ...e, auto: true }, null, W, H), false, '没有自动裁的框：不记（工作副本上的 auto 也不算）');
  assert.deepEqual(finishEdit({ ...e, strength: 300 }, null, W, H).strength, 100, '整理好');
});

// ---------- 一键裁成 4:3（2026-12-11 起；以前是正方形：比例是参数，以前那些编出来的图 4:3 和正方形都要照样对） ----------
const RATIOS = [AUTO_RATIO, 1];
/** 编一张图：w×h 的每个像素 fn(x, y) → [r, g, b] */
const img = (w, h, fn) => { const d = new Uint8ClampedArray(w * h * 4); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const [r, g, b] = fn(x, y); const i = (y * w + x) * 4; d[i] = r; d[i + 1] = g; d[i + 2] = b; d[i + 3] = 255; } return { data: d, w, h }; };
/** 照真的流程：原图 W×H 的坐标里编，直接画成缩小到 SALIENCY_SIZE 的那一份（在全尺寸上编图太慢） */
const scene = (W, H, fn) => { const k = SALIENCY_SIZE / Math.max(W, H); return img(Math.round(W * k), Math.round(H * k), (x, y) => fn((x + 0.5) / k, (y + 0.5) / k)); };
/** 圆的一块：在里面是 color，不在照 rest */
const disc = (cx, cy, r, color, rest) => (x, y) => ((x - cx) ** 2 + (y - cy) ** 2 < r * r ? color : rest(x, y));
/** 框是这个比例（整数像素：差不到半个像素）、在图里、不比这个比例最大的框的 60% 小 */
function shapeOk(r, W, H, ratio, name) {
  const M = biggestBox(W, H, ratio);
  assert.ok(Math.abs(r.w - r.h * ratio) <= 0.5 || Math.abs(r.h - r.w / ratio) <= 0.5, `${name}：比例 ${ratio.toFixed(3)} ${JSON.stringify(r)}`);
  assert.ok(r.x >= 0 && r.y >= 0 && r.x + r.w <= W && r.y + r.h <= H, `${name}：在图里 ${JSON.stringify(r)}`);
  assert.ok(r.h >= M.h * 0.6 - 1, `${name}：不比最大的框的 60% 小`);
  assert.ok([r.x, r.y, r.w, r.h].every(Number.isInteger), `${name}：整数像素`);
}
/** 这种颜色（差不到 40 的也算）在不在背景色里 */
const inPalette = (pal, c) => pal.some(p => Math.hypot(p[0] - c[0], p[1] - c[1], p[2] - c[2]) < 40);

test('一键裁成 4:3 的比例：横的 4 宽 3 高，编辑器里是「4:3」；最大的框是整数像素；本来就差不多是这个比例的（差不到 1%）不用裁', () => {
  assert.equal(AUTO_RATIO, 4 / 3);
  assert.equal(AUTO_ASPECT, 'r4x3');
  assert.equal(aspectRatio(AUTO_ASPECT, { w: 900, h: 1600 }), AUTO_RATIO, '竖的画框里也是横的 4:3');
  assert.deepEqual(biggestBox(1600, 900, AUTO_RATIO), { w: 1200, h: 900 }, '比 4:3 宽：高是整条，左右滑');
  assert.deepEqual(biggestBox(1200, 1600, AUTO_RATIO), { w: 1200, h: 900 }, '竖的：宽是整条，上下滑');
  assert.deepEqual(biggestBox(1200, 1200, AUTO_RATIO), { w: 1200, h: 900 }, '正方形的也裁成 4:3');
  assert.deepEqual(biggestBox(1001, 1600, AUTO_RATIO), { w: 1001, h: 751 }, '另一条边四舍五入');
  assert.deepEqual(biggestBox(1600, 1000, 1), { w: 1000, h: 1000 });
  assert.equal(nearAspect(1600, 1200), true, '手机横着拍的就是 4:3');
  assert.equal(nearAspect(1600, 1201), true, '差一个像素也算');
  assert.equal(nearAspect(1600, 1190), true);
  assert.equal(nearAspect(1600, 1180), false, '差 1% 以上要裁');
  assert.equal(nearAspect(1200, 1600), false);
  assert.equal(nearAspect(1600, 900), false);
  assert.equal(nearAspect(1200, 1200), false);
  assert.equal(nearAspect(1200, 1200, 1), true);
});

test('一键裁成 4:3（还有以前的正方形）：纯色底上一块鲜艳的（一盘菜）在左、右、上、下、中间，都在框里；底上有纹理也一样', () => {
  const bg = [214, 208, 196], red = [196, 52, 36], green = [70, 150, 60];
  const cases = [
    ['横的、在左边', 1600, 1000, [{ cx: 260, cy: 520, r: 200, color: red }]],
    ['横的、在右边', 1600, 1000, [{ cx: 1380, cy: 420, r: 180, color: green }]],
    ['横的、在中间', 1600, 900, [{ cx: 800, cy: 450, r: 300, color: red }]],
    ['竖的、在上面', 1000, 1600, [{ cx: 480, cy: 260, r: 220, color: red }]],
    ['竖的、在下面', 1000, 1600, [{ cx: 520, cy: 1360, r: 200, color: green }]],
    ['竖的、在中间', 900, 1600, [{ cx: 450, cy: 800, r: 260, color: red }]],
    ['很宽的、靠右', 1600, 600, [{ cx: 1300, cy: 300, r: 150, color: red }]],
    ['两样菜一起在左边', 1600, 1000, [{ cx: 250, cy: 300, r: 140, color: red }, { cx: 420, cy: 700, r: 160, color: green }]],
  ];
  for (const ratio of RATIOS) {
    for (const noise of [0, 14]) {
      for (const [name, W, H, spots] of cases) {
        // 照真的流程：先缩小到 SALIENCY_SIZE 那么大再算（在全尺寸上编图太慢，编一张小的、按比例放大位置）
        const k = SALIENCY_SIZE / Math.max(W, H);
        const small = picture(Math.round(W * k), Math.round(H * k), bg, spots.map(s => ({ cx: s.cx * k, cy: s.cy * k, r: s.r * k, color: s.color })), noise);
        const r = autoCrop(small, { w: W, h: H }, ratio);
        const label = `${name}（比例 ${ratio.toFixed(2)}、噪点 ${noise}）`;
        shapeOk(r, W, H, ratio, label);
        for (const s of spots) assert.ok(inside(r, s), `${label}：那一块在框里 ${JSON.stringify(r)}`);
      }
    }
  }
});

test('一键裁成 4:3：整张一个颜色 → 正中间、最大的；本来就是这个比例 → 整张；不给原图大小就按传进来的那份算', () => {
  for (const ratio of RATIOS) {
    for (const [W, H] of [[1600, 1200], [1200, 1600], [1600, 900], [1001, 1600], [1200, 1200], [1600, 1000]]) {
      const k = SALIENCY_SIZE / Math.max(W, H);
      const r = autoCrop(picture(Math.round(W * k), Math.round(H * k), [128, 128, 128]), { w: W, h: H }, ratio);
      const M = nearAspect(W, H, ratio) ? { w: W, h: H } : biggestBox(W, H, ratio);
      assert.deepEqual([r.w, r.h], [M.w, M.h], `${W}×${H}（${ratio.toFixed(2)}）：最大的`);
      assert.ok(Math.abs(r.x - (W - M.w) / 2) <= 1 && Math.abs(r.y - (H - M.h) / 2) <= 1, `${W}×${H}（${ratio.toFixed(2)}）：在中间 ${JSON.stringify(r)}`);
      assert.ok(Number.isInteger(r.x) && Number.isInteger(r.y));
    }
  }
  assert.deepEqual(autoCrop(picture(112, 84, [1, 2, 3], [{ cx: 10, cy: 10, r: 8, color: [200, 0, 0] }]), { w: 1600, h: 1200 }), { x: 0, y: 0, w: 1600, h: 1200 }, '4:3 的照片：整张');
  assert.deepEqual(autoCrop(picture(112, 84, [1, 2, 3]), { w: 1600, h: 1201 }), { x: 0, y: 0, w: 1600, h: 1201 }, '差一个像素：整张，不为一个像素裁');
  assert.deepEqual(autoCrop(picture(50, 50, [1, 2, 3]), { w: 1200, h: 1200 }, 1), { x: 0, y: 0, w: 1200, h: 1200 }, '正方形的正方形：整张');
  const r = autoCrop(picture(100, 60, [200, 200, 200], [{ cx: 15, cy: 30, r: 10, color: [220, 30, 30] }]));
  assert.ok(inside(r, { cx: 15, cy: 30, r: 10 }) && Math.abs(r.w - r.h * 4 / 3) <= 0.5 && r.x + r.w <= 100);
});

test('一键裁成 4:3：框比菜大、往两边挪都包得住时，菜摆在框的中间（不贴着框的一边）；挪到头了就停在头上', () => {
  const bg = [214, 208, 196], red = [196, 52, 36], B = () => bg;
  for (const [cx, r, want] of [[900, 340, 300], [1056, 342, 400], [620, 300, 20], [400, 300, 0]]) {
    const px = scene(1600, 900, disc(cx, 450, r, red, B));
    const box = autoCrop(px, { w: 1600, h: 900 });
    assert.deepEqual([box.y, box.w, box.h], [0, 1200, 900]);
    assert.ok(Math.abs(box.x - want) <= 15, `菜在 ${cx}：框在 ${box.x}（要 ${want} 左右）`);
    assert.ok(inside(box, { cx, cy: 450, r }), '整个在里面');
  }
  // 竖的照片上下挑一块：盘子在上面一点，框的中心对着盘子
  const box = autoCrop(scene(1200, 1600, disc(600, 640, 300, red, B)), { w: 1200, h: 1600 });
  assert.ok(Math.abs(box.y + 450 - 640) <= 15, `竖的：${JSON.stringify(box)}`);
});

test('一键裁成 4:3：一小块很集中时收紧一些（那一块占满框），但不小于最大的框的 60%、短边不小于编辑器里的最小（minCrop）、留着边', () => {
  for (const ratio of RATIOS) {
    const W = 1600, H = 1000, k = SALIENCY_SIZE / W, M = biggestBox(W, H, ratio);
    const spot = { cx: 1000, cy: 500, r: 110 };
    const r = autoCrop(picture(Math.round(W * k), Math.round(H * k), [220, 220, 215], [{ cx: spot.cx * k, cy: spot.cy * k, r: spot.r * k, color: [190, 40, 30] }]), { w: W, h: H }, ratio);
    assert.ok(r.h < M.h, `收紧了：${JSON.stringify(r)}`);
    shapeOk(r, W, H, ratio, '收紧的');
    assert.ok(inside(r, spot), '那一块在里面');
    assert.ok(Math.abs(r.x + r.w / 2 - spot.cx) < 60 && Math.abs(r.y + r.h / 2 - spot.cy) < 60, '以它为中心');
  }
  // 小照片：60% 比编辑器里最小的框（短边 400 px）还小，就是 400
  const full = { w: 900, h: 500 };
  const r = autoCrop(scene(900, 500, disc(450, 250, 40, [200, 40, 30], () => [220, 220, 215])), full);
  assert.equal(Math.min(r.w, r.h), minCrop(full), `不小于 minCrop：${JSON.stringify(r)}`);
  assert.ok(r.w < 667, '照样收紧了');
  const sal = saliencyMap(picture(20, 10, [0, 0, 0]));
  assert.equal(sal.length, 200);
  assert.ok(sal[5 * 20 + 10] > sal[0], '一样的颜色：中间的分数比角上的高一点（一样多时取中间）');
});

test('一键裁成 4:3：一盘菜贴着三条边（横的照片贴着上下和左 / 右，竖的贴着左右和上 / 下）不被当成背景——它在三条边上，可是四个角都是桌子；另一边的小东西拉不走', () => {
  const bg = [214, 208, 196], red = [196, 52, 36], green = [70, 150, 60], B = () => bg;
  // 每一样：名字、原图大小、图、框在哪（横的：框要整个包着菜露出来的那一段；竖的：盘子比框高，框要整个在盘子上）
  const cases = [
    ['横的，贴着上、下、左', 1600, 900, disc(360, 450, 500, red, disc(1450, 200, 60, green, B)), (r) => r.x === 0],
    ['横的，贴着上、下、右', 1600, 900, disc(1240, 450, 500, red, disc(150, 700, 60, green, B)), (r) => r.x === 400],
    ['竖的，贴着左、右、上', 1200, 1600, disc(600, 500, 650, red, disc(200, 1450, 70, green, B)), (r) => r.y + r.h <= 1150],
    ['竖的，贴着左、右、下', 1200, 1600, disc(600, 1100, 650, red, disc(1000, 150, 70, green, B)), (r) => r.y >= 450],
  ];
  for (const [name, W, H, fn, ok] of cases) {
    const px = scene(W, H, fn);
    const pal = borderPalette(px);
    assert.ok(inPalette(pal, bg) && !inPalette(pal, red), `${name}：背景只是桌子 ${JSON.stringify(pal)}`);
    const r = autoCrop(px, { w: W, h: H });
    shapeOk(r, W, H, AUTO_RATIO, name);
    assert.ok(ok(r), `${name}：框在菜上 ${JSON.stringify(r)}`);
  }
  // 格子桌布上、贴着三条边的深色盘子（在原图大小上画格子，再缩小）
  const checks = (x, y) => (((x >> 4) + (y >> 4)) % 2 ? [200, 30, 30] : [250, 250, 250]);
  const onCloth = img(1600, 900, disc(1240, 450, 500, [40, 40, 40], checks));
  assert.ok(!inPalette(borderPalette(downsample(onCloth, SALIENCY_SIZE)), [40, 40, 40]), '格子桌布上的盘子不是背景');
  assert.deepEqual(autoCrop(onCloth, { w: 1600, h: 900 }), { x: 400, y: 0, w: 1200, h: 900 }, '格子桌布上贴着上、下、右的盘子');
  // 台面有很多噪点、盘子里的菜也是花的
  let s = 11; const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
  const noisy = scene(1600, 900, (x, y) => (Math.hypot(x - 360, y - 450) < 500 ? [190 + 30 * rnd(), 70 + 40 * rnd(), 40] : [200 + 30 * rnd(), 195 + 30 * rnd(), 185 + 30 * rnd()]));
  assert.equal(autoCrop(noisy, { w: 1600, h: 900 }).x, 0, '花的菜、有噪点的台面');
});

test('一键裁成 4:3：大盘子四条边都碰着了、只有四个角是桌子——占着中间、不占角，是菜不是背景；角上的小东西拉不走', () => {
  const bg = [214, 208, 196], red = [196, 52, 36];
  const px = scene(1200, 1600, disc(600, 800, 810, red, disc(90, 90, 60, [70, 150, 60], () => bg)));
  const pal = borderPalette(px);
  assert.ok(inPalette(pal, bg) && !inPalette(pal, red), JSON.stringify(pal));
  const r = autoCrop(px, { w: 1200, h: 1600 });
  assert.deepEqual([r.w, r.h], [1200, 900], '最大的框');
  assert.ok(Math.abs(r.y - 350) <= 40, `以盘子为中心 ${JSON.stringify(r)}`);
});

test('背景是几种颜色的（红白格子桌布上的深色盘子、一半深一半浅的台面（菜在浅的、深的那边都行）、四个角暗一点、木纹桌面上的白盘子）也找得到菜，不被花背景拉走；4:3 和正方形都是', () => {
  const holds = (r, x0, x1) => r.x <= x0 && r.x + r.w >= x1;
  const checks = img(400, 200, (x, y) => (Math.hypot(x - 120, y - 100) < 70 ? [40, 40, 40] : ((x >> 3) + (y >> 3)) % 2 ? [200, 30, 30] : [250, 250, 250]));
  assert.equal(borderPalette(checks).length, 2, '桌布是两种颜色');
  const twoTone = img(800, 500, (x, y) => (Math.hypot(x - 575, y - 250) < 150 ? [230, 120, 40] : x < 300 ? [50, 50, 50] : [225, 220, 210]));
  assert.equal(borderPalette(twoTone).length, 2, '台面是两种颜色');
  // 菜在深的那一半上（浅的占了中间一大半，照样是背景：它占着两个角、在四边上也多）
  const onDark = img(800, 450, (x, y) => (Math.hypot(x - 180, y - 225) < 130 ? [230, 120, 40] : x < 360 ? [50, 50, 50] : [225, 220, 210]));
  assert.equal(borderPalette(onDark).length, 2);
  const slate = scene(1600, 900, (x, y) => (Math.hypot(x - 210, y - 450) < 180 ? [200, 120, 40] : x < 420 ? [45, 48, 52] : [236, 234, 230]));
  // 四个角暗下去，菜偏左，中间是亮的桌面
  const vignette = scene(1600, 900, (x, y) => { if (Math.hypot(x - 360, y - 450) < 200) return [190, 60, 40]; const d = Math.hypot(x / 1600 - 0.5, y / 900 - 0.5); const v = 235 - 120 * d * d; return [v, v * 0.97, v * 0.92]; });
  let s = 3; const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
  const wood = (W) => img(W, 600, (x, y) => {
    const d = Math.hypot(x - 250, y - 300);
    if (d < 125) return [200, 60 + 40 * rnd(), 30];
    if (d < 225) return [245, 245, 242];
    const v = 120 + 30 * Math.sin(y / 3.5) + 20 * rnd(); return [v, v * 0.7, v * 0.45];
  });
  for (const ratio of RATIOS) {
    const at = (px, full) => autoCrop(px, full, ratio), tag = ratio === 1 ? '（正方形）' : '（4:3）';
    assert.ok(holds(at(checks), 50, 190), `格子桌布${tag}：盘子在里面 ${JSON.stringify(at(checks))}`);
    assert.ok(holds(at(twoTone), 425, 725), `一半深一半浅${tag}：菜没被切掉 ${JSON.stringify(at(twoTone))}`);
    assert.ok(holds(at(onDark), 50, 310), `菜在深的那一半上${tag}：${JSON.stringify(at(onDark))}`);
    assert.ok(holds(at(slate, { w: 1600, h: 900 }), 30, 390), `窄的深色石板上${tag}：${JSON.stringify(at(slate, { w: 1600, h: 900 }))}`);
    assert.ok(holds(at(vignette, { w: 1600, h: 900 }), 160, 560), `四个角暗一点${tag}：${JSON.stringify(at(vignette, { w: 1600, h: 900 }))}`);
    assert.ok(holds(at(wood(1000)), 25, 475), `木纹桌面${tag}：整个盘子在里面 ${JSON.stringify(at(wood(1000)))}`);
  }
  assert.ok(holds(autoCrop(wood(800), undefined, 1), 25, 475), '木纹桌面（正方形，4:3 的照片）');
  // 盘子伸出了右边：它的颜色只在一条边上，不算背景
  const bleed = (w, h) => img(w, h, (x, y) => ((x - (w - 25)) ** 2 + (y - h / 2) ** 2 < 33.6 ** 2 ? [200, 40, 30] : [210, 206, 198]));
  assert.deepEqual(autoCrop(bleed(112, 84), { w: 1600, h: 1200 }, 1), { x: 400, y: 0, w: 1200, h: 1200 }, '伸出画面的那盘菜照样找得到（正方形）');
  assert.deepEqual(autoCrop(bleed(112, 63), { w: 1600, h: 900 }), { x: 400, y: 0, w: 1200, h: 900 }, '伸出画面的那盘菜照样找得到（4:3）');
});
