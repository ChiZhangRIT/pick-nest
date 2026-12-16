// 第 21 步「别名 / 合并成一样」的核心：canonicalKey / canonicalName 走别名（链、超过 8 步、两台设备的循环、删掉的、指着没有记录的）、
// 整理（normalizeMemory）、设上（aliasInto：设置搬过去、into 设了的照它的、次数相加、foods、别名的别名改指、会成循环的不让）、拿掉（unalias）、
// 写到 canonical、查法都走 canonical、「食材」的列表、忘掉、加到清单（食谱页、生成购物清单、改人数、换食谱、删菜、设别名以前就在清单上的、撤销）、
// 快速添加、合并（同一条里别名跟着 aliasAt、各自从头建的、有一条删掉的、两台设备一边设别名一边生成清单）、撤销（存进本机、和撤销以前的那份同步）、
// 别名的自动分类只按那一样认、设上时清单上的跟着换分类、常吃的同名会变成食材的营养（converts）；
// 在食谱里改名（renameIngredient：设置带到新名字上，和设别名同一套；recipeSpellings、renamePreview）。全是编的数据
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ensureSeeds, blankState, normalizeRecord, normalizeState, mergeStates, mergeRecord, canon, itemId, normName } from '../src/core/store.js';
import { canonicalKey, canonicalName, isAliasName, aliasWalk, ALIAS_HOPS, memoryOf, memoryId, isStaple, setStaple, recordUse, categoryChoice, storeChoice,
  suggestions } from '../src/core/memory.js';
import { ingredientIndex, ingredientRow, aliasInto, aliasPreview, unalias, aliasesOf, aliasInfo, setIngredientCategory, setIngredientStore, forgetIngredient,
  forgetPreview, renameIngredient, renamePreview, recipeSpellings, renamedInSave } from '../src/core/ingredients.js';
import { addFromInput, setStatus, editItem, defaultsFor, liveList, totalLabel } from '../src/core/items.js';
import { saveRecipe, ingredientGroup, recipeLines, addRecipeToList, recipesUsing } from '../src/core/recipes.js';
import { addEntry, editEntry, deleteEntry, planLines, generateList, planSource } from '../src/core/plan.js';
import { saveIngredientFood, resolveIngredient, ingredientFood } from '../src/core/estimate.js';
import { foodId, liveFood, rememberFood, foodOf } from '../src/core/foods.js';
import { findFood } from '../src/core/nutrition.js';
import * as state from '../src/core/state.js';
import { fakeStorage } from './helpers/dom.mjs';

const T0 = 1_800_000_000_000;
let clock = T0;
const now = (ms = 1000) => (clock += ms);
const seeded = () => ensureSeeds(blankState());
const L = 'l_groceries';
const W = { from: '2026-12-07', to: '2026-12-13', listId: L };
const itemOf = (s, name, list = L) => s.data.items[itemId(s, list, name)];
const label = (s, name, list = L) => { const it = itemOf(s, name, list); return it ? (it.deleted ? 'deleted' : it.status + ' ' + totalLabel(it)) : 'none'; };
const merged = (a, b) => ensureSeeds(normalizeState(mergeStates(a, b)));
/** 直接往数据里写一条别名（链、循环这种面板上设不出来的，是两台设备合并出来的） */
const rawAlias = (s, name, of, at = now()) => {
  s.data.memory[memoryId(name)] = normalizeRecord('memory', { id: memoryId(name), name, kind: 'grocery', categoryId: null, unit: '', qty: null, stores: {},
    uses: 0, lastAt: 0, aliasOf: of, aliasAt: at, createdAt: at, updatedAt: at });
};

// ---------- 走别名 ----------
test('canonicalKey / canonicalName：没有别名照旧；一层；带说明的写法、简繁走它那段的别名；canonicalName 是那一条的写法，不转简繁', () => {
  const s = seeded();
  assert.equal(canonicalKey(s, '莲藕（切片）'), '莲藕');
  assert.equal(canonicalName(s, '莲藕（切片）'), '莲藕（切片）', '没有别名：照写的');
  setStaple(s, '藕', true, now());
  aliasInto(s, '莲藕', '藕', now());
  for (const n of ['莲藕', '蓮藕', '莲藕（切片）', '莲藕, 去皮']) {
    assert.equal(canonicalKey(s, n), '藕', n);
    assert.equal(canonicalName(s, n), '藕', n);
    assert.equal(isAliasName(s, n), true, n);
  }
  assert.equal(memoryOf(s, '莲藕').aliasOf, '藕');
  assert.equal(isAliasName(s, '藕'), false);
  assert.equal(canonicalName(s, '藕（切片）'), '藕（切片）', '「藕」自己带说明的写法照写的');
  // canonical 那一条是繁体写的：显示用它的写法
  const t = seeded();
  recordUse(t, '鱈魚', 'grocery', now());
  aliasInto(t, '银鳕鱼', '鱈魚', now());
  assert.equal(canonicalName(t, '银鳕鱼'), '鱈魚');
  assert.equal(canonicalKey(t, '銀鱈魚'), normName('鱈魚'));
});

test('数据里的链照样走到头；超过 8 步停在第 8 步；删掉的那一条不算；指着没有记录的名字：canonical 是那个键，名字用 aliasOf 的字', () => {
  const s = seeded();
  rawAlias(s, '甲', '乙'); rawAlias(s, '乙', '丙');
  assert.equal(canonicalKey(s, '甲'), '丙', '链走到头');
  assert.equal(canonicalName(s, '甲'), '丙', '「丙」没有记录：用 aliasOf 写的字');
  assert.deepEqual(aliasWalk(s, '甲').path, ['甲', '乙', '丙']);
  // 删掉的那一条（忘掉的）不算：「乙」不再是别名
  s.data.memory[memoryId('乙')] = { ...s.data.memory[memoryId('乙')], deleted: true, deletedAt: now() };
  assert.equal(canonicalKey(s, '甲'), '乙');
  // 长链：n0 → n1 → … → n10，最多走 ALIAS_HOPS 步
  const t = seeded();
  for (let i = 0; i < 10; i++) rawAlias(t, 'n' + i, 'n' + (i + 1));
  assert.equal(ALIAS_HOPS, 8);
  assert.equal(canonicalKey(t, 'n0'), 'n8');
  assert.equal(canonicalKey(t, 'n5'), 'n10');
});

test('两台设备弄出的循环：从哪一个开始都是循环里最小的键（只看数据，不改数据）；循环前面的尾巴也到它；在面板里改那一样顺手断开', () => {
  const s = seeded();
  rawAlias(s, 'b', 'c'); rawAlias(s, 'c', 'a'); rawAlias(s, 'a', 'b'); rawAlias(s, 'z', 'b');
  const before = canon(s);
  for (const n of ['a', 'b', 'c', 'z']) assert.equal(canonicalKey(s, n), 'a', n);
  assert.equal(canon(s), before, '读的时候不写数据');
  assert.equal(isAliasName(s, 'a'), false, '最小的那个就是 canonical');
  assert.deepEqual(aliasesOf(s, 'a').map(x => x.key), ['b', 'c', 'z']);
  // 改「a」（循环里最小的那个）：它的 aliasOf 去掉，循环断了，b、c、z 还是它的别名
  setIngredientCategory(s, 'b', 'c_produce', now());
  assert.equal('aliasOf' in memoryOf(s, 'a'), false);
  assert.ok(memoryOf(s, 'a').aliasAt > 0);
  assert.equal(memoryOf(s, 'a').categoryId, 'c_produce');
  for (const n of ['a', 'b', 'c', 'z']) assert.equal(canonicalKey(s, n), 'a', n);
});

