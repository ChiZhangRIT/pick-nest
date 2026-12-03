// 第 18 步「今天」日视图和快速记的规则（不用 AI）：快速记的列表（最近、常吃的、打了字的常吃的 / 食谱 / 营养表）、营养表里一样的一份、
// 点「＋」交给 addLogEntry 的（fromFood / recipeId / estimated / serving），按顿合计，日视图的标题，「一份是多少」（serving）的检查、整理、记住、合并，
// 常吃的记住的每份是不是估算的（foods.estimated）。全是编的数据
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { blankState, ensureSeeds, normalizeState, normalizeLog, normalizeFood, mergeStates, canon, writeRecord } from '../src/core/store.js';
import { saveRecipe, deleteRecipe } from '../src/core/recipes.js';
import { addEntry } from '../src/core/plan.js';
import { addLogEntry, editLogEntry, deleteLogEntry, validateLogEntry, logFromFood, logFromPlan, mealTotals, liveLog, SERVING_MAX } from '../src/core/log.js';
import { foodId, foodOf, rememberFood, readServing } from '../src/core/foods.js';
import { saveIngredientFood } from '../src/core/estimate.js';
import { recentFoods, frequentFoods, quickResults, tablePortion, quickLogInput, foodsInside, PORTION_MAX_G, PORTION_MAX_KCAL, PORTION_UNITS } from '../src/core/quickLog.js';
import { findFood } from '../src/core/nutrition.js';
import { fmtDayTitle, todayDay, addDays } from '../src/core/dates.js';

const fresh = () => ensureSeeds(blankState());
let clock = 1_000_000;
const now = () => (clock += 1000);
const D = '2026-12-03';
const where = { date: D, meal: /** @type {const} */ ('lunch') };
const apple = /** @type {any} */ (findFood('苹果'));

// ---------- 一份是多少（serving）、常吃的是不是估算的 ----------
test('一份是多少：检查时去掉首尾和连着的空白、最多 60 个字，连着食谱的一律空着；整理时不是字符串当没说、字符串原样', () => {
  const s = fresh();
  assert.equal(readServing('  1 个\n（约 182 g）  '), '1 个 （约 182 g）');
  assert.equal(readServing(5), '');
  assert.equal([...readServing('碗'.repeat(80))].length, SERVING_MAX);
  const rid = saveRecipe(s, null, { name: '燕麦粥', servings: '1', ings: [], nutrition: { kcal: '330' } }, now()).id;
  assert.equal(validateLogEntry(s, { date: D, title: '拿铁', serving: ' 大杯  473 ml ' }).clean.serving, '大杯 473 ml');
  assert.equal(validateLogEntry(s, { date: D, recipeId: rid, serving: '一碗' }).clean.serving, '', '食谱的一份就是每人份');
  const e = normalizeLog({ id: 'e_1', date: D, title: 'x', serving: '  原样 ' });
  assert.equal(e.serving, '  原样 ', '用户写的字不改');
  assert.equal(normalizeLog({ id: 'e_2', serving: 12 }).serving, '');
  assert.equal(normalizeLog({ id: 'e_3' }).serving, '', '以前的记录没有这个字段');
  const f = normalizeFood({ id: 'f_1', name: '拿铁', serving: ['x'], estimated: 'yes' });
  assert.deepEqual([f.serving, f.estimated], ['', false]);
  assert.deepEqual([normalizeFood({ id: 'f_2', serving: '1 杯', estimated: true }).serving, normalizeFood({ id: 'f_2', estimated: true }).estimated], ['1 杯', true]);
});

