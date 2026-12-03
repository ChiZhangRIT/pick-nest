// 第 20 步「设置 → 食材」的核心（core/memory.js 的食材的键和查法、core/ingredients.js 的列表 / 改 / 忘掉、store.js 的整理和合并、
// catalog.js 新补的名单）。全是编的数据
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ensureSeeds, blankState, normalizeRecord, normalizeState, mergeStates, mergeRecord, canon, deletedRecord, itemId, normName } from '../src/core/store.js';
import { ingredientKey, canonicalKey, canonicalName, memoryOf, memoryId, isStaple, setStaple, recordUse, categoryChoice, storeChoice,
  suggestions, usualStore } from '../src/core/memory.js';
import { ingredientIndex, ingredientRow, ingredientSummary, setIngredientCategory, previewIngredientCategory, setIngredientStore, forgetPreview, forgetIngredient } from '../src/core/ingredients.js';
import { addFromInput, setStatus, editItem, defaultsFor, liveList, addNeeds, clearDone } from '../src/core/items.js';
import { saveRecipe, ingredientGroup, orderedIngredients, recipeLines, categoryGroup } from '../src/core/recipes.js';
import { saveIngredientFood, resolveIngredient, ingredientFood, clearIngredientNutrition } from '../src/core/estimate.js';
import { foodId } from '../src/core/foods.js';
import { catalogSys } from '../src/core/catalog.js';
import { collatorFor } from '../src/core/group.js';
import { setStoreArchived, deleteStore } from '../src/core/stores.js';
import { deleteCategory } from '../src/core/categories.js';
import * as state from '../src/core/state.js';

const T0 = 1_700_000_000_000;
let clock = T0;
const now = () => (clock += 1000);
const seeded = () => ensureSeeds(blankState());
const L = 'l_groceries';
const item = (s, name, list = L) => s.data.items[itemId(s, list, name)];
const recipe = (s, name, ings, extra = {}) => saveRecipe(s, null, { name, ings: ings.map(x => (typeof x === 'string' ? { name: x } : x)), ...extra }, now()).id;
const rows = (groups) => groups.map(g => [g.id, g.rows.map(r => r.name)]);

// ---------- 食材的键、查法 ----------
test('食材的键：逗号、括号前面那段的 normName——带说明的写法、简繁、大小写、全角是同一样；canonical 现在就是它（第 21 步走别名）', () => {
  for (const n of ['鱼豆腐（切块）', '魚豆腐', '鱼豆腐, 切块', '鱼豆腐(切块)', ' 鱼豆腐 ', '鱼豆腐/鱼丸']) assert.equal(ingredientKey(n), '鱼豆腐', n);
  assert.equal(ingredientKey('Pork Belly, sliced'), 'pork belly');
  assert.equal(ingredientKey('（可选）香菜'), normName('（可选）香菜'), '前面那段是空的：整个名字');
  const s = seeded();
  assert.equal(canonicalKey(s, '雞蛋（散養）'), '鸡蛋');
  assert.equal(canonicalName(s, ' 猪肉（五花） '), '猪肉（五花）', '没有别名：照写的（括号里可能就是要买什么）');
  assert.equal(ingredientKey(''), '');
});

