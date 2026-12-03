// 第 19 步 AI 估算营养在页面上（假 DOM + 真的 state.js，只用内存；OpenAI 是假的 fetch，key 是编的 sk-test-…，照片是编出来的字节、压缩用假的）：
// 快速记搜索框下面吸顶的一排：框空着「拍营养标签」「拍一盘菜」，打了字换成「AI 估算「…」」——只有点了才发（打字不发）；进行中「正在估算…」和「停下」，
// 那一句是一直在的 role=status（只换字）；结果打开填好的详细面板（上面一条 AI 估算 / 照营养标签读的和这一份的数、AI 的说明、收起来的认出的几样），
// 点「添加」才记，记进常吃的（下次不用 AI），打字估算的名字去掉量词；没填 key 说一句、给「去设置」（拍照前就说），回来打的字、出错的照片还在；离线不发；
// 停下、超时、key 不对、没认出标签（AI 说的为什么在结果最上面）、照片打不开都说一句，打的字不丢；照片出错「再试一次」用同一张；
// 结果面板「取消」回来还能「看结果」；等的时候在别的面板上「添加」了快速记不关；设置页说同一个 key 也用来估算；三种语言
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as planView from '../src/views/plan.js';
import * as state from '../src/core/state.js';
import { aiPage } from '../src/views/aiSettings.js';
import { aiPatch } from '../src/core/aiImport.js';
import { addLogEntry, logOn } from '../src/core/log.js';
import { foodOf } from '../src/core/foods.js';
import { todayDay } from '../src/core/dates.js';
import { PhotoError } from '../src/ui/photo.js';
import { setLang, t } from '../src/i18n.js';
import { Element, all, find, installDom } from './helpers/dom.mjs';

const KEY = 'sk-test-' + 'Qm4Lp7Ws'.repeat(4);
const settle = async (n = 10) => { for (let i = 0; i < n; i++) await new Promise(r => setTimeout(r, 0)); };
const cls = (el, c) => (el.className || el.attrs.class || '').split(' ').includes(c);
const byCls = (root, c) => find(root, el => cls(el, c));
const allCls = (root, c) => all(root, el => cls(el, c));
const fid = (root, f) => root.querySelector(`[data-fid="${f}"]`);
const text = (el) => (el ? el.textContent : null);
const type = async (el, v) => { el.focus(); el.value = v; await el.fire('input'); };
const S = () => state.getState();
const TODAY = todayDay();
const NB = '\u00a0';

/** 假的 OpenAI：记下每次的地址和参数；reply(url, init) → { status, body }，或者一直不回答的 Promise */
function fakeOpenAI(reply) {
  const calls = [];
  const f = async (url, init) => {
    calls.push({ url, init, body: init.body ? JSON.parse(init.body) : null });
    const r = await reply(url, init);
    return { ok: r.status >= 200 && r.status < 300, status: r.status, json: async () => r.body };
  };
  f.calls = calls;
  return f;
}
const hang = (url, init) => new Promise((res, rej) => init.signal.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' }))));
const out = (over = {}) => ({ isFood: true, name: '牛肉面', serving: '一碗约 500 g', kcal: 560, protein: 28, carbs: 72, fat: 16, source: 'estimate', items: [], note: '按清汤牛肉面算', ...over });
const answer = (obj) => () => ({ status: 200, body: { id: 'resp_test', status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(obj) }] }] } });
/** 假的压缩：开头是「坏」的抛 decode，别的压成 'JPEG:' + 原文 */
const fakeEncode = async (file) => {
  const s = await file.text();
  if (s.startsWith('坏')) throw new PhotoError('decode');
  return { blob: new Blob(['JPEG:' + s], { type: 'image/jpeg' }), w: 1200, h: 1600 };
};