test('记一样带着一份是多少：存在这一条上、记进常吃的；从常吃的填好的照这次的（空着 = 删掉了），不是的只在写了时记；不是 1 份也不改营养（不参与计算）', () => {
  const s = fresh();
  const a = addLogEntry(s, { date: D, title: '拿铁', servings: '2', serving: '大杯（473 ml）', per: { kcal: '190' } }, now());
  assert.deepEqual([a.entry.serving, a.entry.servings, a.entry.kcal], ['大杯（473 ml）', 2, 380]);
  assert.equal(foodOf(s, '拿铁').serving, '大杯（473 ml）');
  // 没从它填、也没写：记住的不动
  addLogEntry(s, { date: D, title: '拿铁', per: { kcal: '200' } }, now());
  assert.equal(foodOf(s, '拿铁').serving, '大杯（473 ml）');
  // 从它填好的（fromFood），把一份是多少清空了：删掉了
  addLogEntry(s, { ...logFromFood(s, foodId('拿铁')), date: D, serving: '' }, now());
  assert.equal(foodOf(s, '拿铁').serving, '');
  // 写的名字正好是常吃的、一个数也没填 = 和点了它一样：每份、一份是多少、是不是估算的都用记住的
  rememberFood(s, '苹果', { kcal: 95, protein: 0.5 }, { use: false, serving: '1 个（约 182 g）', estimated: true }, now());
  const b = addLogEntry(s, { date: D, title: '苹果', per: { kcal: '' } }, now());
  assert.deepEqual([b.entry.kcal, b.entry.serving, b.entry.estimated], [95, '1 个（约 182 g）', true]);
});

test('常吃的记住每份是不是估算的：交了营养才照这次的（自己改了一样就是 false），没交营养不动；logFromFood 带上，从它记没改过照样是估算的', () => {
  const s = fresh();
  rememberFood(s, '苹果', { kcal: 95, protein: 0.5, carbs: 25.1, fat: 0.4 }, { serving: '1 个（约 182 g）', estimated: true }, now());
  assert.deepEqual([foodOf(s, '苹果').estimated, foodOf(s, '苹果').serving], [true, '1 个（约 182 g）']);
  rememberFood(s, '苹果', {}, { estimated: false }, now());
  assert.equal(foodOf(s, '苹果').estimated, true, '没交营养：不动');
  const x = logFromFood(s, foodId('苹果'));
  assert.deepEqual([x.estimated, x.serving, x.fromFood], [true, '1 个（约 182 g）', foodId('苹果')]);
  const a = addLogEntry(s, { ...x, date: D }, now());
  assert.deepEqual([a.entry.estimated, a.entry.serving, foodOf(s, '苹果').estimated], [true, '1 个（约 182 g）', true]);
  // 面板里改了热量（不再是估算的）：这一条、常吃的都是自己填的
  addLogEntry(s, { ...x, date: D, per: { ...x.per, kcal: '80' }, estimated: false }, now());
  assert.deepEqual([foodOf(s, '苹果').per.kcal, foodOf(s, '苹果').estimated], [80, false]);
  // 计划里只写一句的、正好是常吃的：带上记住的估算
  rememberFood(s, '香蕉', { kcal: 105 }, { estimated: true, serving: '1 个（约 118 g）' }, now());
  const p = addEntry(s, { date: D, meal: 'snack', title: '香蕉' }, now()).id;
  assert.deepEqual([logFromPlan(s, p).estimated, logFromPlan(s, p).serving], [true, '1 个（约 118 g）']);
  // 常吃的变成食材的说法（第 15 步）：一份是多少、估算跟着每份一起清掉
  const r = saveIngredientFood(s, '苹果', { per: { kcal: '52' } }, now());
  assert.ok(r.ok);
  assert.deepEqual([r.food.kind, r.food.serving, r.food.estimated], ['ingredient', '', false]);
});

test('改一条的一份是多少：改了才给常吃的；改了名字的，写着的也记到新名字上；连着食谱的不改', () => {
  const s = fresh();
  const a = addLogEntry(s, { date: D, title: '酸奶', serving: '1 杯', per: { kcal: '146' } }, now());
  const e1 = editLogEntry(s, a.id, { serving: '1 杯（150 g）' }, now());
  assert.ok(e1.ok);
  assert.deepEqual([liveLog(s, a.id).serving, foodOf(s, '酸奶').serving, foodOf(s, '酸奶').uses], ['1 杯（150 g）', '1 杯（150 g）', 1], '不算又吃了一次');
  editLogEntry(s, a.id, { title: '希腊酸奶' }, now());
  assert.deepEqual([foodOf(s, '希腊酸奶').serving, foodOf(s, '希腊酸奶').per.kcal], ['1 杯（150 g）', 146]);
  const rid = saveRecipe(s, null, { name: '燕麦粥', servings: '1', ings: [], nutrition: { kcal: '330' } }, now()).id;
  const b = addLogEntry(s, { date: D, recipeId: rid, title: '燕麦粥', per: { kcal: '330' } }, now());
  editLogEntry(s, b.id, { serving: '一碗' }, now());
  assert.equal(liveLog(s, b.id).serving, '', '食谱的一份就是每人份');
});