test('整理：aliasOf 不是字符串、是空的、指着自己的去掉；aliasAt 不是非负的数去掉；没设过的记录上没有这两个键', () => {
  const rec = (x) => normalizeRecord('memory', { id: memoryId('莲藕'), name: '莲藕', kind: 'grocery', stores: {}, createdAt: 1, updatedAt: 2, ...x });
  assert.deepEqual([rec({ aliasOf: '藕', aliasAt: 2 }).aliasOf, rec({ aliasOf: '藕', aliasAt: 2 }).aliasAt], ['藕', 2]);
  for (const bad of [3, null, '', '  ', '蓮藕', 'ＬＩ'.slice(0, 0)]) assert.equal('aliasOf' in rec({ aliasOf: bad }), false, String(bad));
  for (const bad of [-1, '5', NaN, null]) assert.equal('aliasAt' in rec({ aliasAt: bad }), false, String(bad));
  const plain = rec({});
  assert.equal('aliasOf' in plain || 'aliasAt' in plain, false);
  assert.equal(rec({ aliasOf: '藕', aliasAt: 0 }).aliasAt, 0, '0 也是时间');
});

// ---------- 设上、拿掉 ----------
test('aliasInto：别名的分类、常备品、指定的商店、买过的次数、营养 / 指定、一个多重搬到 into 没设的那几样上，into 设了的照它的；别名上的清掉', () => {
  const s = seeded();
  // 「莲藕」自己设了一堆；「藕」只设了分类、营养、一个「节」
  setIngredientCategory(s, '莲藕', 'c_frozen', now());
  setStaple(s, '莲藕', true, now());
  setIngredientStore(s, '莲藕', 's_hmart', now());
  addFromInput(s, L, '莲藕 2 节', now());
  s.data.items[itemOf(s, '莲藕').id] = { ...itemOf(s, '莲藕'), storeId: 's_costco' };
  setStatus(s, itemOf(s, '莲藕').id, 'done', now());
  saveIngredientFood(s, '莲藕', { ref: String(findFood('土豆').id) }, now());
  saveIngredientFood(s, '莲藕', { grams: '150', unit: '节' }, now());
  saveIngredientFood(s, '莲藕', { grams: '30', unit: '片' }, now());
  setIngredientCategory(s, '藕', 'c_produce', now());
  saveIngredientFood(s, '藕', { per: { kcal: '70' } }, now());
  saveIngredientFood(s, '藕', { grams: '200', unit: '节' }, now());
  recordUse(s, '藕', 'grocery', now());
  setStatus(s, addFromInput(s, L, '藕', now()).id, 'done', now());   // 没指定商店：「食材」清单的默认是 Whole Foods
  const before = canon(s);
  const p = aliasPreview(s, '莲藕', '藕');
  assert.equal(canon(s), before, '先看不改数据');
  assert.deepEqual([p.ok, p.changed, p.moved, p.kept, p.aliases], [true, true, ['weights', 'staple', 'store', 'purchases'], ['category', 'nutrition', 'weights'], 0]);
  const r = aliasInto(s, '莲藕', '藕', now());
  assert.deepEqual([r.moved, r.kept], [p.moved, p.kept], '和先看的一样');
  const m = memoryOf(s, '藕');
  assert.deepEqual([m.categoryId, m.categorySet, m.staple, m.storeId], ['c_produce', true, true, 's_hmart'], '分类照「藕」的，常备品、商店搬过来');
  assert.deepEqual(Object.keys(m.stores).sort(), ['s_costco', 's_wholefoods'], '次数两边的都在');
  const f = liveFood(s, foodId('藕'));
  assert.deepEqual([f.per.kcal, f.ref, f.grams], [70, null, { 节: 200, 片: 30 }], '营养照「藕」的；「节」照「藕」的，「片」搬过来');
  const a = memoryOf(s, '莲藕');
  assert.deepEqual([a.aliasOf, a.categoryId, 'categorySet' in a, 'staple' in a, 'storeId' in a, a.stores], ['藕', null, false, false, false, {}], '别名上的清掉');
  assert.deepEqual([a.unit, a.uses], ['节', 1], '单位、加过几次留在写的名字上');
  assert.equal(liveFood(s, foodId('莲藕')), null, '别名的营养那一条软删除了');
  assert.ok(s.data.foods[foodId('莲藕')].deleted);
  // 现在「莲藕」按「藕」算
  assert.equal(resolveIngredient(s, '莲藕').per100.kcal, 70);
  assert.equal(ingredientFood(s, '莲藕（切片）').id, foodId('藕'));
  assert.deepEqual(categoryChoice(s, '莲藕'), { id: 'c_produce', set: true });
  assert.equal(isStaple(s, '莲藕（去皮）'), true);
  assert.deepEqual(storeChoice(s, '莲藕'), { id: 's_hmart', set: true });
});

test('aliasInto：同一家店的次数相加；into 没有 foods 那一条就新建；别名自己的别名改成直接指着 into；会成循环的不让；已经是的不改；into 没有记录的也新建一条', () => {
  const s = seeded();
  for (const n of ['藕片', '藕']) {
    addFromInput(s, L, n, now());
    s.data.items[itemOf(s, n).id] = { ...itemOf(s, n), storeId: 's_hmart' };
    setStatus(s, itemOf(s, n).id, 'done', now());
  }
  saveIngredientFood(s, '藕片', { per: { kcal: '80', protein: '2' } }, now());
  aliasInto(s, '片藕', '藕片', now());                      // 「片藕」是「藕片」的别名
  assert.equal(canonicalKey(s, '片藕'), '藕片');
  assert.equal(liveFood(s, foodId('藕')), null);
  const r = aliasInto(s, '藕片', '藕', now());
  assert.equal(r.aliases, 1);
  assert.equal(memoryOf(s, '藕').stores.s_hmart.n, 2, '同一家 n 相加');
  assert.deepEqual([liveFood(s, foodId('藕')).per.kcal, liveFood(s, foodId('藕')).per.protein], [80, 2], 'into 没有那一条：新建');
  assert.equal(memoryOf(s, '片藕').aliasOf, '藕', '不留链');
  assert.equal(canonicalKey(s, '片藕'), '藕');
  // 会成循环的不让（「藕」走到头是它自己），已经是的不改
  const before = canon(s);
  assert.deepEqual([aliasInto(s, '藕', '片藕', now()).reason, aliasInto(s, '藕', '藕片（切）', now()).reason], ['loop', 'loop']);
  assert.deepEqual(aliasInto(s, '片藕', '藕', now()), { ok: true, changed: false, reason: null, moved: [], kept: [], aliases: 0, converts: false, items: 0 });
  assert.equal(canon(s), before);
  assert.equal(aliasInto(s, '', '藕', now()).reason, 'empty');
  // into 什么记录也没有（只在食谱里）：新建一条，名字是 into 的写法
  const t = seeded();
  saveRecipe(t, null, { name: '炖汤', ings: [{ name: '山药' }] }, now());
  aliasInto(t, '淮山', '山药', now());
  assert.deepEqual([memoryOf(t, '山药').name, memoryOf(t, '山药').uses, memoryOf(t, '淮山').aliasOf], ['山药', 0, '山药']);
  // 写的新名字（什么也没记过）也能设成别名
  assert.equal(memoryOf(t, '淮山').kind, 'grocery');
});