/** 假 ctx（照 app.js，和 dayView.test.mjs 的一样）；以前记过拿铁 */
function setup({ lang = 'zh-Hans', key = KEY } = {}) {
  const dom = installDom();
  setLang(lang);
  state.load({ storage: null });
  planView.resetPlanView();
  if (key) state.setLocal(aiPatch(state.getLocal(), { key }));
  state.mutate(s => { addLogEntry(s, { date: TODAY, meal: 'breakfast', title: '拿铁', serving: '大杯', per: { kcal: '190', protein: '10' } }, Date.now() - 60000); });
  const env = { ...dom, toasts: [], navs: [], sheets: [], confirms: [], answer: true, handle: null, online: true };
  const ctx = env.ctx = {
    t, lang: () => lang, layout: () => 'phone',
    get state() { return S(); }, get local() { return state.getLocal(); }, setLocal: (p) => state.setLocal(p),
    mutate: (fn, o) => { const r = state.mutate(fn, o); if (o && o.undoLabel) env.toasts.push({ msg: o.undoLabel, undo: true }); return r; },
    toast: (msg, o = {}) => env.toasts.push({ msg, ...o }),
    confirm: async (o) => { env.confirms.push(o); return env.answer; },
    navigate: (p, o) => env.navs.push(o && o.replace ? 'replace:' + p : p), back: (p) => env.navs.push('back:' + p),
    backLabel: (f) => f, guard: () => {}, on: () => () => {},
    sheet(content, opts = {}) {
      const el = new Element('dialog');
      const api = { el, body: el, opts, open: true, title: opts.title,
        close() { if (!api.open) return; api.open = false; env.sheets = env.sheets.filter(x => x !== api); if (opts.onClose) opts.onClose(); },
        tryClose() { if (!opts.beforeClose || opts.beforeClose() !== false) api.close(); },
        setTitle(x) { api.title = x; } };
      const node = typeof content === 'function' ? content(api) : content;
      if (node) el.append(node);
      if (opts.foot) el.append(...opts.foot);
      env.sheets.push(api);
      return api;
    },
  };
  const off = state.subscribe(() => queueMicrotask(() => { if (env.handle && env.handle.onChange) env.handle.onChange(); }));
  env.mount = (view, params, deps) => {
    if (env.handle && env.handle.cleanup) env.handle.cleanup();
    env.main = new Element('section');
    const ret = view.render(env.main, params, ctx, deps);
    env.handle = ret && typeof ret === 'object' ? ret : null;
    return env.main;
  };
  /** 打开日视图、点这一顿的「记」：快速记的面板 */
  env.quick = async (f, { meal = 'lunch', timeoutMs } = {}) => {
    const deps = { ai: { fetch: f, encodePhoto: fakeEncode, online: () => env.online, ...(timeoutMs ? { timeoutMs } : {}) } };
    const main = env.mount(planView, { name: 'plan' }, deps);
    await fid(main, 'dv-log-' + meal).click();
    return env.sheets.at(-1);
  };
  env.sheet = () => env.sheets.at(-1);
  env.done = () => { for (const sh of [...env.sheets].reverse()) sh.close(); const h = env.handle; env.handle = null; if (h && h.cleanup) h.cleanup(); off(); setLang('zh-Hans'); dom.restore(); };
  return env;
}
/** 系统的选图给一个文件 */
async function pick(sheetEl, mode, name) {
  const input = fid(sheetEl, 'ql-file-' + mode);
  input.files = [new Blob([name], { type: 'image/png' })];
  await input.fire('change');
  await settle();
}
const aiText = (sh) => text(byCls(sh.el, 'ql-ai'));
/** 搜索框下面那一块有没有东西（没有时只剩一个空的、一直在的 role=status） */
const aiOn = (sh) => cls(byCls(sh.el, 'ql-ai'), 'on');
const liveOf = (sh) => byCls(sh.el, 'ql-ai-live');