test('查法：canonical 那一条设了的 → 写的名字自己那一条设了的（以前按整个名字记的）→ 自动的；写一律写到 canonical 那一条', () => {
  const s = seeded();
  // 以前（第 20 步以前）按整个名字记的：「鸡蛋（散养）」那一条上选过「零食饮料」、标了常备品
  s.data.memory[memoryId('鸡蛋（散养）')] = normalizeRecord('memory', { id: memoryId('鸡蛋（散养）'), name: '鸡蛋（散养）', kind: 'grocery', categoryId: 'c_snacks', categorySet: true,
    staple: true, stores: { s_costco: { n: 2, at: T0 } }, uses: 2, createdAt: T0, updatedAt: T0 });
  assert.deepEqual(categoryChoice(s, '鸡蛋（散养）'), { id: 'c_snacks', set: true }, '后备：写的名字自己那一条');
  assert.deepEqual(categoryChoice(s, '鸡蛋'), { id: null, set: false }, '别的写法不看它');
  assert.equal(isStaple(s, '鸡蛋（散养）'), true);
  assert.deepEqual(storeChoice(s, '鸡蛋（散养）'), { id: 's_costco', set: false });
  // 在清单上把「鸡蛋（散养）」改到蛋奶：记到 canonical「鸡蛋」那一条上，比后备优先；单位照旧记在写的名字上
  addFromInput(s, L, '鸡蛋（散养）', now());
  editItem(s, item(s, '鸡蛋（散养）').id, { categoryId: 'c_dairy', unit: '盒' }, now());
  assert.deepEqual([memoryOf(s, '鸡蛋').categoryId, memoryOf(s, '鸡蛋').categorySet, memoryOf(s, '鸡蛋').name], ['c_dairy', true, '鸡蛋'], 'canonical 那一条（新建的）');
  assert.equal(memoryOf(s, '鸡蛋').unit, '', '单位不记在 canonical 上');
  assert.equal(memoryOf(s, '鸡蛋（散养）').unit, '盒');
  assert.deepEqual(categoryChoice(s, '雞蛋（散養）'), { id: 'c_dairy', set: true }, 'canonical 设了的优先');
  assert.deepEqual(categoryChoice(s, '鸡蛋（土鸡蛋）'), { id: 'c_dairy', set: true }, '别的带说明的写法也是这一样');
  assert.equal(ingredientGroup(s, '鸡蛋（土鸡蛋）'), 'dairy');
  // 新加「鸡蛋（土鸡蛋）」：分类按这一样，商店按买过的（canonical 还没买过 → 写的名字自己那一条也没有 → 清单默认）
  const d = defaultsFor(s, liveList(s, L), '鸡蛋（土鸡蛋）');
  assert.deepEqual([d.categoryId, d.storeId, d.unit], ['c_dairy', 's_wholefoods', ''], '商店是「食材」清单的默认');
  // 勾成已买：次数记在 canonical 那一条
  s.data.items[item(s, '鸡蛋（散养）').id] = { ...item(s, '鸡蛋（散养）'), storeId: 's_hmart' };
  setStatus(s, item(s, '鸡蛋（散养）').id, 'done', now());
  assert.deepEqual(Object.keys(memoryOf(s, '鸡蛋').stores), ['s_hmart']);
  assert.deepEqual(memoryOf(s, '鸡蛋（散养）').stores, { s_costco: { n: 2, at: T0 } }, '写的名字那一条的不动');
  assert.deepEqual(storeChoice(s, '鸡蛋（土鸡蛋）'), { id: 's_hmart', set: false });
  // 刚勾上又取消：从 canonical 那一条减回去
  setStatus(s, item(s, '鸡蛋（散养）').id, 'need', now());
  assert.deepEqual(memoryOf(s, '鸡蛋').stores, {});
  // 取消常备品：canonical、写的名字自己那一条、别的写法上标着的都去掉
  setStaple(s, '鸡蛋', true, now());
  assert.equal(isStaple(s, '鸡蛋（土鸡蛋）'), true, '标在 canonical 上：别的写法也是常备品');
  setStaple(s, '鸡蛋（土鸡蛋）', false, now());
  assert.deepEqual([isStaple(s, '鸡蛋'), isStaple(s, '鸡蛋（散养）'), 'staple' in memoryOf(s, '鸡蛋（散养）')], [false, false, false]);
  // 联想后面的店：这一样的（canonical 的指定 → 次数）
  setIngredientStore(s, '鸡蛋', 's_target', now());
  assert.equal(suggestions(s, L, '鸡蛋').find(x => x.name === '鸡蛋（散养）').storeId, 's_target');
});

test('自动的先按 canonical 的名字认，认不出再按写的名字；营养那一条按这一样食材的键（第 15 步的就是它）', () => {
  const s = seeded();
  assert.equal(ingredientGroup(s, '藕（切片）'), 'produce');
  saveIngredientFood(s, '鱼豆腐', { per: { kcal: '150' } }, now());
  assert.equal(ingredientFood(s, '魚豆腐（切塊）').id, foodId('鱼豆腐'));
  assert.equal(resolveIngredient(s, '鱼豆腐, 切块').source, 'mine');
});

test('只把营养用回自动认的（「设置 → 食材」的面板）：自己填的每 100 g、指定成的去掉，一个多重留着；表里认不出、没有一个多重的整条软删除', () => {
  const s = seeded();
  saveIngredientFood(s, '藕', { per: { kcal: '70' } }, now());
  saveIngredientFood(s, '藕', { grams: '200', unit: '节' }, now());
  const born = ingredientFood(s, '藕').createdAt;
  clearIngredientNutrition(s, '藕（切片）', now());
  const f = ingredientFood(s, '藕');
  assert.deepEqual([f.per.kcal, f.ref, f.grams, f.createdAt], [null, null, { 节: 200 }, born]);
  assert.equal(resolveIngredient(s, '藕').source, 'table');
  saveIngredientFood(s, '鱼豆腐', { per: { kcal: '150' } }, now());
  clearIngredientNutrition(s, '鱼豆腐', now());
  assert.equal(ingredientFood(s, '鱼豆腐'), null, '没有一个多重：整条软删除');
  assert.equal(s.data.foods[foodId('鱼豆腐')].deleted, true);
  assert.equal(clearIngredientNutrition(s, '没有的', now()), null);
});

