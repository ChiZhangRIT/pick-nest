// ui/dom.js 的确认框和提示条（读屏、键盘）：假 DOM（tests/helpers/dom.mjs），<dialog> 的 showModal / close 在这里补上。全是编的文字
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { confirmDialog, toast, sheet, h, revealFocused, revealOnTab } from '../src/ui/dom.js';
import { setLang } from '../src/i18n.js';
import { Element, find, installDom } from './helpers/dom.mjs';

const wait = (ms) => new Promise(r => setTimeout(r, ms));
function setup() {
  const dom = installDom({ getComputedStyle: () => ({ bottom: '24px' }), requestAnimationFrame: () => 0, MutationObserver: class { observe() {} disconnect() {} } });
  setLang('zh-Hans');
  const make = dom.doc.createElement;
  dom.doc.createElement = (tag) => {
    const el = make(tag);
    if (tag === 'dialog') {
      el.showModal = () => { el.open = true; };
      el.close = () => { el.open = false; el.fire('close'); };
    }
    return el;
  };
  window.innerHeight = 800; window.innerWidth = 400;
  const main = new Element('main'); main.id = 'main';
  dom.doc.body.append(main);
  return { ...dom, main };
}
const dialog = (doc) => find(doc.body, el => el.tag === 'dialog');
const button = (root, text) => find(root, el => el.tag === 'button' && el.textContent === text);

test('确认框：只有一句话时那句话就是它的名字（读屏打开就念问题）；有标题时标题是名字、那句话是说明；会删东西的焦点先给「取消」', async () => {
  const env = setup();
  try {
    let p = confirmDialog({ message: '放弃没保存的修改？', cancelLabel: '继续编辑', confirmLabel: '放弃', danger: true });
    let d = dialog(env.doc);
    const msg = find(d, el => el.tag === 'p');
    assert.equal(d.getAttribute('aria-label'), null);
    assert.equal(d.getAttribute('aria-labelledby'), msg.id);
    assert.equal(env.doc.activeElement, button(d, '继续编辑'), 'danger：连按两下回车不会直接放弃');
    await button(d, '放弃').fire('click');
    assert.equal(await p, true);
    p = confirmDialog({ title: '删除「木工」？', message: '里面的 3 样东西会跟着隐藏。', confirmLabel: '删除', danger: true });
    d = dialog(env.doc);
    assert.equal(d.getAttribute('aria-label'), '删除「木工」？');
    assert.equal(d.getAttribute('aria-describedby'), find(d, el => el.tag === 'p').id);
    await button(d, '取消').fire('click');
    assert.equal(await p, false);
    p = confirmDialog({ message: '「食材」上已经有「电池」了，合并成一条？', confirmLabel: '合并' });
    d = dialog(env.doc);
    assert.equal(env.doc.activeElement, button(d, '合并'), '不会删东西的：焦点给确定');
    await button(d, '合并').fire('click');
    assert.equal(await p, true);
  } finally { env.restore(); }
});

test('确认框：标题、那句话让开提示条（还开着的「撤销」挪进来时放到确认框上面，不盖住问的话）；按钮条本来就让开', async () => {
  const env = setup();
  try {
    const p = confirmDialog({ title: '把「生抽」设成「酱油」的别名？', message: '设成别名以后，清单上写「生抽」也算成「酱油」。', confirmLabel: '设成别名', cancelLabel: '不用' });
    const d = dialog(env.doc);
    const head = find(d, el => (el.className || el.attrs.class || '').split(' ').includes('sheet-head'));
    const body = find(d, el => (el.className || el.attrs.class || '').split(' ').includes('sheet-body'));
    assert.deepEqual([head.dataset.toastAvoid, body.dataset.toastAvoid], ['1', '1']);
    await button(d, '不用').fire('click');
    assert.equal(await p, false);
  } finally { env.restore(); }
});

