// 真实 App（src/app.js）在假 DOM 里的三种布局：手机 / 侧栏 / 双栏（≥1000），换布局时有输入框的页面整个搬过去（打了一半的字、焦点不丢），
// 双栏左栏高亮右边正在看的那一张 / 那一家，搜索在右栏、打字只换地址栏不重画；以前的购物模式地址打开普通的页面，屏幕常亮跟着清单页、商店页。全是编的数据
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Element, all, fakeStorage, installDom } from './helpers/dom.mjs';
import { fakeWake } from './helpers/wake.mjs';

test('换布局、双栏、搜索、旧的购物模式地址、屏幕常亮：页面不被拆掉，左栏高亮，地址栏跟着搜索词', async () => {
  const storage = fakeStorage();
  const loc = { hash: '#/l/l_groceries', protocol: 'http:' };
  const media = {};
  const mq = q => (media[q] ||= { matches: false, listeners: [], addEventListener(type, fn) { this.listeners.push(fn); } });
  const wake = fakeWake();
  const dom = installDom({ localStorage: storage, location: loc, history: { state: {}, replaceState(s, title, hash) { loc.hash = hash; }, back() {} },
    navigator: { languages: ['zh-CN'], locks: { request: async (name, fn) => fn() }, wakeLock: wake.wakeLock },
    matchMedia: mq, setTimeout: () => 0, setInterval: () => 0, getComputedStyle: () => ({ bottom: '24px' }), requestAnimationFrame: () => 0,
    MutationObserver: class { observe() {} disconnect() {} }, CSS: { escape: String } });
  try {
    const shell = new Element('div'); shell.className = 'app';
    for (const id of ['side', 'main']) { const el = new Element('div'); el.id = id; shell.append(el); }
    const tabs = new Element('nav'); tabs.id = 'tabs';
    dom.doc.body.append(shell, tabs);
    await import('../src/app.js?test=layout');
    const { ctx, mounted } = window.__picknest;
    const main = dom.doc.querySelector('#main'), body = dom.doc.body;
    const settle = () => new Promise(r => queueMicrotask(r));
    const go = async hash => { loc.hash = hash; await window.fire('hashchange'); };
    const resize = (w) => {
      mq('(min-width: 720px)').matches = w >= 720;
      mq('(min-width: 1000px)').matches = w >= 1000;
      for (const m of Object.values(media)) for (const fn of m.listeners) fn();
    };
    const panes = () => main.children.map(el => el.className);
    const selected = () => all(main, el => (el.className || el.attrs.class || '').split(' ').includes('sel')).map(el => el.dataset.id);

    // 手机：清单页一栏；快速添加里打了一半的字
    assert.deepEqual([body.dataset.layout, main.dataset.panes], ['phone', '1']);
    assert.deepEqual(panes(), ['pane pane-main view view-list']);
    const input = main.querySelector('.add-input');
    input.focus(); input.value = '燕麦';

    // 转成双栏：左栏首页（食材高亮），右栏还是原来那个清单页（没重画：输入框是同一个，字和焦点都在）
    resize(1180);
    assert.deepEqual([body.dataset.layout, main.dataset.panes], ['two', '2']);
    assert.deepEqual(panes(), ['pane pane-list view view-lists', 'pane pane-detail view view-list']);
    assert.equal(main.querySelector('.add-input'), input);
    assert.equal(input.value, '燕麦');
    assert.equal(dom.doc.activeElement, input);
    assert.deepEqual(selected(), ['l_groceries']);
    assert.equal(main.querySelector('.list-row').attrs['aria-current'], 'page');
    assert.equal(mounted.detail.params.pane, 'detail', '页面拿到的 params 原地更新');
    // 侧栏宽度（720–999）：一栏 + 侧栏，同一个页面又搬回来
    resize(800);
    assert.deepEqual([body.dataset.layout, main.dataset.panes], ['side', '1']);
    assert.deepEqual(panes(), ['pane pane-main view view-list']);
    assert.equal(main.querySelector('.add-input'), input);
    assert.equal(input.value, '燕麦');
    resize(1180);
    assert.equal(main.querySelector('.add-input'), input);

    // 双栏里换一张清单：左栏跟着高亮，右栏是新的
    await go('#/l/l_tobuy');
    assert.deepEqual(selected(), ['l_tobuy']);
    assert.equal(main.children[1].querySelector('.lp-name').textContent, '想买');
    // ⌘N（测试里不是 Mac：Ctrl+N）：光标放进右栏这张清单的快速添加；不在清单页上时不拦浏览器的快捷键
    const pressNew = () => { let prevented = false; for (const fn of dom.doc.events.keydown || []) fn({ key: 'n', ctrlKey: true, preventDefault() { prevented = true; } }); return prevented; };
    main.children[0].querySelector('.list-row').focus();
    assert.equal(pressNew(), true);
    assert.equal(dom.doc.activeElement, main.children[1].querySelector('.add-input'), '右栏的快速添加');
    // #/ 时右栏是提示；商店那一边左栏是「商店」
    await go('#/');
    assert.deepEqual(panes(), ['pane pane-list view view-lists', 'pane pane-detail view view-empty']);
    assert.equal(main.children[1].querySelector('p').textContent, '选一张清单，里面的东西显示在这里');
    assert.deepEqual(selected(), []);
    assert.equal(pressNew(), false, '右栏还没有清单：⌘N 照浏览器自己的来');
    assert.deepEqual([main.children[1].querySelector('img').attrs.src, main.children[1].querySelector('img').attrs.width], ['icons/icon.svg', '96'], '右栏空着时是 App 图标 + 一句话');
    // 同步状态：宽屏只在侧栏「设置」下面有一个，首页标题旁边不重复；手机上在标题旁边（侧栏藏着）
    assert.equal(main.querySelectorAll('.sync-badge').length, 0);
    assert.equal(dom.doc.querySelector('#side').querySelectorAll('.sync-badge').length, 1);
    resize(390);
    assert.equal(main.querySelectorAll('.sync-badge').length, 1, '手机：标题旁边');
    resize(800);
    assert.equal(main.querySelectorAll('.sync-badge').length, 0, '侧栏布局：只在侧栏');
    resize(1180);
    // 设置的子页面在宽屏也是一栏、有返回，标题在顶栏中间
    await go('#/settings/stores');
    assert.deepEqual(panes(), ['pane pane-main view view-settings']);
    assert.deepEqual([main.querySelector('.back').textContent, main.querySelector('.nb-title').textContent], ['清单', '商店']);
    await go('#/');
    await go('#/s/s_costco');
    assert.deepEqual(panes(), ['pane pane-list view view-stores', 'pane pane-detail view view-store']);
    assert.deepEqual(selected(), ['s_costco']);
    // 商店页也是整个搬过去（自己管更新）：一栏 ↔ 双栏右边
    const storeEl = mounted.detail.el;
    resize(390);
    assert.deepEqual(panes(), ['pane pane-main view view-store']);
    assert.equal(mounted.main.el, storeEl);
    resize(1180);
    assert.equal(mounted.detail.el, storeEl);
    assert.deepEqual(selected(), ['s_costco']);
    // 后退回来时每一栏回到各自的滚动位置（不把右栏的套到左栏上）
    mounted.list.el.scrollTop = 300; mounted.detail.el.scrollTop = 1500;
    await go('#/settings');
    assert.deepEqual(panes(), ['pane pane-main view view-settings'], '设置是一栏');
    await go('#/s/s_costco');                              // 后退
    assert.deepEqual([mounted.list.el.scrollTop, mounted.detail.el.scrollTop], [300, 1500]);
    await go('#/stores');
    assert.equal(main.children[1].querySelector('p').textContent, '选一家店，在那儿要买的东西显示在这里');
    mounted.list.el.scrollTop = 200;                       // 右栏只是提示：记的是左栏的
    await go('#/settings');
    await go('#/stores');                                  // 后退
    assert.equal(mounted.list.el.scrollTop, 200);
    const leftPane = mounted.list.el, rightPane = mounted.detail.el;
    ctx.setLang('en');
    assert.equal(mounted.list.el, leftPane, '双栏切语言保留左栏容器');
    assert.equal(mounted.detail.el, rightPane, '双栏切语言保留右栏容器');
    assert.equal(leftPane.scrollTop, 200, '左栏滚动不跳回顶部');
    assert.equal(rightPane.querySelector('p').textContent, 'Pick a store to see what to buy there');
    ctx.setLang('zh-Hans');
    await go('#/settings');
    assert.deepEqual(panes(), ['pane pane-main view view-settings']);
    // 按着 ⌘ 点侧栏的「搜索」（在新标签页打开）：照浏览器自己的来，这一页不动
    let prevented = false;
    for (const fn of dom.doc.querySelector('#side').querySelector('nav').children[4].events.click) fn({ metaKey: true, preventDefault() { prevented = true; } });
    assert.deepEqual([prevented, loc.hash], [false, '#/settings']);

    // 搜索：ctx.navigate 马上画（不等 hashchange，在点按里 focus 搜索框 iPhone 才弹键盘）；双栏时左栏是首页，侧栏「搜索」亮着
    ctx.navigate('/search');
    assert.equal(loc.hash, '#/search');
    assert.deepEqual(panes(), ['pane pane-list view view-lists', 'pane pane-detail view view-search']);
    const q = main.querySelector('.search-input');
    assert.equal(dom.doc.activeElement, q, '焦点在搜索框');
    assert.equal(dom.doc.querySelector('#side').querySelector('.on').attrs.href, '#/search');
    assert.ok(main.children[0].querySelector('.search-entry').attrs.class.split(' ').includes('on'), '左栏的搜索入口亮着');
    await window.fire('hashchange');                       // 随后到的 hashchange：同一个地址，不再画一遍
    assert.equal(main.querySelector('.search-input'), q);
    q.value = '牛奶'; await q.fire('input');
    assert.equal(loc.hash, '#/search?q=' + encodeURIComponent('牛奶'), '地址栏跟着换（重新载入还是这次搜的）');
    // 已经在搜索页上：再点左栏的入口、侧栏的「搜索」只是把焦点给右栏的搜索框，不换成空的 #/search
    for (const link of [main.children[0].querySelector('.search-entry'), dom.doc.querySelector('#side').querySelector('.on')]) {
      q.blur();
      await link.fire('click');
      assert.equal(loc.hash, '#/search?q=' + encodeURIComponent('牛奶'));
      assert.equal(main.querySelector('.search-input'), q);
      assert.equal(q.value, '牛奶');
      assert.equal(dom.doc.activeElement, q);
    }
    resize(390);                                           // 换布局：搜索页搬到一栏，搜索框还是同一个
    assert.deepEqual(panes(), ['pane pane-main view view-search']);
    assert.equal(main.querySelector('.search-input'), q);
    assert.equal(q.value, '牛奶');
    assert.equal(body.dataset.tabs, '0', '手机上搜索是推入的页面');
    resize(1180);
    assert.equal(main.querySelector('.search-input'), q);

    // 以前的购物模式地址（#/l/<id>?shop=1、#/s/<id>?shop=1；历史记录、书签里可能还有）：打开的就是普通的清单页 / 商店页，不出错
    await go('#/l/l_groceries?shop=1');
    assert.deepEqual([body.dataset.route, main.dataset.panes], ['list', '2']);
    assert.deepEqual(panes(), ['pane pane-list view view-lists', 'pane pane-detail view view-list']);
    assert.equal(main.children[1].querySelector('.lp-name').textContent, '食材');
    await go('#/s/s_wholefoods?shop=1');
    assert.deepEqual(panes(), ['pane pane-list view view-stores', 'pane pane-detail view view-store']);
    assert.equal(main.children[1].querySelector('.lp-name').textContent, 'Whole Foods');
    resize(390);
    await go('#/s/none?shop=1');
    assert.deepEqual([body.dataset.route, body.dataset.tabs, main.querySelector('.lp-name').textContent], ['store', '0', '未指定']);
    assert.equal(main.querySelector('.shop-btn'), null, '没有「开始购物」了');

    // 屏幕常亮（本机开关，默认关）：开着时清单页、商店页上要常亮；清单页 ↔ 商店页换页时先放掉再要；去别的页面放掉
    const many = async () => { for (let i = 0; i < 10; i++) await settle(); };
    await go('#/l/l_groceries');
    await many();
    assert.deepEqual([wake.requests, main.querySelector('.awake-chip').hidden], [0, true], '默认关着：不要');
    window.__picknest.state.setLocal({ keepAwake: true });
    await go('#/s/s_costco');
    await many();
    assert.deepEqual([wake.requests, wake.released, main.querySelector('.awake-chip').hidden], [1, 0, false]);
    await go('#/l/l_tobuy');
    await many();
    assert.deepEqual([wake.requests, wake.released], [2, 1]);
    await go('#/recipes');
    await many();
    assert.deepEqual([wake.requests, wake.released], [2, 2], '离开清单页、商店页：放掉');
  } finally { dom.restore(); }
});

