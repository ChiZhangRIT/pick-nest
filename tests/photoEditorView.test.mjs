// 编辑成品图在页面上（第 22 步，假 DOM + 真的 state.js，只用内存；图片库是内存版，图片是编出来的字节；canvas 用假的 kit，几何、颜色在 photoEdit.test.mjs 里测）：
// 新选的照片自动裁成 4:3（原图留着、下面一行「已自动裁成 4:3 · 调整裁剪 · 用原图」，用原图能撤销，本来就是 4:3 / 裁不了的照原图用）、草稿里接着有、
// 放弃时原图也删；以前自动裁成正方形的照旧（写「已自动裁成正方形」，能再一键裁成 4:3）；「编辑」打开全屏的编辑照片：三页（键盘换页）、比例、一键裁成 4:3、转 90°、拉直、重设、滤镜、调整、拖动 / 双指 / 滚轮 / 方向键，
// 「完成」从原图做（交回带 orig、edit 的 photo）、什么也没改直接关、改回原样就是原图、「还原原图」、「取消」改了先问（danger），
// 本机没有原图时按需下载、拿不到时编辑现在这张，关上时放掉图和 canvas，编辑页离开时面板跟着关
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as editView from '../src/views/recipeEdit.js';
import * as state from '../src/core/state.js';
import { saveRecipe, liveRecipe } from '../src/core/recipes.js';
import { memoryStore } from '../src/core/blobStore.js';
import { sha256Hex } from '../src/core/sha256.js';
import { outputSize, frameOf } from '../src/core/photoEdit.js';
import { fitSize } from '../src/core/photo.js';
import { PhotoError } from '../src/ui/photo.js';
import { autoCropPhoto } from '../src/ui/photoEditor.js';
import { setLang, t } from '../src/i18n.js';
import { Element, all, find, installDom, fakeStorage } from './helpers/dom.mjs';

const settle = async (n = 10) => { for (let i = 0; i < n; i++) await new Promise(r => setTimeout(r, 0)); };
const cls = (el, c) => (el.className || el.attrs.class || '').split(' ').includes(c);
const byCls = (root, c) => find(root, el => cls(el, c));
const fid = (root, f) => root.querySelector(`[data-fid="${f}"]`);
const S = () => state.getState();
const text = async (b) => (b ? b.text() : null);
const wait = (ms) => new Promise(r => setTimeout(r, ms));

/** 假的 canvas：打开的图按字节认大小（'BAKED:<w>x<h>:…' 是做出来的、别的看 [宽x高]，默认 1600×900：比 4:3 宽，要裁）；找菜在哪的像素：灰底上右边一块红的 */
function fakeKit(log = []) {
  const sizeOf = (s) => { const m = /^BAKED:(\d+)x(\d+):/.exec(s) || /\[(\d+)x(\d+)\]/.exec(s); return m ? [Number(m[1]), Number(m[2])] : [1600, 900]; };
  return {
    log,
    supported: () => true,
    async open(blob) {
      const s = await blob.text();
      log.push(['open', s]);
      if (s.includes('坏')) throw new PhotoError('decode');
      const [w, h] = sizeOf(s);
      return { source: s, w, h, close: () => log.push(['close', s]) };
    },
    shrink: (img) => ({ ...img, close() {} }),
    pixels(img, max, rotate) {
      const F = frameOf(img.w, img.h, rotate), { w, h } = fitSize(F.w, F.h, max);
      const data = new Uint8ClampedArray(w * h * 4);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4, red = (x - w * 0.78) ** 2 + (y - h / 2) ** 2 < (h * 0.4) ** 2;
        data[i] = red ? 200 : 210; data[i + 1] = red ? 40 : 206; data[i + 2] = red ? 30 : 198; data[i + 3] = 255;
      }
      log.push(['pixels', rotate]);
      return { data, w, h };
    },
    draw(canvas, img, edit, o) { canvas.width = Math.max(1, Math.round(o.view.w * o.scale)); canvas.height = Math.max(1, Math.round(o.view.h * o.scale)); log.push(['draw', edit.filter]); },
    geo(img, edit, scale) { const F = frameOf(img.w, img.h, edit.rotate), w = Math.round(F.w * scale), h = Math.round(F.h * scale); log.push(['geo', edit.rotate, edit.straighten]); return { canvas: { width: w, height: h }, data: { data: new Uint8ClampedArray(4) }, w, h, scale: w / F.w }; },
    colour(target, geo, params) { target.width = geo.w; target.height = geo.h; log.push(['colour', JSON.stringify(params)]); },
    blit(target, source, m, cw, ch) { target.width = cw; target.height = ch; log.push(['blit', m]); },
    tile(target, geo, view, size, params) { target.width = size; target.height = size; log.push(['tile', JSON.stringify(params)]); },
    release(geo) { if (geo) log.push(['release']); },
    async bake(img, edit) {
      const size = outputSize(edit.crop);
      log.push(['bake', JSON.parse(JSON.stringify(edit))]);
      return { blob: new Blob([`BAKED:${size.w}x${size.h}:${img.source}:${JSON.stringify(edit.crop)}:${edit.filter}:${edit.rotate}`], { type: 'image/jpeg' }), ...size };
    },
  };
}
/** 假的压缩：'JPEG:' + 原文；照片的大小写在 [宽x高] 里（默认 1600×900）；坏的文件抛 decode */
const fakeEncode = async (file) => {
  const s = await file.text();
  if (s.startsWith('坏')) throw new PhotoError('decode');
  const m = /\[(\d+)x(\d+)\]/.exec(s);
  return { blob: new Blob(['JPEG:' + s], { type: 'image/jpeg' }), w: m ? Number(m[1]) : 1600, h: m ? Number(m[2]) : 900 };
};