test('合并 foods：各自从头建的，较新那条一个数也没有、数都是从另一条补来的 → 一份是多少、估算也用另一条的；较新那条自己有数就照它的；顺序无关、再合并不变', () => {
  const st = (rec) => ensureSeeds(normalizeState({ app: 'picknest', v: 1, data: { foods: { f_x: { id: 'f_x', name: '苹果', kind: 'food', ...rec } } } }));
  const merged = (a, b) => ensureSeeds(normalizeState(mergeStates(a, b)));
  const old = st({ per: { kcal: 95, protein: 0.5 }, serving: '1 个（约 182 g）', estimated: true, createdAt: 100, updatedAt: 500 });
  const blankNew = st({ per: {}, serving: '', estimated: false, createdAt: 800, updatedAt: 900 });
  const m = merged(old, blankNew).data.foods.f_x;
  assert.deepEqual([m.per.kcal, m.serving, m.estimated], [95, '1 个（约 182 g）', true]);
  assert.equal(canon(merged(blankNew, old)), canon(merged(old, blankNew)));
  const mm = merged(old, blankNew);
  for (const x of [old, blankNew, mm]) assert.equal(canon(merged(mm, x)), canon(mm));
  const ownNew = st({ per: { kcal: 80 }, serving: '半个', estimated: false, createdAt: 800, updatedAt: 900 });
  const m2 = merged(old, ownNew).data.foods.f_x;
  assert.deepEqual([m2.per.kcal, m2.per.protein, m2.serving, m2.estimated], [80, 0.5, '半个', false], '较新那条自己的数：说明照它的（营养素照旧补）');
});

// ---------- 快速记的列表 ----------
test('「最近」：按记的先后新的在前（不是哪一天吃的），同名（简繁）只留最新那条，删掉的不算；带每份、一份是多少、估算；食谱删了不再连着；最多几样', () => {
  const s = fresh();
  const rid = saveRecipe(s, null, { name: '燕麦粥', servings: '1', ings: [], nutrition: { kcal: '330' } }, now()).id;
  addLogEntry(s, { date: addDays(D, 5), title: '拿铁', per: { kcal: '190' } }, now());
  addLogEntry(s, { date: addDays(D, -3), recipeId: rid, title: '燕麦粥', servings: '2', per: { kcal: '330', protein: '14' } }, now());
  addLogEntry(s, { date: addDays(D, -10), title: '拿鐵', serving: '大杯', servings: '2', per: { kcal: '200' } }, now());
  const gone = addLogEntry(s, { date: D, title: '饼干', per: { kcal: '50' } }, now());
  deleteLogEntry(s, gone.id, now());
  const r = recentFoods(s);
  assert.deepEqual(r.map(x => [x.title, x.recipeId, x.per.kcal, x.serving]), [['拿鐵', null, 200, '大杯'], ['燕麦粥', rid, 330, '']], '新记的在前；每份 = 合计 ÷ 份数');
  assert.equal(r[1].per.protein, 14);
  deleteRecipe(s, rid, now());
  assert.equal(recentFoods(s)[1].recipeId, null);
  assert.equal(recentFoods(s, { limit: 1 }).length, 1);
  // 常吃的：已经在「最近」里的不重复
  rememberFood(s, '牛肉面', { kcal: 650 }, { use: true }, now());
  assert.deepEqual(frequentFoods(s, recentFoods(s)).map(f => f.name), ['牛肉面', '饼干'], '拿铁已经在最近里；删掉的那一条记过的饼干还在常吃的里');
});

