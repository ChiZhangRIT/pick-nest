// 整个 App（src/app.js）里的收件匣（第 23 步）：一轮同步成功以后，有页面在看收件匣（「食谱」页）才去列 inbox/，别的页面上不多发请求；
// 本机记着要删的（上次删了还没传上去、关掉了 App）一轮同步以后删掉；切到后台的直接上传不碰收件匣；停止同步以后不列。
// 假 DOM + 假的 GitHub（不联网，令牌是编的 github_pat_test），全是编的数据
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mockGitHub, DATA, enc } from './helpers/github.mjs';
import { Element, fakeStorage, installDom } from './helpers/dom.mjs';

test('整个 App：只有「食谱」页开着时一轮同步以后才列收件匣；记着要删的同步以后删掉；停止同步以后不列', async () => {
  const gh = mockGitHub();
  gh.share('20261211-093005-4821', { text: 'https://www.xiachufang.com/recipe/1/' });
  gh.share('20261210-080000-1', { text: '上次删了还没传上去的' });
  const storage = fakeStorage([['picknest.local', JSON.stringify({ sync: { repo: 'me/data', token: 'github_pat_test', dirty: false }, inboxGone: { repo: 'me/data', ids: ['20261210-080000-1'] } })]]);
  const loc = { hash: '', protocol: 'http:' };
  const timers = [];
  const dom = installDom({ localStorage: storage, location: loc, history: { state: {}, replaceState(s, title, hash) { loc.hash = hash; }, back() {} },
    navigator: { languages: ['zh-CN'], userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)', platform: 'iPhone', onLine: true, locks: { request: async (name, fn) => fn() } },
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    setTimeout: (fn, ms) => { if (ms === 2000) { timers.push({ fn, ms }); return timers.length; } return globalThis.setImmediate(fn); },
    clearTimeout: (id) => { if (typeof id === 'number' && timers[id - 1]) timers[id - 1].fn = null; },
    setInterval: () => 0, getComputedStyle: () => ({ bottom: '24px' }), requestAnimationFrame: () => 0, MutationObserver: class { observe() {} disconnect() {} }, CSS: { escape: String },
    fetch: (...a) => gh.fetch(...a) });
  try {
    dom.doc.visibilityState = 'visible';
    const shell = new Element('div'); shell.className = 'app';
    for (const id of ['side', 'main']) { const el = new Element('div'); el.id = id; shell.append(el); }
    const tabs = new Element('nav'); tabs.id = 'tabs';
    dom.doc.body.append(shell, tabs);
    await import('../src/app.js?test=inbox');
    const { ctx, syncer, inbox } = window.__picknest;
    const settle = async () => { await syncer.idle(); for (let i = 0; i < 10; i++) await new Promise(r => globalThis.setImmediate(r)); await inbox.idle(); for (let i = 0; i < 5; i++) await new Promise(r => globalThis.setImmediate(r)); };
    const lists = () => gh.log.filter(l => l === 'GET /repos/me/data/contents/inbox').length;
    await settle();
    // 启动（首页）：一轮同步；没人看收件匣不列，可记着要删的照样删（要先列一次知道 sha）
    assert.ok(gh.log.includes('GET /repos/me/data/contents/' + DATA));
    assert.deepEqual(gh.inbox(), ['inbox/20261211-093005-4821.txt'], '记着要删的删掉了');
    assert.deepEqual(JSON.parse(storage.getItem('picknest.local')).inboxGone, { repo: 'me/data', ids: [] }, '删好了不再记');
    const before = lists();
    await ctx.sync.now();
    await settle();
    assert.equal(lists(), before, '首页上同步一轮：不列收件匣');
    // 打开「食谱」：列一次（刚列过的 20 秒内不再列），那一行出来了
    ctx.navigate('/recipes');
    await settle();
    const main = dom.doc.querySelector('#main');
    const row = main.querySelector('[data-fid="rcp-inbox"]');
    assert.equal(row.textContent, '收件箱 · 1 条分享');
    gh.share('20261211-100000-2', { text: '刚分享的' });
    await inbox.refresh({ force: true });
    await settle();
    assert.equal(row.textContent, '收件箱 · 2 条分享');
    // 切到后台的直接上传：不碰收件匣
    ctx.put('items', { listId: 'l_groceries', name: '鸡蛋', status: 'need' });
    gh.log.length = 0;
    dom.doc.visibilityState = 'hidden';
    await dom.doc.fire('visibilitychange');
    await settle();
    assert.deepEqual(gh.log, ['PUT /repos/me/data/contents/' + DATA]);
    dom.doc.visibilityState = 'visible';
    // 停止同步：那一行没了、不再列
    ctx.sync.stop();
    await settle();
    assert.equal(main.querySelector('.rcp-inbox-wrap').hidden, true);
    gh.log.length = 0;
    await inbox.refresh({ force: true });
    assert.deepEqual(gh.log, []);
    assert.equal(window.__picknest.ctx.inbox.status().on, false);
    assert.ok(!JSON.stringify(gh.json()).includes('inbox'), '收件匣不进 picknest.json');
  } finally { dom.restore(); }
});