test('打字估算：打了字吸顶的那一排换成「AI 估算「…」」，打字时不发；点了才发，进行中「正在估算…」和「停下」（一直在的 role=status 只换字）；结果打开填好的详细面板（还没记，最上面写着这一份的数），「添加」以后记成估算的、进常吃的（名字去掉量词），下次不用 AI', async () => {
  const env = setup();
  try {
    let release;
    const f = fakeOpenAI(() => new Promise(res => { release = () => res(answer(out())()); }));
    const sh = await env.quick(f);
    const top = byCls(sh.el, 'ql-top');
    // 框空着：吸顶的一排是两个拍照的按钮；「AI 估算」藏着
    assert.deepEqual([text(fid(sh.el, 'ql-ai-label')), text(fid(sh.el, 'ql-ai-photo'))], ['拍营养标签', '拍一盘菜']);
    assert.ok(top.contains(fid(sh.el, 'ql-ai-label')) && top.contains(fid(sh.el, 'ql-ai-text')), '都在吸顶的那一块里（键盘弹起来也看得到）');
    assert.equal(fid(sh.el, 'ql-ai-label').attrs['aria-label'], '拍营养标签，用 AI 读出热量和营养素');
    assert.equal(fid(sh.el, 'ql-ai-text').hidden, true, '框空着没有「AI 估算」');
    assert.equal(aiOn(sh), false);
    const live = liveOf(sh);
    assert.deepEqual([live.attrs.role, live.hidden, text(live)], ['status', false, ''], '一直在的 role=status，空着');
    await type(fid(sh.el, 'ql-q'), '一碗');
    await type(fid(sh.el, 'ql-q'), '一碗牛肉面');
    await settle();
    assert.equal(f.calls.length, 0, '打字时一律不发');
    assert.deepEqual([fid(sh.el, 'ql-ai-label').hidden, fid(sh.el, 'ql-ai-photo').hidden, fid(sh.el, 'ql-ai-text').hidden], [true, true, false], '打了字：换成「AI 估算」');
    assert.equal(text(fid(sh.el, 'ql-ai-text')), 'AI 估算「一碗牛肉面」');
    assert.ok(byCls(fid(sh.el, 'ql-ai-text'), 'ic-spark'));
    assert.deepEqual(allCls(sh.el, 'ql-own').map(text), ['自己填「一碗牛肉面」'], '结果最下面只有「自己填」');
    // 点了：发一次，进行中写着、能停下；再点不发第二次
    const going = fid(sh.el, 'ql-ai-text').click();
    await settle(2);
    assert.equal(f.calls.length, 1);
    assert.equal(aiOn(sh), true);
    assert.equal(liveOf(sh), live, '还是那一个 role=status');
    assert.equal(text(live), '正在估算「一碗牛肉面」…');
    assert.ok(!live.contains(fid(sh.el, 'ql-ai-stop')), '「停下」不在 live 的那一句里');
    assert.equal(text(fid(sh.el, 'ql-ai-stop')), '停下');
    assert.deepEqual([fid(sh.el, 'ql-ai-text').attrs['aria-disabled'], fid(sh.el, 'ql-ai-label').attrs['aria-disabled']], ['true', 'true']);
    await fid(sh.el, 'ql-ai-text').click();
    assert.equal(f.calls.length, 1, '进行中再点不发');
    const { url, init, body } = f.calls[0];
    assert.equal(url, 'https://api.openai.com/v1/responses');
    assert.equal(init.headers.authorization, 'Bearer ' + KEY);
    assert.ok(!init.body.includes(KEY));
    assert.equal(body.model, 'gpt-5');
    assert.equal(body.text.format.name, 'food_nutrition');
    assert.ok(body.input[0].content.some(p => p.type === 'input_text' && p.text.includes('一碗牛肉面')));
    release();
    await going; await settle();
    // 详细面板：名字去掉了量词（量在「一份是」里）、1 份、每份、上面一条和这一份的数
    const lg = env.sheet();
    assert.notEqual(lg, sh);
    assert.equal(aiOn(sh), false, '快速记那一块收起来');
    assert.deepEqual(['lg-q', 'lg-sv', 'lg-kcal', 'lg-protein', 'lg-carbs', 'lg-fat', 'lg-serving'].map(k => fid(lg.el, k).value), ['牛肉面', '1', '560', '28', '72', '16', '一碗约 500 g']);
    const banner = byCls(lg.el, 'lg-ai');
    assert.equal(lg.el.children[0].children[0], banner, '在面板最上面');
    assert.equal(text(banner.querySelector('b')), 'AI 估算，数字是大概的');
    const sum = byCls(banner, 'lg-ai-sum');
    assert.equal(text(sum), `约${NB}560${NB}千卡 · 蛋白质${NB}28${NB}g · 碳水${NB}72${NB}g · 脂肪${NB}16${NB}g`, '要核对的数紧跟着写');
    assert.equal(fid(lg.el, 'lg-save').attrs['aria-describedby'], sum.id, '焦点在「添加」上时读屏也念这一份的数');
    assert.equal(sum.id, 'lg-ai-sum');
    assert.ok(!text(banner).includes('看一遍'), '不再有那句固定的说明');
    assert.equal(text(byCls(banner, 'lg-ai-note')), '按清汤牛肉面算', 'AI 的说明照写（只当文字）');
    assert.ok(!byCls(banner, 'lg-ai-more'), '打字估算没有认出的几样');
    assert.equal(byCls(lg.el, 'lg-food-est').hidden, true, '上面已经说了是估算的，不再说一遍');
    assert.equal(env.doc.activeElement, fid(lg.el, 'lg-save'));
    assert.equal(logOn(S(), TODAY).filter(e => e.title === '牛肉面').length, 0, '还没记');
    // 「取消」回来：说一句「还在」、给「看结果」；再点同一句也不再花一次钱
    lg.close();
    assert.equal(text(live), '刚才 AI 估算的还在。');
    assert.equal(text(fid(sh.el, 'ql-ai-open')), '看结果');
    await fid(sh.el, 'ql-ai-open').click();
    assert.equal(f.calls.length, 1);
    env.sheet().close();
    await fid(sh.el, 'ql-ai-text').click();
    await settle();
    assert.equal(f.calls.length, 1, '这次打开期间问过的不再问');
    const lg2 = env.sheet();
    assert.equal(fid(lg2.el, 'lg-kcal').value, '560');
    await fid(lg2.el, 'lg-save').click();
    assert.deepEqual([lg2.open, sh.open], [false, false], '添加以后两个面板都关');
    const e = logOn(S(), TODAY).find(x => x.title === '牛肉面');
    assert.deepEqual([e.meal, e.servings, e.kcal, e.protein, e.estimated, e.serving, e.recipeId], ['lunch', 1, 560, 28, true, '一碗约 500 g', null]);
    assert.ok(!JSON.stringify(S()).includes('按清汤牛肉面算'), 'AI 的说明不存');
    const food = foodOf(S(), '牛肉面');
    assert.deepEqual([food.per.kcal, food.serving, food.estimated], [560, '一碗约 500 g', true], '记进常吃的');
    assert.equal(foodOf(S(), '一碗牛肉面'), null, '名字不带「一碗」');
    // 下次：在「最近」里（写「约」），点「＋」就记上，不用 AI；打「一碗牛肉面」也找得到
    await settle();
    await fid(env.main, 'dv-log-dinner').click();
    const again = env.sheet();
    const row = allCls(again.el, 'ql-row').find(r => text(byCls(r, 'ql-name')) === '牛肉面');
    assert.equal(text(byCls(row, 'ql-meta')), `一碗约 500 g · 约${NB}560${NB}千卡`);
    await byCls(row, 'ql-add').click();
    assert.equal(logOn(S(), TODAY).filter(x => x.title === '牛肉面').length, 2);
    await type(fid(again.el, 'ql-q'), '一碗牛肉面');
    assert.ok(allCls(again.el, 'ql-name').some(n => text(n) === '牛肉面'));
    assert.equal(f.calls.length, 1);
  } finally { env.done(); }
});

