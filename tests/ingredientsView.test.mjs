// 第 20 步「设置 → 食材」的页面（假 DOM + 真的 state.js，只用内存）：设置首页那一组的新名字和「食材」一行、「食材」页（分组、未分类在最前、
// 营养和小标签、搜索打字不重画搜索框、没找到）、一样食材的面板（分类改了清单上的跟着换、提示条能撤销；营养的「指定成…」「自己填」「用回自动认的」；
// 一个多重改 / 清空 / 加一个；常备品；常去的商店；忘掉先问、焦点给「取消」、能撤销）、食谱页点一样食材打开面板、改了分类食谱页马上重排、
// 编辑页一打开是排好的、打字时不跳、保存存排好的、估算的明细里点名字也打开面板；繁体、英文界面。全是编的数据
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as settingsView from '../src/views/settings.js';
import * as recipeView from '../src/views/recipe.js';
import * as editView from '../src/views/recipeEdit.js';
import { rowFid } from '../src/views/ingredients.js';
import * as state from '../src/core/state.js';
import { saveRecipe, liveRecipe, orderedIngredients } from '../src/core/recipes.js';
import { addFromInput, setStatus } from '../src/core/items.js';
import { setStaple, memoryOf, isStaple, memoryId } from '../src/core/memory.js';
import { saveIngredientFood } from '../src/core/estimate.js';
import { foodId, liveFood } from '../src/core/foods.js';
import { findFood } from '../src/core/nutrition.js';
import { itemId, deletedRecord } from '../src/core/store.js';
import { setStoreArchived } from '../src/core/stores.js';
import { setLang, t, STRINGS } from '../src/i18n.js';
import { Element, all, find, installDom, fakeStorage } from './helpers/dom.mjs';

const settle = async (n = 5) => { for (let i = 0; i < n; i++) await new Promise(r => setTimeout(r, 0)); };
const cls = (el, c) => (el.className || el.attrs.class || '').split(' ').includes(c);
const byCls = (root, c) => find(root, el => cls(el, c));
const allCls = (root, c) => all(root, el => cls(el, c));
const fid = (root, f) => root.querySelector(`[data-fid="${f}"]`);
const type = async (el, text) => { el.focus(); el.value = text; await el.fire('input'); };
const pick = async (sel, v) => { sel.value = v; await sel.fire('change'); };
const S = () => state.getState();
const NB = ' ';
const L = 'l_groceries';
let clock = Date.now() - 3600_000;
const now = () => (clock += 1000);

/** 藕夹（藕（切片）、猪肉末、盐、神秘酱）、炒藕片（藕、盐、葱花）；清单上「藕」「鸡蛋」要买，「藕（去皮）」已买；盐是常备品；鱼豆腐自己填过 */
function seed(s) {
  const r1 = saveRecipe(s, null, { name: '藕夹', servings: '2', ings: [{ name: '神秘酱', qty: '50', unit: 'g' }, { name: '藕（切片）', qty: '300', unit: 'g' }, { name: '盐' }, { name: '猪肉末', qty: '200', unit: 'g' }] }, now()).recipe;
  const r2 = saveRecipe(s, null, { name: '炒藕片', servings: '2', ings: [{ name: '藕', qty: '1', unit: '根' }, { name: '盐' }, { name: '葱花' }] }, now()).id;
  addFromInput(s, L, '藕', now());
  addFromInput(s, L, '鸡蛋', now());
  addFromInput(s, L, '藕（去皮）', now());
  setStatus(s, itemId(s, L, '藕（去皮）'), 'done', now());
  setStaple(s, '盐', true, now());
  saveIngredientFood(s, '鱼豆腐', { per: { kcal: '150' } }, now());
  return { r1: r1.id, r2, key: Object.fromEntries(r1.ings.map(g => [g.name, g.key])) };
}