test('常去的商店：自己指定的（没删除、没归档）→ 按买过的 → 清单的默认；指定了以后清单上已经有的不改；null 去掉', () => {
  const s = seeded();
  addFromInput(s, L, '豆腐', now());
  s.data.items[item(s, '豆腐').id] = { ...item(s, '豆腐'), storeId: 's_costco' };
  setStatus(s, item(s, '豆腐').id, 'done', now());
  clearDone(s, L, now());
  assert.deepEqual(storeChoice(s, '豆腐'), { id: 's_costco', set: false });
  assert.equal(setIngredientStore(s, '豆腐', 's_hmart', now()), true);
  assert.equal(memoryOf(s, '豆腐').storeId, 's_hmart');
  assert.equal(setIngredientStore(s, '豆腐', 's_hmart', now()), false, '一样的不改');
  assert.deepEqual(storeChoice(s, '豆腐（嫩）'), { id: 's_hmart', set: true });
  assert.equal(usualStore(s, memoryOf(s, '豆腐')), 's_hmart', 'usualStore 也先看指定的');
  addFromInput(s, L, '豆腐', now());
  assert.equal(item(s, '豆腐').storeId, 's_hmart', '新加的（恢复的）用指定的');
  addFromInput(s, L, '牛奶', now());
  const was = item(s, '牛奶').storeId;
  setIngredientStore(s, '牛奶', 's_target', now());
  assert.equal(item(s, '牛奶').storeId, was, '清单上已经有的不改');
  assert.notEqual(was, 's_target');
  // 指定的店归档了、删掉了：退回按买过的
  setStoreArchived(s, 's_hmart', true, now());
  assert.deepEqual(storeChoice(s, '豆腐'), { id: 's_costco', set: false });
  assert.equal(setIngredientStore(s, '豆腐', 's_hmart', now()), false, '归档的店不能新指定');
  setStoreArchived(s, 's_hmart', false, now());
  deleteStore(s, 's_hmart', now());
  assert.deepEqual(storeChoice(s, '豆腐'), { id: 's_costco', set: false });
  assert.equal(setIngredientStore(s, '豆腐', null, now()), true);
  assert.equal('storeId' in memoryOf(s, '豆腐'), false);
  // 整理：不是 safeKey 的字符串去掉
  assert.equal('storeId' in normalizeRecord('memory', { id: 'm_x', name: 'x', storeId: 5, updatedAt: 1 }), false);
  assert.equal('storeId' in normalizeRecord('memory', { id: 'm_x', name: 'x', storeId: '__proto__', updatedAt: 1 }), false);
  assert.equal(normalizeRecord('memory', { id: 'm_x', name: 'x', storeId: 's_costco', updatedAt: 1 }).storeId, 's_costco');
});

// ---------- 列表 ----------
function world() {
  const s = seeded();
  recipe(s, '藕夹', [{ name: '藕（切片）', qty: '300', unit: 'g' }, '猪肉末', '盐', '鱼豆腐', '神秘酱']);
  recipe(s, '炒藕片', ['藕', '盐', '葱花']);
  const gone = recipe(s, '删掉的', ['只在删掉的食谱里']);
  s.data.recipes[gone] = deletedRecord(s.data.recipes[gone], now());
  addFromInput(s, L, '藕', now());
  addFromInput(s, L, '鸡蛋', now());
  addFromInput(s, 'l_tobuy', '台灯', now());                 // 一般清单的不算食材
  saveIngredientFood(s, '鱼豆腐', { per: { kcal: '150' } }, now());
  saveIngredientFood(s, '自己的粉', { per: { kcal: '350' } }, now());
  setStaple(s, '盐', true, now());
  return s;
}

test('ingredientIndex：食谱里的、清单上记过的（食材清单）、自己说过营养的合在一起按键去重；删掉的、一般清单的不列；未分类在最前，组里按名字', () => {
  const s = world();
  const groups = ingredientIndex(s);
  assert.deepEqual(rows(groups), [
    [null, ['神秘酱', '自己的粉']],
    ['c_produce', ['葱花', '藕', '鱼豆腐']],
    ['c_meat', ['猪肉末']],
    ['c_dairy', ['鸡蛋']],
    ['c_condiments', ['盐']],
  ]);
  const all = groups.flatMap(g => g.rows);
  const r = (n) => all.find(x => x.name === n);
  assert.deepEqual([r('藕').recipes, r('藕').items, r('藕').own, r('藕').category, r('藕').group], [2, 1, true, { id: 'c_produce', set: false }, 'produce'], '「藕（切片）」在「藕」那一行里');
  assert.deepEqual(r('藕').nutrition, { kcal: 74, source: 'table' });
  assert.deepEqual(r('鱼豆腐').nutrition, { kcal: 150, source: 'mine' });
  assert.deepEqual(r('神秘酱').nutrition, { kcal: null, source: null });
  assert.deepEqual([r('盐').staple, r('盐').own, r('猪肉末').own], [true, true, false], '只在食谱里写着的没记过东西');
  assert.ok(!all.some(x => x.name === '台灯' || x.name === '只在删掉的食谱里'));
  assert.deepEqual(ingredientSummary(s), { n: 8, uncategorized: 2 });
  // 搜索：繁体搜简体、几个词、写过的写法也算
  assert.deepEqual(ingredientIndex(s, { query: '藕' }).flatMap(g => g.rows.map(x => x.name)), ['藕']);
  assert.deepEqual(ingredientIndex(s, { query: '魚' }).flatMap(g => g.rows.map(x => x.name)), ['鱼豆腐']);
  assert.deepEqual(ingredientIndex(s, { query: '切片' }).flatMap(g => g.rows.map(x => x.name)), ['藕'], '写过的写法');
  assert.deepEqual(ingredientIndex(s, { query: '鱼 豆' }).flatMap(g => g.rows.map(x => x.name)), ['鱼豆腐']);
  assert.deepEqual(ingredientIndex(s, { query: '没有这个' }), []);
  // 英文界面的排序
  assert.ok(ingredientIndex(s, { collator: collatorFor('en') }).length);
  // 删掉的分类、只给一般清单用的算未分类
  setIngredientCategory(s, '猪肉末', 'c_meat', now());
  deleteCategory(s, 'c_meat', now());
  assert.deepEqual(rows(ingredientIndex(s))[0], [null, ['神秘酱', '猪肉末', '自己的粉']]);
});