test('拍营养标签：先查 key、再打开选图（拍照或相册）；照片压过再发（一张图、detail high），压的时候说「正在处理照片…」，照标签读的不算估算；拍一盘菜：认出的几样收起来，名字、多少能折行，没认出名字的焦点给名字框', async () => {
  const env = setup();
  try {
    let reply = answer(out({ name: '原味苏打饼干', serving: '1 包（30 g）', kcal: 140, protein: 2.5, carbs: 19, fat: 6, source: 'label', note: '' }));
    const f = fakeOpenAI((u, i) => reply(u, i));
    let unblock;
    const slow = (file) => new Promise(res => { unblock = () => res(fakeEncode(file)); });
    const main = env.mount(planView, { name: 'plan' }, { ai: { fetch: f, encodePhoto: slow, online: () => true } });
    await fid(main, 'dv-log-snack').click();
    const sh = env.sheet();
    await fid(sh.el, 'ql-ai-label').click();
    assert.equal(fid(sh.el, 'ql-file-label').clicks, 1, '打开系统的选图');
    assert.equal(fid(sh.el, 'ql-file-label').attrs.accept, 'image/*');
    assert.equal(f.calls.length, 0, '选好照片才发');
    const input = fid(sh.el, 'ql-file-label');
    input.files = [new Blob(['编的营养标签'], { type: 'image/png' })];
    const going = input.fire('change');
    await settle(2);
    assert.equal(text(liveOf(sh)), '正在处理照片…', '压照片的时候');
    assert.equal(f.calls.length, 0);
    unblock();
    await settle(2);
    assert.equal(f.calls.length, 1);
    await going; await settle();
    const parts = f.calls[0].body.input[0].content;
    const img = parts.find(p => p.type === 'input_image');
    assert.equal(img.detail, 'high');
    assert.equal(img.image_url, 'data:image/jpeg;base64,' + Buffer.from('JPEG:编的营养标签').toString('base64'), '压过的 JPEG');
    assert.match(f.calls[0].body.instructions, /照上面印的数读/);
    let lg = env.sheet();
    assert.equal(text(byCls(lg.el, 'lg-ai').querySelector('b')), '照营养标签读的，请对一下');
    assert.equal(text(byCls(lg.el, 'lg-ai-sum')), `140${NB}千卡 · 蛋白质${NB}2.5${NB}g · 碳水${NB}19${NB}g · 脂肪${NB}6${NB}g`, '照标签读的：不写「约」');
    assert.deepEqual(['lg-q', 'lg-kcal', 'lg-protein', 'lg-serving'].map(k => fid(lg.el, k).value), ['原味苏打饼干', '140', '2.5', '1 包（30 g）'], '名字用包装上印的');
    assert.ok(!byCls(lg.el, 'lg-ai-note'), '没说明不写');
    await fid(lg.el, 'lg-save').click();
    const e = logOn(S(), TODAY).find(x => x.title === '原味苏打饼干');
    assert.deepEqual([e.meal, e.kcal, e.estimated, e.serving], ['snack', 140, false, '1 包（30 g）'], '照标签读的：不算估算');
    assert.equal(foodOf(S(), '原味苏打饼干').estimated, false);
    // 拍一盘菜：认出的几样；AI 没给名字的，焦点给名字框、说一句
    await settle();
    await fid(env.main, 'dv-log-dinner').click();
    const sh2 = env.sheet();
    reply = answer(out({ name: '', serving: '这一盘', kcal: 820, protein: 30, carbs: 95, fat: 34, note: '油按两勺算',
      items: [{ name: '米饭', amount: '1 碗', kcal: 230 }, { name: 'Stir-fried bok choy with garlic and oyster sauce', amount: '约 100 g', kcal: 470 }, { name: '青菜', amount: '一小份', kcal: null }] }));
    unblock = null;
    await fid(sh2.el, 'ql-ai-photo').click();
    const pin = fid(sh2.el, 'ql-file-photo');
    pin.files = [new Blob(['编的一盘菜'], { type: 'image/png' })];
    const going2 = pin.fire('change');
    await settle(2); unblock(); await going2; await settle();
    assert.equal(f.calls.at(-1).body.input[0].content.find(p => p.type === 'input_image').detail, 'auto');
    lg = env.sheet();
    const banner = byCls(lg.el, 'lg-ai');
    assert.equal(text(banner.querySelector('b')), 'AI 估算，数字是大概的');
    assert.equal(text(byCls(banner, 'lg-ai-sum')), `约${NB}820${NB}千卡 · 蛋白质${NB}30${NB}g · 碳水${NB}95${NB}g · 脂肪${NB}34${NB}g`);
    assert.equal(text(byCls(banner, 'lg-ai-noname')), '没认出名字：在下面写一个。');
    const more = byCls(banner, 'lg-ai-more');
    assert.equal(more.tag, 'details', '认出的几样收起来（点了展开）');
    assert.equal(text(more.querySelector('summary')), '认出的 3 样');
    const lis = byCls(more, 'lg-ai-items').querySelectorAll('li');
    assert.deepEqual(lis.map(text), [`米饭 · 1 碗 · 约${NB}230${NB}千卡`, `Stir-fried bok choy with garlic and oyster sauce · 约 100 g · 约${NB}470${NB}千卡`, '青菜 · 一小份']);
    assert.deepEqual(allCls(lis[1], 'lg-nw').map(text), [`约${NB}470${NB}千卡`], '只有热量不折开：AI 写的长名字能折行');
    assert.equal(env.doc.activeElement, fid(lg.el, 'lg-q'));
    await fid(lg.el, 'lg-save').click();
    assert.equal(lg.open, true, '没写名字不能添加');
    await type(fid(lg.el, 'lg-q'), '红烧肉盖饭');
    await fid(lg.el, 'lg-save').click();
    const p = logOn(S(), TODAY).find(x => x.title === '红烧肉盖饭');
    assert.deepEqual([p.meal, p.kcal, p.estimated, p.serving], ['dinner', 820, true, '这一盘']);
    assert.ok(!JSON.stringify(S()).includes('JPEG:') && !JSON.stringify(S()).includes('油按两勺算'), '照片、AI 的说明都不存');
  } finally { env.done(); }
});