function setup({ sync = false, kit = fakeKit() } = {}) {
  const dom = installDom();
  setLang('zh-Hans');
  state.load({ storage: null });
  const blobs = memoryStore();
  const realCreate = URL.createObjectURL, realRevoke = URL.revokeObjectURL;
  let made = 0;
  URL.createObjectURL = () => 'blob:test/' + (++made);
  URL.revokeObjectURL = () => {};
  const env = { ...dom, blobs, kit, toasts: [], navs: [], confirms: [], answer: true, handle: null, storage: fakeStorage(), sync, remote: new Map(), fetches: [], discarded: [], sheets: [] };
  const bus = new Map();
  env.ctx = {
    t, lang: () => 'zh-Hans', layout: () => 'phone',
    get state() { return S(); }, get local() { return state.getLocal(); }, setLocal: (p) => state.setLocal(p),
    mutate: (fn, o) => state.mutate(fn, o),
    toast: (msg, o = {}) => env.toasts.push({ msg, ...o }),
    confirm: async (o) => { env.confirms.push(o); return env.answer; },
    navigate: (p) => env.navs.push(p), back: (p) => env.navs.push('back:' + p), backLabel: (f) => f, guard: () => {},
    on(ev, fn) { if (!bus.has(ev)) bus.set(ev, new Set()); bus.get(ev).add(fn); return () => bus.get(ev).delete(fn); },
    sheet(content, opts = {}) {
      const el = new Element('dialog');
      const api = { el, body: el, opts, open: true,
        close() { if (!api.open) return; api.open = false; env.sheets = env.sheets.filter(x => x !== api); if (opts.onClose) opts.onClose(); },
        tryClose() { if (!opts.beforeClose || opts.beforeClose() !== false) api.close(); } };
      const node = typeof content === 'function' ? content(api) : content;
      if (node) el.append(node);
      env.sheets.push(api);
      return api;
    },
    photos: {
      put: (b) => blobs.putBlob(b),
      local: async (sha) => { const r = await blobs.getBlob(sha); return r ? r.blob : null; },
      canFetch: () => env.sync,
      fetch: async (sha) => { env.fetches.push(sha); const v = env.remote.get(sha); return v || null; },
      discard: async (sha) => { env.discarded.push(sha); return blobs.deleteBlob(sha); },
      usage: () => blobs.usage(),
    },
  };
  const off = state.subscribe(() => queueMicrotask(() => { if (env.handle && env.handle.onChange) env.handle.onChange(); }));
  env.mount = (params) => {
    if (env.handle && env.handle.cleanup) env.handle.cleanup();
    env.main = new Element('section');
    const ret = editView.render(env.main, params, env.ctx, { storage: env.storage, encodePhoto: fakeEncode, photoKit: env.kit });
    env.handle = ret && typeof ret === 'object' ? ret : null;
    return env.main;
  };
  env.unmount = () => { const h = env.handle; env.handle = null; if (h && h.cleanup) h.cleanup(); };
  env.done = () => { env.unmount(); off(); URL.createObjectURL = realCreate; URL.revokeObjectURL = realRevoke; dom.restore(); };
  /** 选了一张照片（<input type=file> 的 change） */
  env.pick = async (s) => { const input = fid(env.main, 're-photo-file'); input.files = [new Blob([s], { type: 'image/heic' })]; await input.fire('change'); await settle(); };
  env.sheet = () => env.sheets.at(-1);
  env.inSheet = (f) => env.sheet() && fid(env.sheet().el, f);
  /** 打开「编辑照片」，等原图打开 */
  env.openEditor = async (f = 're-photo-edit') => { env.kit.log.length = 0; await fid(env.main, f).click(); await settle(); await wait(60); return env.sheet(); };
  /** 编辑页现在的成品图：先让它把草稿存下来（flush），再读草稿里的工作副本 */
  env.photo = (id = 'new') => { if (env.handle && env.handle.flush) env.handle.flush(); const draft = JSON.parse(env.storage.getItem(editView.DRAFT_PREFIX + id) || 'null'); return draft && draft.w.photo; };
  env.bakes = () => env.kit.log.filter(x => x[0] === 'bake').map(x => x[1]);
  return env;
}
/** 编一道带图的食谱（图先存进本机）：photo 给了就照它（可以带 orig / edit） */
async function photoRecipe(env, name, { bytes = '测试图片：原来的[1600x1200]', w = 1600, h = 1200, extra = {} } = {}) {
  const p = await env.blobs.putBlob(new Blob([bytes], { type: 'image/jpeg' }));
  let id;
  state.mutate(s => { id = saveRecipe(s, null, { name, servings: '2', ings: [], photo: { ...p, w, h, ...extra } }, Date.now()).id; });
  return { id, sha: p.sha256 };
}
/** 指针事件：直接调页面挂上的处理函数（假 DOM 没有事件分发） */
function pointer(el, type, o) {
  for (const fn of el.events[type] || []) fn({ pointerId: 1, button: 0, pointerType: 'touch', target: el, preventDefault() {}, ...o });
}
const key = (el, k, extra = {}) => { for (const fn of el.events.keydown || []) fn({ key: k, preventDefault() {}, ...extra }); };

test('新选的照片自动裁成 4:3：原图留着、做出来的 4:3 是显示的；下面写「已自动裁成 4:3」，「调整裁剪」「用原图」；保存时两张都记进食谱', async () => {
  const env = setup();
  try {
    let main = env.mount({ name: 'recipeEdit', sub: 'new' });
    assert.ok(fid(main, 're-photo-add'));
    await env.pick('测试照片：横的');
    const origSha = await sha256Hex(new Blob(['JPEG:测试照片：横的']));
    assert.equal(env.blobs.blobs.size, 2, '原图、裁好的各一张存进本机');
    const p = env.photo();
    assert.equal(p.orig.sha256, origSha, '压好的那张是原图');
    assert.deepEqual([p.orig.w, p.orig.h, p.w, p.h], [1600, 900, 1200, 900], '显示的是 1200 × 900（横的 4:3）');
    assert.equal(p.edit.auto, true);
    assert.equal(p.edit.aspect, 'r4x3');
    assert.deepEqual(p.edit.crop, { x: 400, y: 0, w: 1200, h: 900 }, '菜在右边：框靠右');
    assert.match(await text((await env.blobs.getBlob(p.sha256)).blob), /^BAKED:1200x900:JPEG:测试照片：横的/, '从原图做的');
    assert.equal(byCls(main, 're-photo-orig-text').textContent, '已自动裁成 4:3');
    assert.equal(fid(main, 're-photo-adjust').attrs['aria-label'], '调整自动裁好的照片');
    assert.equal(byCls(main, 're-photo-thumb').style.aspectRatio, '1200 / 900', '预览照着照片的比例（4:3），不被方框裁掉两边');
    assert.equal(fid(main, 're-photo-adjust').textContent, '调整裁剪', '打开的是裁剪那一页（不和「调整」那一页撞名）');
    assert.equal(fid(main, 're-photo-orig').textContent, '用原图');
    assert.equal(fid(main, 're-photo-edit').textContent, '编辑');
    fid(main, 're-name').value = '红烧肉';
    await fid(main, 're-name').fire('input');
    await fid(main, 're-save').click();
    await settle();
    const r = Object.values(S().data.recipes)[0];
    assert.deepEqual(r.photo, p, '存进食谱：带着原图和编辑参数');
    assert.deepEqual(env.discarded, [], '两张都有食谱用着：不删');
  } finally { env.done(); }
});

