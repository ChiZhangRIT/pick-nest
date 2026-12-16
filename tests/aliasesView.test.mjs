// 第 21 步「别名 / 合并成一样」的页面（假 DOM + 真的 state.js，只用内存）：一样食材面板的「别名」一节和「拿掉」、「加别名」（选已有的 / 写新的、
// 有自己设置的先问会并进来）、别名的面板（「是「藕」的别名」点了换成「藕」的、「不再是别名」）、「合并到…」（只在「食材」页打开的面板里）、
// 「食材」页别名在那一样的一行里（搜别名也找得到）、提示条撤销、食谱页点「莲藕」打开别名的面板、「加到清单」「生成购物清单」写「清单上叫「藕」」；
// 繁体、英文界面；面板里的「在食谱里改名」（2026-12-15：以前是「食谱」页的「食材替换」；改完问要不要设成别名）。全是编的数据
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as settingsView from '../src/views/settings.js';
import * as recipeView from '../src/views/recipe.js';
import * as state from '../src/core/state.js';
import { saveRecipe } from '../src/core/recipes.js';
import { addFromInput } from '../src/core/items.js';
import { setStaple, memoryOf, canonicalKey } from '../src/core/memory.js';
import { aliasInto, setIngredientCategory } from '../src/core/ingredients.js';
import { saveIngredientFood } from '../src/core/estimate.js';
import { rememberFood, foodOf, liveFood, foodId } from '../src/core/foods.js';
import { addEntry } from '../src/core/plan.js';
import { addToListSheet } from '../src/ui/addToList.js';
import { planListSheet } from '../src/ui/planList.js';
import { hash64 } from '../src/core/store.js';
import { setLang, t } from '../src/i18n.js';
import { Element, all, find, installDom, fakeStorage } from './helpers/dom.mjs';

const settle = async (n = 5) => { for (let i = 0; i < n; i++) await new Promise(r => setTimeout(r, 0)); };
const cls = (el, c) => (el.className || el.attrs.class || '').split(' ').includes(c);
const byCls = (root, c) => find(root, el => cls(el, c));
const allCls = (root, c) => all(root, el => cls(el, c));
const fid = (root, f) => root.querySelector(`[data-fid="${f}"]`);
const type = async (el, text) => { el.focus(); el.value = text; await el.fire('input'); };
const S = () => state.getState();
const L = 'l_groceries';
let clock = Date.now() - 3600_000;
const now = () => (clock += 1000);

/** 莲藕排骨汤（莲藕、排骨）、炒藕片（藕、葱）；「藕片」是「藕」的别名；「莲藕」自己设了分类（冷冻）、营养；清单上「莲藕」要买 */
function seed(s) {
  const soup = saveRecipe(s, null, { name: '莲藕排骨汤', servings: '2', ings: [{ name: '莲藕', qty: '300', unit: 'g' }, { name: '排骨', qty: '500', unit: 'g' }] }, now()).recipe;
  const fry = saveRecipe(s, null, { name: '炒藕片', servings: '2', ings: [{ name: '藕', qty: '200', unit: 'g' }, { name: '葱' }] }, now()).recipe;
  aliasInto(s, '藕片', '藕', now());
  setIngredientCategory(s, '莲藕', 'c_frozen', now());
  saveIngredientFood(s, '莲藕', { per: { kcal: '80' } }, now());
  addFromInput(s, L, '莲藕', now());
  setStaple(s, '葱', true, now());
  return { soup: soup.id, fry: fry.id, key: Object.fromEntries([...soup.ings, ...fry.ings].map(g => [g.name, g.key])) };
}