test('提示条：读屏念一直在页面里的 #toast-live；焦点在「撤销」上时不倒计时；按了「撤销」焦点回到原来的地方，不掉回 <body>', async () => {
  const env = setup();
  try {
    const before = new Element('button'); before.dataset.fid = 'lp-clear';
    env.main.append(before);
    before.focus();
    let undone = 0;
    toast('已清除 2 样', { ms: 40, action: { label: '撤销', run: () => { undone++; } } });
    const el = env.doc.querySelector('#toast');
    const live = env.doc.querySelector('#toast-live');
    assert.equal(el.getAttribute('role'), null, '提示条本身不是 live region（空着时不在读屏的树里）');
    assert.equal(live.getAttribute('role'), 'status');
    // 键盘一路 Tab 到「撤销」：焦点在上面就不关
    const undo = button(el, '撤销');
    for (const fn of el.events.focusin) fn({ target: undo, relatedTarget: before });
    undo.focus();
    await wait(150);
    assert.ok(el.classList.contains('on'), '焦点在上面：不倒计时');
    assert.equal(live.textContent, '已清除 2 样');
    await undo.fire('click');
    await wait(0);
    assert.equal(undone, 1);
    assert.equal(env.doc.activeElement, before, '焦点回到按「撤销」之前的地方');
    assert.ok(!el.classList.contains('on'));
    // 没碰它：照常到时间就关
    toast('已删除「台灯」', { ms: 20 });
    await wait(60);
    assert.ok(!el.classList.contains('on'));
  } finally { env.restore(); }
});

test('提示条：面板开着时在最上面那个面板里（模态面板外面都是 inert，「撤销」才按得到）；面板关了挪到下面那个面板 / <body>，还在倒计时的不跟着没了；撤销后焦点回到重画出来的同一个按钮', async () => {
  const env = setup();
  try {
    const row = () => h('button', { type: 'button', dataset: { fid: 'tm-ren-1' } }, '改名');
    const body = h('div', null, row());
    const mgr = sheet(body, { title: '管理标签' });
    let undone = 0;
    toast('已删除标签「下饭」', { ms: 1000, action: { label: '撤销', run: () => { undone++; body.replaceChildren(row()); } } });
    const el = env.doc.querySelector('#toast');
    const inTop = () => { const open = env.doc.querySelectorAll('dialog').filter(d => d.open); return open[open.length - 1].contains(button(el, '撤销')); };
    assert.equal(el.parentNode, mgr.el, '在管理标签的面板里，不在 <body>（被面板挡着）');
    assert.ok(inTop());
    // 上面又开了一个面板（确认框）：提示条还开着，挪到它里面；它关了回到管理标签
    const p = confirmDialog({ title: '删除标签「快手」？', confirmLabel: '删除', danger: true });
    assert.ok(inTop(), '最上面的面板里');
    const cd = env.doc.body.children.find(c => c.tag === 'dialog' && c !== mgr.el);
    assert.equal(el.parentNode, cd);
    await button(cd, '取消').fire('click');
    assert.equal(await p, false);
    assert.equal(el.parentNode, mgr.el, '确认框关了：回到管理标签，「撤销」还在');
    assert.ok(el.classList.contains('on'));
    // 键盘：从「改名」Tab 到「撤销」按下 → 面板重画了那一行，焦点给新的「改名」（面板外面的标题给不了焦点）
    const before = find(body, x => x.dataset.fid === 'tm-ren-1');
    const undo = button(el, '撤销');
    for (const fn of el.events.focusin) fn({ target: undo, relatedTarget: before });
    undo.focus();
    await undo.fire('click');
    await wait(0);
    assert.equal(undone, 1);
    const now = find(body, x => x.dataset.fid === 'tm-ren-1');
    assert.notEqual(now, before);
    assert.equal(env.doc.activeElement, now);
    // 提示条开着时关面板：挪回 <body>，不跟着面板一起没了
    const last = toast('已把「快手」改成「快炒」', { ms: 1000, action: { label: '撤销', run: () => {} } });
    assert.equal(el.parentNode, mgr.el);
    mgr.close();
    assert.equal(el.parentNode, env.doc.body);
    assert.ok(el.classList.contains('on') && button(el, '撤销'));
    // 面板关着时开一个新的：还开着的提示条跟进去
    const next = sheet(h('p', null, '编的内容'), { title: '另一个面板' });
    assert.equal(el.parentNode, next.el);
    next.close();
    assert.equal(el.parentNode, env.doc.body);
    last.close();
  } finally { env.restore(); }
});