test('没填 key：点哪个都只说一句、给「去设置」（拍照前就说，不打开选图），什么也不发；去设置填好 key 回来，同一天同一顿的快速记里打的字还在', async () => {
  const env = setup({ key: '' });
  try {
    const f = fakeOpenAI(answer(out()));
    const sh = await env.quick(f);
    await fid(sh.el, 'ql-ai-photo').click();
    assert.equal(fid(sh.el, 'ql-file-photo').clicks || 0, 0, '不打开选图');
    assert.equal(text(liveOf(sh)), '要用 AI 估算，先在「设置 → AI 导入」里填 OpenAI 的 API key（和 AI 导入食谱用同一个）。');
    await type(fid(sh.el, 'ql-q'), '牛肉面');
    await fid(sh.el, 'ql-ai-text').click();
    assert.match(aiText(sh), /先在「设置 → AI 导入」里填/);
    assert.equal(f.calls.length, 0);
    await fid(sh.el, 'ql-ai-set').click();
    assert.equal(sh.open, false);
    assert.deepEqual(env.navs, ['/settings/ai']);
    // 填好 key 回来：同一天同一顿，打的字还在，点一下就估
    env.ctx.setLocal(aiPatch(env.ctx.local, { key: KEY }));
    const sh2 = await env.quick(f);
    assert.equal(fid(sh2.el, 'ql-q').value, '牛肉面');
    assert.equal(text(fid(sh2.el, 'ql-ai-text')), 'AI 估算「牛肉面」');
    await fid(sh2.el, 'ql-ai-text').click();
    await settle();
    assert.equal(f.calls.length, 1);
    env.sheet().close(); sh2.close();
    // 只用一次；别的一顿不带过去
    assert.equal(fid((await env.quick(f)).el, 'ql-q').value, '');
  } finally { env.done(); }
});