test('unalias：变回独立的一样，什么设置也没有（搬过去的不搬回来），aliasAt 盖新；不是别名的不改', () => {
  const s = seeded();
  setIngredientCategory(s, '莲藕', 'c_frozen', now());
  aliasInto(s, '莲藕', '藕', now());
  const at = memoryOf(s, '莲藕').aliasAt;
  assert.equal(unalias(s, '莲藕', now()), true);
  const a = memoryOf(s, '莲藕');
  assert.deepEqual(['aliasOf' in a, a.aliasAt > at, a.categorySet], [false, true, undefined]);
  assert.equal(canonicalKey(s, '莲藕'), '莲藕');
  assert.deepEqual(categoryChoice(s, '莲藕'), { id: null, set: false }, '按自动的算');
  assert.equal(memoryOf(s, '藕').categoryId, 'c_frozen', '搬过去的留在「藕」上');
  assert.equal(unalias(s, '莲藕', now()), false);
  assert.equal(unalias(s, '藕', now()), false);
});

// ---------- 写到 canonical、查法走 canonical ----------
test('清单上改「莲藕」的分类、勾掉记次数、取消勾选、标常备品都写到「藕」那一条；单位、加过几次留在「莲藕」上', () => {
  const s = seeded();
  aliasInto(s, '莲藕', '藕', now());
  const id = addFromInput(s, L, '莲藕 2 节', now()).id;
  editItem(s, id, { categoryId: 'c_frozen', storeId: 's_hmart' }, now());
  assert.deepEqual([memoryOf(s, '藕').categoryId, memoryOf(s, '藕').categorySet, memoryOf(s, '莲藕').categorySet], ['c_frozen', true, undefined]);
  setStatus(s, id, 'done', now());
  assert.deepEqual([memoryOf(s, '藕').stores.s_hmart.n, memoryOf(s, '莲藕').stores], [1, {}]);
  setStatus(s, id, 'need', now());
  assert.deepEqual(memoryOf(s, '藕').stores, {}, '刚勾上又取消：从「藕」那儿减回去');
  setStaple(s, '莲藕', true, now());
  assert.deepEqual([memoryOf(s, '藕').staple, memoryOf(s, '莲藕').staple], [true, undefined]);
  setStaple(s, '莲藕', false, now());
  assert.equal(isStaple(s, '藕'), false);
  assert.deepEqual([memoryOf(s, '莲藕').unit, memoryOf(s, '莲藕').uses, memoryOf(s, '藕').uses], ['节', 1, 0]);
  // 营养也记在「藕」上
  saveIngredientFood(s, '莲藕', { per: { kcal: '75' } }, now());
  assert.deepEqual([liveFood(s, foodId('藕')).per.kcal, liveFood(s, foodId('莲藕'))], [75, null]);
});

test('查法都走 canonical：食谱的组、常备品、新加东西的商店和分类、单位（写的名字没记过的用 canonical 的）、估算、用到它的食谱、联想后面的店', () => {
  const s = seeded();
  recordUse(s, '藕', 'grocery', now());
  s.data.memory[memoryId('藕')] = { ...memoryOf(s, '藕'), unit: '节' };
  setIngredientCategory(s, '藕', 'c_meat', now());
  setIngredientStore(s, '藕', 's_99ranch', now());
  setStaple(s, '藕', true, now());
  saveIngredientFood(s, '藕', { per: { kcal: '66' }, grams: '180', unit: '节' }, now());
  const rid = saveRecipe(s, null, { name: '凉拌', ings: [{ name: '莲藕（切片）', qty: '1', unit: '节' }] }, now()).id;
  assert.equal(ingredientGroup(s, '莲藕'), 'produce', '还没设别名：对照表认得莲藕');
  aliasInto(s, '莲藕', '藕', now());
  assert.equal(ingredientGroup(s, '莲藕（切片）'), 'meat');
  assert.equal(isStaple(s, '莲藕'), true);
  const d = defaultsFor(s, liveList(s, L), '莲藕');
  assert.deepEqual([d.categoryId, d.storeId, d.unit], ['c_meat', 's_99ranch', '节']);
  const est = resolveIngredient(s, '莲藕（切片）');
  assert.deepEqual([est.source, est.per100.kcal, est.weighable.grams['节']], ['mine', 66, 180]);
  assert.deepEqual(recipesUsing(s, '藕').map(r => r.id), [rid], '打「藕」也联想用「莲藕」的');
  recordUse(s, '莲藕', 'grocery', now());
  assert.equal(suggestions(s, L, '莲').find(x => x.name === '莲藕').storeId, 's_99ranch');
  // 快速添加照打的字加，分类、商店用「藕」的
  const r = addFromInput(s, L, '莲藕', now());
  assert.deepEqual([r.item.name, r.item.categoryId, r.item.storeId], ['莲藕', 'c_meat', 's_99ranch']);
  assert.equal(itemOf(s, '藕'), undefined, '不改名、不加到「藕」上');
});

test('「食材」的列表：别名列在那一样的一行里、不另成一行；搜别名也找得到；名字不被别名的写法抢走；改分类连别名在清单上的一起换；忘掉以后别名变回独立的', () => {
  const s = seeded();
  for (let i = 0; i < 3; i++) saveRecipe(s, null, { name: '莲藕汤' + i, ings: [{ name: '莲藕' }] }, now());
  saveRecipe(s, null, { name: '炒藕', ings: [{ name: '藕' }] }, now());
  addFromInput(s, L, '莲藕', now());
  aliasInto(s, '莲藕', '藕', now());
  aliasInto(s, '藕片', '藕', now());
  const rows = ingredientIndex(s).flatMap(g => g.rows);
  assert.deepEqual(rows.filter(r => /藕/.test(r.name)).map(r => [r.name, r.aliases.map(a => a.name), r.recipes, r.items]), [['藕', ['莲藕', '藕片'], 4, 1]]);
  assert.deepEqual(ingredientIndex(s, { query: '蓮藕' }).flatMap(g => g.rows).map(r => r.name), ['藕'], '搜别名（繁体）找到「藕」');
  assert.equal(ingredientRow(s, '莲藕').key, '藕');
  assert.deepEqual(aliasInfo(s, '莲藕（切片）'), { key: '莲藕', name: '莲藕', into: '藕', intoKey: '藕' });
  assert.equal(aliasInfo(s, '藕'), null);
  // 改「藕」的分类：清单上的「莲藕」也跟着换
  assert.equal(setIngredientCategory(s, '藕', 'c_frozen', now()).moved, 1);
  assert.equal(itemOf(s, '莲藕').categoryId, 'c_frozen');
  // 忘掉「藕」：说会把别名变回独立的；之后「莲藕」「藕片」各是一行
  assert.ok(forgetPreview(s, '藕').clears.includes('aliases'));
  forgetIngredient(s, '藕', now());
  assert.deepEqual([canonicalKey(s, '莲藕'), canonicalKey(s, '藕片'), 'aliasOf' in memoryOf(s, '莲藕')], ['莲藕', '藕片', false]);
  assert.deepEqual(ingredientIndex(s).flatMap(g => g.rows).filter(r => /藕/.test(r.name)).map(r => r.name).sort(), ['莲藕', '藕', '藕片'].sort());
});

// ---------- 加到清单 ----------
/** 两道菜：莲藕排骨汤（莲藕 300 g、藕 100 g、排骨 500 g）、炒藕片（藕 200 g、葱）；「莲藕」是「藕」的别名 */
function kitchen() {
  const s = seeded();
  aliasInto(s, '莲藕', '藕', now());
  const soup = saveRecipe(s, null, { name: '莲藕排骨汤', servings: '2', ings: [{ name: '莲藕', qty: '300', unit: 'g' }, { name: '排骨', qty: '500', unit: 'g' }, { name: '藕', qty: '100', unit: 'g' }] }, now()).id;
  const fry = saveRecipe(s, null, { name: '炒藕片', servings: '2', ings: [{ name: '藕', qty: '200', unit: 'g' }, { name: '葱' }] }, now()).id;
  return { s, soup, fry };
}
const addEntryOk = (s, input) => { const r = addEntry(s, input, now()); assert.ok(r.ok); return r.id; };