function setup({ lang = 'zh-Hans' } = {}) {
  const dom = installDom();
  setLang(lang);
  state.load({ storage: null });
  let ids = {};
  state.mutate(s => { ids = seed(s); });
  const env = { ...dom, ids, toasts: [], navs: [], sheets: [], confirms: [], answer: true, handle: null, storage: fakeStorage() };
  const ctx = env.ctx = {
    t, lang: () => lang, layout: () => 'phone', build: 'picknest-test',
    get state() { return S(); }, get local() { return state.getLocal(); },
    setLocal: (p) => state.setLocal(p), setLang: () => {}, setTheme: () => {},
    mutate: (fn, o) => { const v = state.editVersion(); const r = state.mutate(fn, o); if (o && o.undoLabel && state.editVersion() !== v) env.toasts.push({ msg: o.undoLabel, undo: true }); return r; },
    toast: (msg, o = {}) => env.toasts.push({ msg, ...o }),
    confirm: async (o) => { env.confirms.push(o); return env.answer; },
    navigate: (p, o) => env.navs.push(o && o.replace ? 'replace:' + p : p), back: (p) => env.navs.push('back:' + p),
    backLabel: (f) => f, guard: (fn) => { env.guard = fn; },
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
  env.sheet = () => env.sheets.at(-1);
  env.done = () => { const h = env.handle; env.handle = null; if (h && h.cleanup) h.cleanup(); off(); dom.restore(); };
  return env;
}
const page = (env) => env.mount(settingsView, { name: 'settings', sub: 'ingredients' });
/** 「食材」页：[组名, [[名字, 那一行小字, 小标签…]]] */
const groupsOf = (main) => allCls(main, 'ing-grp').map(g => [g.querySelector('h2').textContent,
  allCls(g, 'ing-row').map(r => [byCls(r, 'ing-name').textContent, byCls(r, 'ing-meta').textContent, ...allCls(r, 'tag').map(x => x.textContent), ...allCls(r, 'store-chip').map(x => x.textContent)])]);
const openRow = async (env, name) => { const b = allCls(env.main, 'ing-open').find(x => byCls(x, 'ing-name').textContent === name); await b.click(); return env.sheet(); };
const item = (name, list = L) => S().data.items[itemId(S(), list, name)];
const kcal = (name) => `${findFood(name).per100.kcal}${NB}千卡 / 100${NB}g`;

test('设置首页：那一组叫「商店、分类和食材」，多一行「食材」，下面写着收录了几样、几样还没分类；数据变了跟着改', async () => {
  const env = setup();
  try {
    const main = env.mount(settingsView, { name: 'settings' });
    const sec = main.querySelector('#set-manage');
    assert.equal(sec.querySelector('h2').textContent, '商店、分类和食材');
    assert.deepEqual(all(sec, el => el.tag === 'a').map(a => [a.attrs.href, a.textContent]), [['#/settings/stores', '商店'], ['#/settings/categories', '分类'], ['#/settings/ingredients', '食材']]);
    assert.equal(byCls(sec, 'group-foot').textContent, '收录了 7 样食材，1 样还没分类');
    state.mutate(s => { saveRecipe(s, null, { name: '新的', ings: [{ name: '没见过的粉' }] }, now()); });
    await settle();
    assert.equal(byCls(sec, 'group-foot').textContent, '收录了 8 样食材，2 样还没分类');
  } finally { env.done(); }
});

test('「食材」页：按分类分组、未分类在最前，组名后面几样；每一行名字、每 100 g 的热量或「没有营养资料」、常备 / 指定的店；搜索打字只换列表、没找到说一句', async () => {
  const env = setup();
  try {
    let main = page(env);
    assert.equal(main.querySelector('h1').textContent, '食材');
    assert.ok(byCls(main, 'back'), '推入的页面有返回');
    assert.deepEqual(groupsOf(main), [
      ['未分类（1）', [['神秘酱', '没有营养资料']]],
      ['蔬果（3）', [['葱花', kcal('葱花')], ['藕', kcal('藕')], ['鱼豆腐', `150${NB}千卡 / 100${NB}g`]]],
      ['肉类海鲜（1）', [['猪肉末', kcal('猪肉末')]]],
      ['蛋奶（1）', [['鸡蛋', kcal('鸡蛋')]]],
      ['调料酱料（1）', [['盐', `0${NB}千卡 / 100${NB}g`, '常备品']]],
    ]);
    const q = fid(main, 'ing-q');
    assert.deepEqual([q.attrs.type, q.attrs['aria-label']], ['search', '搜索食材']);
    await type(q, '藕');
    assert.equal(fid(main, 'ing-q'), q, '搜索框没换');
    assert.deepEqual(groupsOf(main).map(g => g[1].map(r => r[0])), [['藕']]);
    await type(q, '魚');
    assert.deepEqual(groupsOf(main).map(g => g[1].map(r => r[0])), [['鱼豆腐']], '繁体搜简体');
    await type(q, '没有这个');
    assert.equal(byCls(main, 'ing-empty').textContent, '没有找到「没有这个」。');
    await type(q, '');
    // 数据变了只重画列表，焦点放回同一行
    const row = fid(main, rowFid('藕'));
    row.focus();
    state.mutate(s => { setStaple(s, '藕', true, now()); });
    await settle();
    assert.equal(document.activeElement, fid(main, rowFid('藕')));
    assert.equal(fid(main, 'ing-q'), q);
    assert.deepEqual(groupsOf(main)[1][1][1], ['藕', kcal('藕'), '常备品']);
    const tag = byCls(fid(main, rowFid('藕')), 'tag');
    assert.ok(cls(tag, 'rcp-staple'), '和食谱页的「常备品」一样（绿的），和灰的店名分得开');
    assert.ok(byCls(fid(main, rowFid('藕')), 'ing-sub').children.includes(tag), '小标签在营养那一行，名字一整行宽');
  } finally { env.done(); }
});

test('面板：分类改了马上存，清单上还没买的跟着换（已买的不动），提示条写着几样、能撤销；「食材」页、食谱的先后跟着变；选了自己加的分类说一句', async () => {
  const env = setup();
  try {
    const main = page(env);
    const sh = await openRow(env, '藕');
    assert.equal(sh.title, '藕');
    assert.equal(byCls(sh.el, 'ing-used').textContent, '2 道食谱用到 · 清单上 1 样还没买');
    const sel = fid(sh.el, 'ing-cat');
    assert.equal(sel.value, 'auto');
    assert.deepEqual(sel.querySelectorAll('option').map(o => o.textContent).slice(0, 3), ['自动（蔬果）', '蔬果', '肉类海鲜']);
    assert.equal(sel.querySelectorAll('option').at(-1).textContent, '未分类');
    const doneBefore = item('藕（去皮）').categoryId;
    await pick(sel, 'c_frozen');
    assert.deepEqual(env.toasts.at(-1), { msg: '「藕」改成了冷冻，清单上 1 样跟着改了', undo: true });
    assert.equal(item('藕').categoryId, 'c_frozen');
    assert.equal(item('藕（去皮）').categoryId, doneBefore, '已买的不动');
    assert.equal(fid(sh.el, 'ing-cat').value, 'c_frozen');
    await settle();
    assert.ok(groupsOf(main).some(g => g[0] === '冷冻（1）' && g[1][0][0] === '藕'), '「食材」页跟着分组');
    assert.deepEqual(orderedIngredients(S(), liveRecipe(S(), env.ids.r2)).map(g => g.name), ['葱花', '盐', '藕'], '没手动排过的食谱跟着排（冷冻算「其他」）');
    // 撤销：分类、清单上的都回来
    state.undo();
    await settle();
    assert.equal(item('藕').categoryId, 'c_produce');
    assert.equal(fid(sh.el, 'ing-cat').value, 'auto', '面板跟着重画');
    // 未分类
    await pick(fid(sh.el, 'ing-cat'), 'none');
    assert.equal(env.toasts.at(-1).msg, '「藕」改成了未分类，清单上 1 样跟着改了');
    assert.deepEqual([memoryOf(S(), '藕').categoryId, memoryOf(S(), '藕').categorySet, item('藕').categoryId], [null, true, null]);
    // 改回自动
    await pick(fid(sh.el, 'ing-cat'), 'auto');
    assert.equal(env.toasts.at(-1).msg, '「藕」改回自动（蔬果），清单上 1 样跟着改了');
    // 自己加的分类
    state.mutate(s => { s.data.categories.c_mine = { id: 'c_mine', sys: null, name: '自己的', kind: 'grocery', order: 99, createdAt: 1, updatedAt: 1 }; });
    await settle();
    await pick(fid(sh.el, 'ing-cat'), 'c_mine');
    assert.match(find(sh.el, el => el.tag === 'select' && el.dataset.fid === 'ing-cat').parent.textContent, /食谱里照自动的排在「蔬果」/);
  } finally { env.done(); }
});
const recipeOrder = (id) => liveRecipe(S(), id).ings.map(g => g.name);

test('面板：营养写着按什么算；「指定成…」「自己填」打开估算明细里那两个面板（自己填不问一个多重），自己说过的能「用回自动认的」', async () => {
  const env = setup();
  try {
    page(env);
    let sh = await openRow(env, '藕');
    assert.equal(byCls(byCls(sh.el, 'ing-nut'), 'ing-src').textContent, `按表里的「藕」· ${kcal('藕')}`);
    assert.equal(fid(sh.el, 'ing-auto'), null, '没自己说过：没有「用回自动认的」');
    await fid(sh.el, 'ing-pick').click();
    const p = env.sheet();
    assert.equal(p.title, '「藕」按哪一样算');
    await type(fid(p.el, 'est-q'), '土豆');
    const hit = allCls(p.el, 'dish-opt').find(b => b.textContent.startsWith('土豆'));
    await hit.click();
    assert.equal(liveFood(S(), foodId('藕')).ref, String(findFood('土豆').id));
    assert.match(byCls(byCls(sh.el, 'ing-nut'), 'ing-src').textContent, /^指定成「/);
    await fid(sh.el, 'ing-own').click();
    const o = env.sheet();
    assert.equal(o.title, '自己填「藕」');
    assert.equal(fid(o.el, 'est-own-grams'), null, '一个多重在面板里另有一块');
    await type(fid(o.el, 'est-own-kcal'), '80');
    await fid(o.el, 'est-own-save').click();
    assert.equal(byCls(byCls(sh.el, 'ing-nut'), 'ing-src').textContent, `自己填的 · 80${NB}千卡 / 100${NB}g`);
    await fid(sh.el, 'ing-auto').click();
    assert.equal(env.toasts.at(-1).msg, '「藕」用回自动认的了');
    assert.equal(byCls(byCls(sh.el, 'ing-nut'), 'ing-src').textContent, `按表里的「藕」· ${kcal('藕')}`);
    // 表里没有的
    sh.close();
    sh = await openRow(env, '神秘酱');
    assert.equal(byCls(byCls(sh.el, 'ing-nut'), 'ing-src').textContent, t('ing.src.none'));
    assert.equal(byCls(byCls(sh.el, 'ing-weights'), 'ing-src').textContent, '先指定成表里的一样或者自己填营养，一个多重才用得上。');
    assert.equal(fid(sh.el, 'ing-weights'), null);
  } finally { env.done(); }
});

test('面板：一个多重——表里的单位一格一个（淡淡写着表里的），改、清空（用回表里的）、加一个单位（重了的不行），几个一起存、能撤销', async () => {
  const env = setup();
  try {
    page(env);
    const sh = await openRow(env, '藕');
    const tbl = findFood('藕').grams;
    assert.equal(byCls(byCls(sh.el, 'ing-weights'), 'ing-src').textContent, Object.entries(tbl).map(([u, g]) => `一${u} ${g}${NB}g（表里的）`).join(' · '));
    await fid(sh.el, 'ing-weights').click();
    let w = env.sheet();
    assert.equal(w.title, '「藕」一个多重');
    assert.deepEqual(Object.keys(tbl).map(u => fid(w.el, 'ing-wt-' + u).attrs.placeholder), Object.values(tbl).map(String));
    await type(fid(w.el, 'ing-wt-根'), '130');
    await fid(w.el, 'ing-wt-add').click();
    await type(fid(w.el, 'ing-wt-unit' + Object.keys(tbl).length), '节');
    await type(fid(w.el, 'ing-wt-new' + Object.keys(tbl).length), '200');
    await fid(w.el, 'ing-wt-save').click();
    assert.equal(w.open, false);
    assert.deepEqual(liveFood(S(), foodId('藕')).grams, { 根: 130, 节: 200 });
    assert.equal(env.toasts.at(-1).msg, '已保存「藕」一个多重');
    assert.match(byCls(byCls(sh.el, 'ing-weights'), 'ing-src').textContent, new RegExp(`^一根 130${NB}g · 一节 200${NB}g`));
    assert.equal(fid(sh.el, 'ing-auto'), null, '只填了一个多重：营养还是自动认的，没有「用回自动认的」');
    // 清空：用回表里的；重了的单位不行
    await fid(sh.el, 'ing-weights').click();
    w = env.sheet();
    await type(fid(w.el, 'ing-wt-根'), '');
    await fid(w.el, 'ing-wt-add').click();
    const n = allCls(w.el, 'ing-wt-unit').length - 1;
    const unitIn = allCls(w.el, 'ing-wt-unit')[n];
    await type(unitIn, '节');
    await fid(w.el, 'ing-wt-save').click();
    assert.equal(w.open, true, '重了：不存');
    assert.match(unitIn.parent.parent.textContent, /这个单位已经有了/);
    await type(unitIn, '');
    await fid(w.el, 'ing-wt-save').click();
    assert.deepEqual(liveFood(S(), foodId('藕')).grams, { 节: 200 });
    state.undo();
    assert.deepEqual(liveFood(S(), foodId('藕')).grams, { 根: 130, 节: 200 }, '一次撤销');
  } finally { env.done(); }
});

test('面板：常备品开关；常去的商店（自动写着按买过的哪家；指定的只管以后加的；指定的店归档了照样列着）；都能撤销', async () => {
  const env = setup();
  try {
    page(env);
    const sh = await openRow(env, '藕');
    const sw = fid(sh.el, 'ing-staple');
    assert.deepEqual([sw.attrs.role, sw.attrs['aria-checked']], ['switch', 'false']);
    await sw.click();
    assert.equal(isStaple(S(), '藕（切片）'), true);
    assert.equal(fid(sh.el, 'ing-staple').attrs['aria-checked'], 'true');
    assert.equal(env.toasts.at(-1).msg, '「藕」标成了常备品');
    await fid(sh.el, 'ing-staple').click();
    assert.equal(isStaple(S(), '藕'), false);
    // 商店
    const sel = fid(sh.el, 'ing-store');
    assert.equal(sel.querySelectorAll('option')[0].textContent, '自动（按买过的：Whole Foods）', '「藕（去皮）」在「食材」清单的默认商店买过');
    state.mutate(s => { s.data.items[itemId(s, L, '藕')] = { ...s.data.items[itemId(s, L, '藕')], storeId: 's_costco' }; setStatus(s, itemId(s, L, '藕'), 'done', now()); });
    await settle();
    assert.equal(fid(sh.el, 'ing-store').querySelectorAll('option')[0].textContent, '自动（按买过的：Costco）');
    const before = item('鸡蛋').storeId;
    await pick(fid(sh.el, 'ing-store'), 's_hmart');
    assert.equal(memoryOf(S(), '藕').storeId, 's_hmart');
    assert.equal(env.toasts.at(-1).msg, '「藕」以后默认在 H Mart 买');
    assert.equal(item('鸡蛋').storeId, before);
    state.mutate(s => { setStoreArchived(s, 's_hmart', true, now()); });
    await settle();
    const opts = fid(sh.el, 'ing-store').querySelectorAll('option');
    assert.equal(fid(sh.el, 'ing-store').value, 's_hmart');
    assert.ok(opts.some(o => o.textContent === 'H Mart（已归档）'));
    await pick(fid(sh.el, 'ing-store'), 'auto');
    assert.equal('storeId' in memoryOf(S(), '藕'), false);
    assert.equal(env.toasts.at(-1).msg, '「藕」的商店改回按买过的');
  } finally { env.done(); }
});

test('面板：删除（忘掉）先问（danger：焦点先给「取消」），说清会清掉什么、还有几道食谱几样东西用着；忘掉以后照样列着、能撤销；什么也没记过的没有这个按钮', async () => {
  const env = setup();
  try {
    const main = page(env);
    let sh = await openRow(env, '神秘酱');
    assert.equal(fid(sh.el, 'ing-forget'), null, '什么也没记过');
    sh.close();
    sh = await openRow(env, '藕');
    await pick(fid(sh.el, 'ing-cat'), 'c_meat');
    await pick(fid(sh.el, 'ing-store'), 's_target');
    env.answer = false;
    await fid(sh.el, 'ing-forget').click();
    const c = env.confirms.at(-1);
    assert.deepEqual([c.title, c.danger, c.confirmLabel], ['删除「藕」的设置？', true, '删除'], '按钮、标题、提示条说的是同一件事');
    assert.equal(c.message, '会清掉：分类、常去的商店、买过的记录、加过的记录（打字时的联想、记住的单位）。食谱和清单上的东西不变。还有 2 道食谱、清单上 1 样用着它：还会列在这里，按自动的算。');
    assert.ok(memoryOf(S(), '藕'), '取消了不删');
    env.answer = true;
    await fid(sh.el, 'ing-forget').click();
    assert.equal(sh.open, false);
    assert.equal(S().data.memory[memoryId('藕')].deleted, true);
    assert.equal(env.toasts.at(-1).msg, '已删除「藕」的设置');
    await settle();
    assert.ok(groupsOf(main).some(g => g[0].startsWith('蔬果') && g[1].some(r => r[0] === '藕')), '还用着：照样列着、按自动的算');
    assert.equal(item('藕').categoryId, 'c_meat', '清单上的不变');
    state.undo();
    assert.equal(memoryOf(S(), '藕').storeId, 's_target');
  } finally { env.done(); }
});

test('食谱页：每样食材的名字是按钮（读屏念「…的设置」），点了打开面板（带说明的写法说按哪一样算）；面板里改了分类，食谱页马上按新的排', async () => {
  const env = setup();
  try {
    const main = env.mount(recipeView, { name: 'recipe', id: env.ids.r1 });
    const names = () => allCls(main, 'rcp-ing-btn').map(b => b.textContent);
    assert.deepEqual(names(), ['猪肉末', '藕（切片）', '神秘酱', '盐'], '没手动排过：按现在的分类（「…酱」是调料）');
    const btn = fid(main, 'rcp-ing-' + env.ids.key['藕（切片）']);
    assert.deepEqual([btn.attrs['aria-label'], btn.attrs['aria-haspopup']], ['「藕（切片）」的设置', 'dialog']);
    await btn.click();
    const sh = env.sheet();
    assert.equal(sh.title, '藕');
    assert.equal(byCls(sh.el, 'ing-based').textContent, '「藕（切片）」按「藕」算：括号、逗号后面的是说明。');
    await pick(fid(sh.el, 'ing-cat'), 'c_frozen');
    await settle();
    assert.deepEqual(names(), ['猪肉末', '神秘酱', '盐', '藕（切片）'], '冷冻算「其他」：马上排到最后');
    assert.deepEqual(recipeOrder(env.ids.r1), ['神秘酱', '藕（切片）', '盐', '猪肉末'], '存的不变（保存时才存排好的）');
    // 手动排过的照存的
    state.mutate(s => { s.data.recipes[env.ids.r1] = { ...s.data.recipes[env.ids.r1], ordered: true }; });
    await settle();
    assert.deepEqual(names(), ['神秘酱', '藕（切片）', '盐', '猪肉末']);
  } finally { env.done(); }
});

test('编辑页：没手动排过的一打开是排好的（不算修改）、打字时不跳、保存存排好的；估算的明细里点名字也打开面板，改了明细跟着变', async () => {
  const env = setup();
  try {
    state.mutate(s => { s.data.recipes[env.ids.r2] = { ...s.data.recipes[env.ids.r2], ings: [...s.data.recipes[env.ids.r2].ings].reverse() }; });
    assert.deepEqual(recipeOrder(env.ids.r2), ['葱花', '盐', '藕']);
    let main = env.mount(editView, { name: 'recipeEdit', id: env.ids.r2 }, { storage: env.storage });
    const rowNames = () => allCls(main, 're-row').map(r => byCls(r, 're-name').value);
    assert.deepEqual(rowNames(), ['葱花', '藕', '盐']);
    assert.equal(env.guard(), false, '打开时排了不算修改');
    // 把「盐」改成「五花肉」：写着的时候不跳
    const salt = allCls(main, 're-row')[2];
    await type(byCls(salt, 're-name'), '五花肉');
    assert.deepEqual(rowNames(), ['葱花', '藕', '五花肉']);
    await fid(main, 're-save').click();
    await settle();
    assert.deepEqual(recipeOrder(env.ids.r2), ['五花肉', '葱花', '藕'], '保存时整张排好再存');
    // 估算的明细（食谱页打开的）：名字是按钮
    main = env.mount(recipeView, { name: 'recipe', id: env.ids.r1 });
    await fid(main, 'rcp-est').click();
    const est = env.sheet();
    const nameBtn = allCls(est.el, 'est-name-btn').find(b => b.textContent === '神秘酱');
    assert.equal(nameBtn.attrs['aria-label'], '「神秘酱」的设置');
    await nameBtn.click();
    const sh = env.sheet();
    assert.equal(sh.title, '神秘酱');
    await fid(sh.el, 'ing-own').click();
    await type(fid(env.sheet().el, 'est-own-kcal'), '300');
    await fid(env.sheet().el, 'est-own-save').click();
    await settle();
    assert.ok(allCls(byCls(est.el, 'est-counted'), 'est-name-btn').some(b => b.textContent === '神秘酱'), '明细跟着变：算进去了');
  } finally { env.done(); }
});

test('繁体（台灣用語）、英文界面：设置首页那一组、「食材」页、面板', async () => {
  let env = setup({ lang: 'zh-Hant-TW' });
  try {
    const home = env.mount(settingsView, { name: 'settings' });
    assert.equal(home.querySelector('#set-manage').querySelector('h2').textContent, '商店、分類和食材');
    const main = page(env);
    assert.equal(main.querySelector('h1').textContent, '食材');
    assert.equal(groupsOf(main)[0][0], '未分類（1）');
    assert.equal(groupsOf(main)[0][1][0][1], '沒有營養資料');
    const sh = await openRow(env, '藕');
    assert.equal(byCls(byCls(sh.el, 'ing-nut'), 'ing-src').textContent, `依表裡的「藕」· ${findFood('藕').per100.kcal}${NB}大卡 / 100${NB}g`);
    assert.equal(fid(sh.el, 'ing-forget').textContent, '刪除這一項的設定');
  } finally { env.done(); }
  env = setup({ lang: 'en' });
  try {
    const main = page(env);
    assert.equal(main.querySelector('h1').textContent, 'Ingredients');
    assert.equal(groupsOf(main)[0][0], 'Uncategorized (1)');
    const sh = await openRow(env, '藕');
    assert.equal(byCls(sh.el, 'ing-used').textContent, 'Used in 2 recipes · 1 item to buy on lists');
    await pick(fid(sh.el, 'ing-cat'), 'c_meat');
    assert.equal(env.toasts.at(-1).msg, '“藕” is now Meat & Seafood; 1 list item moved too');
  } finally { env.done(); }
  // 繁體的字：台灣用語（設定、儲存、刪除……），不是「繁体字 + 大陆用词」
  for (const [k, v] of Object.entries(STRINGS['zh-Hant-TW'])) {
    if (!k.startsWith('ing.') && k !== 'set.manageH') continue;
    const s = typeof v === 'function' ? v({ n: 2, name: 'x' }) : v;
    assert.ok(!/設置|默認|保存|信息|視頻|菜單|軟件|搜索/.test(s), `${k}：${s}`);
  }
});

// ---------- 复查以后补的 ----------
test('面板关上以后焦点回到那一样（改了分类，这一行挪到了别的组、列表重画过）；忘掉以后不再列着的回到搜索框；食谱页、估算的明细里也一样', async () => {
  const env = setup();
  try {
    const main = page(env);
    const row = fid(main, rowFid('神秘酱'));
    row.focus();
    await row.click();
    let sh = env.sheet();
    await pick(fid(sh.el, 'ing-cat'), 'c_condiments');
    await settle();
    assert.notEqual(fid(main, rowFid('神秘酱')), row, '列表重画过：原来的按钮不在了');
    sh.close();
    await settle();
    assert.equal(document.activeElement, fid(main, rowFid('神秘酱')));
    assert.ok(groupsOf(main).some(g => g[0].startsWith('调料酱料') && g[1].some(r => r[0] === '神秘酱')), '挪到了调料酱料');
    // 只有 foods 那一条的「鱼豆腐」：忘掉以后就不列了
    await fid(main, rowFid('鱼豆腐')).click();
    env.answer = true;
    await fid(env.sheet().el, 'ing-forget').click();
    await settle();
    assert.equal(fid(main, rowFid('鱼豆腐')), null);
    assert.equal(document.activeElement, fid(main, 'ing-q'));
    // 食谱页
    const rmain = env.mount(recipeView, { name: 'recipe', id: env.ids.r1 });
    const key = env.ids.key['藕（切片）'];
    await fid(rmain, 'rcp-ing-' + key).click();
    sh = env.sheet();
    await pick(fid(sh.el, 'ing-cat'), 'c_frozen');
    await settle();
    sh.close();
    await settle();
    assert.equal(document.activeElement, fid(rmain, 'rcp-ing-' + key));
    // 估算的明细
    await fid(rmain, 'rcp-est').click();
    const est = env.sheet();
    const nb = allCls(est.el, 'est-name-btn').find(b => b.textContent === '神秘酱');
    await nb.click();
    sh = env.sheet();
    await fid(sh.el, 'ing-own').click();
    await type(fid(env.sheet().el, 'est-own-kcal'), '300');
    await fid(env.sheet().el, 'est-own-save').click();
    await settle();
    sh.close();
    await settle();
    const now2 = allCls(est.el, 'est-name-btn').find(b => b.textContent === '神秘酱');
    assert.notEqual(now2, nb, '明细重画过');
    assert.equal(document.activeElement, now2);
  } finally { env.done(); }
});

test('面板：自动的分类和食谱里自动排的那一组不一样时说一句（豆腐：清单上在蔬果，食谱里在蛋奶豆制品）；常备品开关读屏只念「常备品」；新加一个单位的那一行写着「克」', async () => {
  const env = setup();
  try {
    state.mutate(s => { saveRecipe(s, null, { name: '麻婆豆腐', ings: [{ name: '豆腐' }] }, now()); });
    page(env);
    let sh = await openRow(env, '豆腐');
    const sel = fid(sh.el, 'ing-cat');
    assert.equal(sel.querySelectorAll('option')[0].textContent, '自动（蔬果）');
    assert.equal(byCls(sel.parent, 'f-help').textContent, '食谱里现在自动排在「蛋奶豆制品」。选了分类以后，清单上还没买的跟着换，没手动排过的食谱也按它排。');
    await pick(sel, 'c_dairy');
    assert.equal(byCls(fid(sh.el, 'ing-cat').parent, 'f-help').textContent, t('ing.catHelp'), '选了：食谱按选的排，不用再说');
    sh.close();
    sh = await openRow(env, '藕');
    assert.equal(byCls(fid(sh.el, 'ing-cat').parent, 'f-help').textContent, t('ing.catHelp'), '藕：自动的蔬果，食谱里也是蔬果');
    const sw = fid(sh.el, 'ing-staple');
    assert.deepEqual([sw.attrs['aria-label'], sw.attrs['aria-describedby']], ['常备品', 'ing-staple-hint'], '下面那句只在说明里念一遍');
    await fid(sh.el, 'ing-weights').click();
    const w = env.sheet();
    await fid(w.el, 'ing-wt-add').click();
    const fresh = allCls(w.el, 'ing-wt-new').at(-1);
    const [unitIn, gramsIn] = all(fresh, el => el.tag === 'input');
    assert.deepEqual([unitIn.attrs.placeholder, gramsIn.attrs.placeholder, gramsIn.attrs['aria-label']], ['单位（盒、根……）', '克', '克']);
    assert.equal(byCls(fresh.parent, 'f-label').textContent, '新的单位', '不和下面的按钮「加一个单位」重复');
  } finally { env.done(); }
});

test('点的地方够大：食谱页那一行的名字按钮撑满整行（数量也能点），估算明细里的名字至少 44 × 44、下面的「指定成…」盖在它上面；「改」至少 44 × 44；搜索框和卡片一样宽', async () => {
  const css = (await import('node:fs')).readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
  const rule = (sel) => { const m = css.match(new RegExp('(?:^|\\n)' + sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ' \\{([^}]*)\\}')); return m ? m[1] : ''; };
  assert.match(rule('.rcp-ing-btn::after'), /position: absolute; inset: 0/);
  assert.match(rule('.group-row'), /position: relative/, '撑满的是那一行（li）');
  assert.match(rule('.est-name-btn::after'), /inset: -10px -14px/);
  assert.match(rule('.est-line .est-acts'), /position: relative/);
  assert.match(rule('.ing-sec-head .link-btn'), /min-width: 44px; min-height: 44px/);
  assert.match(rule('.est-acts .link-btn'), /min-height: 44px; margin: -4px 0/, '「指定成…」「自己填」「合并到…」至少 44 高，占的地方还是 36');
  assert.match(rule('.ing-search'), /margin: 12px 0 2px/);
  assert.match(rule('.ing-name'), /-webkit-line-clamp: 2/);
});