test('ingredientRow：名字的取法（canonical 那条 memory → foods 那条 → 食谱里用得最多的写法 → 清单上的）；收录没收录都给；商店（指定的 / 按买过的）', () => {
  const s = world();
  assert.equal(ingredientRow(s, '藕（切片）').name, '藕');
  assert.equal(ingredientRow(s, '魚豆腐').name, '鱼豆腐', 'foods 那条的写法');
  assert.equal(ingredientRow(s, '葱花').name, '葱花');
  const ghost = ingredientRow(s, '从来没见过（大的）');
  assert.deepEqual([ghost.name, ghost.recipes, ghost.items, ghost.own], ['从来没见过', 0, 0, false]);
  assert.equal(ingredientRow(s, '  '), null);
  setIngredientStore(s, '藕', 's_99ranch', now());
  assert.deepEqual(ingredientRow(s, '藕').store, { id: 's_99ranch', set: true });
  // 名字：食谱里用得最多的写法（这里「蔥花」写了两次）
  const t = seeded();
  recipe(t, 'a', ['蔥花']); recipe(t, 'b', ['蔥花']); recipe(t, 'c', ['葱花']);
  assert.equal(ingredientRow(t, '葱花').name, '蔥花', '用户写的字不转简繁');
});

// ---------- 改分类 ----------
test('setIngredientCategory：canonical 那一条（没有就新建）；清单上还没买的（要买 / 以后再说）跟着换，已买、清掉的、删掉的、一般清单上的不动；一样的不盖新时间', () => {
  const s = world();
  addFromInput(s, 'l_party', '藕', now());                     // 没有这张清单：什么也没加
  s.data.lists.l_party = normalizeRecord('lists', { id: 'l_party', name: '聚会', kind: 'grocery', order: 3, updatedAt: T0 });
  addFromInput(s, 'l_party', '藕片', now());
  addFromInput(s, 'l_party', '藕（去皮）', now());
  setStatus(s, item(s, '藕（去皮）', 'l_party').id, 'done', now());
  addFromInput(s, 'l_tobuy', '藕', now());                     // 一般清单上的
  const before = { done: canon(item(s, '藕（去皮）', 'l_party')), general: canon(item(s, '藕', 'l_tobuy')) };
  const p = previewIngredientCategory(s, '藕', 'c_meat');
  const snap = canon(s);
  assert.deepEqual([p.ok, p.moved, p.category], [true, 1, { id: 'c_meat', set: true }], '先算：不改数据');
  assert.equal(canon(s), snap);
  const r = setIngredientCategory(s, '藕', 'c_meat', now());
  assert.deepEqual(r, { ok: true, moved: 1 }, '藕片不是「藕」这一样（键是「藕片」）：只有 l_groceries 上的藕');
  assert.equal(item(s, '藕').categoryId, 'c_meat');
  assert.equal(item(s, '藕片', 'l_party').categoryId, 'c_produce');
  assert.equal(canon(item(s, '藕（去皮）', 'l_party')), before.done, '已买的不动');
  assert.equal(canon(item(s, '藕', 'l_tobuy')), before.general, '一般清单上的不动');
  assert.deepEqual([memoryOf(s, '藕').categoryId, memoryOf(s, '藕').categorySet], ['c_meat', true]);
  assert.equal(ingredientGroup(s, '藕（切片）'), 'meat');
  // 带说明的写法也跟着换（「藕（去皮）」改回要买）
  setStatus(s, item(s, '藕（去皮）', 'l_party').id, 'need', now());
  assert.equal(setIngredientCategory(s, '藕', 'c_frozen', now()).moved, 2);
  assert.equal(item(s, '藕（去皮）', 'l_party').categoryId, 'c_frozen');
  assert.equal(setIngredientCategory(s, '藕', 'c_produce', now()).moved, 2);
  // 一样的：不盖新时间
  const at = memoryOf(s, '藕').updatedAt;
  assert.deepEqual(setIngredientCategory(s, '藕', 'c_produce', now()), { ok: true, moved: 0 });
  assert.equal(memoryOf(s, '藕').updatedAt, at);
  // 未分类：选过（categorySet），清单上的也是未分类
  setIngredientCategory(s, '藕', null, now());
  assert.deepEqual([memoryOf(s, '藕').categoryId, memoryOf(s, '藕').categorySet, item(s, '藕').categoryId], [null, true, null]);
  assert.deepEqual(ingredientRow(s, '藕').category, { id: null, set: true });
  // 自动：去掉选过的，清单上的换成自动认的
  assert.deepEqual(previewIngredientCategory(s, '藕', 'auto'), { ok: true, moved: 2, category: { id: 'c_produce', set: false } });
  setIngredientCategory(s, '藕', 'auto', now());
  assert.deepEqual(['categorySet' in memoryOf(s, '藕'), item(s, '藕').categoryId], [false, 'c_produce']);
  // 没有记录的「自动」不新建；不能给食材清单用的分类不行
  setIngredientCategory(s, '神秘酱', 'auto', now());
  assert.equal(memoryOf(s, '神秘酱'), null);
  assert.deepEqual(setIngredientCategory(s, '藕', 'c_books', now()), { ok: false, moved: 0 });
  assert.deepEqual(setIngredientCategory(s, '藕', 'c_nope', now()), { ok: false, moved: 0 });
  setIngredientCategory(s, '神秘酱', 'c_condiments', now());
  assert.deepEqual([memoryOf(s, '神秘酱').kind, memoryOf(s, '神秘酱').uses, memoryOf(s, '神秘酱').categoryId], ['grocery', 0, 'c_condiments'], '新建的：只是记住了设置');
});