test('打了字：常吃的、食谱（名字对上的在前）、营养表（一份、名字用页面给的写法；和常吃的同名的不列；打的字要是表里名字的一部分）；没打字什么也不列', () => {
  const s = fresh();
  rememberFood(s, '苹果派', { kcal: 300 }, { use: true }, now());
  saveRecipe(s, null, { name: '苹果燕麦杯', servings: '1', ings: [{ name: '苹果', qty: '1', unit: '个' }] }, now());
  const r = quickResults(s, '苹果');
  assert.deepEqual(r.foods.map(f => f.name), ['苹果派']);
  assert.deepEqual(r.recipes.map(x => x.name), ['苹果燕麦杯']);
  assert.equal(r.table[0].name, '苹果');
  assert.deepEqual([r.table[0].portion.unit, r.table[0].portion.grams, r.table[0].portion.per.kcal], ['个', 182, 95]);
  assert.ok(r.table.every(x => x.name.includes('苹果')));
  // 记过「苹果」（常吃的）：表里的苹果不再列，自己记过的为准
  rememberFood(s, '蘋果', { kcal: 90 }, { use: true }, now());
  assert.ok(!quickResults(s, '苹果').table.some(x => x.name === '苹果'), '简繁是同一个名字');
  // 名字的写法由页面给（繁体界面转字）
  assert.equal(quickResults(fresh(), '鸡蛋', { nameOf: (f, hit) => '雞蛋:' + hit }).table[0].name, '雞蛋:鸡蛋');
  // 「一碗牛肉面」里有「牛肉」：不列生牛肉
  assert.deepEqual(quickResults(fresh(), '一碗牛肉面').table, []);
  assert.deepEqual(quickResults(s, '  '), { foods: [], recipes: [], table: [] });
  assert.ok(quickResults(fresh(), '牛', { limit: 3 }).table.length <= 3);
});

test('打了字：常吃的名字在打的字里面（打「一碗牛肉面」，记过「牛肉面」）也列，排在名字里有打的字的后面；一个字的名字不算；营养表不这么找', () => {
  const s = fresh();
  rememberFood(s, '牛肉面', { kcal: 650 }, { use: true }, now());
  rememberFood(s, '面', { kcal: 300 }, { use: true }, now());
  rememberFood(s, '番茄牛肉面', { kcal: 700 }, { use: true }, now());
  rememberFood(s, '一碗牛肉面加蛋', { kcal: 720 }, { use: true }, now());
  const r = quickResults(s, '一碗牛肉面');
  assert.deepEqual(r.foods.map(f => f.name), ['一碗牛肉面加蛋', '牛肉面'], '先是名字里有打的字的，再是名字在打的字里面的；「面」只有一个字，不算');
  assert.deepEqual(r.table, [], '营养表里的「牛肉」照样不列');
  assert.deepEqual(foodsInside(s, '大碗的牛肉面和番茄牛肉面').map(f => f.name), ['番茄牛肉面', '牛肉面'], '长的名字在前');
  assert.deepEqual(foodsInside(s, '牛肉面'), [], '一模一样的是 foodSuggestions 的，不重复');
  assert.deepEqual(foodsInside(s, '  '), []);
  // 已经列了的不重复；limit 照样算上
  assert.deepEqual(quickResults(s, '牛肉面').foods.map(f => f.name), ['牛肉面', '一碗牛肉面加蛋', '番茄牛肉面'], '照 foodSuggestions：开头对上的在前，再是最近记的');
  assert.equal(quickResults(s, '一碗牛肉面', { limit: 1 }).foods.length, 1);
  // 删掉的、食材的营养（kind 'ingredient'）不算
  saveIngredientFood(s, '牛肉', { per: { kcal: '250' } }, now());
  assert.ok(!foodsInside(s, '一碗牛肉面').some(f => f.name === '牛肉'));
});

test('营养表里一样的一份：常用单位按 个、块、片…… 的先后，超过 500 g 的跳过，都没有是 100 g；营养按这一份算（千卡整数、克一位小数）', () => {
  assert.deepEqual(tablePortion(apple), { qty: 1, unit: '个', grams: 182, per: { kcal: 95, protein: 0.5, carbs: 25.1, fat: 0.4 } });
  const fake = (grams) => /** @type {any} */ ({ id: 1, zh: ['西瓜'], en: [], per100: { kcal: 30, protein: 0.6, carbs: 7.6, fat: 0.2 }, grams, density: null });
  assert.deepEqual(tablePortion(fake({ 个: 4500, 块: 280 })).unit, '块', '一整个西瓜不是一份');
  assert.deepEqual(tablePortion(fake({ 杯: 152, 片: 286 })).unit, '片', '「片」排在「杯」前面');
  const none = tablePortion(fake({ 个: PORTION_MAX_G + 1 }));
  assert.deepEqual([none.qty, none.unit, none.grams, none.per.kcal, none.per.carbs], [100, 'g', 100, 30, 7.6]);
  assert.deepEqual(PORTION_UNITS.slice(0, 3), ['个', '块', '片']);
});

