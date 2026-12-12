// 收件匣在页面上（第 23 步，假 DOM + 真的 state.js、core/inbox.js、core/sync.js；GitHub 是 tests/helpers/github.mjs 的假仓库（令牌是编的 github_pat_test），
// OpenAI 是假的 fetch（key 是编的 sk-test-…），截图是编出来的字节、压缩用假的）：
// 「食谱」页最上面「收件箱 · 2 条分享」（没有就不画，收件匣变了就地换）→ 收件匣的面板（新的在前、时间、字的开头、网站、缩略图、太大没读的）→
// 「AI 导入」打开 AI 导入的面板，字、链接、图都填好了（来自收件箱的那一条），点「开始识别」才发请求 → 编辑页 → 「保存」才删那一则（App 关掉再打开、接着草稿保存也删）；
// 「关闭」、编辑页「取消」它还在；「删除」马上不列、提示条上能撤销、过了才删仓库里的文件；离线写着出错、东西留着；
// 设置 → 分享到 PickNest：三步加入现成的捷径（复制设置码 = 那一段 JSON，令牌只进剪贴板、不进页面；shortcuts:// 的导入链接；改用下载）；
// 没开同步只说先开；「检查收件箱」列出现在有的；三种语言
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as recipesView from '../src/views/recipes.js';
import * as editView from '../src/views/recipeEdit.js';
import * as settings from '../src/views/settings.js';
import { sharePage } from '../src/views/share.js';
import * as state from '../src/core/state.js';
import { live } from '../src/core/store.js';
import { aiPatch } from '../src/core/aiImport.js';
import { createSync } from '../src/core/sync.js';
import { createInbox, shareTime, INBOX_DELETE_DELAY_MS } from '../src/core/inbox.js';
import { fmtWhen } from '../src/core/dates.js';
import { clearImport } from '../src/ui/aiImport.js';
import { memoryStore } from '../src/core/blobStore.js';
import { setLang, t } from '../src/i18n.js';
import { mockGitHub, enc } from './helpers/github.mjs';
import { Element, all, find, installDom, fakeStorage } from './helpers/dom.mjs';

const KEY = 'sk-test-' + 'Qa7Rb6Sc'.repeat(4);
const TOKEN = 'github_pat_test';
const XHS = '家常红烧肉，肥而不腻 😋 http://xhslink.com/a/AbCdEf，复制本条信息，打开【小红书】App查看精彩内容！';
// 新的那则是现成的捷径写的（ISO 8601、负的时区），旧的那则是以前手动做的捷径写的：两种混着照样排、照样导入、照样删
const NEW_ID = '2026-12-11T093005-0500-482', OLD_ID = '20261210-200000-7';
const jpeg = (s) => new Uint8Array([0xff, 0xd8, 0xff, 0xe0, ...enc(s)]);
const settle = async (n = 12) => { for (let i = 0; i < n; i++) await new Promise(r => setTimeout(r, 0)); };
const cls = (el, c) => (el.className || el.attrs.class || '').split(' ').includes(c);
const byCls = (root, c) => find(root, el => cls(el, c));
const allCls = (root, c) => all(root, el => cls(el, c));
const fid = (root, f) => root.querySelector(`[data-fid="${f}"]`);
const text = (el) => (el ? el.textContent : null);
const S = () => state.getState();
const recipeOut = { isRecipe: true, name: '家常红烧肉', servings: 2, ingredients: [{ name: '五花肉', qty: 500, unit: 'g', note: '', optional: false }],
  steps: ['焯水', '炖一小时'], tags: { cuisine: [], style: [] }, source: null, warnings: [] };
function fakeOpenAI() {
  const calls = [];
  const f = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) });
    // 只给了链接的要靠网页搜索真的打开过那个网站（pageRead）：这里带着截图，是 extra，不查
    return { ok: true, status: 200, json: async () => ({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(recipeOut) }] }] }) };
  };
  f.calls = calls;
  return f;
}
const fakeEncode = async (file) => ({ blob: new Blob(['JPEG:' + (await file.text()).slice(4)], { type: 'image/jpeg' }), w: 1200, h: 1600 });