test('食谱页「加到清单」：别名放在「藕」上（每一行写着 listName），两道菜一行「藕」；食谱里写的名字记在那一份上；同一道菜两种写法相加', () => {
  const { s, soup, fry } = kitchen();
  const lines = recipeLines(s, s.data.recipes[soup], { listId: L });
  assert.deepEqual(lines.map(l => [l.name, l.listName]), [['排骨', '排骨'], ['莲藕', '藕'], ['藕', '藕']]);
  addRecipeToList(s, s.data.recipes[soup], { listId: L, keys: lines.map(l => l.key), source: 'a:one' }, now());
  assert.equal(label(s, '藕'), 'need 400 g', '同一道菜里「莲藕」「藕」同单位相加');
  assert.equal(itemOf(s, '莲藕'), undefined);
  assert.equal('name' in itemOf(s, '藕').needs['a:one'], false, '合在一起的几行写法不一样：这一份就是「藕」');
  const fl = recipeLines(s, s.data.recipes[fry], { listId: L });
  assert.equal(fl[0].have.id, itemOf(s, '藕').id, '已经在清单上的按「藕」找');
  addRecipeToList(s, s.data.recipes[fry], { listId: L, keys: fl.map(l => l.key), source: 'a:two' }, now());
  assert.equal(label(s, '藕'), 'need 600 g');
  // 只有「莲藕」的一道：那一份记着食谱里写的「莲藕」
  const only = saveRecipe(s, null, { name: '糖藕', ings: [{ name: '莲藕', qty: '1', unit: '节' }] }, now()).id;
  addRecipeToList(s, s.data.recipes[only], { listId: L, keys: recipeLines(s, s.data.recipes[only]).map(l => l.key), source: 'a:three' }, now());
  assert.equal(itemOf(s, '藕').needs['a:three'].name, '莲藕');
  assert.equal(label(s, '藕'), 'need 600 g + 1 节');
});

test('生成购物清单：「莲藕」「藕」两道菜一行「藕」、每道菜各一份；再生成两次一样；改人数、换食谱、删菜只动它那一份；撤销一次都回来', () => {
  const { s, soup, fry } = kitchen();
  const a = addEntryOk(s, { date: '2026-12-07', meal: 'dinner', recipeId: soup, servings: 2 });
  const b = addEntryOk(s, { date: '2026-12-08', meal: 'dinner', recipeId: fry, servings: 2 });
  const { lines } = planLines(s, W.from, W.to, { listId: L });
  const lotus = lines.find(l => l.listName === '藕');
  assert.deepEqual([lotus.name, lotus.qty, lotus.sources.map(x => [x.title, x.qty, x.ing])], ['莲藕', 600, [['莲藕排骨汤', 400, '藕'], ['炒藕片', 200, '藕']]]);
  assert.equal(lines.filter(l => /藕/.test(l.listName)).length, 1, '一行');
  generateList(s, W, now());
  const it = itemOf(s, '藕');
  assert.deepEqual([label(s, '藕'), Object.keys(it.needs).sort()], ['need 600 g', [planSource(a), planSource(b)].sort()]);
  assert.equal(itemOf(s, '莲藕'), undefined);
  const snap = canon(s.data.items);
  assert.equal(generateList(s, W, now()).changed, 0, '再生成：清单上已经是这些了');
  assert.equal(canon(s.data.items), snap);
  // 改人数：汤 4 人份 → 它那一份翻倍，炒藕片的不动
  editEntry(s, a, { servings: 4 }, now());
  assert.deepEqual([itemOf(s, '藕').needs[planSource(a)].qty, itemOf(s, '藕').needs[planSource(b)].qty], [800, 200]);
  // 删掉炒藕片：只减它那一份
  deleteEntry(s, b, now());
  assert.equal(label(s, '藕'), 'need 800 g');
  // 换食谱：汤换成只用「莲藕」的糖藕（1 节）：旧的那一份换成新的，还在「藕」上，记着「莲藕」
  const sweet = saveRecipe(s, null, { name: '糖藕', servings: '1', ings: [{ name: '莲藕', qty: '1', unit: '节' }] }, now()).id;
  editEntry(s, a, { recipeId: sweet, servings: 1 }, now());
  assert.deepEqual([label(s, '藕'), itemOf(s, '藕').needs[planSource(a)].name], ['need 1 节', '莲藕']);
  assert.equal(label(s, '排骨'), 'deleted', '旧食谱的排骨拿掉');
  // 撤销：生成购物清单是一次 ctx.mutate，撤销一次都回来
  state.load({ storage: null });
  state.mutate(x => { Object.assign(x.data, structuredClone(kitchen().s.data)); });
  const k = structuredClone(state.getState());
  const [r1, r2] = Object.keys(k.data.recipes);
  state.mutate(x => { addEntry(x, { date: '2026-12-07', meal: 'dinner', recipeId: r1, servings: 2 }, now()); addEntry(x, { date: '2026-12-08', meal: 'dinner', recipeId: r2, servings: 2 }, now()); });
  const liveItems = () => canon(Object.values(state.getState().data.items).filter(x => !x.deleted));
  const kept = liveItems();
  state.mutate(x => generateList(x, W, now()), { undoLabel: 'gen' });
  assert.equal(label(state.getState(), '藕'), 'need 600 g');
  state.undo();
  assert.equal(liveItems(), kept, '撤销以后清单上没有这几样了');
  assert.equal(label(state.getState(), '藕'), 'deleted');
});

test('设别名以前就在清单上的「莲藕」：不合并、不改名，再生成、改人数照旧就地换它那一份；新的菜也加在它上面（一行不拆成两样）', () => {
  const s = seeded();
  const soup = saveRecipe(s, null, { name: '莲藕排骨汤', servings: '2', ings: [{ name: '莲藕', qty: '300', unit: 'g' }] }, now()).id;
  const fry = saveRecipe(s, null, { name: '炒藕片', servings: '2', ings: [{ name: '藕', qty: '200', unit: 'g' }] }, now()).id;
  const a = addEntryOk(s, { date: '2026-12-07', meal: 'dinner', recipeId: soup, servings: 2 });
  generateList(s, W, now());
  assert.equal(label(s, '莲藕'), 'need 300 g');
  aliasInto(s, '莲藕', '藕', now());
  const b = addEntryOk(s, { date: '2026-12-08', meal: 'dinner', recipeId: fry, servings: 2 });
  const line = planLines(s, W.from, W.to, { listId: L }).lines.find(l => l.listName === '莲藕');
  assert.ok(line, '这一行要加到清单上的「莲藕」（have）');
  assert.deepEqual([line.have.name, line.sources.map(x => x.state)], ['莲藕', ['added', 'new']]);
  generateList(s, W, now());
  assert.deepEqual([label(s, '莲藕'), label(s, '藕')], ['need 500 g', 'none']);
  assert.equal(itemOf(s, '莲藕').needs[planSource(b)].name, '藕', '食谱里写的名字记着');
  editEntry(s, a, { servings: 4 }, now());
  assert.deepEqual([label(s, '莲藕'), label(s, '藕')], ['need 800 g', 'none'], '改人数就地换');
  assert.equal(generateList(s, W, now()).changed, 0);
  deleteEntry(s, b, now());
  assert.equal(label(s, '莲藕'), 'need 600 g');
});