test('营养表里一样的一份：超过 400 千卡的单位跳过（一杯油、一杯蜂蜜、一整条黄油），往下找勺、小勺，再是 100 g；都超过取千卡最少的', () => {
  const at = (name) => { const p = tablePortion(/** @type {any} */ (findFood(name))); return [p.qty, p.unit, p.grams, p.per.kcal]; };
  assert.equal(PORTION_MAX_KCAL, 400);
  assert.deepEqual(at('橄榄油'), [1, '勺', 14, 124], '一杯橄榄油约 1900 千卡，不是一份');
  assert.deepEqual(at('蜂蜜'), [1, '勺', 21, 64]);
  assert.deepEqual(at('黄油'), [1, '勺', 14, 100], '一整条黄油（113 g）也跳过');
  assert.deepEqual(at('白糖'), [1, '小勺', 4.2, 16]);
  assert.deepEqual(at('牛奶'), [1, '杯', 244, 149], '喝的照样一杯');
  assert.deepEqual(at('苹果'), [1, '个', 182, 95], '苹果照样一个');
  assert.deepEqual(at('大米'), [100, 'g', 100, 365], '只有「杯」又超过的：100 g');
  // 100 g 也超过：取千卡最少的那个
  const nut = /** @type {any} */ ({ id: 2, zh: ['坚果'], en: [], per100: { kcal: 700, protein: 20, carbs: 20, fat: 60 }, grams: { 杯: 140 }, density: null });
  assert.deepEqual([tablePortion(nut).unit, tablePortion(nut).per.kcal], ['g', 700]);
  assert.deepEqual([tablePortion({ ...nut, grams: { 杯: 140, 把: 30 } }).unit, tablePortion({ ...nut, grams: { 杯: 140, 把: 30 } }).per.kcal], ['把', 210]);
  assert.deepEqual([tablePortion({ ...nut, grams: { 个: 80 } }).unit, tablePortion({ ...nut, grams: { 个: 80 } }).per.kcal], ['个', 560], '都超过：一个（560 千卡）比 100 g（700）少');
});

test('点「＋」交给 addLogEntry 的：常吃的带 fromFood、一份是多少、估算；食谱带 recipeId、估算；最近的一样照现在的；营养表的一样估算、记进常吃的', () => {
  const s = fresh();
  rememberFood(s, '拿铁', { kcal: 190, protein: 10 }, { use: true, serving: '大杯' }, now());
  const food = quickLogInput(s, { kind: 'food', id: foodId('拿铁') }, where);
  assert.deepEqual([food.title, food.fromFood, food.serving, food.estimated, food.date, food.meal, food.servings], ['拿铁', foodId('拿铁'), '大杯', false, D, 'lunch', 1]);
  // 食谱：填了的照手动的，没填的用估算（estimated、estNote）
  const own = saveRecipe(s, null, { name: '燕麦粥', servings: '1', ings: [], nutrition: { kcal: '330' } }, now()).id;
  const est = saveRecipe(s, null, { name: '炒鸡蛋', servings: '1', ings: [{ name: '鸡蛋', qty: '2', unit: '个' }] }, now()).id;
  assert.deepEqual([quickLogInput(s, { kind: 'recipe', id: own }, where).recipeId, quickLogInput(s, { kind: 'recipe', id: own }, where).estimated], [own, false]);
  const e = quickLogInput(s, { kind: 'recipe', id: est }, where);
  assert.deepEqual([e.recipeId, e.estimated, e.per.kcal > 0, !!e.estNote], [est, true, true, true]);
  // 最近：食谱还在用食谱现在的；常吃的里有这个名字用记住的；都没有用那一条的
  const added = addLogEntry(s, { ...quickLogInput(s, { kind: 'recipe', id: own }, where) }, now());
  assert.equal(added.entry.recipeId, own);
  saveRecipe(s, own, { name: '燕麦粥', servings: '1', ings: [], nutrition: { kcal: '300' } }, now());
  const recent = recentFoods(s);
  assert.equal(quickLogInput(s, recent[0], where).per.kcal, 300, '食谱改了：用现在的');
  const odd = { kind: /** @type {const} */ ('recent'), title: '路边摊', recipeId: null, foodId: null, per: { kcal: 400, protein: null, carbs: null, fat: null }, serving: '一份', estimated: false, at: 0 };
  assert.deepEqual([quickLogInput(s, odd, where).per.kcal, quickLogInput(s, odd, where).serving, quickLogInput(s, odd, where).fromFood], [400, '一份', null]);
  // 营养表：页面给的名字和一份的写法；估算；记了以后进常吃的（下次从常吃的记，照样是估算的、带一份是多少）
  const row = { kind: /** @type {const} */ ('table'), food: apple, name: '苹果', portion: tablePortion(apple), serving: '1 个（约 182 g）' };
  const tin = quickLogInput(s, row, where);
  assert.deepEqual([tin.title, tin.per.kcal, tin.serving, tin.estimated, tin.fromFood, tin.recipeId], ['苹果', 95, '1 个（约 182 g）', true, null, null]);
  const t1 = addLogEntry(s, tin, now());
  assert.deepEqual([t1.entry.estimated, t1.entry.serving, t1.entry.kcal, t1.entry.meal], [true, '1 个（约 182 g）', 95, 'lunch']);
  const f = foodOf(s, '苹果');
  assert.deepEqual([f.per.kcal, f.serving, f.estimated, f.uses], [95, '1 个（约 182 g）', true, 1]);
  assert.equal(quickLogInput(s, { kind: 'food', id: f.id }, where).estimated, true);
  assert.equal(quickLogInput(s, { kind: 'food', id: 'f_nope' }, where), null, '常吃的那一条不在了');
});