test('「用原图」：一下换回原图（10 秒内能撤销）；保存时自动裁的那张没人用了、从本机删掉；原图上不再有那一行', async () => {
  const env = setup();
  try {
    const main = env.mount({ name: 'recipeEdit', sub: 'new' });
    await env.pick('测试照片：用原图');
    const auto = env.photo();
    await fid(main, 're-photo-orig').click();
    const p = env.photo();
    assert.deepEqual(p, { sha256: auto.orig.sha256, mime: 'image/jpeg', w: 1600, h: 900, bytes: auto.orig.bytes }, '原图（没有 orig、edit）');
    assert.equal(byCls(main, 're-photo-orig'), undefined);
    assert.equal(document.activeElement, fid(main, 're-photo-edit'), '焦点给「编辑」');
    const toast = env.toasts.at(-1);
    assert.equal(toast.msg, '换回了原图');
    assert.equal(toast.ms, 10000);
    toast.action.run();
    assert.deepEqual(env.photo(), auto, '撤销：又是自动裁的');
    await fid(main, 're-photo-orig').click();
    fid(main, 're-name').value = '番茄炒蛋';
    await fid(main, 're-name').fire('input');
    await fid(main, 're-save').click();
    await settle();
    assert.equal(Object.values(S().data.recipes)[0].photo.sha256, auto.orig.sha256);
    assert.deepEqual(env.discarded, [auto.sha256], '自动裁的那张从来没上传过、没食谱用：删掉');
  } finally { env.done(); }
});

test('本来就是 4:3 的（手机横着拍的）不裁；方的、竖的也裁成横的 4:3；裁不了（打不开、没有 canvas）照原图用、什么也不说；不支持 canvas 时没有「编辑」', async () => {
  const env = setup();
  try {
    let main = env.mount({ name: 'recipeEdit', sub: 'new' });
    await env.pick('测试照片：横着拍的[1600x1200]');
    let p = env.photo();
    assert.equal(p.orig, undefined, '4:3 的：不裁');
    assert.equal(env.blobs.blobs.size, 1);
    await env.pick('测试照片：差一个像素[1600x1201]');
    assert.equal(env.photo().orig, undefined, '差一个像素也不裁');
    await env.pick('测试照片：方的[1200x1200]');
    p = env.photo();
    assert.deepEqual([p.orig.w, p.orig.h, p.w, p.h, p.edit.aspect], [1200, 1200, 1200, 900, 'r4x3'], '方的：裁成横的 4:3');
    await env.pick('测试照片：竖的[1200x1600]');
    p = env.photo();
    assert.deepEqual([p.w, p.h, p.edit.crop.w, p.edit.crop.h], [1200, 900, 1200, 900], '竖的：宽是整条，上下挑一块');
    await env.pick('测试照片：解码坏的');                     // kit 打不开（假的 kit：字节里有「坏」）
    p = env.photo();
    assert.equal(p.orig, undefined, '裁不了：照原图用');
    assert.equal(byCls(main, 're-photo').querySelector('.f-err'), null, '不说错');
    assert.ok(fid(main, 're-photo-edit'));
  } finally { env.done(); }
  const env2 = setup({ kit: { ...fakeKit(), supported: () => false } });
  try {
    const main = env2.mount({ name: 'recipeEdit', sub: 'new' });
    await env2.pick('测试照片：没有 canvas');
    assert.equal(env2.photo().orig, undefined);
    assert.equal(fid(main, 're-photo-edit'), null, '没有「编辑」');
    assert.ok(fid(main, 're-photo-replace'));
  } finally { env2.done(); }
});

test('草稿：自动裁的照片没保存就离开，下次接着有（原图、编辑参数都在）；放弃时原图、裁好的都从本机删掉', async () => {
  const env = setup();
  try {
    env.mount({ name: 'recipeEdit', sub: 'new' });
    await env.pick('测试照片：草稿');
    const p = env.photo();
    env.unmount();
    assert.deepEqual(JSON.parse(env.storage.getItem(editView.DRAFT_PREFIX + 'new')).w.photo, p);
    assert.equal(env.blobs.blobs.size, 2, '草稿里的不删');
    const main = env.mount({ name: 'recipeEdit', sub: 'new' });
    await settle();
    assert.equal(byCls(main, 're-photo-orig-text').textContent, '已自动裁成 4:3');
    await fid(main, 're-drop').click();
    await settle();
    assert.deepEqual(env.discarded.sort(), [p.sha256, p.orig.sha256].sort(), '放弃草稿：两张都删');
    assert.equal(env.blobs.blobs.size, 0);
  } finally { env.done(); }
});

test('编辑照片：全屏面板（顶上取消 · 编辑照片 · 完成），焦点给标题；三页（方向键换页，DOM 里在三页前面）；从原图打开，比例里选着 4:3；自动裁的写「用原图」', async () => {
  const env = setup();
  try {
    env.mount({ name: 'recipeEdit', sub: 'new' });
    await env.pick('测试照片：面板');
    const p = env.photo();
    const s = await env.openEditor();
    assert.equal(s.opts.cls, 'pe');
    assert.equal(s.opts.title, '编辑照片');
    const el = s.el;
    assert.deepEqual([fid(el, 'pe-cancel').textContent, fid(el, 'pe-title').textContent, fid(el, 'pe-done').textContent], ['取消', '编辑照片', '完成']);
    assert.equal(document.activeElement, fid(el, 'pe-title'));
    assert.deepEqual(env.kit.log.find(x => x[0] === 'open'), ['open', 'JPEG:测试照片：面板'], '打开的是原图');
    assert.ok(env.kit.log.some(x => x[0] === 'blit'), '预览贴上了');
    const tabs = all(el, x => x.attrs.role === 'tab');
    assert.deepEqual(tabs.map(x => [x.textContent, x.attrs['aria-selected']]), [['裁剪', 'true'], ['滤镜', 'false'], ['调整', 'false']]);
    const tablist = byCls(el, 'pe-tabs'), panel = byCls(el, 'pe-panel');
    assert.equal(tablist.attrs.role, 'tablist');
    assert.ok(tablist.parent.children.indexOf(tablist) < tablist.parent.children.indexOf(panel), 'DOM 里「裁剪 | 滤镜 | 调整」在三页前面（看起来在下面）');
    assert.equal(tablist.dataset.toastAvoid, '1', '提示条让开它');
    const panes = all(el, x => x.attrs.role === 'tabpanel');
    assert.deepEqual(panes.map(x => x.hidden), [false, true, true]);
    assert.equal(panes[0].attrs['aria-labelledby'], tabs[0].id);
    await tabs[1].click();
    assert.deepEqual(panes.map(x => x.hidden), [true, false, true]);
    key(tabs[1], 'ArrowRight');
    assert.deepEqual(panes.map(x => x.hidden), [true, true, false], '方向键换到下一页');
    assert.equal(document.activeElement, tabs[2]);
    assert.equal(tabs[2].tabIndex, 0);
    assert.equal(tabs[0].tabIndex, -1);
    key(tabs[2], 'Home');
    assert.equal(panes[0].hidden, false);
    assert.equal(fid(el, 'pe-aspect-r4x3').attrs['aria-pressed'], 'true', '自动裁的：4:3');
    assert.equal(fid(el, 'pe-aspect-square').attrs['aria-pressed'], 'false');
    assert.deepEqual(all(byCls(el, 'pe-chips'), x => cls(x, 'chip')).map(x => x.textContent), ['正方形', '4:3', '3:4', '16:9', '原比例', '自由']);
    assert.equal(fid(el, 'pe-auto').textContent, '一键裁成 4:3');
    assert.equal(fid(el, 'pe-frame').attrs['aria-label'], '裁剪框，1200 × 900');
    assert.equal(byCls(el, 'pe-size').textContent, '1200 × 900 像素');
    assert.equal(fid(el, 'pe-restore').textContent, '用原图', '自动裁的：和编辑页一样写「用原图」');
    assert.equal(fid(el, 'pe-rotate').attrs['aria-label'], '向左旋转 90 度');
    assert.equal(fid(el, 'pe-r-straighten').attrs.type, 'range');
    assert.equal(fid(el, 'pe-frame').attrs.tabindex, '0', '裁剪框能用键盘');
    assert.ok(fid(el, 'pe-frame').attrs['aria-describedby'], '读屏念怎么用');
    assert.deepEqual(all(fid(el, 'pe-frame'), x => cls(x, 'pe-handle')).map(x => x.dataset.handle), ['nw', 'ne', 'sw', 'se', 'n', 's', 'e', 'w'], '四个角、四条边');
    assert.equal(p.sha256, env.photo().sha256, '打开不算修改');
  } finally { env.done(); }
});