function setup({ lang = 'zh-Hans' } = {}) {
  const dom = installDom();
  setLang(lang);
  state.load({ storage: null });
  let ids = {};
  state.mutate(s => { ids = seed(s); });
  const env = { ...dom, ids, toasts: [], sheets: [], confirms: [], answer: true, handle: null, storage: fakeStorage() };
  const ctx = env.ctx = {
    t, lang: () => lang, layout: () => 'phone', build: 'picknest-test',
    get state() { return S(); }, get local() { return state.getLocal(); },
    setLocal: (p) => state.setLocal(p), setLang: () => {}, setTheme: () => {},
    mutate: (fn, o) => { const v = state.editVersion(); const r = state.mutate(fn, o); if (o && o.undoLabel && state.editVersion() !== v) env.toasts.push({ msg: o.undoLabel, undo: true }); return r; },
    toast: (msg, o = {}) => env.toasts.push({ msg, ...o }),
    confirm: async (o) => { env.confirms.push(o); return env.answer; },
    navigate: () => {}, back: () => {}, backLabel: (f) => f, guard: () => {},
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
  env.mount = (view, params) => {
    if (env.handle && env.handle.cleanup) env.handle.cleanup();
    env.main = new Element('section');
    const ret = view.render(env.main, params, ctx);
    env.handle = ret && typeof ret === 'object' ? ret : null;
    return env.main;
  };
  env.sheet = () => env.sheets.at(-1);
  env.done = () => { const h = env.handle; env.handle = null; if (h && h.cleanup) h.cleanup(); off(); dom.restore(); };
  return env;
}
const page = (env) => env.mount(settingsView, { name: 'settings', sub: 'ingredients' });
const rowsOf = (main) => allCls(main, 'ing-row').map(r => [byCls(r, 'ing-name').textContent, ...allCls(r, 'ing-aka').map(x => x.textContent)]);
const openRow = async (env, name) => { const b = allCls(env.main, 'ing-open').find(x => byCls(x, 'ing-name').textContent === name); await b.click(); return env.sheet(); };
const aliasNames = (sh) => allCls(sh.el, 'ing-alias-name').map(x => x.textContent);
const hits = (sh) => allCls(sh.el, 'rep-hit').map(b => byCls(b, 'rep-name').textContent);

test('「食材」页：别名不另成一行，写在那一样的名字下面；搜别名也找得到', async () => {
  const env = setup();
  try {
    const main = page(env);
    const lotus = rowsOf(main).filter(r => /藕/.test(r[0]));
    assert.deepEqual(lotus, [['藕', '别名：藕片'], ['莲藕']], '蔬果在冷冻前面');
    const q = fid(main, 'ing-q');
    await type(q, '藕片');
    assert.deepEqual(rowsOf(main), [['藕', '别名：藕片']]);
    assert.equal(fid(main, 'ing-q'), q, '搜索框没重画');
  } finally { env.done(); }
});

test('面板的「别名」：列出别名、「拿掉」变回独立的（提示条能撤销）；没有别名的说一句别名是干什么的', async () => {
  const env = setup();
  try {
    page(env);
    let sh = await openRow(env, '藕');
    assert.deepEqual(aliasNames(sh), ['藕片']);
    const rm = fid(sh.el, 'ing-unalias-' + hash64('藕片'));
    assert.equal(rm.attrs['aria-label'], '拿掉别名「藕片」');
    await rm.click();
    assert.deepEqual(env.toasts.at(-1), { msg: '「藕片」不再是「藕」的别名', undo: true });
    assert.equal(canonicalKey(S(), '藕片'), '藕片');
    assert.deepEqual(aliasNames(sh), []);
    assert.match(byCls(sh.el, 'ing-alias-help').textContent, /设成「藕」的别名/);
    await settle();
    assert.ok(rowsOf(env.main).some(r => r[0] === '藕片'), '「食材」页上它又是一行');
    state.undo();
    await settle();
    assert.deepEqual(aliasNames(sh), ['藕片'], '撤销：又是别名，面板跟着重画');
    sh.close();
    sh = await openRow(env, '排骨');
    assert.deepEqual(aliasNames(sh), []);
    assert.equal(byCls(sh.el, 'ing-alias-help').textContent, t('ing.aliasNone', { name: '排骨' }));
  } finally { env.done(); }
});

test('「加别名」：搜已有的食材（不列它自己）、选了有自己设置的先问会并进来（「藕」已经设了的照它的），确认才设；取消什么也不改；写一个新名字也行', async () => {
  const env = setup();
  try {
    page(env);
    state.mutate(s => { setIngredientCategory(s, '藕', 'c_produce', now()); });
    const sh = await openRow(env, '藕');
    await fid(sh.el, 'ing-alias-add').click();
    const p = env.sheet();
    assert.equal(p.title, '给「藕」加别名');
    assert.ok(!hits(p).includes('藕'), '不列它自己');
    await type(fid(p.el, 'ali-q'), '藕');
    assert.deepEqual(hits(p), ['莲藕'], '搜到的（别名「藕片」在「藕」那一行里、不另列）');
    // 取消：什么也不改
    env.answer = false;
    await fid(p.el, 'ali-hit-' + hash64('莲藕')).click();
    const c = env.confirms.at(-1);
    assert.equal(c.title, '把「莲藕」设成「藕」的别名？');
    assert.equal(c.message, '营养会从「莲藕」并进「藕」。「藕」自己设了分类，照它的。', '不写成「的常去的」');
    assert.equal(c.danger, true, '「莲藕」自己的分类（冷冻）会清掉、拿掉别名也不回来：焦点先给「取消」');
    assert.equal(canonicalKey(S(), '莲藕'), '莲藕');
    assert.ok(p.open, '取消了面板还开着');
    env.answer = true;
    await fid(p.el, 'ali-hit-' + hash64('莲藕')).click();
    await settle();
    assert.equal(p.open, false);
    assert.deepEqual(env.toasts.at(-1), { msg: '「莲藕」成了「藕」的别名，清单上 1 样跟着改了', undo: true });
    assert.equal(canonicalKey(S(), '莲藕'), '藕');
    assert.equal(Object.values(S().data.items).find(it => it.name === '莲藕' && !it.deleted).categoryId, 'c_produce', '清单上的「莲藕」跟着到「藕」的蔬果');
    assert.deepEqual(aliasNames(sh), ['莲藕', '藕片']);
    assert.deepEqual(rowsOf(env.main).filter(r => /藕/.test(r[0])), [['藕', '别名：莲藕、藕片']]);
    // 写一个新名字（什么也没记过的）：没有要并的，直接设、不问
    await fid(sh.el, 'ing-alias-add').click();
    const p2 = env.sheet();
    await type(fid(p2.el, 'ali-q'), '片藕');
    const fresh = fid(p2.el, 'ali-new');
    assert.equal(byCls(fresh, 'rep-name').textContent, '把「片藕」加成别名');
    const asked = env.confirms.length;
    await fresh.click();
    await settle();
    assert.equal(env.confirms.length, asked, '没有要并的：不问');
    assert.deepEqual(aliasNames(sh), ['莲藕', '藕片', '片藕'], '按拼音排');
    // 已经是的说一句，自己说一句
    await fid(sh.el, 'ing-alias-add').click();
    const p3 = env.sheet();
    await type(fid(p3.el, 'ali-q'), '蓮藕');
    assert.equal(byCls(p3.el, 'ali-note').textContent, '「蓮藕」已经是「藕」的别名了。');
    await type(fid(p3.el, 'ali-q'), '藕（切片）');
    assert.equal(byCls(p3.el, 'ali-note').textContent, '就是「藕」自己。');
    // 撤销：一次都回来（莲藕的营养、分类回到它自己身上）
    p3.close();
    state.undo(); state.undo();
    assert.deepEqual([canonicalKey(S(), '莲藕'), memoryOf(S(), '莲藕').categoryId], ['莲藕', 'c_frozen']);
  } finally { env.done(); }
});

test('食谱页点「莲藕」（别名）：面板只说是「藕」的别名，点了在同一个面板里换成「藕」的；「不再是别名」变回独立的；别名的面板没有「合并到…」「删除」', async () => {
  const env = setup();
  try {
    state.mutate(s => { aliasInto(s, '莲藕', '藕', now()); });
    const main = env.mount(recipeView, { name: 'recipe', id: env.ids.soup });
    await fid(main, 'rcp-ing-' + env.ids.key['莲藕']).click();
    const sh = env.sheet();
    assert.equal(sh.title, '莲藕');
    const go = fid(sh.el, 'ing-alias-of');
    assert.equal(byCls(go, 'ing-alias-of-t').textContent, '是「藕」的别名');
    assert.equal(byCls(go, 'ing-alias-of-cat').textContent, '分类：冷冻', '「藕」现在的分类（从「莲藕」搬过去的），不用再点一下');
    assert.equal(go.attrs['aria-label'], '是「藕」的别名，打开「藕」的设置', '读屏念点了去哪');
    assert.equal(go.attrs['aria-describedby'], byCls(go, 'ing-alias-of-cat').attrs.id);
    assert.equal(fid(sh.el, 'ing-cat'), null, '没有分类这些');
    assert.equal(fid(sh.el, 'ing-forget'), null);
    await fid(sh.el, 'ing-alias-of').click();
    assert.equal(sh.title, '藕', '换成「藕」的面板（还是同一个）');
    assert.equal(env.sheets.length, 1);
    assert.equal(document.activeElement, fid(sh.el, 'ing-cat'));
    assert.deepEqual(aliasNames(sh), ['莲藕', '藕片']);
    assert.equal(fid(sh.el, 'ing-merge'), null, '食谱页打开的没有「合并到…」');
    sh.close();
    // 「不再是别名」
    await fid(main, 'rcp-ing-' + env.ids.key['莲藕']).click();
    const sh2 = env.sheet();
    await fid(sh2.el, 'ing-unalias').click();
    assert.deepEqual(env.toasts.at(-1), { msg: '「莲藕」不再是「藕」的别名', undo: true });
    assert.equal(sh2.title, '莲藕');
    assert.ok(fid(sh2.el, 'ing-cat'), '变回独立的一样：面板是它自己的');
    assert.equal(fid(sh2.el, 'ing-cat').value, 'auto', '什么设置也没有');
  } finally { env.done(); }
});

test('「合并到…」（「食材」页打开的面板）：选另一样，这一样变成它的别名，面板换成别名的；「食材」页上它不再是一行', async () => {
  const env = setup();
  try {
    page(env);
    const sh = await openRow(env, '莲藕');
    const btn = fid(sh.el, 'ing-merge');
    assert.equal(btn.textContent, '合并到…');
    await btn.click();
    const p = env.sheet();
    assert.equal(p.title, '把「莲藕」合并到…');
    assert.ok(!hits(p).includes('莲藕'));
    await type(fid(p.el, 'ali-q'), '藕');
    assert.deepEqual(hits(p), ['藕'], '「藕片」是「藕」的别名：不另列');
    await fid(p.el, 'ali-hit-' + hash64('藕')).click();
    await settle();
    assert.equal(env.confirms.at(-1).message, '分类、营养会从「莲藕」并进「藕」。');
    assert.equal(env.confirms.at(-1).danger, undefined, '都搬过去、什么也不丢：不是会删东西的');
    assert.deepEqual(env.toasts.at(-1), { msg: '「莲藕」成了「藕」的别名', undo: true });
    assert.equal(sh.title, '莲藕');
    assert.equal(byCls(fid(sh.el, 'ing-alias-of'), 'ing-alias-of-t').textContent, '是「藕」的别名');
    assert.deepEqual(rowsOf(env.main).filter(r => /藕/.test(r[0])), [['藕', '别名：莲藕、藕片']]);
    assert.deepEqual([memoryOf(S(), '藕').categoryId, memoryOf(S(), '莲藕').categorySet], ['c_frozen', undefined], '分类搬到「藕」上');
  } finally { env.done(); }
});

test('「加到清单」面板：别名那一行写「清单上叫「藕」」，加进去是一行「藕」；「生成购物清单」两道菜一行，也写着', async () => {
  const env = setup();
  try {
    state.mutate(s => { aliasInto(s, '莲藕', '藕', now()); });
    const sh = addToListSheet(env.ctx, env.ids.soup);
    const row = allCls(sh.el, 'atl-row').find(r => byCls(r, 'atl-name').textContent === '莲藕');
    assert.equal(byCls(row, 'atl-as').textContent, '清单上叫「藕」');
    assert.ok(!byCls(allCls(sh.el, 'atl-row').find(r => byCls(r, 'atl-name').textContent === '排骨'), 'atl-as'), '名字一样的不写');
    await fid(sh.el, 'atl-go').click();
    const items = Object.values(S().data.items).filter(it => !it.deleted && /藕/.test(it.name)).map(it => it.name).sort();
    assert.deepEqual(items, ['莲藕', '藕'].sort(), '设别名以前就在清单上的「莲藕」不动，加的放在「藕」上');
    // 生成购物清单：两道菜一行「藕」
    state.mutate(s => {
      addEntry(s, { date: '2026-12-07', meal: 'dinner', recipeId: env.ids.soup, servings: 2 }, now());
      addEntry(s, { date: '2026-12-08', meal: 'dinner', recipeId: env.ids.fry, servings: 2 }, now());
    });
    const pl = planListSheet(env.ctx, { from: '2026-12-07', to: '2026-12-13' });
    const lotus = allCls(pl.el, 'atl-row').filter(r => /藕/.test(byCls(r, 'atl-name').textContent));
    assert.equal(lotus.length, 1, '一行');
    assert.equal(byCls(lotus[0], 'atl-name').textContent, '莲藕');
    assert.equal(byCls(lotus[0], 'pl-as').textContent, '清单上叫「藕」');
    assert.match(byCls(lotus[0], 'pl-from').textContent, /莲藕排骨汤.*炒藕片/);
  } finally { env.done(); }
});

test('繁体、英文界面：別名、合併到…、加別名；Other Names、Merge Into…', async () => {
  for (const [lang, want] of [['zh-Hant-TW', ['別名', '加別名', '合併到…', '別名：藕片', '拿掉別名「藕片」']], ['en', ['Other Names', 'Add a Name', 'Merge Into…', 'Also: 藕片', 'Remove the other name “藕片”']]]) {
    const env = setup({ lang });
    try {
      page(env);
      const sh = await openRow(env, '藕');
      const sec = byCls(sh.el, 'ing-aliases');
      assert.deepEqual([sec.querySelector('h3').textContent, fid(sh.el, 'ing-alias-add').textContent, fid(sh.el, 'ing-merge').textContent,
        allCls(env.main, 'ing-aka')[0].textContent, fid(sh.el, 'ing-unalias-' + hash64('藕片')).attrs['aria-label']], want, lang);
    } finally { env.done(); }
  }
});

test('确认框：带着自己的别名并过去的写「「藕」的 1 个别名也一起过来」（三种语言都没有没换掉的 {…}）；常吃的同名会变成食材的营养也先说，焦点先给「取消」', async () => {
  for (const [lang, want] of [['zh-Hans', '「藕」的 1 个别名也一起过来。'], ['zh-Hant-TW', '「藕」的 1 個別名也一起過來。'], ['en', 'Its 1 other name comes along too.']]) {
    const env = setup({ lang });
    try {
      page(env);
      // 「藕」（别名「藕片」）合并到「莲藕」
      const sh = await openRow(env, '藕');
      await fid(sh.el, 'ing-merge').click();
      const p = env.sheet();
      env.answer = false;
      await type(fid(p.el, 'ali-q'), '莲藕');
      await fid(p.el, 'ali-hit-' + hash64('莲藕')).click();
      const c = env.confirms.at(-1);
      assert.equal(c.message, want, lang);
      assert.doesNotMatch(c.title + c.message, /\{/, lang);
      assert.equal(c.danger, undefined, '「藕」什么设置也没有：都过去、不丢东西');
    } finally { env.done(); }
  }
  // 「土鸡蛋」自己填了营养，并进「鸡蛋」——常吃的里也有「鸡蛋」（每份的营养）
  const env = setup();
  try {
    state.mutate(s => {
      rememberFood(s, '鸡蛋', { kcal: 70, protein: 6 }, { serving: '1 个' }, now());
      saveRecipe(s, null, { name: '蒸蛋', ings: [{ name: '土鸡蛋' }, { name: '鸡蛋' }] }, now());
      saveIngredientFood(s, '土鸡蛋', { per: { kcal: '150' } }, now());
    });
    page(env);
    const sh = await openRow(env, '鸡蛋');
    await fid(sh.el, 'ing-alias-add').click();
    const p = env.sheet();
    env.answer = false;
    await type(fid(p.el, 'ali-q'), '土鸡蛋');
    await fid(p.el, 'ali-hit-' + hash64('土鸡蛋')).click();
    const c = env.confirms.at(-1);
    assert.equal(c.message, '营养会从「土鸡蛋」并进「鸡蛋」。常吃的里也有「鸡蛋」（每份的营养）：并进来以后它变成食材的营养，记饮食时不再联想它。');
    assert.equal(c.danger, true, '常吃的那一条会没了：焦点先给「取消」');
    assert.equal(foodOf(S(), '鸡蛋').kind, 'food', '取消了什么也不改');
  } finally { env.done(); }
});

test('选的面板里的回车：只在没有歧义时选（「把「…」加成别名」、名字就是写的那一样），「就是它自己」「已经是了」时不选，只收起键盘', async () => {
  const env = setup();
  try {
    state.mutate(s => { saveRecipe(s, null, { name: '藕粉羹', ings: [{ name: '藕粉' }] }, now()); });
    page(env);
    const sh = await openRow(env, '藕');
    await fid(sh.el, 'ing-alias-add').click();
    const p = env.sheet();
    const q = fid(p.el, 'ali-q');
    const enter = async () => { for (const fn of q.events.keydown) await fn({ key: 'Enter', preventDefault() {} }); await settle(); };
    await type(q, '藕');
    assert.equal(byCls(p.el, 'ali-note').textContent, '就是「藕」自己。');
    assert.ok(hits(p).includes('藕粉'), '下面列着「藕粉」');
    const before = env.toasts.length;
    await enter();
    assert.deepEqual([p.open, env.toasts.length, canonicalKey(S(), '藕粉')], [true, before, '藕粉'], '没有把第一个「藕粉」设成别名');
    assert.notEqual(document.activeElement, q, '收起键盘');
    await type(q, '藕片');
    await enter();
    assert.deepEqual([p.open, env.toasts.length], [true, before], '已经是了：不选');
    // 写的就是那一样：选它
    await type(q, '藕粉');
    await enter();
    assert.deepEqual([p.open, canonicalKey(S(), '藕粉')], [false, '藕']);
    assert.deepEqual(env.toasts.at(-1), { msg: '「藕粉」成了「藕」的别名', undo: true });
    // 新名字：选「把「片藕」加成别名」
    await fid(sh.el, 'ing-alias-add').click();
    const p2 = env.sheet();
    const q2 = fid(p2.el, 'ali-q');
    await type(q2, '片藕');
    for (const fn of q2.events.keydown) await fn({ key: 'Enter', preventDefault() {} });
    await settle();
    assert.equal(canonicalKey(S(), '片藕'), '藕');
  } finally { env.done(); }
});

test('「合并到…」里写这一样自己的别名：说已经是它的别名了，不说找不到', async () => {
  const env = setup();
  try {
    page(env);
    const sh = await openRow(env, '藕');
    await fid(sh.el, 'ing-merge').click();
    const p = env.sheet();
    await type(fid(p.el, 'ali-q'), '藕片');
    assert.equal(byCls(p.el, 'ali-note').textContent, '「藕片」已经是「藕」的别名了。');
  } finally { env.done(); }
});

// ---------- 在食谱里改名（2026-12-15：以前是「食谱」页左上角的「食材替换」） ----------
const renRows = (sh) => allCls(sh.el, 'ing-ren').map(b => [byCls(b, 'rep-name').textContent, byCls(b, 'rep-n').textContent]);
const renFid = (n) => 'ing-ren-' + hash64(n);

test('面板的「在食谱里改名」：食谱里的几种写法一种一行，点了改名（用到它的食谱和那几行、空的和一样的不让改、会带过去的设置先说）；改完面板换成新名字的，再问要不要设成别名', async () => {
  const env = setup();
  try {
    page(env);
    const sh = await openRow(env, '莲藕');
    assert.deepEqual(renRows(sh), [['莲藕', '1 道食谱']]);
    const row = fid(sh.el, renFid('莲藕'));
    assert.deepEqual([row.attrs['aria-label'], row.attrs['aria-haspopup']], ['莲藕，1 道食谱，在食谱里改名', 'dialog']);
    assert.match(byCls(sh.el, 'ing-ren-help').textContent, /用上面的「加别名」/);
    await row.click();
    const r = env.sheet();
    assert.equal(r.title, '改名「莲藕」');
    const to = fid(r.el, 'rep-to');
    assert.deepEqual([to.value, document.activeElement === to], ['莲藕', true], '原来的名字放好了，直接打新的');
    assert.deepEqual(allCls(r.el, 'rep-rec').map(x => [byCls(x, 'rep-rec-name').textContent, allCls(x, 'rep-row').map(y => y.textContent)]),
      [['莲藕排骨汤', ['莲藕 · 300 g']]]);
    await fid(r.el, 'rep-go').click();
    assert.equal(byCls(r.el, 'f-err').textContent, '和原来的一样');
    await type(to, ' ');
    await fid(r.el, 'rep-go').click();
    assert.equal(byCls(r.el, 'f-err').textContent, '写一个新名字');
    // 新名字这道菜里已经有了：说一句会有两行；会带过去哪几样设置
    await type(to, '排骨');
    assert.equal(byCls(r.el, 'rep-dup').textContent, '「莲藕排骨汤」里已经有「排骨」，换了以后会有两行。');
    await type(to, '藕');
    assert.deepEqual([byCls(r.el, 'rep-dup').hidden, byCls(r.el, 'rep-carry').textContent], [true, '「莲藕」的分类、营养会带到「藕」上。']);
    await fid(r.el, 'rep-go').click();
    await settle();
    assert.equal(r.open, false);
    assert.deepEqual(env.toasts[0], { msg: '「莲藕」改成了「藕」', undo: true });
    // 食谱里没有「莲藕」了：问要不要设成「藕」的别名
    const q = env.confirms.at(-1);
    assert.deepEqual([q.title, q.message, q.confirmLabel, q.cancelLabel, q.danger],
      ['把「莲藕」设成「藕」的别名？', '设成别名以后，清单上写「莲藕」也算成「藕」，分类、商店都用「藕」的。', '设成别名', '不用', undefined]);
    assert.deepEqual(env.toasts.at(-1), { msg: '「莲藕」成了「藕」的别名', undo: true });
    // 面板换成「藕」的：设置带过来了，别名里有「莲藕」，焦点在新名字那一行
    assert.equal(sh.title, '藕');
    assert.deepEqual(aliasNames(sh), ['莲藕', '藕片']);
    assert.deepEqual(renRows(sh), [['藕', '2 道食谱']]);
    assert.equal(document.activeElement, fid(sh.el, renFid('藕')));
    assert.deepEqual([memoryOf(S(), '藕').categoryId, liveFood(S(), foodId('藕')).per.kcal], ['c_frozen', 80]);
    assert.deepEqual(Object.values(S().data.recipes).flatMap(x => x.ings.map(g => g.name)).sort(), ['排骨', '藕', '藕', '葱'].sort());
    // 撤销两次：别名、改名都回来
    state.undo(); state.undo();
    await settle();
    assert.deepEqual([canonicalKey(S(), '莲藕'), memoryOf(S(), '莲藕').categoryId], ['莲藕', 'c_frozen']);
    assert.ok(Object.values(S().data.recipes).some(x => x.ings.some(g => g.name === '莲藕')));
  } finally { env.done(); }
});

test('改名以后问别名时选「不用」：只改了名字、设置带了过去，旧的不是别名；旧的还有食谱用着的不问；没有食谱用的食材没有「在食谱里改名」', async () => {
  const env = setup();
  env.answer = false;
  try {
    page(env);
    let sh = await openRow(env, '莲藕');
    await fid(sh.el, renFid('莲藕')).click();
    let r = env.sheet();
    await type(fid(r.el, 'rep-to'), '荷藕');
    await fid(r.el, 'rep-go').click();
    await settle();
    assert.equal(env.confirms.length, 1);
    assert.deepEqual([canonicalKey(S(), '莲藕'), memoryOf(S(), '荷藕').categoryId, memoryOf(S(), '莲藕').categorySet], ['莲藕', 'c_frozen', undefined]);
    assert.equal(sh.title, '荷藕');
    assert.equal(env.toasts.at(-1).msg, '「莲藕」改成了「荷藕」');
    sh.close();
    // 「藕」的写法里「藕片」是别名、「藕」自己也用着：改「藕片」不问
    state.mutate(s => { saveRecipe(s, null, { name: '凉拌藕片', ings: [{ name: '藕片' }] }, now()); });
    sh = await openRow(env, '藕');
    assert.deepEqual(renRows(sh), [['藕', '1 道食谱'], ['藕片', '1 道食谱']]);
    await fid(sh.el, renFid('藕片')).click();
    r = env.sheet();
    await type(fid(r.el, 'rep-to'), '藕丁');
    await fid(r.el, 'rep-go').click();
    await settle();
    assert.equal(env.confirms.length, 1, '「藕」还有食谱用着：不问');
    assert.equal(sh.title, '藕', '面板还是「藕」的');
    assert.deepEqual(renRows(sh), [['藕', '1 道食谱']]);
    assert.equal(document.activeElement, fid(sh.el, renFid('藕')), '点的那一行没了：焦点给这一节的第一行');
    sh.close();
    // 只在清单上的：没有这一节
    state.mutate(s => { addFromInput(s, L, '鸡蛋', now()); });
    await settle();
    sh = await openRow(env, '鸡蛋');
    assert.ok(!byCls(sh.el, 'ing-rename'));
  } finally { env.done(); }
});

test('食谱页点食材的名字打开的面板里也能改名；繁体、英文界面的说法', async () => {
  let env = setup();
  try {
    env.mount(recipeView, { name: 'recipe', id: env.ids.fry });
    await find(env.main, el => cls(el, 'rcp-ing-btn') && el.textContent.includes('葱')).click();
    const sh = env.sheet();
    assert.deepEqual(renRows(sh), [['葱', '1 道食谱']]);
  } finally { env.done(); }
  env = setup({ lang: 'zh-Hant-TW' });
  try {
    page(env);
    const sh = await openRow(env, '莲藕');
    assert.equal(byCls(byCls(sh.el, 'ing-rename'), 'group-h').textContent, '在食譜裡改名');
    await fid(sh.el, renFid('莲藕')).click();
    assert.equal(env.sheet().title, '改名「莲藕」');
    assert.equal(fid(env.sheet().el, 'rep-go').textContent, '改名');
  } finally { env.done(); }
  env = setup({ lang: 'en' });
  try {
    page(env);
    const sh = await openRow(env, '莲藕');
    assert.equal(fid(sh.el, renFid('莲藕')).attrs['aria-label'], '莲藕, 1 recipe, rename in recipes');
    await fid(sh.el, renFid('莲藕')).click();
    const r = env.sheet();
    await type(fid(r.el, 'rep-to'), '藕');
    assert.equal(byCls(r.el, 'rep-carry').textContent, 'The category, nutrition of “莲藕” will move to “藕”.');
  } finally { env.done(); }
});