test('离线不发；停下、超时、key 不对（给「去设置」）、没认出标签（AI 说的为什么在结果最上面，跟着滚走）、不是吃的、照片打不开都在搜索框下面说一句，打的字不丢；关掉面板 = 停下', async () => {
  const env = setup();
  try {
    let reply = hang;
    const f = fakeOpenAI((u, i) => reply(u, i));
    const sh = await env.quick(f, { timeoutMs: 5000 });
    const q = fid(sh.el, 'ql-q');
    await type(q, '星巴克大杯拿铁');
    // 离线
    env.online = false;
    await fid(sh.el, 'ql-ai-text').click();
    assert.equal(aiText(sh), '现在没有网络：连上网再试。');
    assert.equal(f.calls.length, 0);
    env.online = true;
    // 停下
    const going = fid(sh.el, 'ql-ai-text').click();
    await settle(2);
    fid(sh.el, 'ql-ai-stop').focus();
    await fid(sh.el, 'ql-ai-stop').click();
    await going; await settle();
    assert.equal(aiText(sh), '已停下。');
    assert.equal(env.doc.activeElement, fid(sh.el, 'ql-ai-text'), '「停下」没了：焦点回到「AI 估算」');
    assert.equal(q.value, '星巴克大杯拿铁', '打的字不丢');
    assert.equal(fid(sh.el, 'ql-ai-text').attrs['aria-disabled'], undefined, '停下以后又能点');
    assert.ok(!fid(sh.el, 'ql-ai-retry'), '打字的不用「再试一次」：「AI 估算」就在上面');
    // 离线时点拍照：不打开选图
    await type(q, '');
    env.online = false;
    await fid(sh.el, 'ql-ai-label').click();
    assert.equal(fid(sh.el, 'ql-file-label').clicks || 0, 0, '离线不打开选图');
    env.online = true;
    // 超时（测试里给短的）
    sh.close();
    const sh2 = await env.quick(f, { timeoutMs: 30 });
    await type(fid(sh2.el, 'ql-q'), '星巴克大杯拿铁');
    await fid(sh2.el, 'ql-ai-text').click();
    await settle();
    assert.equal(aiText(sh2), '等了 60 秒还没好，先停下了：再试一次，或者换「便宜」的型号。');
    // key 不对：OpenAI 的原话不显示，给「去设置」
    reply = () => ({ status: 401, body: { error: { message: 'Incorrect API key provided: ' + KEY, code: 'invalid_api_key' } } });
    await fid(sh2.el, 'ql-ai-text').click();
    await settle();
    assert.equal(text(byCls(byCls(sh2.el, 'ql-ai'), 'f-err')), 'OpenAI 说这个 API key 不对（401）：在「设置 → AI 导入」里重新贴一次。');
    assert.equal(byCls(byCls(sh2.el, 'ql-ai'), 'f-err').attrs.role, 'alert');
    assert.ok(!aiText(sh2).includes('Incorrect') && !aiText(sh2).includes(KEY));
    assert.ok(fid(sh2.el, 'ql-ai-set'));
    // 拍营养标签、照片里没有标签：说一句；AI 说的为什么在结果最上面（不在吸顶的那一块里）
    await type(fid(sh2.el, 'ql-q'), '');
    reply = answer(out({ source: 'estimate', kcal: null, protein: null, carbs: null, fat: null, note: '这是一盘菜，没有营养标签' }));
    await fid(sh2.el, 'ql-ai-label').click();
    await pick(sh2.el, 'label', '编的照片');
    assert.equal(text(byCls(byCls(sh2.el, 'ql-ai'), 'f-err')), '照片里没认出营养标签：对准「营养成分表」再拍一张，或者用「拍一盘菜」。');
    const why = byCls(sh2.el, 'ql-ai-why');
    assert.equal(text(why), '这是一盘菜，没有营养标签');
    assert.ok(!byCls(sh2.el, 'ql-top').contains(why), '不钉在顶上');
    assert.equal(byCls(sh2.el, 'ql-list').children[0], why, '在结果最上面');
    assert.ok(!fid(sh2.el, 'ql-ai-set'), '不是设置的问题：不给「去设置」');
    assert.ok(!fid(sh2.el, 'ql-ai-retry'), '没认出标签：同一张再发也一样，不给「再试一次」');
    // 不是吃的
    reply = answer(out({ isFood: false, name: '', serving: '', kcal: null, protein: null, carbs: null, fat: null, note: '是一张风景照' }));
    await fid(sh2.el, 'ql-ai-photo').click();
    await pick(sh2.el, 'photo', '编的风景');
    assert.equal(text(byCls(byCls(sh2.el, 'ql-ai'), 'f-err')), '这看起来不是吃的或喝的。');
    assert.equal(text(byCls(sh2.el, 'ql-ai-why')), '是一张风景照');
    // 照片打不开：不发
    const before = f.calls.length;
    await fid(sh2.el, 'ql-ai-photo').click();
    await pick(sh2.el, 'photo', '坏的照片');
    assert.equal(aiText(sh2), '这张照片打不开（格式不认识或者太大了）：换一张。');
    const oldWhy = byCls(sh2.el, 'ql-ai-why');
    assert.ok(!oldWhy || oldWhy.hidden, '上一次的为什么收起来');
    assert.equal(f.calls.length, before);
    assert.equal(env.sheets.length, 1, '出错都不开详细面板');
    // 估算中关掉面板：请求停下
    reply = hang;
    await type(fid(sh2.el, 'ql-q'), '一碗粥');
    fid(sh2.el, 'ql-ai-text').click();
    await settle(2);
    const last = f.calls.at(-1);
    sh2.close();
    await settle();
    assert.equal(last.init.signal.aborted, true);
    assert.equal(env.sheets.length, 0, '关了以后结果不再打开面板');
    assert.equal(logOn(S(), TODAY).length, 1, '什么也没记');
  } finally { env.done(); }
});

test('照片不轻易丢：太频繁、超时、停下、断网了「再试一次」用同一张（不用重拍）；key 不对去设置，回来照片还在、能再试；看过的结果「取消」回来还能「看结果」', async () => {
  const env = setup();
  try {
    let reply = hang;
    const f = fakeOpenAI((u, i) => reply(u, i));
    const sh = await env.quick(f);
    await fid(sh.el, 'ql-ai-photo').click();
    await pick(sh.el, 'photo', '编的一盘菜');
    assert.equal(f.calls.length, 1);
    const image = f.calls[0].body.input[0].content.find(p => p.type === 'input_image').image_url;
    // 停下：「停下」没了，焦点给「再试一次」
    fid(sh.el, 'ql-ai-stop').focus();
    await fid(sh.el, 'ql-ai-stop').click();
    await settle();
    assert.equal(aiText(sh), '已停下。再试一次');
    assert.equal(env.doc.activeElement, fid(sh.el, 'ql-ai-retry'), '焦点给「再试一次」');
    // 太频繁：同一张再发，还是给「再试一次」
    reply = () => ({ status: 429, body: { error: { message: 'Rate limit reached', code: 'rate_limit_exceeded' } } });
    await fid(sh.el, 'ql-ai-retry').click();
    await settle();
    assert.equal(f.calls.length, 2);
    assert.equal(f.calls[1].body.input[0].content.find(p => p.type === 'input_image').image_url, image);
    assert.match(aiText(sh), /429/);
    assert.equal(text(fid(sh.el, 'ql-ai-retry')), '再试一次');
    // 断网：照样留着同一张
    env.online = false;
    await fid(sh.el, 'ql-ai-retry').click();
    await settle();
    assert.equal(aiText(sh), '现在没有网络：连上网再试。再试一次');
    assert.equal(f.calls.length, 2, '离线不发');
    env.online = true;
    reply = answer(out({ name: '卤肉饭', serving: '这一盘', kcal: 760, items: [{ name: '卤肉饭', amount: '1 碗', kcal: 600 }] }));
    await fid(sh.el, 'ql-ai-retry').click();
    await settle();
    assert.equal(f.calls.length, 3);
    assert.equal(f.calls[2].body.input[0].content.find(p => p.type === 'input_image').image_url, image, '同一张，不用重拍');
    assert.equal(fid(sh.el, 'ql-file-photo').clicks, 1, '没再打开选图');
    const lg = env.sheet();
    assert.equal(fid(lg.el, 'lg-q').value, '卤肉饭');
    // 不小心「取消」：结果还在
    lg.close();
    assert.equal(text(liveOf(sh)), '刚才 AI 估算的还在。');
    await fid(sh.el, 'ql-ai-open').click();
    assert.equal(fid(env.sheet().el, 'lg-kcal').value, '760');
    assert.equal(f.calls.length, 3, '不再花一次钱');
    env.sheet().close();
    // key 不对：去设置；回来同一天同一顿，照片还在，「再试一次」用它
    reply = () => ({ status: 401, body: { error: { message: 'Incorrect API key provided', code: 'invalid_api_key' } } });
    await fid(sh.el, 'ql-ai-label').click();
    await pick(sh.el, 'label', '编的营养标签');
    const labelImg = f.calls.at(-1).body.input[0].content.find(p => p.type === 'input_image').image_url;
    assert.ok(fid(sh.el, 'ql-ai-set') && !fid(sh.el, 'ql-ai-retry'), 'key 的问题：去设置（同一个 key 再试也一样）');
    await fid(sh.el, 'ql-ai-set').click();
    assert.equal(sh.open, false);
    const sh2 = await env.quick(f);
    assert.equal(text(liveOf(sh2)), '刚才的照片还在。');
    reply = answer(out({ name: '苏打饼干', serving: '1 包（30 g）', kcal: 140, source: 'label', note: '' }));
    await fid(sh2.el, 'ql-ai-retry').click();
    await settle();
    const lastCall = f.calls.at(-1);
    assert.equal(lastCall.body.input[0].content.find(p => p.type === 'input_image').image_url, labelImg);
    assert.equal(lastCall.body.input[0].content.find(p => p.type === 'input_image').detail, 'high', '还是营养标签');
    assert.equal(text(byCls(env.sheet().el, 'lg-ai').querySelector('b')), '照营养标签读的，请对一下');
    assert.ok(!JSON.stringify(S()).includes('JPEG:') && !JSON.stringify(state.getLocal()).includes('JPEG:'), '照片不进数据、不进本机设置');
  } finally { env.done(); }
});