/** 假 ctx（照 app.js）：面板记下内容、不开真的 <dialog>；ctx.inbox 是真的 createInbox，接在假的 GitHub 上；ctx.on 是一个小事件总线 */
function setup({ sync = true, location = null } = {}) {
  const copied = [];
  const dom = installDom({ navigator: { onLine: true, clipboard: { writeText: async (s) => { copied.push(s); } } }, ...(location ? { location } : {}) });
  setLang('zh-Hans');
  const storage = fakeStorage();
  state.load({ storage });
  clearImport();
  state.setLocal(aiPatch(state.getLocal(), { key: KEY }));
  if (sync) state.setLocal({ sync: { repo: 'me/data', token: TOKEN, dirty: false } });
  const gh = mockGitHub();
  const blobs = memoryStore();
  const realCreate = URL.createObjectURL, realRevoke = URL.revokeObjectURL;
  const urls = { made: 0, revoked: new Set() };
  URL.createObjectURL = () => 'blob:test/' + (++urls.made);
  URL.revokeObjectURL = (u) => { urls.revoked.add(u); };
  const bus = new Map();
  const emit = (ev, arg) => { for (const fn of [...(bus.get(ev) || [])]) fn(arg); };
  const env = { ...dom, gh, storage, blobs, urls, copied, toasts: [], navs: [], sheets: [], handle: null, hashes: [], timers: [], offs: [] };
  const syncer = createSync({ getState: S, applyRemote() {}, getConfig: () => state.getLocal().sync, saveConfig() {}, editVersion: () => 0, device: '测试 iPhone',
    fetch: (...a) => gh.fetch(...a), sleep: async () => {} });
  env.inbox = createInbox({ remote: syncer, repo: () => (state.getLocal().sync ? state.getLocal().sync.repo : null), getLocal: () => state.getLocal(), setLocal: (p) => state.setLocal(p),
    onChange: (st) => emit('inbox', st), setTimer: (fn, ms) => { const x = { fn, ms }; env.timers.push(x); return x; }, clearTimer: (x) => { x.fn = null; } });
  const ctx = env.ctx = {
    t, lang: () => 'zh-Hans', layout: () => 'phone',
    get state() { return S(); }, get local() { return state.getLocal(); }, setLocal: (p) => state.setLocal(p),
    mutate: (fn, o) => state.mutate(fn, o),
    toast: (msg, o = {}) => env.toasts.push({ msg, ...o }),
    confirm: async () => true,
    navigate: (p, o) => env.navs.push(o && o.replace ? 'replace:' + p : p), back: (p) => env.navs.push('back:' + p), backLabel: (f) => f,
    replaceHash: (p) => env.hashes.push(p), guard: () => {}, guarded: () => false,
    // 照 app.js 的 viewCtx：页面清理时它听的都取消
    on: (ev, fn) => { if (!bus.has(ev)) bus.set(ev, new Set()); bus.get(ev).add(fn); const off = () => bus.get(ev).delete(fn); env.offs.push(off); return off; },
    sync: { status: () => ({ on: !!state.getLocal().sync, repo: state.getLocal().sync ? state.getLocal().sync.repo : null }) },
    sheet(content, opts = {}) {
      const el = new Element('dialog');
      const api = { el, body: el, opts, open: true, title: opts.title,
        close() { if (!api.open) return; api.open = false; env.sheets = env.sheets.filter(x => x !== api); if (opts.onClose) opts.onClose(); },
        tryClose() { if (!opts.beforeClose || opts.beforeClose() !== false) api.close(); }, setTitle(x) { api.title = x; } };
      const node = typeof content === 'function' ? content(api) : content;
      if (node) el.append(node);
      if (opts.foot) el.append(...opts.foot);
      env.sheets.push(api);
      return api;
    },
    photos: { put: (b) => blobs.putBlob(b), local: async (sha) => { const r = await blobs.getBlob(sha); return r ? r.blob : null; },
      canFetch: () => false, fetch: async () => null, discard: async (sha) => blobs.deleteBlob(sha), usage: () => blobs.usage() },
    inbox: env.inbox,
  };
  env.listeners = (ev) => (bus.get(ev) ? bus.get(ev).size : 0);
  env.unmount = () => { if (env.handle && env.handle.cleanup) env.handle.cleanup(); env.handle = null; for (const off of env.offs.splice(0)) off(); };
  env.mount = (view, params, deps) => {
    env.unmount();
    env.main = new Element('section');
    const ret = view.render(env.main, params, ctx, deps);
    env.handle = ret && typeof ret === 'object' ? ret : null;
    return env.main;
  };
  env.sheet = () => env.sheets.at(-1);
  env.fire = async () => { for (const x of env.timers.splice(0)) if (x.fn) x.fn(); await env.inbox.idle(); await settle(); };
  env.done = () => { env.unmount(); clearImport(); URL.createObjectURL = realCreate; URL.revokeObjectURL = realRevoke; setLang('zh-Hans'); dom.restore(); };
  // 捷径分享进来的两则：今天的（小红书的一句 + 又一个链接、两张截图）、昨天的（一段食材，有一个太大的图没读）
  env.seed = () => {
    gh.share(NEW_ID, { text: XHS + '\nhttp://xhslink.com/a/AbCdEf', images: [jpeg('截图一'), jpeg('截图二')] });
    gh.share(OLD_ID, { text: '番茄炒蛋\n番茄 2 个\n鸡蛋 3 个\n1. 炒蛋\n2. 炒番茄\n3. 合在一起\n4. 出锅' });
    gh.putFile(`inbox/${OLD_ID}-2.jpg`, new Uint8Array(9 * 1024 * 1024));
    gh.putFile('inbox/README.md', enc('自己放的，不碰'));
  };
  return env;
}
const when = (id) => fmtWhen(shareTime(id), 'zh-Hans');