test('买过的认得是同一样：周一为汤买过「莲藕」（设别名以前），再生成时「藕」那一行这道菜算买过、默认不勾', () => {
  const s = seeded();
  const soup = saveRecipe(s, null, { name: '莲藕排骨汤', servings: '2', ings: [{ name: '莲藕', qty: '300', unit: 'g' }] }, now()).id;
  addEntryOk(s, { date: '2026-12-07', meal: 'dinner', recipeId: soup, servings: 2 });
  generateList(s, W, now());
  setStatus(s, itemOf(s, '莲藕').id, 'done', now());
  aliasInto(s, '莲藕', '藕', now());
  const line = planLines(s, W.from, W.to, { listId: L }).lines[0];
  assert.deepEqual([line.listName, line.bought, line.checked], ['藕', true, false]);
});

// ---------- 合并 ----------
test('合并（同一条）：别名跟着 aliasAt 大的那份——另一台设备往清单上加了「莲藕」（整条更新）也冲不掉别名；拿掉的也赢过更早的设上', () => {
  const s = seeded();
  recordUse(s, '莲藕', 'grocery', now());
  const [A, B] = [structuredClone(s), structuredClone(s)];
  aliasInto(A, '莲藕', '藕', now());
  recordUse(B, '莲藕', 'grocery', now(5000));                    // B 晚一些、不知道 A 设了别名
  const m = merged(A, B);
  assert.equal(canon(merged(B, A)), canon(m), '顺序无关');
  assert.equal(canon(merged(m, A)), canon(m)); assert.equal(canon(merged(m, B)), canon(m));
  assert.deepEqual([memoryOf(m, '莲藕').aliasOf, memoryOf(m, '莲藕').uses], ['藕', 2], '别名留着，次数是 B 的');
  assert.equal(memoryOf(m, '莲藕').updatedAt, memoryOf(B, '莲藕').updatedAt + 1, '和较新那份不一样：晚 1 毫秒');
  // A 后来拿掉，B 还拿着设上的那份（又改了别的）：拿掉的赢
  const A2 = structuredClone(m), B2 = structuredClone(m);
  unalias(A2, '莲藕', now());
  recordUse(B2, '莲藕', 'grocery', now());
  assert.equal(canonicalKey(merged(A2, B2), '莲藕'), '莲藕');
  assert.equal(canonicalKey(merged(B2, A2), '莲藕'), '莲藕');
});

test('合并（各自从头建的、有一条删掉的）：别名也跟着 aliasAt 大的；忘掉以后再记不会被另一台设备上旧的设上找回来', () => {
  const A = seeded(), B = seeded();
  aliasInto(A, '莲藕', '藕', 5_000);
  recordUse(B, '莲藕', 'grocery', 9_000);
  const m = merged(A, B);
  assert.deepEqual([memoryOf(m, '莲藕').aliasOf, memoryOf(m, '莲藕').uses, memoryOf(m, '莲藕').createdAt], ['藕', 1, 5_000]);
  assert.equal(canon(merged(m, A)), canon(m)); assert.equal(canon(merged(m, B)), canon(m)); assert.equal(canon(merged(B, A)), canon(m));
  // 一台把「莲藕」拿掉了别名、忘掉了，再记一次；另一台还留着设上的那份：合并后不是别名
  const C = structuredClone(m), D = structuredClone(m);
  unalias(C, '莲藕', 10_000);
  forgetIngredient(C, '莲藕', 11_000);
  recordUse(C, '莲藕', 'grocery', 12_000);
  assert.equal(memoryOf(C, '莲藕').aliasAt, 10_000, '再记的还留着别名的时间');
  const cd = merged(C, D);
  assert.equal(canonicalKey(cd, '莲藕'), '莲藕');
  assert.equal(canon(merged(D, C)), canon(cd)); assert.equal(canon(merged(cd, D)), canon(cd));
  // mergeRecord 直接看：删掉的那份 aliasAt 大，较新的那份还是别名 → 别名跟着删掉的那份（拿掉了）
  const live1 = { id: memoryId('x'), name: 'x', kind: 'grocery', stores: {}, uses: 1, lastAt: 1, createdAt: 1, updatedAt: 50, aliasOf: 'y', aliasAt: 20 };
  const dead = { ...live1, createdAt: 2, updatedAt: 40, aliasAt: 30, deleted: true, deletedAt: 40 };
  delete dead.aliasOf;
  const out = mergeRecord('memory', live1, dead);
  assert.deepEqual([out.aliasOf, out.aliasAt, out.deleted], [undefined, 30, undefined]);
  assert.equal(canon(mergeRecord('memory', dead, live1)), canon(out));
});

test('两台设备弄出的循环：合并以后每台设备算出的 canonical 一样，「食材」里是一行', () => {
  const A = seeded(), B = seeded();
  aliasInto(A, '藕', '莲藕', 5_000);
  aliasInto(B, '莲藕', '藕', 6_000);
  const m = merged(A, B);
  assert.equal(canon(merged(B, A)), canon(m));
  const k = canonicalKey(m, '藕');
  assert.equal(k, ['藕', '莲藕'].sort()[0]);
  assert.equal(canonicalKey(m, '莲藕'), k);
  assert.equal(ingredientIndex(m).flatMap(g => g.rows).filter(r => /藕/.test(r.name)).length, 1);
});

test('两台设备一边设别名一边生成清单：B 不知道别名、把「莲藕」加成了一行；合并后再生成认得是同一样，不另加「藕」、不重复算', () => {
  const s = seeded();
  const soup = saveRecipe(s, null, { name: '莲藕排骨汤', servings: '2', ings: [{ name: '莲藕', qty: '300', unit: 'g' }] }, now()).id;
  const fry = saveRecipe(s, null, { name: '炒藕片', servings: '2', ings: [{ name: '藕', qty: '200', unit: 'g' }] }, now()).id;
  addEntryOk(s, { date: '2026-12-07', meal: 'dinner', recipeId: soup, servings: 2 });
  addEntryOk(s, { date: '2026-12-08', meal: 'dinner', recipeId: fry, servings: 2 });
  const [A, B] = [structuredClone(s), structuredClone(s)];
  aliasInto(A, '莲藕', '藕', now());
  generateList(B, W, now());
  assert.deepEqual([label(B, '莲藕'), label(B, '藕')], ['need 300 g', 'need 200 g'], 'B：两行');
  const m = merged(A, B);
  assert.equal(canon(merged(B, A)), canon(m));
  assert.equal(canonicalKey(m, '莲藕'), '藕');
  // 合并后再生成：「莲藕」那一行（设别名以前就在清单上的）是这一样的一份，就地换；不重复算
  generateList(m, W, now());
  const total = ['莲藕', '藕'].map(n => itemOf(m, n)).filter(it => it && !it.deleted).reduce((q, it) => q + Object.values(it.needs).reduce((a, n) => a + n.qty, 0), 0);
  assert.equal(total, 500, '一共还是 500 g');
  assert.equal(generateList(m, W, now()).changed, 0, '再生成一次不变');
});