test('按顿合计：四顿都有、按早午晚加餐，没记的那一顿是空的；有估算的写「约」', () => {
  const s = fresh();
  addLogEntry(s, { date: D, meal: 'dinner', title: 'a', per: { kcal: '500', protein: '20' } }, now());
  addLogEntry(s, { date: D, meal: 'breakfast', title: 'b', per: { kcal: '300' } }, now());
  addLogEntry(s, { date: D, meal: 'dinner', title: 'c', per: { kcal: '95' }, estimated: true }, now());
  addLogEntry(s, { date: addDays(D, 1), meal: 'lunch', title: 'd', per: { kcal: '1' } }, now());
  const m = mealTotals(s, D);
  assert.deepEqual(m.map(x => [x.meal, x.entries.length, x.totals.kcal, x.totals.estimated]), [['breakfast', 1, 300, false], ['lunch', 0, 0, false], ['dinner', 2, 595, true], ['snack', 0, 0, false]]);
  assert.equal(m[2].totals.protein, 20);
  assert.equal(m[1].totals.n, 0);
});

test('日视图的标题：今天 / 昨天 / 明天 · 日期，别的写星期几；三种语言；不在今年的带年份（「今天」给定，不看跑测试的日子：元旦、除夕照样过）', () => {
  const NOW = new Date(2026, 11, 3, 12).getTime();
  assert.equal(fmtDayTitle('2026-12-03', 'zh-Hans', NOW), '今天 · 12月3日');
  assert.equal(fmtDayTitle('2026-12-02', 'zh-Hant-TW', NOW), '昨天 · 12月2日');
  assert.equal(fmtDayTitle('2026-12-04', 'en', NOW), 'Tomorrow · Dec 4');
  assert.equal(fmtDayTitle('2026-12-04', 'zh-Hans', new Date(2026, 11, 1).getTime()), '周五 · 12月4日');
  assert.equal(fmtDayTitle('2026-12-04', 'zh-Hant-TW', new Date(2026, 11, 1).getTime()), '週五 · 12月4日');
  assert.equal(fmtDayTitle('2026-12-04', 'en', new Date(2026, 11, 1).getTime()), 'Fri · Dec 4');
  assert.equal(fmtDayTitle('2025-06-01', 'zh-Hans', NOW).endsWith('2025年6月1日'), true);
  // 跨年：元旦的「昨天」、除夕的「明天」在另一年，带年份
  assert.equal(fmtDayTitle('2026-12-31', 'zh-Hans', new Date(2027, 0, 1, 9).getTime()), '昨天 · 2026年12月31日');
  assert.equal(fmtDayTitle('2027-01-01', 'en', new Date(2026, 11, 31, 22).getTime()), 'Tomorrow · Jan 1, 2027');
  // 不给 now 用现在：今天就是「今天」
  assert.match(fmtDayTitle(todayDay(), 'zh-Hans'), /^今天 · /);
  assert.equal(fmtDayTitle('nope', 'zh-Hans'), '');
});