test('「食谱」页：收件箱有分享时大标题下面一行「收件箱 · 2 条分享」，没有就不画；收件箱变了就地换；这一页开着时听 inbox（app 才在同步以后去列）', async () => {
  const env = setup();
  try {
    const main = env.mount(recipesView, { name: 'recipes' });
    const row = byCls(main, 'rcp-inbox-wrap');
    assert.equal(row.hidden, true, '还没有分享：不画');
    assert.equal(env.listeners('inbox'), 1, '「食谱」页听着');
    await settle();
    assert.equal(env.gh.log.filter(l => l === 'GET /repos/me/data/contents/inbox').length, 1, '刚打开列一次（还没有文件夹：404 = 空的）');
    assert.equal(row.hidden, true);
    env.seed();
    await env.inbox.refresh({ force: true });
    assert.equal(row.hidden, false);
    const btn = fid(main, 'rcp-inbox');
    assert.equal(text(btn), '收件箱 · 2 条分享');
    assert.equal(btn.attrs['aria-label'], '打开收件箱：2 条分享');
    assert.ok(main.querySelector('.page-head').contains(btn), '在大标题下面（搜索框上面）');
    env.inbox.drop(OLD_ID, { delay: 60000 });
    assert.equal(text(btn), '收件箱 · 1 条分享', '删了一则：马上少一则');
    env.inbox.drop(NEW_ID, { delay: 60000 });
    assert.equal(row.hidden, true);
    env.unmount();
    assert.equal(env.listeners('inbox'), 0, '离开这一页不再听');
  } finally { env.done(); }
});

test('没开同步：没有那一行，也不发请求', async () => {
  const env = setup({ sync: false });
  try {
    const main = env.mount(recipesView, { name: 'recipes' });
    await settle();
    assert.equal(byCls(main, 'rcp-inbox-wrap').hidden, true);
    assert.deepEqual(env.gh.log, []);
  } finally { env.done(); }
});