// ---------- 撤销（真的存进本机：每次保存都和本机存着的那份合并，persistence 的 mergeStates） ----------
test('撤销「设别名」「拿掉」「忘掉」：保存时一合并、和撤销以前的那份同步，撤销掉的别名都不会回来（aliasAt 跟着别名盖新）', () => {
  const st = fakeStorage();
  state.load({ storage: st, locks: null });
  const S = () => state.getState(), key = () => canonicalKey(S(), '莲藕');
  state.mutate(x => { setIngredientCategory(x, '藕', 'c_produce'); setIngredientCategory(x, '莲藕', 'c_frozen'); recordUse(x, '莲藕', 'grocery'); });
  // 设上 → 撤销
  state.mutate(x => { aliasInto(x, '莲藕', '藕'); }, { undoLabel: 'alias' });
  const aliased = structuredClone(S());                     // 云端（另一台设备）还是设上的那份
  assert.equal(key(), '藕');
  state.undo();
  assert.equal(key(), '莲藕', '撤销了，保存时没被本机存着的那份找回来');
  assert.equal(memoryOf(S(), '莲藕').categoryId, 'c_frozen', '搬走的分类也回来了');
  assert.equal(canonicalKey(merged(S(), aliased), '莲藕'), '莲藕', '和撤销以前的那份同步：撤销的赢');
  assert.equal(canonicalKey(merged(aliased, S()), '莲藕'), '莲藕');
  // 拿掉 → 撤销
  state.mutate(x => { aliasInto(x, '莲藕', '藕'); }, { undoLabel: 'alias' });
  state.mutate(x => { unalias(x, '莲藕'); }, { undoLabel: 'unalias' });
  const separate = structuredClone(S());
  assert.equal(key(), '莲藕');
  state.undo();
  assert.equal(key(), '藕', '撤销「拿掉」：又是别名');
  assert.equal(canonicalKey(merged(S(), separate), '莲藕'), '藕');
  assert.equal(canonicalKey(merged(separate, S()), '莲藕'), '藕');
  // 忘掉「藕」（它的别名都变回独立的）→ 撤销
  state.mutate(x => { forgetIngredient(x, '藕'); }, { undoLabel: 'forget' });
  const forgot = structuredClone(S());
  assert.equal(key(), '莲藕');
  state.undo();
  assert.equal(key(), '藕', '撤销「忘掉」：「莲藕」又是「藕」的别名');
  assert.equal(canonicalKey(merged(S(), forgot), '莲藕'), '藕');
  // 本机存着的也是这样（重新读一遍）
  state.load({ storage: st, locks: null });
  assert.equal(key(), '藕');
  state.load({ storage: null });
});

// ---------- 别名的自动分类、设上时清单上的跟着换、常吃的同名 ----------
test('别名的自动分类只按那一样认：「高笋」（「茭白」的别名）不按自己的写法排进蔬果；不是别名的带说明的写法照旧按括号前面那段认', () => {
  const s = seeded();
  assert.deepEqual([ingredientGroup(s, '高笋'), ingredientGroup(s, '茭白')], ['produce', 'other'], '还没设：「高笋」按「笋」认');
  const r = saveRecipe(s, null, { name: '凉拌高笋', ings: [{ name: '猪肉' }, { name: '蒜' }, { name: '高笋' }, { name: '醋' }] }, now()).recipe;
  const order = () => recipeLines(s, r).map(l => l.name);
  aliasInto(s, '高笋', '茭白', now());
  assert.deepEqual(order(), ['猪肉', '蒜', '醋', '高笋'], '没手动排过的食谱：「高笋」和「茭白」一样排在「其他」');
  assert.deepEqual([ingredientGroup(s, '高笋'), ingredientGroup(s, '高笋（切丝）'), ingredientGroup(s, '茭白')], ['other', 'other', 'other'], '和「茭白」一样');
  assert.equal(defaultsFor(s, liveList(s, L), '高笋').categoryId, defaultsFor(s, liveList(s, L), '茭白').categoryId);
  assert.equal(ingredientGroup(s, '藕（切片）'), 'produce', '「藕（切片）」不是别名：照旧按「藕」认');
  setIngredientCategory(s, '茭白', 'c_produce', now());
  assert.equal(ingredientGroup(s, '高笋'), 'produce', '「茭白」选了蔬果：别名跟着');
  assert.deepEqual(order(), ['猪肉', '蒜', '高笋', '醋']);
});

test('aliasInto：清单上还没买的跟着换到设上以后的分类（自动的分类变了的才换），已买的、别的清单的不动；先看的 items 和真改的一样，撤销一次都回来', () => {
  const s = seeded();
  setIngredientCategory(s, '莲藕', 'c_frozen', now());
  setIngredientCategory(s, '藕', 'c_produce', now());
  const need = addFromInput(s, L, '莲藕', now()).id;
  const variant = addFromInput(s, L, '莲藕（切片）', now()).id;
  const done = addFromInput(s, 'l_tobuy', '莲藕', now()).id;
  assert.deepEqual([s.data.items[need].categoryId, s.data.items[variant].categoryId], ['c_frozen', 'c_frozen']);
  // 「藕片」没设过：自动的和「藕」一样是蔬果；清单上的被手动挪到了冷冻——设上以后自动的没变，不动
  const pian = addFromInput(s, L, '藕片', now()).id;
  s.data.items[pian] = { ...s.data.items[pian], categoryId: 'c_frozen' };
  assert.equal(aliasPreview(s, '莲藕', '藕').items, 2);
  const r = aliasInto(s, '莲藕', '藕', now());
  assert.equal(r.items, 2);
  assert.deepEqual([s.data.items[need].categoryId, s.data.items[variant].categoryId], ['c_produce', 'c_produce'], '跟着到「藕」的蔬果');
  assert.equal(s.data.items[done].categoryId, null, '不是食材清单的不管');
  assert.equal(aliasInto(s, '藕片', '藕', now()).items, 0);
  assert.equal(s.data.items[pian].categoryId, 'c_frozen', '自动的分类没变：手动挪的留着');
  // 已买的不动
  const t = seeded();
  setIngredientCategory(t, '莲藕', 'c_frozen', now());
  setIngredientCategory(t, '藕', 'c_produce', now());
  const bought = addFromInput(t, L, '莲藕', now()).id;
  setStatus(t, bought, 'done', now());
  assert.equal(aliasInto(t, '莲藕', '藕', now()).items, 0);
  assert.equal(t.data.items[bought].categoryId, 'c_frozen');
});

test('aliasInto：要把营养搬过去、into 的名字是一样常吃的（kind food）时 converts（面板先说）；不搬营养的、没有常吃的不算', () => {
  const s = seeded();
  rememberFood(s, '鸡蛋', { kcal: 70, protein: 6 }, { serving: '1 个' }, now());
  saveIngredientFood(s, '土鸡蛋', { per: { kcal: '150' } }, now());
  const p = aliasPreview(s, '土鸡蛋', '鸡蛋');
  assert.deepEqual([p.moved, p.converts], [['nutrition'], true]);
  assert.equal(foodOf(s, '鸡蛋').kind, 'food', '先看不改数据');
  assert.equal(aliasInto(s, '土鸡蛋', '鸡蛋', now()).converts, true);
  assert.equal(liveFood(s, foodId('鸡蛋')).kind, 'ingredient', '变成食材的营养（和「自己填」一样）');
  // 没有要搬的营养：常吃的不动
  const t = seeded();
  rememberFood(t, '鸡蛋', { kcal: 70 }, {}, now());
  recordUse(t, '土鸡蛋', 'grocery', now());
  assert.equal(aliasPreview(t, '土鸡蛋', '鸡蛋').converts, false);
  aliasInto(t, '土鸡蛋', '鸡蛋', now());
  assert.equal(liveFood(t, foodId('鸡蛋')).kind, 'food');
  // into 已经是食材的营养：不算
  const u = seeded();
  saveIngredientFood(u, '土鸡蛋', { per: { kcal: '150' } }, now());
  assert.equal(aliasPreview(u, '土鸡蛋', '鸡蛋').converts, false);
});

// ---------- 在食谱里改名（2026-12-15：以前是「食谱」页的「食材替换」，设置跟着带到新名字上） ----------
const ingNames = (s) => Object.values(s.data.recipes).filter(r => !r.deleted).flatMap(r => r.ings.map(g => g.name));