test('setIngredientCategory：别的写法上以前按整个名字记的分类一起去掉（不然那几样还按旧的分）', () => {
  const s = seeded();
  s.data.memory[memoryId('鸡蛋（散养）')] = normalizeRecord('memory', { id: memoryId('鸡蛋（散养）'), name: '鸡蛋（散养）', kind: 'grocery', categoryId: 'c_snacks', categorySet: true,
    unit: '盒', createdAt: T0, updatedAt: T0 });
  setIngredientCategory(s, '鸡蛋', 'auto', now());
  assert.deepEqual(categoryChoice(s, '鸡蛋（散养）'), { id: null, set: false });
  assert.equal(memoryOf(s, '鸡蛋（散养）').unit, '盒', '记录留着');
  assert.equal(ingredientGroup(s, '鸡蛋（散养）'), 'dairy');
});

// ---------- 忘掉 ----------
test('忘掉：memory、foods 两条软删除，别的写法上的设置清掉；食谱、清单不变，还用着的照样列着、按自动的算；再记用原来的 createdAt；能撤销', () => {
  const s = world();
  setIngredientCategory(s, '藕', 'c_meat', now());
  setIngredientStore(s, '藕', 's_hmart', now());
  setStaple(s, '藕', true, now());
  saveIngredientFood(s, '藕', { grams: '120', unit: '节' }, now());
  s.data.memory[memoryId('藕（去皮）')] = normalizeRecord('memory', { id: memoryId('藕（去皮）'), name: '藕（去皮）', kind: 'grocery', staple: true, unit: '节', createdAt: T0, updatedAt: T0 });
  assert.deepEqual(forgetPreview(s, '藕'), { name: '藕', clears: ['category', 'weights', 'staple', 'store', 'adds'], recipes: 2, items: 1 }, '只加过、没买过：不说「买过的记录」');
  assert.deepEqual(forgetPreview(s, '神秘酱').clears, []);
  const born = memoryOf(s, '藕').createdAt, fborn = s.data.foods[foodId('藕')].createdAt;
  const recipesBefore = canon(s.data.recipes), itemBefore = canon(item(s, '藕'));
  assert.equal(forgetIngredient(s, '藕', now()), 3);
  assert.equal(s.data.memory[memoryId('藕')].deleted, true);
  assert.equal(s.data.foods[foodId('藕')].deleted, true);
  assert.deepEqual([memoryOf(s, '藕（去皮）').unit, 'staple' in memoryOf(s, '藕（去皮）')], ['节', false], '别的写法：记录留着、设置清掉');
  assert.equal(canon(s.data.recipes), recipesBefore);
  assert.equal(canon(item(s, '藕')), itemBefore, '清单上的分类照旧');
  const row = ingredientRow(s, '藕');
  assert.deepEqual([row.category, row.staple, row.store, row.own, row.recipes], [{ id: 'c_produce', set: false }, false, { id: null, set: false }, false, 2]);
  assert.ok(ingredientIndex(s).some(g => g.rows.some(x => x.name === '藕')), '还用着：照样列着');
  assert.equal(memoryOf(s, '藕'), null);
  assert.equal(forgetIngredient(s, '神秘酱', now()), 0, '什么也没记过');
  // 以后再记：还是这一条（删掉那条的 createdAt），从空的开始
  setStaple(s, '藕', true, now());
  assert.deepEqual([memoryOf(s, '藕').createdAt, memoryOf(s, '藕').categorySet, memoryOf(s, '藕').storeId, memoryOf(s, '藕').uses], [born, undefined, undefined, 0]);
  saveIngredientFood(s, '藕', { per: { kcal: '70' } }, now());
  assert.equal(s.data.foods[foodId('藕')].createdAt, fborn);
  recordUse(s, '藕片', 'grocery', now());
  // 撤销（一次 ctx.mutate）
  state.load({ storage: null });
  state.mutate(x => { Object.assign(x.data, structuredClone(world().data)); });
  state.mutate(x => { setIngredientCategory(x, '盐', 'c_pantry', now()); });
  const kept = canon(state.getState().data.memory);
  state.mutate(x => forgetIngredient(x, '盐', now()), { undoLabel: 'forget' });
  assert.equal(memoryOf(state.getState(), '盐'), null);
  state.undo();
  assert.equal(memoryOf(state.getState(), '盐').categoryId, 'c_pantry');
  assert.equal(canon(stripTimes(state.getState().data.memory)), canon(stripTimes(JSON.parse(kept))), '撤销：回到忘掉以前');
});
const stripTimes = (m) => Object.fromEntries(Object.entries(m).map(([k, v]) => { const { updatedAt, ...r } = v; return [k, r]; }));

