// AI 导入在页面上（第 17 步，假 DOM + 真的 state.js；OpenAI 是假的 fetch，key 是编的 sk-test-…，截图是编出来的字节、压缩用假的）：
// 设置 → AI 导入（key 只存进本机设置、不进数据 / 备份 / 别的存储；显示 / 隐藏；删除先问；准 / 便宜 / 自己写；从账户里挑；试一下）；
// 「食谱」页的「AI 导入」：贴文字 + 两张截图 →（假的）OpenAI → 新建食谱的编辑页预填好、上面「AI 导入的，请核对」和拿不准的地方、重复的提醒、
// 截图能当成品图，点「保存」才存；停下、超时、离线、key 不对、不是食谱都说一句（滚到看得见），贴的东西不丢；没填 key 去设置；已经有没保存的新食谱、
// 双栏右栏开着的编辑页改了没保存都在发之前问；草稿只拿做出它的那次导入的截图；分享出来的那一句贴进文字框也按链接读
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as recipesView from '../src/views/recipes.js';
import * as editView from '../src/views/recipeEdit.js';
import * as settings from '../src/views/settings.js';
import { aiPage } from '../src/views/aiSettings.js';
import * as state from '../src/core/state.js';
import { live } from '../src/core/store.js';
import { aiPatch } from '../src/core/aiImport.js';
import { buildBackup } from '../src/core/backup.js';
import { syncCode } from '../src/core/sync.js';
import { importShots, clearImport } from '../src/ui/aiImport.js';
import { memoryStore } from '../src/core/blobStore.js';
import { PhotoError } from '../src/ui/photo.js';
import { setLang, t } from '../src/i18n.js';
import { Element, all, find, installDom, fakeStorage } from './helpers/dom.mjs';

const KEY = 'sk-test-' + 'Zy9Xw8Vu'.repeat(4);
const settle = async (n = 10) => { for (let i = 0; i < n; i++) await new Promise(r => setTimeout(r, 0)); };
const cls = (el, c) => (el.className || el.attrs.class || '').split(' ').includes(c);
const byCls = (root, c) => find(root, el => cls(el, c));
const allCls = (root, c) => all(root, el => cls(el, c));
const fid = (root, f) => root.querySelector(`[data-fid="${f}"]`);
const text = (el) => (el ? el.textContent : null);
const S = () => state.getState();

/** 假的 OpenAI：记下每次的地址和参数；reply(url, init) → { status, body }，或者返回一直不回答的 Promise */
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
const recipeOut = (over = {}) => ({
  isRecipe: true, name: '红烧肉', servings: 3,
  ingredients: [
    { name: '盐', qty: null, unit: '', note: '少许（腌肉）', optional: false },
    { name: '五花肉', qty: 500, unit: 'g', note: '切块', optional: false },
    { name: '冰糖', qty: 20, unit: 'g', note: '', optional: false },
    { name: '盐', qty: 2, unit: 'g', note: '调味', optional: false },
    { name: '香菜', qty: null, unit: '', note: '', optional: true },
  ],
  steps: ['五花肉切块焯水', '炒糖色，下肉翻炒', '加水小火炖 1 小时'], tags: { cuisine: ['川菜'], style: ['下饭'] }, source: null,
  warnings: ['第 2 张截图下面被截断了，冰糖的用量是猜不出来的'], ...over });
const answer = (obj) => () => ({ status: 200, body: { id: 'resp_test', status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(obj) }] }] } });
/** 假的压缩：「解码」出来压成 'JPEG:' + 原文（不同的截图 → 不同的 sha256）；开头是「坏」的抛 decode */
/** 假的 canvas（第 22 步：截图当成品图时也自动裁成 4:3）：打开的都是 1200×1600 的截图，像素是一个颜色 → 横的 4:3 在正中间 */
const cropKit = { supported: () => true, open: async () => ({ source: 'shot', w: 1200, h: 1600, close() {} }), shrink: (img) => img,
  pixels: () => ({ data: new Uint8ClampedArray(84 * 112 * 4).fill(200), w: 84, h: 112 }), draw() {},
  bake: async (img, edit) => ({ blob: new Blob(['BAKED:' + JSON.stringify(edit.crop)], { type: 'image/jpeg' }), w: Math.round(edit.crop.w), h: Math.round(edit.crop.h) }) };
const fakeEncode = async (file) => {
  const s = await file.text();
  if (s.startsWith('坏')) throw new PhotoError('decode');
  return { blob: new Blob(['JPEG:' + s], { type: 'image/jpeg' }), w: 1200, h: 1600 };
};