test('renameIngredient：旧的那一样没有食谱用了 → 设置搬到新名字上（分类、营养、一个多重、常备品、指定的商店），从旧的上清掉；买过的次数不带；问要不要设成别名（alias）', () => {
  const s = seeded();
  saveRecipe(s, null, { name: '红烧肉', ings: [{ name: '生抽', qty: '2', unit: '勺' }, { name: '五花肉' }] }, now());
  saveRecipe(s, null, { name: '凉拌黄瓜', ings: [{ name: '生抽（最后淋）' }, { name: '生抽王' }] }, now());
  setIngredientCategory(s, '生抽', 'c_frozen', now());
  setStaple(s, '生抽', true, now());
  setIngredientStore(s, '生抽', 's_hmart', now());
  saveIngredientFood(s, '生抽', { per: { kcal: '50' } }, now());
  saveIngredientFood(s, '生抽', { grams: '15', unit: '勺' }, now());
  const it = addFromInput(s, L, '生抽', now());
  s.data.items[it.id] = { ...s.data.items[it.id], storeId: 's_costco' };
  setStatus(s, it.id, 'done', now());
  const before = canon(s);
  assert.deepEqual(renamePreview(s, '生抽', '酱油'), { moved: ['category', 'nutrition', 'weights', 'staple', 'store'], kept: [] });
  assert.equal(canon(s), before, '先看不改数据');
  // 只改了「生抽」这种写法：「生抽（最后淋）」还在，旧的那一样还有食谱用着
  const r = renameIngredient(s, '生抽', '酱油', now());
  assert.deepEqual(r, { recipes: 1, rows: 1, moved: ['category', 'nutrition', 'weights', 'staple', 'store'], kept: [], alias: null });
  assert.deepEqual([categoryChoice(s, '酱油'), isStaple(s, '酱油'), storeChoice(s, '酱油'), resolveIngredient(s, '酱油').per100.kcal, liveFood(s, foodId('酱油')).grams],
    [{ id: 'c_frozen', set: true }, true, { id: 's_hmart', set: true }, 50, { 勺: 15 }], '新名字有了旧的设置');
  assert.deepEqual([categoryChoice(s, '生抽'), isStaple(s, '生抽'), storeChoice(s, '生抽').set, resolveIngredient(s, '生抽').per100.kcal],
    [{ id: 'c_frozen', set: true }, true, true, 50], '还有食谱用着：只抄过去，旧的照旧');
  // 再把最后一种写法也改掉：这回搬过去（新名字都已经设了：照它的、旧的留着），问要不要设成别名
  const r2 = renameIngredient(s, '生抽（最后淋）', '酱油', now());
  assert.deepEqual([r2.rows, r2.moved, r2.kept, r2.alias], [1, [], ['category', 'nutrition', 'weights', 'staple', 'store'], '生抽']);
  assert.deepEqual(ingNames(s).sort(), ['五花肉', '生抽王', '酱油', '酱油'].sort(), '包含它的「生抽王」不算');
  assert.equal(itemOf(s, '生抽').name, '生抽', '清单上的不改');
  // 一开始就全改掉的：搬过去、从旧的上清掉
  const t = seeded();
  saveRecipe(t, null, { name: '红烧肉', ings: [{ name: '生抽', qty: '2', unit: '勺' }] }, now());
  setIngredientCategory(t, '生抽', 'c_frozen', now());
  setStaple(t, '生抽', true, now());
  setIngredientStore(t, '生抽', 's_hmart', now());
  saveIngredientFood(t, '生抽', { per: { kcal: '50' } }, now());
  const bought = addFromInput(t, L, '生抽', now());
  t.data.items[bought.id] = { ...t.data.items[bought.id], storeId: 's_costco' };
  setStatus(t, bought.id, 'done', now());
  const r3 = renameIngredient(t, '生抽', '酱油', now());
  assert.deepEqual([r3.moved, r3.kept, r3.alias], [['category', 'nutrition', 'staple', 'store'], [], '生抽']);
  const m = memoryOf(t, '生抽');
  assert.deepEqual([m.categoryId, 'categorySet' in m, 'staple' in m, 'storeId' in m, Object.keys(m.stores)], [null, false, false, false, ['s_costco']], '带过去的清掉，买过的次数留着');
  assert.equal(liveFood(t, foodId('生抽')), null, '营养那一条搬过去了');
  assert.deepEqual([categoryChoice(t, '酱油'), isStaple(t, '酱油'), storeChoice(t, '酱油'), resolveIngredient(t, '酱油').per100.kcal],
    [{ id: 'c_frozen', set: true }, true, { id: 's_hmart', set: true }, 50]);
  assert.equal(memoryOf(t, '酱油').stores.s_costco, undefined);
  // 接着设成别名：只剩买过的次数要并过去
  const p = aliasPreview(t, '生抽', '酱油');
  assert.deepEqual([p.moved, p.kept, p.converts], [['purchases'], [], false]);
  aliasInto(t, '生抽', '酱油', now());
  assert.deepEqual([canonicalKey(t, '生抽'), memoryOf(t, '酱油').stores.s_costco.n], ['酱油', 1]);
});

test('renameIngredient：新名字自己设了的照它的、没带过去的留在旧的上（不丢；设别名时再说）；新名字是常吃的不带营养、一个多重（点了就改，没问过）', () => {
  const s = seeded();
  saveRecipe(s, null, { name: '红烧肉', ings: [{ name: '生抽' }] }, now());
  setIngredientCategory(s, '生抽', 'c_frozen', now());
  setStaple(s, '生抽', true, now());
  saveIngredientFood(s, '生抽', { per: { kcal: '50' } }, now());
  saveIngredientFood(s, '生抽', { grams: '15', unit: '勺' }, now());
  setIngredientCategory(s, '酱油', 'c_produce', now());
  saveIngredientFood(s, '酱油', { grams: '18', unit: '勺' }, now());
  const r = renameIngredient(s, '生抽', '酱油', now());
  assert.deepEqual([r.moved, r.kept, r.alias], [['nutrition', 'staple'], ['category', 'weights'], '生抽']);
  assert.deepEqual([categoryChoice(s, '酱油'), isStaple(s, '酱油'), liveFood(s, foodId('酱油')).grams, resolveIngredient(s, '酱油').per100.kcal],
    [{ id: 'c_produce', set: true }, true, { 勺: 18 }, 50]);
  assert.deepEqual([categoryChoice(s, '生抽'), isStaple(s, '生抽')], [{ id: 'c_frozen', set: true }, false], '分类留在旧的上，常备品搬走了');
  assert.deepEqual(liveFood(s, foodId('生抽')).grams, { 勺: 15 }, '一个多重有没带过去的：营养那一条留着');
  // 设别名时说「照「酱油」的」（danger）
  assert.deepEqual(aliasPreview(s, '生抽', '酱油').kept, ['category', 'nutrition', 'weights']);
  // 新名字是一样常吃的：营养、一个多重不带（不把常吃的悄悄变成食材的营养），别的照带
  const t = seeded();
  saveRecipe(t, null, { name: '蒸蛋', ings: [{ name: '土鸡蛋' }] }, now());
  rememberFood(t, '鸡蛋', { kcal: 70 }, { serving: '1 个' }, now());
  saveIngredientFood(t, '土鸡蛋', { per: { kcal: '150' } }, now());
  setStaple(t, '土鸡蛋', true, now());
  assert.deepEqual(renamePreview(t, '土鸡蛋', '鸡蛋'), { moved: ['staple'], kept: ['nutrition'] });
  const r2 = renameIngredient(t, '土鸡蛋', '鸡蛋', now());
  assert.deepEqual([r2.moved, r2.kept], [['staple'], ['nutrition']]);
  assert.equal(foodOf(t, '鸡蛋').kind, 'food', '常吃的不动');
  assert.equal(liveFood(t, foodId('土鸡蛋')).per.kcal, 150, '没带过去的营养留在旧的上');
  assert.equal(isStaple(t, '鸡蛋'), true);
});