test('每个画面最上面一行是吸顶的栏（照 house-ledger：iOS 26 主屏幕 App 看到贴着最上面的吸顶栏才不画状态栏下面的模糊）：顶层页面是 .top-bar，推入的页面是 .lp-nav，宽屏的侧栏整个吸顶，安全模式、恢复页也有空的一行；键盘 Tab 给的焦点被挡住时滚出来；不再空出一截来躲；顶上的东西一律用 --top-inset', async () => {
  const fs = await import('node:fs');
  const raw = fs.readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
  const css = raw.replace(/\/\*[\s\S]*?\*\//g, '');
  const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  /** 这个选择器所有规则的内容连在一起（媒体查询里缩进的也算） */
  const rule = (sel) => { const m = [...css.matchAll(new RegExp(`(?:^|\\n)\\s*${esc(sel)}\\s*\\{([^}]*)\\}`, 'g'))]; assert.ok(m.length, sel); return m.map(x => x[1]).join('\n'); };
  // --top-inset 就是安全区：主屏幕 App 里不再把第一行往下推一截（用户嫌难看），也不靠 boot.js 认装没装好
  assert.match(rule(':root'), /--top-inset: env\(safe-area-inset-top, 0px\);/);
  assert.doesNotMatch(raw, /--top-clear|--safe-top|data-standalone/, '让开模糊的那一截整个去掉了');
  assert.doesNotMatch(fs.readFileSync(new URL('../src/boot.js', import.meta.url), 'utf8'), /standalone/);
  // env(safe-area-inset-top) 只在 --top-inset 的定义里出现：别的地方都经过 --top-inset，新加的顶栏不会忘了让开
  assert.equal((css.match(/safe-area-inset-top/g) || []).length, 1);
  // 顶层页面的第一行：吸顶、从 top: 0 贴着最上面、自己铺满状态栏那一截、底色不透明、盖在滚上去的内容上面；不能指望安全区不是 0，按钮那一行自己有 44px
  const bar = rule('.top-bar');
  for (const want of ['position: sticky', 'top: 0', 'z-index: 16', 'padding-top: var(--top-inset)', 'background: var(--bg)']) assert.ok(bar.includes(want), `.top-bar：${want}`);
  assert.doesNotMatch(bar, /max-width|margin|transparent|gradient|opacity/, '铺满这一栏的宽、底色整块不透明');
  assert.ok(rule('.toolbar').includes('min-height: 44px'));
  assert.ok(rule('.toolbar').includes('max-width: 720px; margin: 0 auto; padding: 0 14px'), '按钮的字和大标题一样限宽居中、左右 20px（按钮自己有 6px）');
  // 宽屏的侧栏整个吸在顶上（整页本来不滚，位置不变）：最上面一整条从左到右都是吸顶的；双栏右栏空着时上面也是一行空的栏，图标在剩下的地方居中、不多出能滚的一截
  assert.ok(rule('#side').includes('position: sticky; top: 0'), '#side 吸顶');
  assert.ok(rule('.detail-empty').includes('min-height: calc(100% - 44px - var(--top-inset))'));
  // 安全模式（页面画不出来）也先放一行空的吸顶栏，卡片不再自己让开状态栏
  const app = fs.readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
  assert.match(app, /el\.replaceChildren\(topBar\(\), h\('div\.page'/, 'safeMode 上面一行空的吸顶栏');
  assert.match(app, /m\.el\.append\(topBar\(\), h\('div\.detail-empty'/);
  assert.ok(rule('.safe-mode').includes('margin-top: 8px'));
  // 键盘 Tab 给的焦点被吸顶的栏挡住时滚出来（WebKit 给焦点时不看 scroll-margin / scroll-padding，ui/dom.js 的 revealOnTab / revealFocused；
  // tests/dom.test.mjs 查怎么滚、只管 Tab，下面一个测试查重画放回焦点时不跳）；不再每次 focusin 都管
  assert.match(app, /revealOnTab\(document, el => \(el && el\.closest \? el\.closest\('#main > \.pane'\) : null\), pane => scroller\(pane\)\);/);
  assert.doesNotMatch(app, /addEventListener\('focusin'/);
  // 本机数据坏了时盖在最上面的恢复页也是一个画面：第一行是空的吸顶栏（ui/recovery.js），滚动的容器自己不留上边、左右的边（吸顶从 padding 里面算），边距在 .page 上
  assert.match(fs.readFileSync(new URL('../src/ui/recovery.js', import.meta.url), 'utf8'), /main\.replaceChildren\(topBar\(\), h\('div\.page'/);
  assert.doesNotMatch(rule('.recovery-screen'), /padding/);
  assert.ok(rule('body .recovery-screen .page').includes('padding: 0 max(16px, env(safe-area-inset-right)) max(24px, env(safe-area-inset-bottom)) max(16px, env(safe-area-inset-left))'));
  // 大标题不再自己留顶上的空：按钮那一行在吸顶的栏里；page-head 里不放按钮（:has(> .toolbar) 那条去掉了）
  assert.ok(rule('.page-head').includes('padding: 0 20px 10px'));
  assert.doesNotMatch(css, /page-head:has/);
  for (const [sel, want] of [
    ['.page-head', 'scroll-margin-top: calc(44px + var(--top-inset))'],                   // 日历点「今天」滚回顶上：让开吸顶的栏
    ['.navbar', 'padding: var(--top-inset) '],                                            // 推入的页面的顶栏
    ['.navbar', 'min-height: calc(48px + var(--top-inset))'],
    ['.lp-nav', 'height: calc(48px + var(--top-inset)); background: var(--bg)'],          // 吸顶、底色不透明
    ['.lp-nav', 'position: sticky; top: 0'],
    ['.add-bar', 'top: calc(48px + var(--top-inset))'],
    ['#side', 'padding: calc(18px + var(--top-inset))'],
    ['.item-row', 'scroll-margin-top: calc(128px + var(--top-inset))'],
    ['.plan-day', 'scroll-margin: calc(52px + var(--top-inset))'],                        // 滚到今天：让开吸顶的栏（44）再留 8
    ['dialog.sheet, dialog.sheet.wide, dialog.sheet.confirm', 'max-height: min(92dvh, calc(100dvh - var(--top-inset)))'],
  ]) assert.ok(rule(sel).includes(want), `${sel}：${want}`);
  // 提示条放到顶上时量的也是 --top-inset，并且放在顶层页面吸顶的栏下面
  const dom = fs.readFileSync(new URL('../src/ui/dom.js', import.meta.url), 'utf8');
  assert.ok(dom.includes("height: 'var(--top-inset, env(safe-area-inset-top, 0px))'"));
  assert.match(dom, /const TOAST_AVOID = '[^']*\.top-bar[^']*'/);
});

test('三种布局里每个画面的第一个子元素都是吸顶的栏：顶层页面是 div.top-bar > div.toolbar（按钮在里面，大标题在它后面），推入的页面是 header.navbar.lp-nav（一道食谱、编辑、设置里的每一页都查），双栏右栏还没选时是空的一行', async () => {
  const storage = fakeStorage();
  const loc = { hash: '#/', protocol: 'http:' };
  const media = {};
  const mq = q => (media[q] ||= { matches: false, listeners: [], addEventListener(type, fn) { this.listeners.push(fn); } });
  const dom = installDom({ localStorage: storage, location: loc, history: { state: {}, replaceState(s, title, hash) { loc.hash = hash; }, back() {} },
    navigator: { languages: ['zh-CN'], locks: { request: async (name, fn) => fn() } },
    matchMedia: mq, setTimeout: () => 0, clearTimeout: () => {}, setInterval: () => 0, getComputedStyle: () => ({ bottom: '24px' }), requestAnimationFrame: () => 0,
    MutationObserver: class { observe() {} disconnect() {} }, CSS: { escape: String } });
  Element.prototype.scrollIntoView = function () {};       // 日历的 land() 滚到今天
  try {
    const shell = new Element('div'); shell.className = 'app';
    for (const id of ['side', 'main']) { const el = new Element('div'); el.id = id; shell.append(el); }
    const tabs = new Element('nav'); tabs.id = 'tabs';
    dom.doc.body.append(shell, tabs);
    await import('../src/app.js?test=topbar');
    const main = dom.doc.querySelector('#main');
    const settle = async () => { for (let i = 0; i < 6; i++) await new Promise(r => queueMicrotask(r)); };
    const go = async hash => { loc.hash = hash; await window.fire('hashchange'); await settle(); };
    const resize = (w) => {
      mq('(min-width: 720px)').matches = w >= 720;
      mq('(min-width: 1000px)').matches = w >= 1000;
      for (const m of Object.values(media)) for (const fn of m.listeners) fn();
    };
    const cls = (el) => (el && (el.className || el.attrs.class) || '').split(' ');
    const view = (pane) => cls(pane).find(c => c.startsWith('view-')).slice(5);
    // 顶层页面这一行里的按钮（左边占位的空 span 不算），设置是空的一行
    const BUTTONS = { lists: ['新建清单'], stores: ['管理商店'], recipes: ['AI 导入', '新建食谱'], plan: ['生成购物清单'], settings: [] };
    const seen = new Set();
    const check = (pane, hash, where) => {
      const v = view(pane), first = pane.children[0];
      if (v === 'empty') {                                   // 双栏右栏还没选：空的一行，下面是图标和一句话
        assert.ok(cls(first).includes('top-bar'), `${where}：右栏空着时第一个也是 .top-bar`);
        assert.equal(first.children[0].children.length, 0, `${where}：空的一行`);
        assert.equal(cls(pane.children[1])[0], 'detail-empty', where);
        seen.add(`${where.split(' ')[0]} empty`);
        return;
      }
      if (v in BUTTONS && !(v === 'settings' && hash !== '#/settings')) {   // 设置的子页面也是 view-settings，是推入的
        assert.ok(cls(first).includes('top-bar'), `${where} ${v}：第一个是 .top-bar`);
        assert.deepEqual(first.children.map(c => cls(c)[0]), ['toolbar'], `${where} ${v}`);
        const btns = first.querySelectorAll('.tb-btn').filter(b => !b.hidden).map(b => b.textContent.trim());
        assert.ok(BUTTONS[v].every(x => btns.some(b => b.includes(x))), `${where} ${v}：${btns}`);
        if (!BUTTONS[v].length) assert.equal(first.children[0].children.length, 0, '设置：空的一行，大标题和别的页面一样高');
        const head = pane.children[1];
        assert.deepEqual([head.tag, cls(head)[0]], ['header', 'page-head'], `${where} ${v}：大标题紧接着`);
        assert.ok(head.querySelector('h1'), `${where} ${v}`);
        assert.equal(head.querySelector('.toolbar'), null, `${where} ${v}：按钮不在 page-head 里（不然滚过大标题就不吸了）`);
        assert.equal(pane.querySelectorAll('.top-bar').length, 1, `${where} ${v}`);
        seen.add(`${where.split(' ')[0]} ${v}`);
      } else {
        assert.deepEqual([first.tag, cls(first).includes('navbar'), cls(first).includes('lp-nav')], ['header', true, true], `${where} ${v}：推入的页面的顶栏在最上面`);
        seen.add(`${where.split(' ')[0]} pushed ${v}`);
      }
    };
    const rcp = window.__picknest.ctx.put('recipes', { name: '番茄炒蛋', servings: 2, ings: [{ name: '番茄', qty: 2, unit: '个' }] });
    const PAGES = ['#/', '#/stores', '#/recipes', '#/calendar', '#/settings', '#/l/l_groceries', '#/s/s_costco', '#/s/none', '#/search',
      '#/settings/stores', '#/settings/categories', '#/settings/sync', '#/settings/data', '#/settings/goals', '#/settings/ai', '#/settings/share', '#/deleted',
      '#/r/' + rcp.id, '#/r/' + rcp.id + '/edit', '#/r/new'];
    for (const w of [390, 800, 1180]) {
      resize(w);
      for (const hash of PAGES) {
        await go(hash);
        assert.ok(main.children.length >= 1, hash);
        for (const pane of main.children) check(pane, hash, `${w} ${hash}`);
      }
    }
    for (const w of [390, 800, 1180]) {
      for (const v of Object.keys(BUTTONS)) assert.ok(seen.has(`${w} ${v}`), `${w} ${v} 查过`);
      for (const v of ['list', 'store', 'search', 'settings', 'deleted', 'recipe', 'recipeEdit']) assert.ok(seen.has(`${w} pushed ${v}`), `${w} 推入的 ${v} 查过`);
    }
    assert.ok(seen.has('1180 empty'), '双栏右栏空着的查过');
    // 双栏：首页、「商店」、「食谱」在左栏，吸顶的栏在左栏这一栏（自己滚动的 .pane）里
    await go('#/l/l_groceries');
    assert.deepEqual(main.children.map(view), ['lists', 'list']);
    assert.ok(cls(main.children[0].children[0]).includes('top-bar'));
    // 换语言就地重画：栏还是第一个
    window.__picknest.ctx.setLang('en');
    await go('#/recipes');
    assert.ok(cls(main.children[0].children[0]).includes('top-bar'));
    window.__picknest.ctx.setLang('zh-Hans');
  } finally { delete Element.prototype.scrollIntoView; dom.restore(); }
});

test('重画以后放回焦点（focus({ preventScroll: true })）不把用户滚走的页面拉回去：只有刚按了 Tab 挪过去的焦点才往回滚、露到吸顶的栏下面', async () => {
  const storage = fakeStorage();
  const loc = { hash: '#/', protocol: 'http:' };
  const dom = installDom({ localStorage: storage, location: loc, history: { state: {}, replaceState(s, title, hash) { loc.hash = hash; }, back() {} },
    navigator: { languages: ['zh-CN'], locks: { request: async (name, fn) => fn() } },
    matchMedia: () => ({ matches: false, addEventListener() {} }), setTimeout: () => 0, clearTimeout: () => {}, setInterval: () => 0, requestAnimationFrame: () => 0,
    // 吸顶的栏（.top-bar）盖到 44；别的都在屏幕上面（-200，早被滚出去了）。用过键盘以后程序给的焦点也算 :focus-visible
    getComputedStyle: el => ({ position: el.classList && el.classList.contains('top-bar') ? 'sticky' : 'static', bottom: '24px' }),
    MutationObserver: class { observe() {} disconnect() {} }, CSS: { escape: String } });
  const proto = Element.prototype, saved = { focus: proto.focus };
  Object.assign(proto, {
    getBoundingClientRect() { return this.classList.contains('top-bar') ? { top: 0, bottom: 44 } : { top: -200, bottom: -156 }; },
    matches(q) { return q === ':focus-visible'; },
    closest(sel) {
      if (sel !== '#main > .pane') return null;
      for (let el = this; el; el = el.parent) if (el.parent && el.parent.id === 'main' && el.classList.contains('pane')) return el;
      return null;
    },
    // 给焦点时像浏览器一样冒一个 focusin 到 document（app.js 在那里听）
    focus() { saved.focus.call(this); for (const fn of document.events.focusin || []) fn({ target: this }); },
  });
  try {
    const shell = new Element('div'); shell.className = 'app';
    for (const id of ['side', 'main']) { const el = new Element('div'); el.id = id; shell.append(el); }
    const tabs = new Element('nav'); tabs.id = 'tabs';
    dom.doc.body.append(shell, tabs);
    await import('../src/app.js?test=focus-restore');
    const settle = async () => { for (let i = 0; i < 6; i++) await new Promise(r => queueMicrotask(r)); };
    await settle();
    const main = dom.doc.querySelector('#main'), sc = dom.doc.scrollingElement;
    const fid = (f) => main.querySelector(`[data-fid="${f}"]`);
    // 首页「编辑」：每张清单一对 ↑↓（带 data-fid，整页重画后焦点放回同一个按钮）
    if (!fid('mv-down-l_groceries')) await fid('lists-edit').fire('click');
    const btn = fid('mv-down-l_groceries');
    assert.ok(btn);
    btn.focus();
    sc.scrollTop = 546;                                      // 用触控板把按钮滚出去了
    window.__picknest.ctx.put('stores', { name: '编的商店' });   // 像同步拉下来的：首页整页重画
    await settle();
    const again = fid('mv-down-l_groceries');
    assert.notEqual(again, btn, '整页重画过');
    assert.equal(document.activeElement, again, '焦点放回同一个按钮');
    assert.equal(sc.scrollTop, 546, '放回焦点不滚：页面不跳回去');
    // 刚按了 Tab（Shift+Tab 也是 Tab 键）挪过去的：往回滚到栏下面再留 8px
    for (const fn of document.events.keydown) fn({ key: 'Tab', shiftKey: true, target: document.body, preventDefault() {} });
    again.focus();
    assert.equal(sc.scrollTop, 546 - (44 + 200) - 8);
  } finally {
    for (const k of ['getBoundingClientRect', 'matches', 'closest']) delete proto[k];
    proto.focus = saved.focus;
    dom.restore();
  }
});