test('三种语言：快速记的按钮、「AI 估算」、进行中、详细面板上面那一条；设置 → AI 导入说同一个 key 也用来估算营养，「会发什么」第一段说的是导入食谱', async () => {
  for (const [lang, want] of [
    ['zh-Hant-TW', { label: '拍營養標示', photo: '拍一盤菜', row: 'AI 估算「牛肉麵」', running: '正在估算「牛肉麵」…', banner: 'AI 估算，數字是大概的', labelBanner: '照營養標示讀的，請對一下', save: '新增', privacy: '行事曆', p1: '匯入食譜時，只有按「開始辨識」才傳送', again: '剛才 AI 估算的還在。', items: '認出的 2 樣' }],
    ['en', { label: 'Nutrition label', photo: 'Photo of a meal', row: 'Estimate “牛肉麵” with AI', running: 'Estimating “牛肉麵”…', banner: 'AI estimate: the numbers are approximate', labelBanner: 'Read from the nutrition label: please check', save: 'Add', privacy: 'Calendar → Log', p1: 'For recipe import, only when you tap “Start”', again: 'The last AI estimate is still here.', items: 'Found 2 items' }],
  ]) {
    const env = setup({ lang });
    try {
      let release;
      const f = fakeOpenAI(() => new Promise(res => { release = () => res(answer(out({ name: '牛肉麵' }))()); }));
      const sh = await env.quick(f);
      assert.deepEqual([text(fid(sh.el, 'ql-ai-label')), text(fid(sh.el, 'ql-ai-photo'))], [want.label, want.photo], lang);
      await type(fid(sh.el, 'ql-q'), '牛肉麵');
      assert.equal(text(fid(sh.el, 'ql-ai-text')), want.row);
      const going = fid(sh.el, 'ql-ai-text').click();
      await settle(2);
      assert.equal(text(byCls(sh.el, 'ai-status')), want.running);
      assert.ok(f.calls[0].body.instructions.includes(lang === 'en' ? 'English' : '繁體中文（台灣用語）'), 'serving、note 用界面的语言写');
      release(); await going; await settle();
      const lg = env.sheet();
      assert.equal(text(byCls(lg.el, 'lg-ai').querySelector('b')), want.banner);
      assert.equal(text(fid(lg.el, 'lg-save')), want.save);
      assert.equal(fid(lg.el, 'lg-q').value, '牛肉麵', '用户写的字不转');
      lg.close();
      assert.equal(text(liveOf(sh)), want.again);
      assert.equal(t('ai.food.itemsN', { n: 2 }), want.items);
      // 设置页
      const main = new Element('section');
      aiPage(main, {}, env.ctx, { fetch: f, online: () => true });
      assert.ok(text(byCls(main, 'ai-privacy')).includes(want.privacy), lang + ' privacy');
      assert.ok(text(byCls(main, 'ai-privacy')).includes(want.p1), lang + ' privacy1');
      assert.equal(t('ai.food.bannerLabel'), want.labelBanner);
    } finally { env.done(); }
  }
  const env = setup();
  try {
    const main = new Element('section');
    aiPage(main, {}, env.ctx, {});
    const privacy = text(byCls(main, 'ai-privacy'));
    for (const want of ['导入食谱时，只有点「开始识别」才发', '「AI 估算「…」」「拍营养标签」「拍一盘菜」', '打字时不发', '照片只用这一次，不存', '点「添加」才记']) assert.ok(privacy.includes(want), want);
    assert.match(text(byCls(main, 'ai-lead')), /记饮食时也用它估算吃的东西的热量和营养素/);
  } finally { env.done(); }
});