test('renameIngredient：只换写法（还是同一样：「盐（腌料）」换成「盐」、别名「莲藕」换成「藕」）什么设置也不动、不问别名；名字空着、一样的不改', () => {
  const s = seeded();
  saveRecipe(s, null, { name: '腌肉', ings: [{ name: '盐（腌料）' }, { name: '莲藕' }] }, now());
  setStaple(s, '盐', true, now());
  setIngredientCategory(s, '藕', 'c_produce', now());
  aliasInto(s, '莲藕', '藕', now());
  const before = canon({ ...s, data: { ...s.data, recipes: {} } });
  assert.deepEqual(renamePreview(s, '盐（腌料）', '盐'), { moved: [], kept: [] });
  assert.deepEqual(renameIngredient(s, '盐（腌料）', '盐', now()), { recipes: 1, rows: 1, moved: [], kept: [], alias: null });
  assert.deepEqual(renameIngredient(s, '莲藕', '藕', now()), { recipes: 1, rows: 1, moved: [], kept: [], alias: null });
  assert.equal(canon({ ...s, data: { ...s.data, recipes: {} } }), before, '食谱以外什么也没变');
  assert.deepEqual(ingNames(s), ['盐', '藕']);
  assert.deepEqual(renameIngredient(s, '盐', '盐', now()), { recipes: 0, rows: 0, moved: [], kept: [], alias: null });
  assert.deepEqual(renameIngredient(s, '盐', ' ', now()), { recipes: 0, rows: 0, moved: [], kept: [], alias: null });
  assert.deepEqual(renamePreview(s, '盐', ''), { moved: [], kept: [] });
});

test('renameIngredient：写的是别名（「莲藕」是「藕」的）→ 旧的那一样是「藕」：「藕」没有食谱用了才搬、问的是「藕」；新名字是别的一样的别名 → 带到那一样上', () => {
  const s = seeded();
  saveRecipe(s, null, { name: '汤', ings: [{ name: '莲藕' }] }, now());
  setStaple(s, '藕', true, now());
  aliasInto(s, '莲藕', '藕', now());
  aliasInto(s, '老抽', '酱油', now());
  const r = renameIngredient(s, '莲藕', '荷藕', now());
  assert.deepEqual([r.moved, r.alias], [['staple'], '藕']);
  assert.equal(isStaple(s, '荷藕'), true);
  // 设成别名：「藕」的别名「莲藕」也跟着改指「荷藕」
  aliasInto(s, r.alias, '荷藕', now());
  assert.deepEqual([canonicalKey(s, '藕'), canonicalKey(s, '莲藕')], ['荷藕', '荷藕']);
  // 换成「老抽」（「酱油」的别名）：常备品带到「酱油」上
  const t = seeded();
  saveRecipe(t, null, { name: '红烧肉', ings: [{ name: '生抽' }] }, now());
  setStaple(t, '生抽', true, now());
  aliasInto(t, '老抽', '酱油', now());
  const r2 = renameIngredient(t, '生抽', '老抽', now());
  assert.deepEqual([r2.moved, r2.alias], [['staple'], '生抽']);
  assert.equal(memoryOf(t, '酱油').staple, true);
  assert.equal('staple' in memoryOf(t, '老抽'), false);
});

test('recipeSpellings：一样食材在食谱里的几种写法（带说明的、别名都算；包含它的不算；删掉的食谱不算），几道食谱用、用得多的在前', () => {
  const s = seeded();
  saveRecipe(s, null, { name: 'a', ings: [{ name: '盐' }, { name: '藕' }] }, now());
  saveRecipe(s, null, { name: 'b', ings: [{ name: '盐' }, { name: '盐（腌料）' }, { name: '莲藕' }, { name: '盐焗鸡粉' }] }, now());
  saveRecipe(s, null, { name: 'c', ings: [{ name: '鹽' }, { name: '莲藕' }] }, now());
  const gone = saveRecipe(s, null, { name: 'd', ings: [{ name: '盐（调味）' }] }, now()).recipe;
  s.data.recipes[gone.id] = { ...s.data.recipes[gone.id], deleted: true, updatedAt: now() };
  aliasInto(s, '莲藕', '藕', now());
  assert.deepEqual(recipeSpellings(s, '盐'), [{ name: '盐', n: 3 }, { name: '盐（腌料）', n: 1 }], '简繁一样的算一种');
  assert.deepEqual(recipeSpellings(s, '盐（腌料）'), recipeSpellings(s, '盐'));
  assert.deepEqual(recipeSpellings(s, '藕'), [{ name: '莲藕', n: 2 }, { name: '藕', n: 1 }]);
  assert.deepEqual(recipeSpellings(s, '莲藕'), recipeSpellings(s, '藕'), '别名打开的也是那一样的');
  assert.deepEqual(recipeSpellings(s, '海盐'), []);
  assert.deepEqual(recipeSpellings(s, ''), []);
});

test('renamedInSave（编辑页直接改了名字）：同一行换成了别的一样、别的食谱也没有旧名字、旧名字记着东西的才问；只换写法、换了一行、别处还用着、什么也没记过的不问', () => {
  const s = seeded();
  const r = saveRecipe(s, null, { name: '芥末虾球', ings: [{ name: '虾仁' }, { name: '火龙果' }, { name: '美乃滋' }, { name: '香芹' }] }, now()).recipe;
  setIngredientCategory(s, '火龙果', 'c_produce', now());
  addFromInput(s, L, '美乃滋', now());
  const before = structuredClone(r.ings);
  const k = (name) => before.find(g => g.name === name).key;
  // 火龙果 → 红龙果、美乃滋 → 蛋黄酱（同一行）；香芹 → 芹菜（什么也没记过）；虾仁删掉、加了一行新的
  saveRecipe(s, r.id, { name: '芥末虾球', ings: [{ key: k('火龙果'), name: '红龙果' }, { key: k('美乃滋'), name: '蛋黄酱' }, { key: k('香芹'), name: '芹菜' }, { key: 'g_9', name: '虾球' }] }, now());
  const after = s.data.recipes[r.id].ings;
  assert.deepEqual(renamedInSave(s, before, after), [{ alias: '火龙果', to: '红龙果' }, { alias: '美乃滋', to: '蛋黄酱' }]);
  // 别的食谱里还写着旧名字：不问那一样
  saveRecipe(s, null, { name: '沙拉', ings: [{ name: '美乃滋（低脂）' }] }, now());
  assert.deepEqual(renamedInSave(s, before, after), [{ alias: '火龙果', to: '红龙果' }]);
  // 只换写法（简繁、带说明的写法）、改成了已经是同一样的别名：不问
  const t = seeded();
  const r2 = saveRecipe(t, null, { name: 'x', ings: [{ name: '火龙果' }, { name: '莲藕' }] }, now()).recipe;
  setStaple(t, '火龙果', true, now());
  setStaple(t, '莲藕', true, now());
  aliasInto(t, '藕', '莲藕', now());
  const b2 = structuredClone(r2.ings);
  saveRecipe(t, r2.id, { name: 'x', ings: [{ key: b2[0].key, name: '火龍果（去皮）' }, { key: b2[1].key, name: '藕' }] }, now());
  assert.deepEqual(renamedInSave(t, b2, t.data.recipes[r2.id].ings), []);
  assert.deepEqual(renamedInSave(t, [], []), []);
});