// ---------- 合并 ----------
test('合并 memory：各自从头建的，较新那条没指定商店就用另一条指定的；有一条是删掉的（忘掉）只取大的次数、最近一次，别的都不补', () => {
  const m = (x) => normalizeRecord('memory', { id: 'm_x', name: '藕', kind: 'grocery', ...x });
  const a = m({ storeId: 's_hmart', categoryId: 'c_meat', categorySet: true, staple: true, stores: { s_costco: { n: 2, at: 5 } }, uses: 3, lastAt: 50, createdAt: 1, updatedAt: 100 });
  const b = m({ uses: 1, lastAt: 90, createdAt: 2, updatedAt: 200 });
  const ab = mergeRecord('memory', a, b);
  assert.deepEqual([ab.storeId, ab.categoryId, ab.staple, ab.uses, ab.lastAt, ab.createdAt, ab.updatedAt], ['s_hmart', 'c_meat', true, 3, 90, 1, 201]);
  assert.equal(canon(mergeRecord('memory', b, a)), canon(ab), '顺序无关');
  // 较新那条自己指定了：照它的
  const c = m({ storeId: 's_target', createdAt: 3, updatedAt: 300 });
  assert.equal(mergeRecord('memory', a, c).storeId, 's_target');
  // 忘掉了的（删掉的）：什么也不补、也不往它上面补
  const gone = { ...deletedRecord(a, 400), updatedAt: 400 };
  const fresh = m({ uses: 1, lastAt: 500, createdAt: 9, updatedAt: 500 });
  const out = mergeRecord('memory', gone, fresh);
  assert.deepEqual([out.deleted, out.storeId, out.categorySet, out.staple, out.stores, out.uses, out.lastAt, out.createdAt], [undefined, undefined, undefined, undefined, {}, 3, 500, 1]);
  const old = m({ uses: 7, lastAt: 10, createdAt: 9, updatedAt: 300, storeId: 's_costco', categoryId: 'c_snacks', categorySet: true });
  const out2 = mergeRecord('memory', gone, old);
  assert.deepEqual([out2.deleted, out2.storeId, out2.categorySet, out2.uses], [true, 's_hmart', true, 7], '较新的是删掉的：还是删掉的，只取大的次数');
  // 同一条（createdAt 一样）照旧整条取较新的：去掉了的指定商店不会被旧的补回来
  const same = m({ uses: 3, lastAt: 50, createdAt: 1, updatedAt: 150 });
  assert.equal(mergeRecord('memory', a, same).storeId, undefined);
  // 合并以后再合并不变
  const s1 = normalizeState({ app: 'picknest', v: 1, data: { memory: { m_x: a } } }), s2 = normalizeState({ app: 'picknest', v: 1, data: { memory: { m_x: fresh } } });
  const s12 = mergeStates(s1, s2);
  assert.equal(canon(mergeStates(s12, s1)), canon(s12));
});

// ---------- 食谱跟着分类排、加到清单的先后 ----------
test('没手动排过的食谱：清单上改了分类、「设置 → 食材」改了，orderedIngredients、加到清单的每一行马上跟着变；手动排过的不动', () => {
  const s = seeded();
  const id = recipe(s, '藕夹', ['神秘酱', '藕', '猪肉末']);
  const manual = recipe(s, '手排的', ['神秘酱', '藕', '猪肉末'], { ordered: true });
  const names = (r) => orderedIngredients(s, s.data.recipes[r]).map(g => g.name);
  assert.deepEqual(names(id), ['猪肉末', '藕', '神秘酱']);
  setIngredientCategory(s, '神秘酱', 'c_condiments', now());
  setIngredientCategory(s, '藕', 'c_frozen', now());          // 冷冻算「其他」
  assert.deepEqual(names(id), ['猪肉末', '神秘酱', '藕']);
  assert.deepEqual(recipeLines(s, s.data.recipes[id]).map(l => l.name), ['猪肉末', '神秘酱', '藕']);
  assert.deepEqual(names(manual), ['神秘酱', '藕', '猪肉末']);
  assert.deepEqual(recipeLines(s, s.data.recipes[manual]).map(l => l.name), ['神秘酱', '藕', '猪肉末']);
  assert.deepEqual(s.data.recipes[id].ings.map(g => g.name), ['神秘酱', '藕', '猪肉末'], '存的顺序没改（下次保存时才存排好的）');
});

test('对照表补上了营养表认得、对照表认不出的常见食材（第 20 步）：藕、芋头、娃娃菜……；长的写法不会被短的抢走', () => {
  const table = [['藕', 'produce'], ['藕片', 'produce'], ['芋头', 'produce'], ['娃娃菜', 'produce'], ['西蓝花', 'produce'], ['杏鲍菇', 'produce'], ['荔枝', 'produce'],
    ['小米辣', 'produce'], ['猪蹄', 'meat'], ['牛腩', 'meat'], ['鸡胗', 'meat'], ['基围虾', 'meat'], ['鲫鱼', 'meat'], ['皮蛋', 'dairy'], ['鹌鹑蛋', 'dairy'], ['鹌鹑', 'meat'],
    ['腐竹', 'pantry'], ['玉米油', 'pantry'], ['土豆淀粉', 'pantry'], ['红薯粉', 'pantry'], ['薏米', 'pantry'], ['黄酒', 'condiments'], ['干辣椒', 'condiments'],
    ['红椒粉', 'condiments'], ['红椒', 'produce'], ['耗油', 'condiments'], ['核桃', 'snacks'], ['冰激凌', 'frozen'], ['蓮藕', 'produce'], ['芋頭', 'produce']];
  for (const [n, sys] of table) assert.equal(catalogSys(n), sys, n);
  assert.equal(catalogSys('海盐'), null, '单字的盐照旧只认整个名字');
  const s = seeded();
  addFromInput(s, L, '藕', now());
  assert.equal(item(s, '藕').categoryId, 'c_produce', '用户说的「藕」：加到清单上就是蔬果');
  addNeeds(s, L, [{ name: '芋头', qty: 2, unit: '个' }], 'a:x', {}, now());
  assert.equal(item(s, '芋头').categoryId, 'c_produce');
});