/** 假 ctx（照 app.js；面板记下内容和按钮，不开真的 <dialog>）；本机存储是假的（state.js 和编辑页的草稿用同一个） */
function setup({ lang = 'zh-Hans', key = KEY } = {}) {
  const dom = installDom();
  setLang(lang);
  const storage = fakeStorage();
  state.load({ storage });
  clearImport();
  if (key) state.setLocal(aiPatch(state.getLocal(), { key }));
  const blobs = memoryStore();
  const realCreate = URL.createObjectURL, realRevoke = URL.revokeObjectURL;
  const urls = { made: 0, revoked: new Set() };
  URL.createObjectURL = () => 'blob:test/' + (++urls.made);
  URL.revokeObjectURL = (u) => { urls.revoked.add(u); };
  const env = { ...dom, storage, blobs, urls, toasts: [], navs: [], navOpts: [], confirms: [], answer: true, sheets: [], handle: null, hashes: [] };
  const ctx = env.ctx = {
    t, lang: () => lang, layout: () => 'phone',
    get state() { return S(); }, get local() { return state.getLocal(); }, setLocal: (p) => state.setLocal(p),
    mutate: (fn, o) => state.mutate(fn, o),
    toast: (msg, o = {}) => env.toasts.push({ msg, ...o }),
    confirm: async (o) => { env.confirms.push(o); return env.answer; },
    navigate: (p, o) => { env.navOpts.push(o || {}); return env.navs.push(o && o.replace ? 'replace:' + p : p); }, back: (p) => env.navs.push('back:' + p), backLabel: (f) => f,
    replaceHash: (p) => env.hashes.push(p), guard: () => {}, on: () => () => {},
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
    photos: {
      put: (b) => blobs.putBlob(b), local: async (sha) => { const r = await blobs.getBlob(sha); return r ? r.blob : null; },
      canFetch: () => false, fetch: async () => null, discard: async (sha) => blobs.deleteBlob(sha), usage: () => blobs.usage(),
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
  env.sheet = () => env.sheets.at(-1);
  env.done = () => { const h = env.handle; env.handle = null; if (h && h.cleanup) h.cleanup(); off(); clearImport(); URL.createObjectURL = realCreate; URL.revokeObjectURL = realRevoke; setLang('zh-Hans'); dom.restore(); };
  return env;
}
const type = async (el, value) => { el.value = value; await el.fire('input'); };
const change = async (el, value) => { el.value = value; await el.fire('input'); await el.fire('change'); };
/** 选截图：系统的选图给几个文件 */
async function pick(sheetEl, names) {
  const input = fid(sheetEl, 'ai-file');
  input.files = names.map(n => new Blob([n], { type: 'image/png' }));
  await input.fire('change');
  await settle();
}
const shotImgs = (el) => all(byCls(el, 'ai-shots'), x => x.tag === 'img');

test('设置 → AI 导入：key 只存进本机设置（不进数据、备份、同步码、别的存储），显示 / 隐藏、不像 key 的不存、删除先问；准 / 便宜 / 自己写；从账户里挑；试一下', async () => {
  const env = setup({ key: '' });
  try {
    const f = fakeOpenAI((url) => url.endsWith('/models') ? { status: 200, body: { data: [{ id: 'gpt-5' }, { id: 'whisper-1' }, { id: 'gpt-5.1' }, { id: 'gpt-4.1-mini' }] } }
      : url.endsWith('/models/gpt-5.1') ? { status: 401, body: { error: { message: 'Incorrect API key provided: ' + KEY } } }
      : { status: 200, body: { id: decodeURIComponent(url.split('/').pop()), object: 'model' } });
    const main = new Element('section');
    const h = aiPage(main, { name: 'settings', sub: 'ai' }, env.ctx, { fetch: f, online: () => true });
    assert.equal(text(main.querySelector('h1')), 'AI 导入');
    assert.deepEqual(main.querySelectorAll('h2').map(text), ['OpenAI API key', '型号', '会发什么']);
    const keyIn = fid(main, 'ai-key');
    assert.deepEqual([keyIn.attrs.type, keyIn.value, keyIn.attrs.autocomplete], ['password', '', 'off']);
    assert.equal(text(byCls(main, 'ai-key-status')), '还没填');
    assert.equal(fid(main, 'ai-del').hidden, true);
    // 会发什么：发给谁、花谁的钱、设花费上限、要核对
    const privacy = text(byCls(main, 'ai-privacy'));
    for (const want of ['api.openai.com', '不经过别的服务器', '你自己的 key', '每月花费上限', 'store: false', '核对']) assert.ok(privacy.includes(want), want);
    // 试一下：还没填 key
    await fid(main, 'ai-test').click();
    assert.equal(text(byCls(main, 'ai-test-out')), '还没填 OpenAI 的 API key：先在上面填。', '就在这一页上：不说「去设置」');
    const safe = text(byCls(main, 'ai-key-safe'));
    for (const want of ['受限的 key', 'Models 的 Read', 'Responses 的 Write', '花费上限', '同一个网址（github.io）下的别的网页也读得到']) assert.ok(safe.includes(want), want);
    assert.equal(f.calls.length, 0);
    // 不像 key 的不存
    await change(keyIn, 'github_pat_abc');
    assert.equal(text(keyIn.parent.parent.querySelector('.f-err')), '这看起来不是 OpenAI 的 API key（应该以 sk- 开头）。');
    assert.equal(env.ctx.local.ai, null);
    // 贴好 key：存进本机设置（前后的空格去掉）
    await change(keyIn, '  ' + KEY + '\n');
    assert.deepEqual(env.ctx.local.ai, { key: KEY, preset: 'accurate', model: 'gpt-5' });
    assert.equal(keyIn.value, KEY);
    assert.equal(text(byCls(main, 'ai-key-status')), '已保存在这台设备上');
    assert.equal(fid(main, 'ai-del').hidden, false);
    assert.equal(JSON.parse(env.storage.getItem('picknest.local')).ai.key, KEY, '存在 picknest.local');
    // 不进数据、不进备份、不进同步码、不在别的存储键里
    env.ctx.mutate(s => { s.settings.note = 'x'; });
    assert.ok(!JSON.stringify(S()).includes(KEY), '不在数据里');
    assert.ok(!buildBackup(S()).includes(KEY), '不在备份里');
    assert.ok(!syncCode('someone/pick-nest-data', 'github_pat_test').includes(KEY));
    for (const [k, v] of env.storage.m) if (k !== 'picknest.local') assert.ok(!v.includes(KEY), k);
    assert.ok(!all(main, el => el.tag !== 'input').some(el => (el._text || '').includes(KEY) || Object.values(el.attrs).some(a => String(a).includes(KEY))), '页面上只在密码框里');
    // 显示 / 隐藏
    const eye = fid(main, 'ai-eye');
    await eye.click();
    assert.deepEqual([keyIn.attrs.type, eye.attrs['aria-pressed'], text(eye)], ['text', 'true', '隐藏']);
    await eye.click();
    assert.deepEqual([keyIn.attrs.type, eye.attrs['aria-pressed'], text(eye)], ['password', 'false', '显示']);
    // 型号：准（默认）→ 便宜 → 自己写
    const presets = () => ['accurate', 'cheap', 'custom'].map(p => fid(main, 'ai-preset-' + p).attrs['aria-pressed']);
    assert.deepEqual(presets(), ['true', 'false', 'false']);
    assert.equal(text(byCls(main, 'ai-about')), 'gpt-5：认得准，慢一点、贵一点。');
    assert.equal(fid(main, 'ai-model').parent.hidden, true, '「自己写」以外不显示型号的输入框');
    await fid(main, 'ai-preset-cheap').click();
    assert.deepEqual([presets(), env.ctx.local.ai.model, text(byCls(main, 'ai-about'))], [['false', 'true', 'false'], 'gpt-5-mini', 'gpt-5-mini：便宜、快一些，乱的截图可能认错。']);
    await fid(main, 'ai-preset-custom').click();
    const modelIn = fid(main, 'ai-model');
    assert.deepEqual([presets(), modelIn.parent.hidden, modelIn.value, env.doc.activeElement === modelIn], [['false', 'false', 'true'], false, 'gpt-5-mini', true], '从现在用的那个开始改');
    await change(modelIn, 'gpt 5!');
    assert.equal(text(modelIn.parent.querySelector('.f-err')), '型号 id 只能有字母、数字和 . _ - :');
    assert.equal(env.ctx.local.ai.model, 'gpt-5-mini', '写得不对的不存');
    await change(modelIn, 'gpt-4.1-mini');
    assert.deepEqual(env.ctx.local.ai, { key: KEY, preset: 'custom', model: 'gpt-4.1-mini' });
    // 试一下：GET /v1/models/<id>，只有 Authorization 里有 key
    await fid(main, 'ai-test').click();
    await settle();
    assert.equal(text(byCls(main, 'ai-test-out')), '能用：key 没问题，型号 gpt-4.1-mini 能用。');
    assert.deepEqual([f.calls[0].url, f.calls[0].init.method, f.calls[0].init.headers], ['https://api.openai.com/v1/models/gpt-4.1-mini', 'GET', { authorization: 'Bearer ' + KEY }]);
    // 从账户里挑：只列能导入食谱的，按名字排；点一个就用它
    await fid(main, 'ai-pick').click();
    await settle();
    const sh = env.sheet();
    assert.equal(sh.title, '这个 key 能用的型号');
    assert.deepEqual(allCls(sh.el, 'ai-pick-id').map(text), ['gpt-4.1-mini', 'gpt-5', 'gpt-5.1']);
    assert.equal(fid(sh.el, 'ai-pick-gpt-4.1-mini').attrs['aria-current'], 'true');
    await fid(sh.el, 'ai-pick-gpt-5.1').click();
    assert.equal(sh.open, false);
    assert.deepEqual([env.ctx.local.ai.model, modelIn.value], ['gpt-5.1', 'gpt-5.1']);
    // 试一下出错：说人话，不带 OpenAI 的原话（里面有 key）
    await fid(main, 'ai-test').click();
    await settle();
    const out = text(byCls(main, 'ai-test-out'));
    assert.equal(out, 'OpenAI 说这个 API key 不对（401）：在上面重新贴一次。');
    // 设置首页：写着用的型号（不写 key）
    const home = new Element('section');
    settings.render(home, { name: 'settings' }, { ...env.ctx, build: 'picknest-test', sync: { status: () => ({ on: false }) } });
    assert.equal(text(byCls(home.querySelector('#set-ai'), 'group-foot')), '型号：gpt-5.1');
    assert.ok(!JSON.stringify(home, (k, v) => (k === 'parent' ? undefined : v)).includes(KEY));
    // 删除：先问（会删东西的焦点先给「取消」），删了是空的
    env.answer = false;
    await fid(main, 'ai-del').click();
    await settle();
    assert.equal(env.confirms.at(-1).danger, true);
    assert.equal(env.ctx.local.ai.key, KEY, '点了取消不删');
    env.answer = true;
    await fid(main, 'ai-del').click();
    await settle();
    assert.deepEqual([env.ctx.local.ai.key, keyIn.value, text(byCls(main, 'ai-key-status')), fid(main, 'ai-del').hidden], ['', '', '已删除 API key', true]);
    assert.ok(!env.storage.getItem('picknest.local').includes(KEY));
    h.cleanup();
  } finally { env.done(); }
});

test('AI 导入：贴文字、选两张截图 → 假的 OpenAI → 新建食谱的编辑页预填好（排好的食材、拿不准的地方、重复的提醒），什么也没存，点「保存」才存', async () => {
  const env = setup();
  try {
    const f = fakeOpenAI(answer(recipeOut()));
    const deps = { storage: env.storage, ai: { fetch: f, encodePhoto: fakeEncode, online: () => true } };
    const main = env.mount(recipesView, { name: 'recipes' }, deps);
    assert.deepEqual(byCls(main, 'toolbar').querySelectorAll('.tb-btn').filter(b => !b.hidden).map(text), ['AI 导入', '新建食谱'], '「新建食谱」旁边（还没有食谱时没有「食材替换」）');
    await fid(main, 'rcp-ai').click();
    const sh = env.sheet();
    assert.equal(sh.title, 'AI 导入食谱');
    const ta = fid(sh.el, 'ai-text');
    assert.equal(env.doc.activeElement, ta);
    await type(ta, '家常红烧肉🔥 五花肉500g 冰糖20g 盐少许\n#家常菜');
    // 截图：一次选三张，一张打不开；去掉一张；缩略图是 object URL、读屏念「第 n 张截图」
    await pick(sh.el, ['截图一', '坏的', '截图二']);
    assert.equal(shotImgs(sh.el).length, 2);
    assert.deepEqual(shotImgs(sh.el).map(i => i.attrs.alt), ['第 1 张截图', '第 2 张截图']);
    assert.ok(shotImgs(sh.el).every(i => /^blob:test\//.test(i.attrs.src)));
    assert.equal(text(byCls(sh.el, 'ai-shot-msg')), '有 1 张打不开（格式不认识或者太大了）。');
    await pick(sh.el, ['截图三']);
    assert.equal(shotImgs(sh.el).length, 3);
    const xs = allCls(sh.el, 'ai-shot-x');
    assert.equal(xs[1].attrs['aria-label'], '去掉第 2 张截图');
    await xs[1].click();
    assert.equal(shotImgs(sh.el).length, 2);
    assert.equal(text(byCls(sh.el, 'ai-send')), '会发给 OpenAI（gpt-5），用你的 key。');
    // 开始识别
    await fid(sh.el, 'ai-go').click();
    await settle();
    assert.equal(f.calls.length, 1);
    const { url, init, body } = f.calls[0];
    assert.equal(url, 'https://api.openai.com/v1/responses');
    assert.equal(init.headers.authorization, 'Bearer ' + KEY);
    assert.ok(!init.body.includes(KEY));
    const parts = body.input[0].content;
    assert.ok(parts.some(p => p.type === 'input_text' && p.text.includes('五花肉500g 冰糖20g 盐少许')));
    const imgs = parts.filter(p => p.type === 'input_image').map(p => Buffer.from(p.image_url.split(',')[1], 'base64').toString());
    assert.deepEqual(imgs, ['JPEG:截图一', 'JPEG:截图三'], '发的是压缩过的、按显示的顺序');
    assert.ok(parts.filter(p => p.type === 'input_image').every(p => p.image_url.startsWith('data:image/jpeg;base64,') && p.detail === 'auto'));
    assert.equal(body.tools, undefined);
    // 面板关了，打开新建食谱（带一次性的记号）；什么也没存
    assert.equal(sh.open, false);
    const nav = env.navs.at(-1);
    assert.match(nav, /^\/r\/new\?ai=[a-z0-9]+$/);
    assert.equal(live(S(), 'recipes').length, 0, '没有自动保存');
    const ed = env.mount(editView, { name: 'recipeEdit', sub: 'new', query: { ai: nav.split('=')[1] } }, { storage: env.storage, photoKit: cropKit });
    assert.deepEqual(env.hashes, ['/r/new'], '地址换回 #/r/new');
    const banner = byCls(ed, 're-ai');
    assert.equal(text(banner.querySelector('b')), 'AI 导入的，请核对');
    assert.deepEqual(all(byCls(banner, 're-ai-warn'), el => el.tag === 'li').map(text), ['第 2 张截图下面被截断了，冰糖的用量是猜不出来的']);
    assert.ok(!byCls(ed, 're-draft'), '不是「接着上次的草稿」那一条');
    assert.equal(fid(ed, 're-name').value, '红烧肉');
    assert.equal(fid(ed, 're-sv').value, '3');
    const rows = allCls(ed, 're-row');
    const val = (row, k) => row.querySelector('.re-' + k).value;
    assert.deepEqual(rows.map(r => [val(r, 'name'), val(r, 'qty'), val(r, 'unit'), val(r, 'note')]),
      [['五花肉', '500', 'g', '切块'], ['香菜', '', '', ''], ['盐', '', '', '少许（腌肉）'], ['冰糖', '20', 'g', ''], ['盐', '2', 'g', '调味']], '按类别排好：肉 → 蔬果 → 调料');
    assert.equal(rows[1].querySelector('.re-opt').attrs['aria-pressed'], 'true', '可选');
    assert.equal(text(byCls(rows[4], 're-dup-msg')), '这道菜里已经有「盐」了', '重复的照样提醒（只提醒后面那一行）');
    assert.ok(!byCls(rows[2], 're-dup'));
    assert.equal(fid(ed, 're-steps').value, '1. 五花肉切块焯水\n2. 炒糖色，下肉翻炒\n3. 加水小火炖 1 小时');
    assert.equal(fid(ed, 're-source').value, '');
    const pressed = allCls(ed, 're-tag').filter(b => b.attrs['aria-pressed'] === 'true').map(text);
    assert.deepEqual(pressed, ['川菜', '下饭'], '对上了预设');
    // 另存成草稿（App 被关掉也不丢），带着拿不准的地方
    const d = JSON.parse(env.storage.getItem('picknest.draft.recipe.new'));
    assert.deepEqual(Object.keys(d.ai).sort(), ['id', 'more', 'warnings']);
    assert.deepEqual([d.ai.warnings, d.ai.more], [['第 2 张截图下面被截断了，冰糖的用量是猜不出来的'], 0]);
    assert.match(d.ai.id, /^ai[a-z0-9]+$/, '哪一次导入的：截图按它拿、保存了按它清');
    assert.equal(importShots(d.ai.id).length, 2);
    assert.deepEqual(importShots('ai_other'), []);
    assert.equal(d.w.name, '红烧肉');
    // 截图当成品图：默认不选；点第 2 张
    assert.equal(fid(ed, 're-photo-add') !== null, true);
    const shotBtns = allCls(ed, 're-ai-shot');
    assert.deepEqual(shotBtns.map(b => b.attrs['aria-label']), ['用第 1 张截图当成品图', '用第 2 张截图当成品图']);
    await shotBtns[1].click();
    await settle();
    assert.ok(fid(ed, 're-photo-replace'), '换上了');
    env.handle.flush();
    const shotPhoto = JSON.parse(env.storage.getItem(editView.DRAFT_PREFIX + 'new')).w.photo;
    assert.deepEqual([shotPhoto.orig.w, shotPhoto.orig.h, shotPhoto.w, shotPhoto.h, shotPhoto.edit.auto, shotPhoto.edit.aspect], [1200, 1600, 1200, 900, true, 'r4x3'], '截图也自动裁成横的 4:3，截图本身是原图');
    assert.deepEqual(shotPhoto.edit.crop, { x: 0, y: 350, w: 1200, h: 900 }, '一个颜色：正中间');
    assert.equal(byCls(ed, 're-photo-orig-text').textContent, '已自动裁成 4:3');
    assert.ok(!byCls(ed, 're-ai-shots'));
    assert.equal(live(S(), 'recipes').length, 0, '还是没存');
    // 关掉再打开（另存的草稿）：横幅照样在
    env.mount(editView, { name: 'recipeEdit', sub: 'new', query: {} }, { storage: env.storage });
    assert.equal(text(byCls(env.main, 're-ai').querySelector('b')), 'AI 导入的，请核对');
    // 保存：才变成一道食谱；贴的东西清掉
    await fid(env.main, 're-save').click();
    await settle();
    const saved = live(S(), 'recipes');
    assert.equal(saved.length, 1);
    assert.deepEqual([saved[0].name, saved[0].servings, saved[0].ings.map(g => g.name), saved[0].tags, saved[0].note],
      ['红烧肉', 3, ['五花肉', '香菜', '盐', '冰糖', '盐'], { cuisine: ['#sichuan'], style: ['#withRice'] }, '']);
    const blob = await env.blobs.getBlob(saved[0].photo.orig.sha256);
    assert.equal(await blob.blob.text(), 'JPEG:截图三', '原图是选的那张截图（不再压一次），显示的是自动裁的 4:3');
    assert.equal(env.storage.getItem('picknest.draft.recipe.new'), null);
    assert.deepEqual(importShots(d.ai.id), [], '存好了：那次的截图不用再留着');
    assert.ok(!JSON.stringify(S()).includes(KEY));
  } finally { env.done(); }
});

test('AI 导入：停下、超时、离线、key 不对、不是食谱都说一句，贴的东西不丢（关了面板再打开还在）；没填 key 去设置；已经有没保存的新食谱先问', async () => {
  const env = setup();
  try {
    let reply = hang, isOnline = true;
    env.revealed = [];
    Element.prototype.scrollIntoView = function () { env.revealed.push(this); };
    const f = fakeOpenAI((u, i) => reply(u, i));
    const deps = { storage: env.storage, ai: { fetch: f, encodePhoto: fakeEncode, online: () => isOnline, timeoutMs: 40 } };
    const main = env.mount(recipesView, { name: 'recipes' }, deps);
    await fid(main, 'rcp-ai').click();
    let sh = env.sheet();
    const errText = () => text(byCls(sh.el, 'ai-err'));
    // 什么都没给
    await fid(sh.el, 'ai-go').click();
    assert.equal(errText(), '贴一段文字、选截图或视频，或者贴一个链接。');
    assert.equal(f.calls.length, 0);
    await type(fid(sh.el, 'ai-text'), '番茄炒蛋：番茄 2 个、鸡蛋 3 个');
    await type(fid(sh.el, 'ai-url'), 'example.com/x');
    await fid(sh.el, 'ai-go').click();
    assert.equal(errText(), '链接要以 http:// 或 https:// 开头。');
    await type(fid(sh.el, 'ai-url'), '');
    // 离线：不发
    isOnline = false;
    await fid(sh.el, 'ai-go').click();
    await settle();
    assert.equal(errText(), '现在没有网络：连上网再试。贴的东西都还在。');
    assert.equal(f.calls.length, 0);
    isOnline = true;
    // 识别中：写着「正在识别…」，输入框不能动；「停下」中断
    deps.ai.timeoutMs = 5000;
    const going = fid(sh.el, 'ai-go').click();
    await settle(2);
    assert.equal(text(byCls(sh.el, 'ai-status')), '正在识别…一般要半分钟到一分钟。');
    assert.deepEqual([fid(sh.el, 'ai-text').disabled, fid(sh.el, 'ai-go').attrs['aria-disabled'], text(fid(sh.el, 'ai-cancel'))], [true, 'true', '停下']);
    await fid(sh.el, 'ai-cancel').click();
    await going; await settle();
    assert.equal(f.calls[0].init.signal.aborted, true);
    assert.equal(errText(), '已停下。贴的东西都还在。');
    assert.deepEqual([fid(sh.el, 'ai-text').disabled, fid(sh.el, 'ai-text').value, text(fid(sh.el, 'ai-cancel')), sh.open], [false, '番茄炒蛋：番茄 2 个、鸡蛋 3 个', '关闭', true]);
    // 超时（这里 40 ms）
    deps.ai.timeoutMs = 40;
    await fid(sh.el, 'ai-go').click();
    await new Promise(r => setTimeout(r, 80)); await settle();
    assert.equal(errText(), '等了 90 秒还没好，先停下了：再试一次，或者少选几张截图、换「便宜」的型号。');
    // key 不对：给「去设置」
    reply = () => ({ status: 401, body: { error: { message: 'Incorrect API key provided: ' + KEY } } });
    await fid(sh.el, 'ai-go').click(); await settle();
    assert.ok(errText().startsWith('OpenAI 说这个 API key 不对（401）'));
    assert.ok(env.revealed.includes(byCls(sh.el, 'ai-err')), '出错的那一块滚到看得见（手机上截图多了在屏幕外面）');
    assert.ok(env.revealed.includes(byCls(sh.el, 'ai-status')), '「正在识别…」也是');
    assert.ok(!errText().includes(KEY));
    assert.ok(fid(sh.el, 'ai-go-set'));
    // 不是食谱：写上 AI 说的为什么
    reply = answer(recipeOut({ isRecipe: false, name: '', servings: null, ingredients: [], steps: [], tags: { cuisine: [], style: [] }, warnings: ['这段是聊天，没有用量和做法'] }));
    await fid(sh.el, 'ai-go').click(); await settle();
    assert.equal(text(byCls(sh.el, 'ai-err').querySelector('.f-err')), '这看起来不是一道食谱。');
    assert.deepEqual(all(byCls(sh.el, 'ai-why'), el => el.tag === 'li').map(text), ['这段是聊天，没有用量和做法']);
    assert.ok(!byCls(sh.el, 'ai-go-set'));
    assert.equal(env.navs.length, 0, '出错不换页');
    // 关了面板再打开：贴的还在
    await sh.tryClose();
    assert.equal(sh.open, false);
    await fid(main, 'rcp-ai').click();
    sh = env.sheet();
    assert.equal(fid(sh.el, 'ai-text').value, '番茄炒蛋：番茄 2 个、鸡蛋 3 个');
    // 已经有一份没保存的新食谱：先问，点了取消不发
    env.storage.setItem('picknest.draft.recipe.new', JSON.stringify({ w: { name: '没写完的', ings: [] }, at: 1 }));
    reply = answer(recipeOut());
    const before = f.calls.length;
    env.answer = false;
    await fid(sh.el, 'ai-go').click(); await settle();
    assert.equal(env.confirms.at(-1).message, '还有一份没保存的新食谱，导入的会换掉它。继续吗？');
    assert.equal(env.confirms.at(-1).danger, true);
    assert.equal(f.calls.length, before, '没发：不白花一次钱');
    env.answer = true;
    await fid(sh.el, 'ai-go').click(); await settle();
    assert.equal(f.calls.length, before + 1);
    assert.match(env.navs.at(-1), /^\/r\/new\?ai=/);
    // 「清空」
    await fid(main, 'rcp-ai').click();
    sh = env.sheet();
    await fid(sh.el, 'ai-clear').click();
    assert.equal(fid(sh.el, 'ai-text').value, '');
    sh.close();
  } finally { delete Element.prototype.scrollIntoView; env.done(); }
  // 没填 key：只说一句、给「去设置」
  const env2 = setup({ key: '' });
  try {
    const main = env2.mount(recipesView, { name: 'recipes' }, { storage: env2.storage, ai: { fetch: fakeOpenAI(answer(recipeOut())) } });
    await fid(main, 'rcp-ai').click();
    const sh = env2.sheet();
    assert.equal(text(byCls(sh.el, 'ai-nokey-msg')), '要先在设置里填 OpenAI 的 API key。', '花钱的事下面一句说，不说两遍');
    assert.ok(text(sh.el).includes('按 OpenAI 的价格算钱'));
    assert.equal(fid(sh.el, 'ai-text'), null);
    await fid(sh.el, 'ai-settings').click();
    assert.deepEqual([sh.open, env2.navs], [false, ['/settings/ai']]);
  } finally { env2.done(); }
});

test('AI 导入：双栏右栏开着的编辑页改了没保存，发之前问（改一道食谱的是放弃修改、新建的是换掉）；问过的换页时不再问', async () => {
  const env = setup();
  try {
    const f = fakeOpenAI(answer(recipeOut()));
    let dirty = true;
    env.ctx.guarded = () => dirty;
    env.ctx.route = { name: 'recipeEdit', id: 'r_1' };
    const main = env.mount(recipesView, { name: 'recipes', pane: 'list' }, { storage: env.storage, ai: { fetch: f, encodePhoto: fakeEncode, online: () => true } });
    await fid(main, 'rcp-ai').click();
    let sh = env.sheet();
    await type(fid(sh.el, 'ai-text'), '红烧肉：五花肉 500g');
    env.answer = false;
    await fid(sh.el, 'ai-go').click(); await settle();
    assert.deepEqual([env.confirms.at(-1).message, env.confirms.at(-1).confirmLabel, env.confirms.at(-1).danger],
      ['正在编辑的食谱还有没保存的修改，导入好了会放弃这些修改、打开导入的食谱。继续吗？', '放弃修改', true]);
    assert.equal(f.calls.length, 0, '点了取消：不发、不花钱');
    env.answer = true;
    await fid(sh.el, 'ai-go').click(); await settle();
    assert.equal(f.calls.length, 1);
    assert.match(env.navs.at(-1), /^\/r\/new\?ai=/);
    assert.deepEqual(env.navOpts.at(-1), { discard: true }, '问过了：换页时不再问「放弃没保存的修改？」（再问一次点了「继续编辑」结果就没了）');
    // 右栏开着的是新建食谱：问的是换掉那份
    env.ctx.route = { name: 'recipeEdit', sub: 'new' };
    await fid(main, 'rcp-ai').click();
    sh = env.sheet();
    await fid(sh.el, 'ai-go').click(); await settle();
    assert.equal(env.confirms.at(-1).message, '还有一份没保存的新食谱，导入的会换掉它。继续吗？');
    assert.deepEqual(env.navOpts.at(-1), { discard: true });
    // 没改过：不问，换页照常（有要问的由 app 问）
    dirty = false;
    const asked = env.confirms.length;
    await fid(main, 'rcp-ai').click();
    sh = env.sheet();
    await fid(sh.el, 'ai-go').click(); await settle();
    assert.equal(env.confirms.length, asked);
    assert.deepEqual(env.navOpts.at(-1), {});
  } finally { env.done(); }
});

test('AI 导入：草稿只拿做出它的那次导入的截图；保存它只清那一次贴的东西（之后又贴了别的不清）', async () => {
  const env = setup();
  try {
    const f = fakeOpenAI(answer(recipeOut()));
    const deps = { storage: env.storage, ai: { fetch: f, encodePhoto: fakeEncode, online: () => true } };
    const main = env.mount(recipesView, { name: 'recipes' }, deps);
    await fid(main, 'rcp-ai').click();
    let sh = env.sheet();
    await type(fid(sh.el, 'ai-text'), '红烧肉 A');
    await pick(sh.el, ['A 的截图']);
    await fid(sh.el, 'ai-go').click(); await settle();
    const tokenA = env.navs.at(-1).split('=')[1];
    env.mount(editView, { name: 'recipeEdit', sub: 'new', query: { ai: tokenA } }, { storage: env.storage });
    assert.equal(allCls(env.main, 're-ai-shot').length, 1, '这次的截图能当成品图');
    const idA = JSON.parse(env.storage.getItem('picknest.draft.recipe.new')).ai.id;
    // 没保存就走开；回到面板又贴了另一道菜的截图（没发）
    env.mount(recipesView, { name: 'recipes' }, deps);
    await fid(env.main, 'rcp-ai').click();
    sh = env.sheet();
    await pick(sh.el, ['B 的截图']);
    await type(fid(sh.el, 'ai-text'), '番茄炒蛋 B');
    sh.close();
    // 接着改草稿 A：给的还是 A 那次发的那一张，不是面板里现在的
    let ed = env.mount(editView, { name: 'recipeEdit', sub: 'new', query: {} }, { storage: env.storage });
    const srcs = () => allCls(env.main, 're-ai-shot').map(b => b.attrs['data-fid'] || b.dataset.fid);
    assert.equal(srcs().length, 1);
    assert.equal(await importShots(idA)[0].blob.text(), 'JPEG:A 的截图');
    // App 关掉过（内存里的都没了），面板里又贴了 B：草稿 A 不给截图
    clearImport();
    env.mount(recipesView, { name: 'recipes' }, deps);
    await fid(env.main, 'rcp-ai').click();
    sh = env.sheet();
    await type(fid(sh.el, 'ai-text'), '番茄炒蛋 B');
    await pick(sh.el, ['B 的截图']);
    sh.close();
    ed = env.mount(editView, { name: 'recipeEdit', sub: 'new', query: {} }, { storage: env.storage });
    assert.ok(text(byCls(ed, 're-ai').querySelector('b')), '还是导入的草稿');
    assert.equal(allCls(ed, 're-ai-shot').length, 0, '不拿 B 的截图');
    // 保存草稿 A：B 贴的东西还在
    await fid(ed, 're-save').click(); await settle();
    assert.equal(live(S(), 'recipes').length, 1);
    env.mount(recipesView, { name: 'recipes' }, deps);
    await fid(env.main, 'rcp-ai').click();
    sh = env.sheet();
    assert.equal(fid(sh.el, 'ai-text').value, '番茄炒蛋 B');
    assert.equal(shotImgs(sh.el).length, 1);
    sh.close();
  } finally { env.done(); }
});

test('AI 导入：小红书分享出来的那一句贴进了文字框——照样去读那个链接，读不到说「读不到这个链接」（不是「不是食谱」）', async () => {
  const env = setup();
  try {
    const f = fakeOpenAI(answer(recipeOut({ isRecipe: false, name: '', servings: null, ingredients: [], steps: [], tags: { cuisine: [], style: [] }, warnings: ['页面要登录才看得到'] })));
    const main = env.mount(recipesView, { name: 'recipes' }, { storage: env.storage, ai: { fetch: f, encodePhoto: fakeEncode, online: () => true } });
    await fid(main, 'rcp-ai').click();
    const sh = env.sheet();
    assert.ok(!fid(sh.el, 'ai-text').attrs.placeholder.includes('分享出来的那一段'), '不再叫人把分享的那一段贴进文字');
    await type(fid(sh.el, 'ai-text'), '家常红烧肉🔥超下饭 😆 RRMk3xYz 😆 http://xhslink.com/a/AbC123，复制本条信息，打开【小红书】App查看精彩内容！');
    await fid(sh.el, 'ai-go').click(); await settle();
    const body = f.calls[0].body;
    assert.equal(body.tools[0].type, 'web_search');
    assert.equal(body.tool_choice, 'required');
    assert.ok(body.input[0].content[0].text.includes('链接：http://xhslink.com/a/AbC123'));
    assert.equal(text(byCls(sh.el, 'ai-err').querySelector('.f-err')), '读不到这个链接的内容：把网页上的文字复制过来，或者截图再试。');
    assert.deepEqual(all(byCls(sh.el, 'ai-why'), el => el.tag === 'li').map(text), ['页面要登录才看得到']);
  } finally { env.done(); }
});

test('AI 导入：三种语言的面板和编辑页的横幅；记号对不上的地址照平常打开新建', async () => {
  for (const [lang, want] of [['zh-Hant-TW', ['AI 匯入食譜', '開始辨識', 'AI 匯入的，請核對']], ['en', ['Import recipe with AI', 'Start', 'Imported with AI — please check']]]) {
    const env = setup({ lang });
    try {
      const f = fakeOpenAI(answer(recipeOut()));
      const main = env.mount(recipesView, { name: 'recipes' }, { storage: env.storage, ai: { fetch: f, encodePhoto: fakeEncode, online: () => true } });
      await fid(main, 'rcp-ai').click();
      const sh = env.sheet();
      assert.deepEqual([sh.title, text(fid(sh.el, 'ai-go'))], want.slice(0, 2), lang);
      await type(fid(sh.el, 'ai-text'), '红烧肉');
      await fid(sh.el, 'ai-go').click(); await settle();
      const nav = env.navs.at(-1);
      const ed = env.mount(editView, { name: 'recipeEdit', sub: 'new', query: { ai: nav.split('=')[1] } }, { storage: env.storage });
      assert.equal(text(byCls(ed, 're-ai').querySelector('b')), want[2], lang);
    } finally { env.done(); }
  }
  const env = setup();
  try {
    const ed = env.mount(editView, { name: 'recipeEdit', sub: 'new', query: { ai: 'stale' } }, { storage: env.storage });
    assert.ok(!byCls(ed, 're-ai'));
    assert.equal(fid(ed, 're-name').value, '');
    assert.deepEqual(env.hashes, []);
  } finally { env.done(); }
});