test('编辑照片：换比例（正方形）→ 完成 → 从原图做一张 900×900（不是自动的了），换上；焦点回到「编辑」；保存时上一张自动裁的删掉', async () => {
  const env = setup();
  try {
    const main = env.mount({ name: 'recipeEdit', sub: 'new' });
    await env.pick('测试照片：换比例');
    const auto = env.photo();
    const s = await env.openEditor();
    await fid(s.el, 'pe-aspect-square').click();
    assert.equal(fid(s.el, 'pe-frame').attrs['aria-label'], '裁剪框，900 × 900');
    const R = fid(s.el, 'pe-frame').style;
    assert.deepEqual([R.width, R.height], ['316px', '316px'], '框回到中间、按正方形能多大就多大（预览区当成 360 × 360，四周留 22）');
    await fid(s.el, 'pe-done').click();
    await settle();
    assert.equal(env.sheets.length, 0, '关上了');
    const [edit] = env.bakes();
    assert.deepEqual(edit.crop, { x: 550, y: 0, w: 900, h: 900 }, '中心照原来的框');
    assert.equal(edit.aspect, 'square');
    assert.equal('auto' in edit, false);
    const p = env.photo();
    assert.deepEqual(p.orig, auto.orig, '原图还是原来那张');
    assert.deepEqual([p.w, p.h], [900, 900]);
    assert.equal(p.edit.aspect, 'square');
    assert.equal(byCls(main, 're-photo-orig-text').textContent, '编辑过，原图还留着');
    assert.equal(fid(main, 're-photo-orig').textContent, '还原原图');
    assert.equal(fid(main, 're-photo-adjust'), null, '不是自动裁的：没有「调整裁剪」');
    assert.equal(document.activeElement, fid(main, 're-photo-edit'));
    const s2 = await env.openEditor();
    assert.equal(fid(s2.el, 'pe-restore').textContent, '还原原图', '编辑过的：写「还原原图」');
    await fid(s2.el, 'pe-cancel').click();
    fid(main, 're-name').value = '牛腩';
    await fid(main, 're-name').fire('input');
    await fid(main, 're-save').click();
    await settle();
    assert.equal(Object.values(S().data.recipes)[0].photo.sha256, p.sha256);
    assert.deepEqual(env.discarded, [auto.sha256], '换掉的自动裁的那张删掉，原图留着');
  } finally { env.done(); }
});

test('编辑照片：什么也没改「完成」直接关、不做图；改回原样（重设）就是原图；「还原原图」没改过一下换回、改了先问；「取消」改了先问（danger、焦点给继续编辑）', async () => {
  const env = setup();
  try {
    const main = env.mount({ name: 'recipeEdit', sub: 'new' });
    await env.pick('测试照片：几种关法');
    const auto = env.photo();
    let s = await env.openEditor();
    await fid(s.el, 'pe-done').click();
    await settle();
    assert.equal(env.sheets.length, 0);
    assert.deepEqual(env.bakes(), [], '没改：不做图');
    assert.deepEqual(env.photo(), auto);

    s = await env.openEditor();
    await fid(s.el, 'pe-tab-filter').click();
    await fid(s.el, 'pe-filter-mono').click();
    assert.equal(fid(s.el, 'pe-filter-mono').attrs['aria-pressed'], 'true');
    env.answer = false;
    await fid(s.el, 'pe-cancel').click();
    await settle();
    assert.equal(env.confirms.length, 1);
    assert.deepEqual([env.confirms[0].message, env.confirms[0].danger, env.confirms[0].cancelLabel], ['放弃没保存的修改？', true, '继续编辑']);
    assert.equal(env.sheets.length, 1, '继续编辑：还开着');
    // 改了再点「用原图」：也先问
    await fid(s.el, 'pe-restore').click();
    await settle();
    assert.equal(env.confirms.length, 2, '「用原图」也先问');
    assert.equal(env.confirms[1].danger, true);
    assert.equal(env.sheets.length, 1, '没放弃：还开着');
    assert.deepEqual(env.photo(), auto);
    env.answer = true;
    await fid(s.el, 'pe-cancel').click();
    await settle();
    assert.equal(env.sheets.length, 0, '放弃：关上');
    assert.deepEqual(env.photo(), auto, '照片不变');

    s = await env.openEditor();
    await fid(s.el, 'pe-reset').click();
    assert.equal(fid(s.el, 'pe-aspect-free').attrs['aria-pressed'], 'true');
    await fid(s.el, 'pe-done').click();
    await settle();
    assert.deepEqual(env.bakes(), [], '改回了整张：不另做一张');
    assert.equal(env.photo().sha256, auto.orig.sha256, '就是原图');
    assert.equal(env.photo().orig, undefined);

    await env.pick('测试照片：还原');
    const auto2 = env.photo();
    s = await env.openEditor();
    const asked = env.confirms.length;
    await fid(s.el, 'pe-restore').click();
    await settle();
    assert.equal(env.confirms.length, asked, '没改过：不问');
    assert.equal(env.sheets.length, 0);
    assert.equal(env.photo().sha256, auto2.orig.sha256);
    const toast = env.toasts.at(-1);
    assert.equal(toast.msg, '换回了原图');
    toast.action.run();
    assert.deepEqual(env.photo(), auto2, '撤销');
    assert.equal(byCls(main, 're-photo-orig-text').textContent, '已自动裁成 4:3');

    // 改了又点「用原图」、说放弃：换回原图
    s = await env.openEditor();
    await fid(s.el, 'pe-aspect-square').click();
    await fid(s.el, 'pe-restore').click();
    await settle();
    assert.equal(env.photo().sha256, auto2.orig.sha256, '放弃改的、换回原图');
  } finally { env.done(); }
});