// ---------- 复查以后补的（第 20 步） ----------
test('列表：加进过食材清单的一直是食材（memory 的 kind 不因为后来在一般清单上加了一次就变成 general）；旧数据里已经变了的，还在食材清单上、记着食材才有的设置的照样列着', () => {
  const s = seeded();
  const names = () => ingredientIndex(s).flatMap(g => g.rows.map(r => r.name));
  addFromInput(s, L, '水', now());
  addFromInput(s, 'l_tobuy', '水', now());
  assert.equal(memoryOf(s, '水').kind, 'grocery', '加进过食材清单：不往回变');
  assert.ok(names().includes('水'));
  assert.equal(ingredientRow(s, '水').items, 1, '一般清单上的那一样不算');
  addFromInput(s, 'l_tobuy', '电池', now());
  addFromInput(s, L, '电池', now());
  assert.equal(memoryOf(s, '电池').kind, 'grocery', '一般清单上先加的，后来加进食材清单：是食材');
  addFromInput(s, 'l_tobuy', '台灯', now());
  assert.ok(!names().includes('台灯'), '只在一般清单上加过的不是食材');
  // 旧数据（第 20 步以前）：kind 已经被一般清单改成了 general
  const old = (name, extra = {}) => { s.data.memory[memoryId(name)] = normalizeRecord('memory', { id: memoryId(name), name, kind: 'general', uses: 2, createdAt: T0, updatedAt: T0, ...extra }); };
  old('苏打水');
  assert.ok(!names().includes('苏打水'));
  addFromInput(s, L, '苏打水', now());
  s.data.memory[memoryId('苏打水')] = { ...memoryOf(s, '苏打水'), kind: 'general' };
  assert.ok(names().includes('苏打水'), '还在食材清单上（什么状态都算）');
  setStatus(s, item(s, '苏打水').id, 'done', now());
  assert.ok(names().includes('苏打水'), '已买的也算');
  clearDone(s, L, now());
  assert.ok(!names().includes('苏打水'), '清掉了，又没有食材的设置：不列');
  old('白醋', { staple: true });
  old('料酒', { storeId: 's_hmart' });
  old('衣架', { categoryId: 'c_home', categorySet: true });
  old('米酒', { categoryId: 'c_condiments', categorySet: true });
  assert.deepEqual(['白醋', '料酒', '衣架', '米酒'].map(n => names().includes(n)), [true, true, false, true], '常备品、指定的商店、选过食材的分类');
  assert.equal(ingredientSummary(s).n, names().length);
});

test('一行的设置看这一样所有的写法：canonical 没设、只有「鸡蛋（散养）」上以前记着的，面板上写的就是它（食谱用的也是它）；选「自动」、取消常备品、商店改回自动都把它去掉', () => {
  const s = seeded();
  s.data.memory[memoryId('鸡蛋（散养）')] = normalizeRecord('memory', { id: memoryId('鸡蛋（散养）'), name: '鸡蛋（散养）', kind: 'grocery', categoryId: 'c_meat', categorySet: true,
    staple: true, uses: 1, createdAt: T0, updatedAt: T0 });
  recipe(s, '炒蛋', ['鸡蛋（散养）', '鸡蛋']);
  let row = ingredientRow(s, '鸡蛋');
  assert.deepEqual([row.category, row.staple, row.own], [{ id: 'c_meat', set: true }, true, true]);
  assert.equal(ingredientGroup(s, '鸡蛋（散养）'), 'meat', '食谱里这样写的确实按它排');
  assert.deepEqual(rows(ingredientIndex(s)).find(([id]) => id === 'c_meat'), ['c_meat', ['鸡蛋']]);
  assert.deepEqual(ingredientSummary(s), { n: 1, uncategorized: 0 });
  // 两条以前的写法都记着：改得晚的那条为准（每台设备一样）
  s.data.memory[memoryId('鸡蛋（土）')] = normalizeRecord('memory', { id: memoryId('鸡蛋（土）'), name: '鸡蛋（土）', kind: 'grocery', categoryId: 'c_snacks', categorySet: true,
    uses: 1, createdAt: T0, updatedAt: T0 + 5 });
  assert.deepEqual(ingredientRow(s, '鸡蛋').category, { id: 'c_snacks', set: true });
  // 选「自动」：别的写法上的都去掉，面板和食谱一样
  setIngredientCategory(s, '鸡蛋', 'auto', now());
  assert.deepEqual(ingredientRow(s, '鸡蛋').category, { id: 'c_dairy', set: false });
  assert.equal(ingredientGroup(s, '鸡蛋（散养）'), 'dairy');
  // 取消常备品：按「鸡蛋」查本来就不是，照样去掉别的写法上标着的
  assert.equal(isStaple(s, '鸡蛋'), false);
  setStaple(s, '鸡蛋', false, now());
  assert.deepEqual([ingredientRow(s, '鸡蛋').staple, isStaple(s, '鸡蛋（散养）')], [false, false]);
  // 商店：别的写法上指定的也算这一行的；改回自动时一起去掉
  s.data.memory[memoryId('鸡蛋（土）')] = { ...memoryOf(s, '鸡蛋（土）'), storeId: 's_costco' };
  assert.deepEqual(ingredientRow(s, '鸡蛋').store, { id: 's_costco', set: true });
  assert.equal(setIngredientStore(s, '鸡蛋', null, now()), true);
  assert.deepEqual([ingredientRow(s, '鸡蛋').store.set, 'storeId' in memoryOf(s, '鸡蛋（土）')], [false, false]);
  assert.equal(setIngredientStore(s, '鸡蛋', null, now()), false, '没有可去掉的：什么也不改');
  assert.equal(memoryOf(s, '鸡蛋'), null, '也没为它新建');
});