test('收件箱的面板：新的在前；时间、字的开头（纯文字）、网站、缩略图（关了放掉 object URL）、太大没读的', async () => {
  const env = setup();
  try {
    env.seed();
    const main = env.mount(recipesView, { name: 'recipes' });
    await settle();
    await fid(main, 'rcp-inbox').click();
    await settle();
    const sh = env.sheet();
    assert.equal(sh.title, '收件箱');
    const cards = allCls(sh.el, 'inb-share');
    assert.equal(cards.length, 2);
    assert.deepEqual(cards.map(c => text(byCls(c, 'inb-when'))), [when(NEW_ID), when(OLD_ID)], '新的在前');
    assert.equal(text(byCls(cards[0], 'inb-text')), XHS, '字整理过（又单独来的同一个链接去掉）');
    assert.equal(text(byCls(cards[0], 'inb-host')), 'xhslink.com');
    assert.equal(text(byCls(cards[0], 'inb-count')), '2 张图');
    const imgs = all(byCls(cards[0], 'inb-shots'), el => el.tag === 'img');
    assert.deepEqual(imgs.map(i => i.attrs.alt), ['第 1 张图', '第 2 张图']);
    assert.ok(imgs.every(i => /^blob:test\//.test(i.attrs.src)));
    assert.equal(byCls(cards[1], 'inb-host').hidden, true, '没有链接：不写网站');
    assert.equal(text(byCls(cards[1], 'inb-skip')), '有 1 个文件太大，没有读。');
    assert.ok(!byCls(cards[1], 'inb-shots'));
    // 读屏念的名字带上字的开头（两则同一分钟分享的也分得开）
    assert.equal(fid(sh.el, 'inb-ai-' + NEW_ID).attrs['aria-label'], `用 AI 导入 ${when(NEW_ID)} 的分享：${Array.from(XHS).slice(0, 24).join('')}…`);
    assert.equal(fid(sh.el, 'inb-del-' + OLD_ID).attrs['aria-label'], `删除 ${when(OLD_ID)} 的分享：番茄炒蛋`);
    assert.equal(byCls(cards[0], 'inb-hint').hidden, true, '图到了：不提醒');
    assert.ok(!env.gh.log.some(l => l.includes('-2.jpg') && l.includes(OLD_ID)), '太大的图不下载');
    assert.ok(!env.gh.log.some(l => l.includes('README')), '认不出的文件不碰');
    sh.close();
    assert.equal(env.urls.revoked.size, 2, '缩略图的 object URL 放掉了');
    assert.equal(env.listeners('inbox'), 1, '关了面板：只剩「食谱」页自己听着');
  } finally { env.done(); }
});

test('收件箱 →「AI 导入」：字、链接、截图都填好（压过一遍）、写着来自收件箱；点「开始识别」才发；「关闭」它还在；保存了才删那一则（接着草稿保存也删）', async () => {
  const env = setup();
  try {
    env.seed();
    const f = fakeOpenAI();
    const main = env.mount(recipesView, { name: 'recipes' }, { ai: { fetch: f, encodePhoto: fakeEncode, online: () => true }, storage: env.storage });
    await settle();
    // 打开、点「AI 导入」、再关掉：什么也没发，那一则还在
    await fid(main, 'rcp-inbox').click(); await settle();
    await fid(env.sheet().el, 'inb-ai-' + NEW_ID).click(); await settle();
    let ai = env.sheet();
    assert.equal(ai.title, 'AI 导入食谱');
    assert.equal(env.sheets.length, 1, '收件箱的面板关了，只开着 AI 导入的');
    const from = byCls(ai.el, 'ai-from');
    assert.equal(text(from.querySelector('b')), `来自收件箱的分享（${when(NEW_ID)}）`);
    assert.equal(fid(ai.el, 'ai-text').value, XHS);
    assert.equal(fid(ai.el, 'ai-url').value, 'http://xhslink.com/a/AbCdEf', '分享出来的那一句：链接放进链接框');
    assert.equal(all(byCls(ai.el, 'ai-shots'), el => el.tag === 'img').length, 2, '两张截图压好放进来了');
    assert.equal(env.doc.activeElement, fid(ai.el, 'ai-go'), '焦点给「开始识别」（不弹键盘）');
    assert.equal(f.calls.length, 0, '没点「开始识别」不发');
    await fid(ai.el, 'ai-cancel').click();
    assert.equal(ai.open, false);
    assert.equal(env.gh.deletes, 0);
    assert.equal(text(fid(main, 'rcp-inbox')), '收件箱 · 2 条分享', '关掉了：还在');

    // 再来一次，这次识别
    await fid(main, 'rcp-inbox').click(); await settle();
    await fid(env.sheet().el, 'inb-ai-' + NEW_ID).click(); await settle();
    ai = env.sheet();
    await fid(ai.el, 'ai-go').click(); await settle();
    assert.equal(f.calls.length, 1);
    const parts = f.calls[0].body.input[0].content;
    assert.ok(parts.some(p => p.type === 'input_text' && p.text.includes('家常红烧肉，肥而不腻')));
    assert.deepEqual(parts.filter(p => p.type === 'input_image').map(p => Buffer.from(p.image_url.split(',')[1], 'base64').toString()), ['JPEG:截图一', 'JPEG:截图二']);
    assert.equal(f.calls[0].body.tool_choice, 'auto', '有截图：链接只是补充（extra）');
    const nav = env.navs.at(-1);
    assert.match(nav, /^\/r\/new\?ai=/);
    assert.equal(env.gh.deletes, 0, '识别好了还没保存：不删');
    const ed = env.mount(editView, { name: 'recipeEdit', sub: 'new', query: { ai: nav.split('=')[1] } }, { storage: env.storage });
    const d = JSON.parse(env.storage.getItem(editView.DRAFT_PREFIX + 'new'));
    assert.equal(d.ai.share, NEW_ID, '草稿里记着是哪一则');
    assert.equal(fid(ed, 're-name').value, '家常红烧肉');
    // App 被关掉、下次接着草稿改：照样记着；「取消」不删
    env.mount(editView, { name: 'recipeEdit', sub: 'new', query: {} }, { storage: env.storage });
    await fid(env.main, 're-save').click();
    await settle();
    await env.inbox.idle();
    assert.equal(live(S(), 'recipes').length, 1);
    assert.deepEqual(env.gh.inbox(), [`inbox/${OLD_ID}-2.jpg`, `inbox/${OLD_ID}.txt`, 'inbox/README.md'], '保存了：那一则的文件都删了，别的不碰');
    assert.deepEqual(state.getLocal().inboxGone.ids, [], '删好了不再记');
  } finally { env.done(); }
});

test('编辑页「取消」：那一则还在收件箱', async () => {
  const env = setup();
  try {
    env.seed();
    const f = fakeOpenAI();
    const main = env.mount(recipesView, { name: 'recipes' }, { ai: { fetch: f, encodePhoto: fakeEncode, online: () => true }, storage: env.storage });
    await settle();
    await fid(main, 'rcp-inbox').click(); await settle();
    await fid(env.sheet().el, 'inb-ai-' + OLD_ID).click(); await settle();
    const ai = env.sheet();
    assert.equal(fid(ai.el, 'ai-url').value, '', '贴了一段：链接框空着');
    assert.equal(text(byCls(ai.el, 'ai-from')).includes('有 1 个文件太大，没有读。'), true);
    await fid(ai.el, 'ai-go').click(); await settle();
    const ed = env.mount(editView, { name: 'recipeEdit', sub: 'new', query: { ai: env.navs.at(-1).split('=')[1] } }, { storage: env.storage });
    await fid(ed, 're-cancel').click(); await settle();
    await env.inbox.idle();
    assert.equal(env.gh.deletes, 0);
    assert.equal(live(S(), 'recipes').length, 0);
    assert.deepEqual(env.inbox.status().shares.map(s => s.id), [NEW_ID, OLD_ID]);
  } finally { env.done(); }
});

test('收件箱「删除」：马上不列、提示条上能撤销（撤销了不删）；提示条过了才真的删；焦点给下一则；离线时写着出错、照上次的显示', async () => {
  const env = setup();
  try {
    env.seed();
    const main = env.mount(recipesView, { name: 'recipes' });
    await settle();
    await fid(main, 'rcp-inbox').click(); await settle();
    const sh = env.sheet();
    fid(sh.el, 'inb-del-' + NEW_ID).focus();
    await fid(sh.el, 'inb-del-' + NEW_ID).click();
    assert.deepEqual(allCls(sh.el, 'inb-share').map(c => text(byCls(c, 'inb-when'))), [when(OLD_ID)], '马上不列');
    assert.equal(env.doc.activeElement, fid(sh.el, 'inb-ai-' + OLD_ID), '焦点给下一则');
    const toast = env.toasts.at(-1);
    assert.deepEqual([toast.msg, toast.ms, toast.action.label], ['删掉了这条分享', INBOX_DELETE_DELAY_MS, '撤销']);
    assert.ok(env.timers[0].ms >= INBOX_DELETE_DELAY_MS, '提示条过了才删');
    assert.equal(env.gh.deletes, 0);
    toast.action.run();
    assert.equal(allCls(sh.el, 'inb-share').length, 2, '撤销了：又列出来');
    await env.fire();
    assert.equal(env.gh.deletes, 0, '撤销了：不删');
    await fid(sh.el, 'inb-del-' + NEW_ID).click();
    await env.fire();
    assert.deepEqual(env.gh.inbox().filter(p => p.includes(NEW_ID)), [], '过了：真的删了');
    // 离线：写着连不上，照上次的显示
    env.gh.faults.push({ path: '/contents/inbox', throws: true });
    await env.inbox.refresh({ force: true });
    assert.equal(text(byCls(sh.el, 'inb-err')), '现在连不上 GitHub：收件箱先照上次看到的显示。');
    assert.equal(allCls(sh.el, 'inb-share').length, 1);
    // 「AI 导入」取不下来（图下载时断网）：缩略图写着没下载下来，写在那一张上，什么也不删、不开面板
    const THIRD = '2026-12-11T120000Z-3';
    env.gh.share(THIRD, { images: [jpeg('第三则')] });
    env.gh.faults.push({ path: THIRD + '-1.jpg', throws: true, times: 2 });
    await env.inbox.refresh({ force: true }); await settle();
    const third = allCls(sh.el, 'inb-share')[0];
    assert.equal(text(byCls(third, 'inb-text')), '没有文字');
    assert.equal(byCls(third, 'inb-shot').querySelector('svg').attrs['aria-label'], '这张图没能下载下来。');
    await fid(sh.el, 'inb-ai-' + THIRD).click(); await settle();
    assert.deepEqual([env.sheet(), sh.open], [sh, true]);
    assert.equal(text(byCls(third, 'inb-card-err')), '现在连不上 GitHub：收件箱先照上次看到的显示。');
    await fid(sh.el, 'inb-del-' + THIRD).click();
    // 都删了：说怎么设置
    await fid(sh.el, 'inb-del-' + OLD_ID).click();
    await env.inbox.refresh({ force: true }).catch(() => {});
    assert.equal(byCls(sh.el, 'inb-empty').hidden, false);
    await fid(sh.el, 'inb-setup').click();
    assert.deepEqual([sh.open, env.navs.at(-1)], [false, '/settings/share']);
  } finally { env.done(); }
});

const INSTALL = 'shortcuts://import-shortcut?url=https%3A%2F%2Fchizhangrit.github.io%2Fpick-nest%2Fshortcut%2F%25E5%25AD%2598%25E5%2588%25B0%2520PickNest.shortcut&name=%E5%AD%98%E5%88%B0%20PickNest';
const FILE = 'https://chizhangrit.github.io/pick-nest/shortcut/%E5%AD%98%E5%88%B0%20PickNest.shortcut';
/** 页面上所有的字、属性、dataset、输入框的值（查令牌有没有出现在 DOM 里） */
const everywhere = (el) => [el.textContent, JSON.stringify(el.attrs), JSON.stringify(el.dataset), el.value || '', ...el.children.flatMap(everywhere)];

test('设置 → 分享到 PickNest（开着同步）：三步——复制设置码（正好是那一段 JSON，令牌不进页面）、「添加快捷指令」打开 shortcuts:// 的导入、粘贴；没反应改用下载；检查收件箱；设置首页有这一行', async () => {
  const env = setup();
  try {
    env.seed();
    const main = new Element('section');
    const h = sharePage(main, { name: 'settings', sub: 'share' }, env.ctx);
    const steps = allCls(main, 'shr-step');
    assert.equal(steps.length, 3, '三步');
    assert.deepEqual(steps.map(s => text(byCls(s, 'shr-num'))), ['1', '2', '3']);
    assert.equal(byCls(main, 'shr-install').tag, 'ol', '读屏念得出第几步');
    // ① 复制设置码：只进剪贴板，正好是捷径认的那一段；点的时候才读本机的同步设置
    const copy = fid(main, 'shr-copy-cfg');
    assert.equal(copy.tag, 'button');
    assert.ok(cls(copy, 'block') && cls(copy, 'shr-big'), '铺满一行的大按钮');
    assert.equal(text(copy), '复制设置码');
    assert.equal(text(byCls(steps[0], 'shr-warn')), '设置码里有你的同步令牌（仓库是 me/data）：只粘贴进快捷指令，不要发给别人，也不要截图。');
    await copy.click(); await settle();
    assert.deepEqual(env.copied, ['{"app":"picknest","repo":"me/data","token":"github_pat_test"}']);
    assert.deepEqual(JSON.parse(env.copied[0]), { app: 'picknest', repo: 'me/data', token: TOKEN });
    assert.equal(env.toasts.at(-1).msg, '已复制设置码。接着点「添加快捷指令」。');
    state.setLocal({ sync: { ...state.getLocal().sync, repo: 'someone/pick-nest-data' } });
    await copy.click(); await settle();
    assert.equal(env.copied.at(-1), '{"app":"picknest","repo":"someone/pick-nest-data","token":"github_pat_test"}', '这一页开着时换了仓库、令牌：复制的是现在的');
    state.setLocal({ sync: { ...state.getLocal().sync, repo: 'me/data' } });
    // ② 加入捷径：shortcuts:// 的导入，网址是 App 自己的网址下的捷径文件（这里没有 location：照部署的地址），网址和名字各编一次
    const install = fid(main, 'shr-install');
    assert.equal(install.tag, 'a');
    assert.equal(install.attrs.href, INSTALL);
    assert.equal(text(install), '添加快捷指令');
    assert.ok(cls(install, 'block') && cls(install, 'shr-big'));
    const dl = fid(main, 'shr-download');
    assert.deepEqual([dl.tag, dl.attrs.href, dl.attrs.target, text(dl)], ['a', FILE, '_blank', '没有反应？改用下载'], '直接打开那个文件（新的一页：主屏幕 App 里就地打开回不来）');
    // ③ 粘贴：捷径问的那一句照原样（繁体字）写出来；第一次用时 iOS 问的两句
    assert.ok(text(steps[2]).includes('貼上 PickNest「設定 → 分享到 PickNest」裡複製的設定碼'));
    assert.ok(text(steps[2]).includes('长按输入框、点「粘贴」刚才复制的设置码 → 点「添加快捷指令」'));
    assert.ok(text(steps[2]).includes('api.github.com：选「始终允许」') && text(steps[2]).includes('发送通知：选「允许」'));
    assert.ok(text(main).includes('换了同步的令牌、或者令牌到期了：回这里重新复制设置码'));
    assert.ok(text(main).includes('试一下') && text(main).includes('点「检查收件箱」'));
    assert.ok(text(main).includes('快捷指令里存着你的同步令牌') && text(main).includes('Revoke') && text(main).includes('下载的快捷指令文件里没有令牌'));
    // 没有手动做捷径的那些了
    for (const gone of ['yyyyMMdd', '格式化', 'Authorization', 'Bearer', 'Base64', '获取URL内容', 'application/vnd.github', 'Generate new token', '第 6 步']) assert.ok(!text(main).includes(gone), gone);
    assert.equal(allCls(main, 'shr-copy').length, 0);
    // 令牌：页面上、属性里、提示条都没有（只在剪贴板里）
    const shown = everywhere(main).join('\n') + env.toasts.map(x => x.msg).join('\n');
    assert.ok(!shown.includes(TOKEN), '同步的令牌一个字也不显示');
    // 检查收件箱
    await fid(main, 'shr-check').click();
    await settle();
    const out = byCls(main, 'shr-check-out');
    assert.equal(text(out.children[0]), '收件箱里有 2 条分享：');
    assert.deepEqual(all(byCls(out, 'shr-shares'), el => el.tag === 'li').map(text), [`${when(NEW_ID)} · 文字 · 2 张图`, `${when(OLD_ID)} · 文字`]);
    assert.ok(fid(main, 'shr-open'));
    // 名字不对的文件（这里是自己放的 README.md；现在多半是以前手动做的旧捷径写的）：说有几个、举个例子、删掉旧的重新添加；不删
    const stray = byCls(out, 'shr-stray');
    assert.equal(text(stray.children[0]), 'inbox/ 里有 1 个文件名不对的文件（例：README.md），PickNest 不认得，也不会删。');
    assert.deepEqual(all(stray, el => el.tag === 'li').map(text), ['多半是以前自己做的旧快捷指令写的：在「快捷指令」App 里删掉旧的，照上面重新添加一次。',
      '这几个文件要自己到 GitHub 的 inbox 文件夹里删掉（PickNest 不删不认得的文件）。']);
    assert.ok(env.gh.files.has('inbox/README.md'));
    assert.ok(!everywhere(main).join('\n').includes(TOKEN));
    h.cleanup();
    // 设置首页：AI 导入那一组里有「分享到 PickNest」
    const home = new Element('section');
    settings.render(home, { name: 'settings' }, { ...env.ctx, build: 'picknest-v1', setLang() {}, setTheme() {}, syncBadge: null });
    assert.ok(all(home, el => el.tag === 'a').some(a => a.attrs.href === '#/settings/share' && text(a) === '分享到 PickNest'));
  } finally { env.done(); }
});

test('设置 → 分享到 PickNest：捷径文件的网址照 App 自己的网址算（换了地方部署也对）', () => {
  const env = setup({ location: { href: 'https://someone.github.io/pick-nest/#/settings/share', protocol: 'https:', hash: '#/settings/share' } });
  try {
    const main = new Element('section');
    sharePage(main, { name: 'settings', sub: 'share' }, env.ctx);
    const file = 'https://someone.github.io/pick-nest/shortcut/%E5%AD%98%E5%88%B0%20PickNest.shortcut';
    assert.equal(fid(main, 'shr-download').attrs.href, file);
    assert.equal(fid(main, 'shr-install').attrs.href, 'shortcuts://import-shortcut?url=' + encodeURIComponent(file) + '&name=' + encodeURIComponent('存到 PickNest'));
    assert.equal(new URL(fid(main, 'shr-install').attrs.href).searchParams.get('url'), file);
  } finally { env.done(); }
});

test('设置 → 分享到 PickNest（没开同步）：只有说明和「先开多设备同步」，下面什么都没有（没有设置码、安装、检查收件箱）', async () => {
  const env = setup({ sync: false });
  try {
    const off = new Element('section');
    sharePage(off, { name: 'settings', sub: 'share' }, env.ctx);
    assert.ok(text(off).includes('要先开「多设备同步」：快捷指令用的就是同步的仓库和令牌。'));
    for (const f of ['shr-copy-cfg', 'shr-install', 'shr-download', 'shr-check']) assert.equal(fid(off, f), null, f);
    assert.equal(allCls(off, 'shr-sec').length, 0, '下面没有别的几块');
    assert.ok(!text(off).includes('null'));
    await fid(off, 'shr-sync').fire('click');
    assert.equal(env.navs.at(-1), '/settings/sync');
    assert.deepEqual(env.copied, []);
  } finally { env.done(); }
});

test('三种语言：设置码、安装、iOS 按钮的叫法照那种语言的 iOS（繁體照台灣的「捷徑」「永遠允許」、简体「快捷指令」「始终允许」、英文 Add Shortcut / Always Allow）；令牌哪种语言都不显示', async () => {
  const env = setup();
  try {
    const want = {
      'zh-Hans': ['复制设置码', '添加快捷指令', '设置快捷指令', '始终允许', '没有反应？改用下载', '多设备同步', '编辑操作…'],
      'zh-Hant-TW': ['複製設定碼', '加入捷徑', '設定捷徑', '永遠允許', '沒有反應？改用下載', '儲存庫', '權杖', '編輯動作⋯', '貼上設定碼'],
      en: ['Copy setup code', 'Add Shortcut', 'Set Up Shortcut', 'Always Allow', 'Nothing happened? Download it instead', 'Edit Actions…', '存到 PickNest'] };
    const not = { 'zh-Hans': ['捷徑'], 'zh-Hant-TW': ['快捷指令', '令牌', '仓库', '設置碼', '恢復', '儲存庫和令牌'], en: ['Save to PickNest'] };
    for (const [lang, words] of Object.entries(want)) {
      setLang(lang);
      const main = new Element('section');
      sharePage(main, { name: 'settings', sub: 'share' }, { ...env.ctx, lang: () => lang });
      const all_ = text(main);
      for (const w of words) assert.ok(all_.includes(w), `${lang}：${w}`);
      for (const w of not[lang]) assert.ok(!all_.includes(w), `${lang} 不该有：${w}`);
      const quote = byCls(main, 'shr-quote');
      assert.deepEqual([text(quote), quote.attrs.lang], ['貼上 PickNest「設定 → 分享到 PickNest」裡複製的設定碼', 'zh-Hant-TW'], lang + '：捷径问的那一句照原样');
      assert.equal(fid(main, 'shr-install').attrs.href, INSTALL, '捷径的名字三种语言都是「存到 PickNest」');
      assert.ok(!everywhere(main).join('\n').includes(TOKEN));
      await fid(main, 'shr-copy-cfg').click(); await settle();
      assert.equal(env.copied.at(-1), '{"app":"picknest","repo":"me/data","token":"github_pat_test"}', lang + '：设置码不跟着语言变');
    }
    setLang('zh-Hant-TW');
    assert.equal(t('inbox.line', { n: 3 }), '收件匣 · 3 則分享');
    assert.equal(t('share.cfgWarn', { repo: 'someone/pick-nest-data' }), '設定碼裡有你的同步權杖（儲存庫是 someone/pick-nest-data）：只貼進捷徑，不要傳給別人，也不要截圖。');
    setLang('en');
    assert.deepEqual([t('inbox.line', { n: 1 }), t('inbox.line', { n: 3 })], ['Inbox · 1 share', 'Inbox · 3 shares']);
  } finally { env.done(); }
});

// 现成的捷径的 id：ISO 8601（UTC 的 Z）去掉「:」
const idAt = (d, r) => `${d.toISOString().replace(/:/g, '')}-${r}`;

test('卡片上的提醒：照片被当成了文字（只到了文件名、没有图、没有链接）说多半是旧的捷径、去重新加入；有链接的不说（现成的捷径有链接时本来就不传图）；刚分享的还在传，先不让导入', async () => {
  const env = setup();
  try {
    const PHOTO_ID = '20261211-080000-11';
    env.gh.share(PHOTO_ID, { text: 'IMG_1234.HEIC\nIMG_1235.HEIC' });
    const freshId = idAt(new Date(Date.now() - 5000), '22');
    env.gh.share(freshId, { text: '刚分享的', images: [jpeg('还在传')] });
    const LINK_ID = '2026-12-11T070000Z-5';
    env.gh.share(LINK_ID, { text: 'https://www.xiachufang.com/recipe/1/\nIMG_2001.HEIC' });
    const main = env.mount(recipesView, { name: 'recipes' });
    await settle();
    await fid(main, 'rcp-inbox').click(); await settle();
    const sh = env.sheet();
    const cardOf = (id) => allCls(sh.el, 'inb-share').find(c => fid(c, 'inb-ai-' + id));
    const fresh = cardOf(freshId), photo = cardOf(PHOTO_ID);
    assert.equal(allCls(sh.el, 'inb-share')[0], fresh, '刚分享的（ISO 8601、UTC）是最新的');
    assert.equal(byCls(cardOf(LINK_ID), 'inb-hint').hidden, true, '有链接：现成的捷径本来就不传图，不提醒');
    assert.equal(text(byCls(cardOf(LINK_ID), 'inb-host')), 'xiachufang.com');
    assert.equal(text(byCls(photo, 'inb-text')), '没有文字', '文件名不是字');
    const hint = byCls(photo, 'inb-hint');
    assert.equal(hint.hidden, false);
    assert.equal(text(hint.children[0]), '图没有传上来（只收到文件名）：多半是以前自己做的旧快捷指令。在「快捷指令」App 里删掉它，照「分享到 PickNest」重新添加一次。');
    assert.equal(text(hint.children[1]), '重新添加快捷指令');
    // 刚分享的：写着还在传，「AI 导入」点了不开面板；收件匣在它传完以后自己再列一次
    assert.equal(text(byCls(fresh, 'inb-fresh')), '刚分享的，快捷指令可能还在传图：等一下再导入。');
    const ai = fid(sh.el, 'inb-ai-' + freshId);
    assert.equal(ai.attrs['aria-disabled'], 'true');
    await ai.click(); await settle();
    assert.equal(env.sheet(), sh, '还在传：不打开 AI 导入');
    assert.ok(env.timers.some(x => x.fn && x.ms > 1000 && x.ms <= 61000), '传完以后再列一次');
    await fid(sh.el, 'inb-fix-' + PHOTO_ID).click();
    assert.deepEqual([sh.open, env.navs.at(-1)], [false, '/settings/share']);
  } finally { env.done(); }
});

test('「AI 导入」：一张图读不到（不是 JPEG）不挡住整则，别的照常交给 AI、上面说一句；「清空」以后就不是那一则了，保存别的食谱不删它', async () => {
  const env = setup();
  try {
    const ID = '20261211-070000-33';
    env.gh.share(ID, { text: '红烧肉\n五花肉 500 g', images: [jpeg('好的'), enc('坏的，不是 JPEG')] });
    const f = fakeOpenAI();
    const main = env.mount(recipesView, { name: 'recipes' }, { ai: { fetch: f, encodePhoto: fakeEncode, online: () => true }, storage: env.storage });
    await settle();
    await fid(main, 'rcp-inbox').click(); await settle();
    await fid(env.sheet().el, 'inb-ai-' + ID).click(); await settle();
    let ai = env.sheet();
    assert.equal(ai.title, 'AI 导入食谱');
    assert.equal(all(byCls(ai.el, 'ai-shots'), el => el.tag === 'img').length, 1, '好的那张照样放进来');
    assert.ok(text(byCls(ai.el, 'ai-from')).includes('1 张图读不到，没交给 AI。'));
    // 清空、贴了别的：上面那一条收起来，识别、保存都和那一则无关
    await fid(ai.el, 'ai-clear').click();
    assert.equal(byCls(ai.el, 'ai-from').hidden, true);
    const ta = fid(ai.el, 'ai-text');
    ta.value = '番茄炒蛋\n番茄 2 个'; await ta.fire('input');
    await fid(ai.el, 'ai-go').click(); await settle();
    const ed = env.mount(editView, { name: 'recipeEdit', sub: 'new', query: { ai: env.navs.at(-1).split('=')[1] } }, { storage: env.storage });
    assert.equal(JSON.parse(env.storage.getItem(editView.DRAFT_PREFIX + 'new')).ai.share, undefined);
    await fid(ed, 're-save').click(); await settle();
    await env.inbox.idle();
    assert.equal(live(S(), 'recipes').length, 1);
    assert.equal(env.gh.deletes, 0, '那一则还在');
    assert.ok(env.gh.files.has(`inbox/${ID}.txt`));
  } finally { env.done(); }
});