test('编辑照片：转 90°、拉直（框不动、照片自己放大，拉回去又是原来那一块）、调整的滑杆（数、重设）、滤镜和强度（原图时不显示）；完成时的参数照着；只改颜色不重画几何', async () => {
  const env = setup();
  try {
    env.mount({ name: 'recipeEdit', sub: 'new' });
    await env.pick('测试照片：各种');
    const s = await env.openEditor(), el = s.el;
    const tilt = fid(el, 'pe-r-straighten');
    assert.deepEqual([tilt.attrs.min, tilt.attrs.max, tilt.attrs.step], ['-15', '15', '0.5']);
    tilt.value = '10';
    await tilt.fire('input');
    const shrunk = fid(el, 'pe-frame').attrs['aria-label'];
    assert.notEqual(shrunk, '裁剪框，1200 × 900', '拉直：裁剪的那一块变小（角上不空）');
    assert.equal(fid(el, 'pe-frame').style.width, '316px', '屏幕上的框不动（照片放大）');
    assert.equal(tilt.attrs['aria-valuetext'], '+10°');
    tilt.value = '0';
    await tilt.fire('input');
    assert.equal(fid(el, 'pe-frame').attrs['aria-label'], '裁剪框，1200 × 900', '拉回去：又是原来那一块');
    tilt.value = '-3.5';
    await tilt.fire('input');
    await fid(el, 'pe-rotate').click();
    await fid(el, 'pe-tab-adjust').click();
    await wait(60);
    const geos = env.kit.log.filter(x => x[0] === 'geo').length;
    const b = fid(el, 'pe-r-brightness');
    assert.equal(byCls(el, 'pe-label-name').textContent, '拉直');
    b.value = '20';
    await b.fire('input');
    assert.equal(b.attrs['aria-valuetext'], '+20');
    assert.equal(b.parent.querySelector('.pe-val').textContent, '+20', '数写在标题下面');
    assert.equal(cls(fid(el, 'pe-zero-brightness'), 'is-zero'), false, '有数：能重设');
    assert.equal(fid(el, 'pe-zero-brightness').attrs['aria-label'], '重设亮度');
    await wait(60);
    assert.equal(env.kit.log.filter(x => x[0] === 'geo').length, geos, '只改颜色：不重画几何（转好的那份留着）');
    assert.ok(env.kit.log.some(x => x[0] === 'colour' && x[1].includes('"brightness":20')), '从留着的像素改颜色');
    const w = fid(el, 'pe-r-warmth');
    w.value = '-30';
    await w.fire('input');
    assert.equal(w.attrs['aria-valuetext'], '−30');
    const c = fid(el, 'pe-r-contrast');
    c.value = '15';
    await c.fire('input');
    await fid(el, 'pe-zero-contrast').click();
    assert.equal(c.value, '0');
    assert.equal(cls(fid(el, 'pe-zero-contrast'), 'is-zero'), true);
    assert.equal(document.activeElement, c, '重设以后焦点回到滑杆');
    await fid(el, 'pe-tab-filter').click();
    assert.equal(fid(el, 'pe-r-strength').parent.hidden, true, '原图：没有强度');
    await fid(el, 'pe-filter-vintage').click();
    const st = fid(el, 'pe-r-strength');
    assert.equal(st.parent.hidden, false);
    st.value = '60';
    await st.fire('input');
    assert.equal(st.attrs['aria-valuetext'], '60%');
    assert.ok(env.kit.log.filter(x => x[0] === 'tile').length >= 6, '小图按每个滤镜画');
    await fid(el, 'pe-done').click();
    await settle();
    const [edit] = env.bakes();
    assert.equal(edit.rotate, 270, '向左转了 90°');
    assert.equal(edit.straighten, -3.5);
    assert.deepEqual(edit.adjust, { brightness: 20, contrast: 0, saturation: 0, warmth: -30 });
    assert.deepEqual([edit.filter, edit.strength, edit.aspect], ['vintage', 60, 'r3x4'], '4:3 转过来是 3:4');
    assert.ok(Math.abs(edit.crop.w / edit.crop.h - 3 / 4) < 0.01, `框跟着转成竖的：${JSON.stringify(edit.crop)}`);
    assert.deepEqual(env.photo().edit.adjust, edit.adjust);
    assert.ok(env.kit.log.some(x => x[0] === 'close'), '关上时放掉打开的图');
  } finally { env.done(); }
});