test('键盘（Tab）给的焦点被吸顶的栏挡住：往回滚到栏下面再留 8px（WebKit 给焦点时不看 scroll-margin / scroll-padding）；手指点的、就在吸顶栏里的、没挡住的不滚，排在后面的吸顶栏不算', () => {
  // 假的一栏：每个元素给一个在屏幕上的上下边（像 getBoundingClientRect），sticky 的是吸顶的
  const box = (tag, top, bottom, sticky = false) => {
    const el = new Element(tag);
    Object.assign(el, { kb: true, sticky, getBoundingClientRect: () => ({ top, bottom }), matches: q => q === ':focus-visible' && el.kb });
    return el;
  };
  const dom = installDom({ getComputedStyle: el => ({ position: el.sticky ? 'sticky' : 'static' }) });
  try {
    // 顶层页面滚下去了：吸顶的栏（59 的刘海 + 44）盖到 103，下面一行在 16–72，被挡住
    const pane = new Element('section');
    const bar = box('div', 0, 103, true), head = box('header', -200, -150), page = box('div', -150, 2000);
    const row = box('a', 16, 72), seen = box('a', 120, 176), btn = box('button', 60, 100);
    page.append(row, seen); bar.append(btn); pane.append(bar, head, page);
    const sc = { scrollTop: 360 };
    row.kb = false;
    revealFocused(row, pane, sc);
    assert.equal(sc.scrollTop, 360, '手指、鼠标点的不滚：点得到就没被挡着');
    row.kb = true;
    revealFocused(row, pane, sc);
    assert.equal(sc.scrollTop, 360 - (103 - 16) - 8, '露到栏下面再留 8px');
    sc.scrollTop = 360;
    revealFocused(seen, pane, sc);
    assert.equal(sc.scrollTop, 360, '没挡住的不滚');
    revealFocused(btn, pane, sc);
    assert.equal(sc.scrollTop, 360, '就在吸顶的栏里的不滚');
    revealFocused(pane, pane, sc);
    assert.equal(sc.scrollTop, 360, '焦点给的是整栏（换页以后）不滚');
    sc.scrollTop = 30;
    revealFocused(row, pane, sc);
    assert.equal(sc.scrollTop, 0, '滚不过顶');
    // 认不出 :focus-visible 的旧浏览器（matches 抛错）：照样滚
    row.matches = () => { throw new SyntaxError('bad selector'); };
    sc.scrollTop = 360;
    revealFocused(row, pane, sc);
    assert.equal(sc.scrollTop, 265);

    // 清单页：顶栏（0–107）+ 吸在它下面的快速添加（107–180）。大标题里的东西只会被顶栏挡（快速添加排在它后面），下面的一行两条一起算
    const list = new Element('section');
    const nav = box('header', 0, 107, true), lhead = box('header', 40, 100), add = box('div', 107, 180, true), body = box('div', 180, 3000);
    const title = box('button', 50, 90), item = box('li', 120, 170);
    lhead.append(title); body.append(item); list.append(nav, lhead, add, body);
    const ls = { scrollTop: 500 };
    revealFocused(title, list, ls);
    assert.equal(ls.scrollTop, 500 - (107 - 50) - 8, '只算排在它前面的吸顶栏');
    ls.scrollTop = 500;
    revealFocused(item, list, ls);
    assert.equal(ls.scrollTop, 500 - (180 - 120) - 8, '顶栏和快速添加一起挡着');
  } finally { dom.restore(); }
});