test('联想只列加进过清单的（uses > 0）：只记着设置的那几条（按食材的键记的买过的次数、常备品）不出来', () => {
  const s = seeded();
  addFromInput(s, L, '鸡蛋（散养）', now());
  s.data.items[item(s, '鸡蛋（散养）').id] = { ...item(s, '鸡蛋（散养）'), storeId: 's_hmart' };
  setStatus(s, item(s, '鸡蛋（散养）').id, 'done', now());
  assert.equal(memoryOf(s, '鸡蛋').uses, 0, '买过的次数记在「鸡蛋」那一条上');
  setStaple(s, '葱', true, now());
  assert.deepEqual(suggestions(s, L, '鸡').map(x => [x.name, x.storeId]), [['鸡蛋（散养）', 's_hmart']]);
  assert.deepEqual(suggestions(s, L, '葱'), []);
  addFromInput(s, L, '葱', now());
  assert.deepEqual(suggestions(s, L, '葱').map(x => x.name), ['葱']);
});

test('忘掉之前说的：「买过的记录」只在真的买过（在哪家买过）时说；加过的（打字时的联想、记住的单位）另说，忘掉以后联想里确实没了', () => {
  const s = seeded();
  addFromInput(s, L, '茭白', now());
  assert.deepEqual(forgetPreview(s, '茭白').clears, ['adds']);
  s.data.items[item(s, '茭白').id] = { ...item(s, '茭白'), storeId: 's_hmart' };
  setStatus(s, item(s, '茭白').id, 'done', now());
  assert.deepEqual(forgetPreview(s, '茭白').clears, ['purchases', 'adds']);
  assert.deepEqual(suggestions(s, L, '茭').map(x => x.name), ['茭白']);
  forgetIngredient(s, '茭白', now());
  assert.deepEqual(suggestions(s, L, '茭'), [], '说了的联想跟着没了');
  setStaple(s, '香叶', true, now());
  assert.deepEqual(forgetPreview(s, '香叶').clears, ['staple'], '只记着设置的（uses 0、没单位）：不说加过的');
});

test('对照表：名字最后一个字说了是什么（酱、醋、油、奶、茶、饼、酥、糕、包）、罐头，比名字里的「蒜蓉」「柚子」「蛋黄」优先；调料做的油还是调料；食谱里香干是豆制品', () => {
  const table = [['蒜蓉酱', 'condiments'], ['柚子酱', 'condiments'], ['香菇酱', 'condiments'], ['苹果醋', 'condiments'], ['核桃油', 'pantry'], ['花椒油', 'condiments'],
    ['杏仁奶', 'dairy'], ['柚子茶', 'snacks'], ['冰糖雪梨', 'snacks'], ['胡椒饼', 'bakery'], ['蛋黄酥', 'bakery'], ['芋头糕', 'bakery'], ['豆沙包', 'bakery'],
    ['金枪鱼罐头', 'pantry'], ['八角茴香', 'condiments'], ['茴香籽', 'condiments'], ['茴香', 'produce'], ['蒜蓉', 'produce'], ['番茄酱', 'condiments'],
    ['蒜蓉辣酱', 'condiments'], ['葡萄干', 'snacks'], ['书包', null], ['年糕', 'pantry'], ['蛋糕', 'bakery']];
  for (const [n, sys] of table) assert.equal(catalogSys(n), sys, n);
  const s = seeded();
  const groups = [['蒜蓉酱', 'condiments'], ['蛋黄酥', 'pantry'], ['冰糖雪梨', 'other'], ['柚子茶', 'other'], ['香干', 'dairy'], ['卤香干', 'dairy'], ['豆干', 'dairy'],
    ['杏仁奶', 'dairy'], ['葡萄干', 'pantry'], ['花椒油', 'condiments'], ['八角茴香', 'condiments'], ['金枪鱼罐头', 'pantry']];
  for (const [n, g] of groups) assert.equal(ingredientGroup(s, n), g, n);
  // 分类在食谱里算哪一组：预置的按 SYS_GROUP，自己加的、删掉的不知道
  s.data.categories.c_mine = normalizeRecord('categories', { id: 'c_mine', name: '自己的', kind: 'grocery', order: 99, updatedAt: T0 });
  assert.deepEqual(['c_produce', 'c_frozen', 'c_bakery', 'c_mine', null, 'c_nope'].map(id => categoryGroup(s, id)), ['produce', 'other', 'pantry', null, null, null]);
});

test('搜索先按名字筛（对上的才算营养、分类）：结果和整张列表里挑出来的一样；写过的写法、键都算', () => {
  const s = world();
  const all = ingredientIndex(s).flatMap(g => g.rows);
  for (const q of ['藕', '切片', '魚', '鱼 豆', '酱', '粉', 'x']) {
    const want = all.filter(r => searchTermsOf(q).every(w => [r.name, r.key, ...r.spellings].some(x => normName(x).includes(w)))).map(r => r.name).sort();
    assert.deepEqual(ingredientIndex(s, { query: q }).flatMap(g => g.rows.map(r => r.name)).sort(), want, q);
  }
});
const searchTermsOf = (q) => normName(q).split(/\s+/).filter(Boolean);