test('编辑照片（照 iPhone 的「照片」）：拖动挪的是照片（框不动，到边就停）、双指张开是放大照片、滚轮、方向键挪照片和 + − ；最小是短边的 30% / 400 px；一键裁成 4:3 后什么也没动，完成时还记「自动」；读屏念框多大', async () => {
  const env = setup();
  try {
    env.mount({ name: 'recipeEdit', sub: 'new' });
    await env.pick('测试照片：手势');
    const s = await env.openEditor(), el = s.el;
    const stage = byCls(el, 'pe-stage'), frame = fid(el, 'pe-frame');
    // 预览区当成 360×360（假 DOM 量不出大小）：框在中间 316×237，1200 × 900 的框每像素 0.2633 个 CSS 像素
    assert.deepEqual([frame.style.left, frame.style.top, frame.style.width, frame.style.height], ['22px', '61.5px', '316px', '237px']);
    pointer(stage, 'pointerdown', { clientX: 200, clientY: 200 });
    assert.ok(cls(frame, 'is-dragging'), '拖的时候出三分线');
    pointer(stage, 'pointermove', { clientX: 280, clientY: 200 });
    pointer(stage, 'pointerup', {});
    assert.equal(cls(frame, 'is-dragging'), false);
    assert.equal(frame.style.left, '22px', '框不动');
    // 双指：两指的距离从 100 张到 200 → 照片放大一倍，框里那一块是原来的一半
    pointer(stage, 'pointerdown', { pointerId: 1, clientX: 130, clientY: 180 });
    pointer(stage, 'pointerdown', { pointerId: 2, clientX: 230, clientY: 180 });
    pointer(stage, 'pointermove', { pointerId: 2, clientX: 330, clientY: 180 });
    assert.equal(frame.attrs['aria-label'], '裁剪框，600 × 450');
    // 再张开：不比最小（短边的 30%，这里是 400）还小
    pointer(stage, 'pointermove', { pointerId: 2, clientX: 1330, clientY: 180 });
    assert.equal(frame.attrs['aria-label'], '裁剪框，533 × 400', '短边最小 400');
    pointer(stage, 'pointermove', { pointerId: 2, clientX: 330, clientY: 180 });
    pointer(stage, 'pointerup', { pointerId: 2 });
    pointer(stage, 'pointerup', { pointerId: 1 });
    // 滚轮往下：照片缩小，框里那一块变大
    for (const fn of stage.events.wheel) fn({ deltaY: 100, ctrlKey: false, clientX: 180, clientY: 180, preventDefault() {} });
    assert.equal(frame.attrs['aria-label'], `裁剪框，${Math.round(600 * Math.exp(0.15))} × ${Math.round(450 * Math.exp(0.15))}`);
    key(frame, '+');
    for (let i = 0; i < 8; i++) key(frame, 'ArrowRight', { shiftKey: true });
    await wait(550);
    assert.match(byCls(stage, 'sr-only') && all(stage, x => x.attrs.role === 'status' && x.attrs['aria-live'] === 'polite')[0].textContent, /^裁剪框，\d+ × \d+$/, '停一会儿念一下框多大');
    await fid(el, 'pe-done').click();
    await settle();
    let [edit] = env.bakes();
    assert.equal(edit.crop.x, 0, '方向键往右挪照片：挪到照片的左边就停');
    assert.ok(Math.abs(edit.crop.w - 600 * Math.exp(0.15) / 1.08) < 0.02, '按 + 放大了一点');
    // 一键裁成 4:3：什么也没动 → 还是「自动」
    const s2 = await env.openEditor();
    await fid(s2.el, 'pe-aspect-free').click();
    await fid(s2.el, 'pe-auto').click();
    assert.equal(fid(s2.el, 'pe-aspect-r4x3').attrs['aria-pressed'], 'true');
    await fid(s2.el, 'pe-done').click();
    await settle();
    edit = env.bakes()[0];
    assert.deepEqual(edit.crop, { x: 400, y: 0, w: 1200, h: 900 });
    assert.deepEqual([edit.auto, edit.aspect], [true, 'r4x3']);
    assert.equal(byCls(env.main, 're-photo-orig-text').textContent, '已自动裁成 4:3');
  } finally { env.done(); }
});

test('编辑没编辑过的图（第 22 步以前的）：完成以后它就是原图；拉边、拉角改框（照片不动），松手框回到中间；拉的时候宽高各自夹', async () => {
  const env = setup();
  try {
    const { id, sha } = await photoRecipe(env, '红烧肉');
    const main = env.mount({ name: 'recipeEdit', id });
    await settle();
    assert.equal(byCls(main, 're-photo-orig'), undefined, '没编辑过：没有那一行');
    const s = await env.openEditor();
    assert.equal(fid(s.el, 'pe-restore'), null, '没有原图：没有「还原原图」');
    assert.equal(fid(s.el, 'pe-aspect-free').attrs['aria-pressed'], 'true', '从整张、自由开始');
    const stage = byCls(s.el, 'pe-stage'), frame = fid(s.el, 'pe-frame'), se = byCls(s.el, 'pe-se'), e = byCls(s.el, 'pe-e');
    // 1600×1200 的整张：框 316×237，每像素 0.1975 个 CSS 像素
    const k = 316 / 1600;
    pointer(stage, 'pointerdown', { clientX: 300, clientY: 300, target: se });
    pointer(stage, 'pointermove', { clientX: 300 - k * 400, clientY: 300 - k * 200, target: se });
    assert.equal(frame.attrs['aria-label'], '裁剪框，1200 × 1000', '拉右下角：左上角不动');
    assert.equal(frame.style.width, `${1200 * k}px`, '拉的时候框跟着手（照片不动）');
    pointer(stage, 'pointerup', {});
    assert.deepEqual([frame.style.width, frame.style.height], ['316px', `${316 / 1.2}px`], '松手：回到中间、按 1200:1000 能多大就多大');
    // 拉右边往外拉过头：宽到照片的边就停
    pointer(stage, 'pointerdown', { clientX: 300, clientY: 200, target: e });
    pointer(stage, 'pointermove', { clientX: 900, clientY: 260, target: e });
    pointer(stage, 'pointerup', {});
    assert.equal(frame.attrs['aria-label'], '裁剪框，1600 × 1000', '拉右边：只有宽变，到边就停');
    await fid(s.el, 'pe-done').click();
    await settle();
    const p = env.photo(id);
    assert.equal(p.orig.sha256, sha, '原来那张成了原图');
    assert.deepEqual(env.bakes()[0].crop, { x: 0, y: 0, w: 1600, h: 1000 });
    await fid(main, 're-save').click();
    await settle();
    assert.equal(liveRecipe(S(), id).photo.orig.sha256, sha);
    assert.deepEqual(env.discarded, [], '原图（以前存的）不删');
  } finally { env.done(); }
});