test('等 AI 的时候点了别的一行、详细面板还开着：估算好了不再盖一层上去，搜索框下面说「AI 估算好了。」；在那个面板上「添加」了快速记也不关，点「看结果」再打开', async () => {
  const env = setup();
  try {
    let release;
    const f = fakeOpenAI(() => new Promise(res => { release = () => res(answer(out())()); }));
    const sh = await env.quick(f);
    await type(fid(sh.el, 'ql-q'), '牛肉面套餐');
    const going = fid(sh.el, 'ql-ai-text').click();
    await settle(2);
    await fid(sh.el, 'ql-own').click();
    const own = env.sheet();
    assert.equal(fid(own.el, 'lg-q').value, '牛肉面套餐');
    release(); await going; await settle();
    assert.equal(env.sheet(), own, '不盖一层上去');
    assert.equal(env.sheets.length, 2);
    assert.equal(text(liveOf(sh)), 'AI 估算好了。');
    // 在那个面板上「添加」：快速记不关（结果还没看）
    await type(fid(own.el, 'lg-kcal'), '300');
    await fid(own.el, 'lg-save').click();
    assert.deepEqual([own.open, sh.open], [false, true], '快速记留着');
    assert.ok(logOn(S(), TODAY).some(x => x.title === '牛肉面套餐' && x.kcal === 300));
    await fid(sh.el, 'ql-ai-open').click();
    const lg = env.sheet();
    assert.ok(byCls(lg.el, 'lg-ai'));
    assert.equal(fid(lg.el, 'lg-kcal').value, '560');
    assert.equal(aiOn(sh), false);
    assert.equal(f.calls.length, 1);
    // 看过了：再在别的面板上「添加」就照常两个都关
    lg.close();
    await type(fid(sh.el, 'ql-q'), '');
    const row = allCls(sh.el, 'ql-row').find(r => text(byCls(r, 'ql-name')) === '拿铁');
    await byCls(row, 'ql-open').click();
    await fid(env.sheet().el, 'lg-save').click();
    assert.equal(sh.open, false);
  } finally { env.done(); }
});

test('等 AI 的时候在别的一行的面板上「添加」：快速记不关，估算好了照常打开结果', async () => {
  const env = setup();
  try {
    let release;
    const f = fakeOpenAI(() => new Promise(res => { release = () => res(answer(out())()); }));
    const sh = await env.quick(f);
    await type(fid(sh.el, 'ql-q'), '牛肉面');
    const going = fid(sh.el, 'ql-ai-text').click();
    await settle(2);
    await type(fid(sh.el, 'ql-q'), '');
    const row = allCls(sh.el, 'ql-row').find(r => text(byCls(r, 'ql-name')) === '拿铁');
    await byCls(row, 'ql-open').click();
    await fid(env.sheet().el, 'lg-save').click();
    assert.equal(sh.open, true, '还在估算：快速记留着');
    assert.equal(text(liveOf(sh)), '正在估算「牛肉面」…');
    release(); await going; await settle();
    assert.ok(byCls(env.sheet().el, 'lg-ai'), '好了照常打开');
  } finally { env.done(); }
});

test('出错的那句说的是刚才那句话：改了搜索框里的字就收起来（AI 说的为什么也是）；「AI 估算好了」不收', async () => {
  const env = setup();
  try {
    const f = fakeOpenAI(answer(out({ isFood: false, name: '', serving: '', kcal: null, protein: null, carbs: null, fat: null, note: '是一张桌子' })));
    const sh = await env.quick(f);
    await type(fid(sh.el, 'ql-q'), '桌子');
    await fid(sh.el, 'ql-ai-text').click();
    await settle();
    assert.equal(aiText(sh), '这看起来不是吃的或喝的。');
    assert.equal(byCls(sh.el, 'ql-ai-why').hidden, false);
    await type(fid(sh.el, 'ql-q'), '桌子上的蛋糕');
    assert.equal(aiOn(sh), false);
    assert.equal(text(liveOf(sh)), '');
    assert.ok(!byCls(sh.el, 'ql-list').contains(byCls(sh.el, 'ql-ai-why')) || byCls(sh.el, 'ql-ai-why').hidden);
    assert.equal(fid(sh.el, 'ql-q').value, '桌子上的蛋糕');
  } finally { env.done(); }
});

test('「去设置」那个按钮的点按区域不小于 44 px（不在 .link-btn 的 44 px 上改小）', () => {
  const css = fs.readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
  const rules = [...css.matchAll(/([^{}]*\.ql-ai[^{}]*)\{([^}]*)\}/g)].filter(m => /link-btn|ql-ai-set|ql-ai-retry/.test(m[1]));
  assert.ok(rules.length, '有这一条');
  for (const m of rules) assert.doesNotMatch(m[2], /min-height:\s*(?:[0-3]\d|4[0-3])px/, m[1]);
});