test('只有刚按了 Tab（Shift+Tab）挪过去的焦点才滚出来：重画以后程序放回焦点（focus({ preventScroll: true })）、别的键、面板里的都不滚', () => {
  const dom = installDom({ getComputedStyle: el => ({ position: el.sticky ? 'sticky' : 'static' }) });
  try {
    // 顶层页面滚下去了：吸顶的栏盖到 44，焦点给的那一行在 -200（早被滚出去了）
    const box = (tag, top, bottom, sticky = false) => Object.assign(new Element(tag), { sticky, getBoundingClientRect: () => ({ top, bottom }), matches: q => q === ':focus-visible' });
    const pane = new Element('section'), bar = box('div', 0, 44, true), page = box('div', -300, 2000), row = box('button', -200, -156), sheetBtn = box('button', -200, -156);
    page.append(row); pane.append(bar, page);
    const sc = { scrollTop: 546 };
    let clock = 1000;
    revealOnTab(dom.doc, el => (el === row ? pane : null), p => (p === pane ? sc : null), () => clock);
    const key = (k) => { for (const fn of dom.doc.events.keydown) fn({ key: k, target: dom.doc.body }); };
    const focusin = (el) => { for (const fn of dom.doc.events.focusin) fn({ target: el }); };
    focusin(row);
    assert.equal(sc.scrollTop, 546, '没按 Tab：程序放回的焦点（同步拉下来、撤销以后重画）不把滚走的页面拉回去');
    key('ArrowDown'); focusin(row);
    assert.equal(sc.scrollTop, 546, '别的键不算');
    key('Tab'); clock += 5; focusin(row);
    assert.equal(sc.scrollTop, 546 - (44 + 200) - 8, 'Tab 挪过去的：露到栏下面再留 8px');
    sc.scrollTop = 546;
    clock += 400; focusin(row);
    assert.equal(sc.scrollTop, 546, '按完 Tab 隔了一阵子再给的焦点不算');
    key('Tab'); focusin(sheetBtn);
    assert.equal(sc.scrollTop, 546, '不在页面的一栏里（面板里）的不管');
  } finally { dom.restore(); }
});

test('提示条：面板里有 data-toast-slot="1" 的（快速记的标题那一行）放在它上面，不放在下面盖住接着要点的「＋」；别的面板照旧在下面', async () => {
  const env = setup();
  try {
    const tst = new Element('div'); tst.id = 'toast'; Object.assign(tst, { offsetHeight: 48, offsetWidth: 300 });
    env.doc.body.append(tst);
    const s = sheet(h('p', null, '编的内容'), { title: '记到午饭' });
    const head = find(s.el, el => (el.attrs.class || '').split(' ').includes('sheet-head'));
    head.dataset.toastSlot = '1';
    head.getBoundingClientRect = () => ({ top: 100, bottom: 156, left: 0, right: 400, width: 400, height: 56 });
    const one = toast('已记「拿铁」到午饭', { ms: 1000, action: { label: '撤销', run: () => {} } });
    assert.equal(tst.parentNode, s.el, '在面板里');
    assert.ok(tst.classList.contains('at-top'));
    assert.deepEqual([tst.style.top, tst.style.bottom], ['104px', 'auto'], '和标题那一行上下居中');
    assert.deepEqual([tst.style.maxWidth, tst.style.left], ['328px', '162px'], '贴着左边（中线 = 12 + 一半宽）、右边让出 ✕');
    one.close();
    s.close();
    // 没有指定位置的面板：照旧放在下面（CSS 的 bottom）
    const other = sheet(h('p', null, '编的内容'), { title: '另一个面板' });
    const two = toast('已删除「台灯」', { ms: 1000 });
    assert.equal(tst.parentNode, other.el);
    assert.ok(!tst.classList.contains('at-top'));
    assert.deepEqual([tst.style.top, tst.style.left, tst.style.maxWidth], ['', '', ''], '上一次放在标题上的位置、宽度都清掉');
    two.close();
    other.close();
  } finally { env.restore(); }
});