test('原图不在本机：开着同步就下载；拿不到不改成编辑现在这张——说一声、给「再试一次」，工具和「完成」不能点，「用原图」照样能用；没编辑过的图拿不到也一样', async () => {
  const env = setup({ sync: true });
  try {
    const origBytes = '测试图片：原图在云端[1600x1200]';
    const orig = { sha256: await sha256Hex(new Blob([origBytes])), mime: 'image/jpeg', w: 1600, h: 1200, bytes: 40 };
    const { id } = await photoRecipe(env, '番茄炒蛋', { bytes: 'BAKED:1200x1200:裁好的', w: 1200, h: 1200, extra: { orig, edit: { crop: { x: 200, y: 0, w: 1200, h: 1200 }, aspect: 'square', auto: true } } });
    env.remote.set(orig.sha256, new Blob([origBytes], { type: 'image/jpeg' }));
    env.mount({ name: 'recipeEdit', id });
    await settle();
    let s = await env.openEditor();
    assert.deepEqual(env.fetches, [orig.sha256], '原图按需下载');
    assert.deepEqual(env.kit.log.filter(x => x[0] === 'open').at(-1), ['open', origBytes]);
    assert.equal(fid(s.el, 'pe-frame').attrs['aria-label'], '裁剪框，1200 × 1200', '接着上次的裁剪框');
    assert.equal(byCls(s.el, 'pe-note').hidden, true);
    await fid(s.el, 'pe-cancel').click();
    await settle();

    // 云端也没有原图（离线、没开同步、还没传上来都一样）
    const missingOrig = { ...orig, sha256: 'c'.repeat(64) };
    const other = await photoRecipe(env, '炒青菜', { bytes: 'BAKED:1200x1200:另一张', w: 1200, h: 1200, extra: { orig: missingOrig, edit: { aspect: 'square', auto: true } } });
    const main = env.mount({ name: 'recipeEdit', id: other.id });
    await settle();
    s = await env.openEditor();
    const note = byCls(s.el, 'pe-note');
    assert.equal(byCls(note, 'pe-note-text').textContent, '原图还不在这台设备上：联网、开着同步时再编辑。');
    assert.ok(cls(note, 'is-blocked'));
    assert.equal(fid(s.el, 'pe-retry').hidden, false, '「再试一次」');
    assert.equal(fid(s.el, 'pe-frame').hidden, true, '没有框');
    assert.equal(fid(s.el, 'pe-done').disabled, true, '「完成」不能点');
    assert.equal(fid(s.el, 'pe-auto').disabled, true, '工具不能点');
    assert.equal(fid(s.el, 'pe-r-straighten').disabled, true);
    assert.ok(!env.kit.log.some(x => x[0] === 'open'), '没有改成打开现在这张');
    // 再试一次：云端有了
    const blob = new Blob(['测试图片：后来传上来的原图[1600x1200]'], { type: 'image/jpeg' });
    env.remote.set(missingOrig.sha256, blob);
    await fid(s.el, 'pe-retry').click();
    await settle();
    await wait(60);
    assert.equal(note.hidden, true, '拿到了');
    assert.equal(fid(s.el, 'pe-done').disabled, false);
    assert.equal(fid(s.el, 'pe-frame').hidden, false);
    await fid(s.el, 'pe-cancel').click();
    // 拿不到时「用原图」照样能用（只改记录）
    env.remote.delete(missingOrig.sha256);
    const third = await photoRecipe(env, '凉拌黄瓜', { bytes: 'BAKED:1200x1200:第三张', w: 1200, h: 1200, extra: { orig: { ...orig, sha256: 'e'.repeat(64) }, edit: { aspect: 'square', auto: true } } });
    env.mount({ name: 'recipeEdit', id: third.id });
    await settle();
    s = await env.openEditor();
    assert.equal(fid(s.el, 'pe-restore').disabled, false);
    await fid(s.el, 'pe-restore').click();
    await settle();
    assert.equal(env.photo(third.id).sha256, 'e'.repeat(64), '换回了原图（记录）');
    void main;

    // 没编辑过的图，这张也不在本机
    const gone = { sha256: 'd'.repeat(64), mime: 'image/jpeg', w: 1200, h: 1200, bytes: 9 };
    let rid;
    state.mutate(st => { rid = saveRecipe(st, null, { name: '没有图', ings: [], photo: gone }, Date.now()).id; });
    env.mount({ name: 'recipeEdit', id: rid });
    await settle();
    s = await env.openEditor();
    assert.equal(byCls(s.el, 'pe-note-text').textContent, t('pe.noPhoto'));
    assert.equal(fid(s.el, 'pe-retry').hidden, false);
    assert.equal(fid(s.el, 'pe-done').disabled, true);
    await fid(s.el, 'pe-cancel').click();
    assert.equal(env.sheets.length, 0, '「取消」关上（什么也没改）');
  } finally { env.done(); }
});

test('编辑页离开时开着的「编辑照片」跟着关、放掉图和 canvas；做图失败说一句（不挡框）、留在面板里', async () => {
  const kit = fakeKit();
  const env = setup({ kit });
  try {
    env.mount({ name: 'recipeEdit', sub: 'new' });
    await env.pick('测试照片：离开');
    const s = await env.openEditor();
    const canvas = byCls(s.el, 'pe-canvas');
    assert.ok(canvas.width > 1, '预览画了');
    env.unmount();
    assert.equal(s.open, false, '跟着关了');
    assert.equal(canvas.width, 0, 'canvas 还回去');
    assert.ok(kit.log.some(x => x[0] === 'close'), '打开的图放掉');
    assert.ok(kit.log.some(x => x[0] === 'release'), '转好的那一份也放掉');
  } finally { env.done(); }
  const bad = { ...fakeKit(), bake: async () => { throw new PhotoError('encode'); } };
  const env2 = setup({ kit: bad });
  try {
    env2.mount({ name: 'recipeEdit', sub: 'new' });
    await env2.pick('测试照片：做不出来');
    const before = env2.photo();
    assert.equal(before.orig, undefined, '自动裁也做不出来：照原图用');
    const s = await env2.openEditor();
    await fid(s.el, 'pe-aspect-square').click();
    await fid(s.el, 'pe-done').click();
    await settle();
    assert.equal(env2.sheets.length, 1, '还开着');
    assert.equal(byCls(s.el, 'pe-note-text').textContent, t('pe.err.save'));
    assert.ok(cls(byCls(s.el, 'pe-note'), 'is-error'));
    assert.equal(fid(s.el, 'pe-done').disabled, false, '能再试');
    assert.equal(fid(s.el, 'pe-frame').hidden, false, '框还在、能接着改');
    assert.deepEqual(env2.photo(), before);
  } finally { env2.done(); }
});

test('「正在处理图片…」（自动裁成 4:3 还没做完）时点保存：等它做完一起存，存下的带原图和编辑参数，两张都不删', async () => {
  let release;
  const slow = { ...fakeKit(), bake: (img, edit) => new Promise(r => { release = () => r(fakeKit().bake(img, edit)); }) };
  const env = setup({ kit: slow });
  try {
    const main = env.mount({ name: 'recipeEdit', sub: 'new' });
    fid(main, 're-name').value = '红烧肉';
    await fid(main, 're-name').fire('input');
    const input = fid(main, 're-photo-file');
    input.files = [new Blob(['测试照片：裁得慢'], { type: 'image/heic' })];
    await input.fire('change');
    await settle();
    assert.ok(byCls(main, 're-photo-busy'), '正在处理图片…');
    fid(main, 're-save').click();
    await settle();
    assert.equal(Object.keys(S().data.recipes).length, 0, '还在等');
    release();
    await settle();
    const r = Object.values(S().data.recipes)[0];
    assert.ok(r && r.photo && r.photo.orig && r.photo.edit.auto, '存下的是自动裁好的（带原图）');
    assert.equal(await env.blobs.hasBlob(r.photo.sha256), true);
    assert.equal(await env.blobs.hasBlob(r.photo.orig.sha256), true);
    assert.deepEqual(env.discarded, []);
    assert.equal(env.navs.length, 1, '存好了才离开');
  } finally { env.done(); }
});

test('autoCropPhoto：本来就是 4:3 的、没有宽高的不裁（null）；做出来的带原图（宽高照打开的）和 auto、4:3 的编辑参数；用完放掉', async () => {
  const kit = fakeKit();
  const blobs = memoryStore();
  const ctx = { photos: { put: (b) => blobs.putBlob(b) } };
  const orig = { sha256: 'a'.repeat(64), mime: 'image/jpeg', w: 1600, h: 900, bytes: 10 };
  assert.equal(await autoCropPhoto(ctx, { ...orig, w: 1600, h: 1200 }, new Blob(['x']), kit), null, '4:3 的');
  assert.equal(await autoCropPhoto(ctx, { ...orig, w: null }, new Blob(['x']), kit), null);
  assert.equal(await autoCropPhoto(ctx, orig, new Blob(['打开一看是 4:3 的[1600x1200]']), kit), null, '打开的那张是 4:3 的也不裁');
  assert.equal(blobs.blobs.size, 0);
  const p = await autoCropPhoto(ctx, orig, new Blob(['JPEG:测试']), kit);
  assert.deepEqual(p.orig, orig);
  assert.deepEqual([p.w, p.h, p.edit.auto, p.edit.aspect], [1200, 900, true, 'r4x3']);
  assert.ok(kit.log.filter(x => x[0] === 'close').length >= 2, '用完放掉（不裁的那张也是）');
  assert.equal(blobs.blobs.size, 1);
  const sq = await autoCropPhoto(ctx, { ...orig, w: 1200, h: 1200 }, new Blob(['JPEG:方的[1200x1200]']), kit);
  assert.deepEqual([sq.w, sq.h, sq.edit.crop.x, sq.edit.crop.w], [1200, 900, 0, 1200], '方的也裁成横的 4:3');
});


test('编辑照片：Mac 上 Safari 的触控板捏合（gesture 事件，张开 = 放大照片）；手指捏合时（已经按两个指针在算）不再算一遍', async () => {
  const env = setup();
  try {
    env.mount({ name: 'recipeEdit', sub: 'new' });
    await env.pick('测试照片：触控板');
    const s = await env.openEditor(), stage = byCls(s.el, 'pe-stage'), frame = fid(s.el, 'pe-frame');
    const fire = (type, scale) => { for (const fn of stage.events[type] || []) fn({ type, scale, preventDefault() {} }); };
    fire('gesturestart', 1);
    fire('gesturechange', 2);
    assert.equal(frame.attrs['aria-label'], '裁剪框，600 × 450');
    fire('gesturechange', 4 / 3);
    assert.equal(frame.attrs['aria-label'], '裁剪框，900 × 675', '从开始捏的那一刻算');
    fire('gestureend', 4 / 3);
    pointer(stage, 'pointerdown', { pointerId: 1, clientX: 150, clientY: 180 });
    pointer(stage, 'pointerdown', { pointerId: 2, clientX: 250, clientY: 180 });
    fire('gesturestart', 1);
    fire('gesturechange', 2);
    assert.equal(frame.attrs['aria-label'], '裁剪框，900 × 675', '手指捏合交给指针算');
  } finally { env.done(); }
});

test('以前自动裁成正方形的照旧：下面写「已自动裁成正方形」，编辑器里选着「正方形」、接着上次的框；点「一键裁成 4:3」完成以后是 4:3、写「已自动裁成 4:3」；原图本来就是 4:3 的一键就是整张（就是原图）', async () => {
  const env = setup();
  try {
    // 原图 1600×900（16:9），以前裁成了 900×900 的正方形
    const origBlob = await env.blobs.putBlob(new Blob(['测试图片：以前的原图[1600x900]'], { type: 'image/jpeg' }));
    const orig = { sha256: origBlob.sha256, mime: 'image/jpeg', w: 1600, h: 900, bytes: origBlob.bytes };
    const { id } = await photoRecipe(env, '宫保鸡丁', { bytes: 'BAKED:900x900:以前裁的', w: 900, h: 900, extra: { orig, edit: { crop: { x: 700, y: 0, w: 900, h: 900 }, aspect: 'square', auto: true } } });
    const main = env.mount({ name: 'recipeEdit', id });
    await settle();
    assert.equal(byCls(main, 're-photo-orig-text').textContent, '已自动裁成正方形', '读进来不改');
    assert.equal(fid(main, 're-photo-adjust').textContent, '调整裁剪');
    let s = await env.openEditor('re-photo-adjust');
    assert.equal(fid(s.el, 'pe-aspect-square').attrs['aria-pressed'], 'true', '选着正方形');
    assert.equal(fid(s.el, 'pe-frame').attrs['aria-label'], '裁剪框，900 × 900', '接着上次的框');
    await fid(s.el, 'pe-done').click();
    await settle();
    assert.deepEqual(env.bakes(), [], '没改：不另做');
    assert.equal(env.photo(id), null, '没改：编辑页也没改');
    assert.equal(liveRecipe(S(), id).photo.edit.aspect, 'square', '还是以前那张');
    s = await env.openEditor();
    await fid(s.el, 'pe-auto').click();
    assert.equal(fid(s.el, 'pe-aspect-r4x3').attrs['aria-pressed'], 'true');
    assert.equal(fid(s.el, 'pe-frame').attrs['aria-label'], '裁剪框，1200 × 900');
    await fid(s.el, 'pe-done').click();
    await settle();
    const p = env.photo(id);
    assert.deepEqual([p.w, p.h, p.edit.aspect, p.edit.auto, p.orig.sha256], [1200, 900, 'r4x3', true, orig.sha256], '从原图做的 4:3，原图还是那张');
    assert.equal(byCls(main, 're-photo-orig-text').textContent, '已自动裁成 4:3');

    // 原图是 4:3 的（手机横着拍的），以前裁成了正方形：一键裁成 4:3 就是整张 → 完成时直接用原图
    const o2 = await env.blobs.putBlob(new Blob(['测试图片：横着拍的原图[1600x1200]'], { type: 'image/jpeg' }));
    const r2 = await photoRecipe(env, '清蒸鱼', { bytes: 'BAKED:1200x1200:以前裁的', w: 1200, h: 1200,
      extra: { orig: { sha256: o2.sha256, mime: 'image/jpeg', w: 1600, h: 1200, bytes: o2.bytes }, edit: { crop: { x: 400, y: 0, w: 1200, h: 1200 }, aspect: 'square', auto: true } } });
    const main2 = env.mount({ name: 'recipeEdit', id: r2.id });
    await settle();
    assert.equal(byCls(main2, 're-photo-orig-text').textContent, '已自动裁成正方形');
    s = await env.openEditor();
    await fid(s.el, 'pe-auto').click();
    assert.equal(fid(s.el, 'pe-frame').attrs['aria-label'], '裁剪框，1600 × 1200', '整张');
    await fid(s.el, 'pe-done').click();
    await settle();
    assert.deepEqual(env.photo(r2.id), { sha256: o2.sha256, mime: 'image/jpeg', w: 1600, h: 1200, bytes: o2.bytes }, '就是原图（不另做一张一样的）');
  } finally { env.done(); }
});
