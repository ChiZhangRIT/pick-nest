// @ts-check
// 快速记（第 18 步）：日视图里每一顿的「记」打开的面板（ui/quickLog.js）列什么、点「＋」交给 addLogEntry 的是什么。都不改数据。
//   框空着：「最近」（记过的名字，新记的在前，同名的只留最新那条）和「常吃的」（foods.js 的 foodSuggestions，已经在「最近」里的不重复）；
//   打了字：常吃的（名字里有打的字的，再是名字在打的字里面的：打「一碗牛肉面」也找得到记过的「牛肉面」）、食谱（每人份 recipeNutrition）、
//   内置营养表（nutrition.js 的 searchTable；一份是这一样的常用单位，一杯油、一整条黄油这种几百上千千卡的换成一勺、100 g，按这一份算营养，算估算）。
//   点「＋」= addLogEntry(quickLogInput(…))：常吃的、食谱、最近、营养表各自照 core/log.js 的 logFromFood / logFromRecipe 那一套，
//   没连食谱的照常记进常吃的（营养表的一样记了以后就是常吃的，下次不用再查表）。
// 营养表的名字按界面语言写（繁体转字、英文用英文名）是页面的事（ui/estimateSheet.js 的 tableName），这里收一个 nameOf；
// 一份的说明（「1 个（约 182 g）」）也由页面按界面语言写好交进来（row.serving），存下来的就是那种语言的字，和名字一样以后不跟着换语言。
import { normName, live, normalizeNutrition, nutrValue, NUTRIENTS } from './store.js';
import { own } from './util.js';
import { foodSuggestions, foodOf, hasNutrition } from './foods.js';
import { perServing, logFromFood, logFromRecipe } from './log.js';
import { liveRecipe, searchRecipes } from './recipes.js';
import { searchTable, foodAlias } from './nutrition.js';
import { collatorFor } from './group.js';

/** @typedef {import('./store.js').State} State */
/** @typedef {import('./store.js').Food} Food */
/** @typedef {import('./store.js').Recipe} Recipe */
/** @typedef {import('./store.js').Nutrition} Nutrition */
/** @typedef {import('./store.js').Meal} Meal */
/** @typedef {import('./log.js').LogInput} LogInput */
/** @typedef {import('../data/nutrition.js').NutritionFood} NutritionFood */

/**
 * 「最近」的一样（记过的一条）：名字、连着的食谱（还在的；删了的是 null）、记进了哪一条常吃的、那一条的每份营养、一份是多少、是不是估算的、什么时候记的
 * @typedef {{ kind: 'recent', title: string, recipeId: string | null, foodId: string | null, per: Nutrition, serving: string, estimated: boolean, at: number }} RecentRow
 */
/**
 * 营养表里的一样：表里的那一样、页面写的名字（界面语言）、一份（tablePortion）、一份的说明（页面写好的字，「1 个（约 182 g）」）
 * @typedef {{ kind: 'table', food: NutritionFood, name: string, portion: Portion, serving?: string }} TableRow
 */
/** @typedef {{ kind: 'food', id: string } | { kind: 'recipe', id: string, title?: string } | RecentRow | TableRow} QuickRow */

/** 和 searchTable 返回的名字一样的比较写法：normName，再去掉拉丁字母的附加符号（jalapeño → jalapeno） @param {unknown} s */
const fold = (s) => normName(s).replace(/[\u00c0-\u024f]/g, ch => ch.normalize('NFD').replace(/[\u0300-\u036f]/g, ''));

/** 一份按哪个单位算（先找到的为准）：内置表里有重量的单位只有这几个（杯 勺 小勺 片 瓣 根 块 把 张 朵 个 条 包），按「一个」「一块」这种一口一口吃的在前 */
export const PORTION_UNITS = ['个', '块', '片', '根', '条', '张', '瓣', '朵', '把', '包', '杯', '勺', '小勺'];
/** 一份最多多重：再重的不是一个人吃一次的（一整个西瓜、一整颗白菜、一个南瓜），跳过这个单位 */
export const PORTION_MAX_G = 500;
/**
 * 一份最多多少千卡：再多的多半不是吃一次的量（一杯油、一杯蜂蜜、一整条黄油、一块 300 多克的豆腐），跳过这个单位往下找（勺、小勺，最后是 100 g）。
 * 点一下「＋」就记上、还记进常吃的：默认的一份一杯橄榄油（约 1900 千卡）记错了不显眼，以后从「最近」再点又是这么多
 */
export const PORTION_MAX_KCAL = 400;

/** @typedef {{ qty: number, unit: string, grams: number, per: Nutrition }} Portion */
/**
 * 营养表里一样的一份：按 PORTION_UNITS 的先后、最后是 100 g，第一个这一样有重量（food.grams）、不超过 PORTION_MAX_G、
 * 这么多又不超过 PORTION_MAX_KCAL 千卡的就是一份（1 个这个单位；100 g 是 unit 'g'，qty 100）；
 * 都超过（坚果、肥肉：100 g 也有六七百千卡）取这几个里千卡最少的。per = 每 100 g × 克数 ÷ 100（千卡整数、克一位小数）
 * @param {NutritionFood} food @returns {Portion}
 */
export function tablePortion(food) {
  /** @param {number} g */
  const per = (g) => /** @type {Nutrition} */ (Object.fromEntries(NUTRIENTS.map(k => [k, nutrValue(k, food.per100[k] * g / 100)])));
  /** @type {{ qty: number, unit: string, grams: number }[]} */
  const opts = [];
  for (const unit of PORTION_UNITS) {
    const g = own(food.grams, unit);
    if (typeof g === 'number' && g > 0 && g <= PORTION_MAX_G) opts.push({ qty: 1, unit, grams: Math.round(g * 10) / 10 });
  }
  opts.push({ qty: 100, unit: 'g', grams: 100 });
  const kcal = (/** @type {{ grams: number }} */ o) => (food.per100.kcal || 0) * o.grams / 100;
  const pick = opts.find(o => kcal(o) <= PORTION_MAX_KCAL) || opts.reduce((a, b) => (kcal(b) < kcal(a) ? b : a));
  return { ...pick, per: per(pick.grams) };
}

/**
 * 「最近」：没删除的记录按记的先后（createdAt，不是哪一天吃的）新的在前，名字按 normName 去重（同名的只留最新那条）
 * @param {State} state @param {{ limit?: number }} [opts] @returns {RecentRow[]}
 */
export function recentFoods(state, { limit = 10 } = {}) {
  const all = /** @type {import('./store.js').LogEntry[]} */ (live(state, 'log')).filter(e => normName(e.title))
    .sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
  /** @type {RecentRow[]} */
  const out = [];
  const seen = new Set();
  for (const e of all) {
    if (out.length >= limit) break;
    const key = normName(e.title);
    if (seen.has(key)) continue;
    seen.add(key);
    const r = liveRecipe(state, e.recipeId);
    const per = /** @type {Nutrition} */ (normalizeNutrition(perServing(e)));
    out.push({ kind: 'recent', title: e.title.trim(), recipeId: r ? r.id : null, foodId: e.foodId, per, serving: e.serving || '', estimated: e.estimated === true, at: e.createdAt });
  }
  return out;
}

/**
 * 框空着时的「常吃的」：foodSuggestions 的前几样，已经在「最近」里的（normName）不再列
 * @param {State} state @param {RecentRow[]} recent @param {{ limit?: number }} [opts] @returns {Food[]}
 */
export function frequentFoods(state, recent, { limit = 8 } = {}) {
  const seen = new Set(recent.map(r => normName(r.title)));
  return foodSuggestions(state, '', { limit: limit + seen.size }).filter(f => !seen.has(normName(f.name))).slice(0, limit);
}

/** 常吃的名字至少几个字才算「在打的字里面」：一个字的（「茶」「粥」）几乎打什么都包含它 */
const INSIDE_MIN = 2;
/**
 * 打的字比常吃的名字长、名字就在里面（打「一碗牛肉面」，记过「牛肉面」）：自己记过的东西不多，又正是想记的那样，也列出来。
 * 只看常吃的（kind 'food'）、名字至少 INSIDE_MIN 个字、不是一模一样（那是 foodSuggestions 的）、已经列了的（except）不重复；
 * 长的名字在前（「冰美式」比「美式」更像），再按记过的次数、最近一次。营养表不这么找：表里的名字短（「牛肉」），打一句话会冒出一串生的食材
 * @param {State} state @param {unknown} query @param {Food[]} [except] @returns {Food[]}
 */
export function foodsInside(state, query, except = []) {
  const q = normName(query);
  if (!q) return [];
  const skip = new Set(except.map(f => f.id));
  /** @type {{ f: Food, key: string }[]} */
  const hits = [];
  for (const f of /** @type {Food[]} */ (live(state, 'foods'))) {
    if (f.kind !== 'food' || skip.has(f.id)) continue;
    const key = normName(f.name);
    if ([...key].length < INSIDE_MIN || key === q || !q.includes(key)) continue;
    hits.push({ f, key });
  }
  hits.sort((a, b) => [...b.key].length - [...a.key].length || b.f.uses - a.f.uses || b.f.lastAt - a.f.lastAt || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return hits.map(x => x.f);
}

/**
 * 打了字：{ foods：常吃的（foodSuggestions，后面接着名字在打的字里面的那几样：foodsInside），recipes：食谱（searchRecipes 的 nameFirst，名字对上的在前），table：营养表 }，
 * 每组最多 limit 样，按各自原来的先后。
 * 营养表：打的字是表里名字的一部分（searchTable 里「搜索词里包含的」不算：打「一碗牛肉面」不该出来生的「牛肉」）；名字是 nameOf 写的
 * （页面按界面语言：tableName），和常吃的同名（normName）的不列（自己记过的为准）。一份见 tablePortion
 * @param {State} state @param {unknown} query
 * @param {{ limit?: number, lang?: string, nameOf?: (food: NutritionFood, hit: string) => string }} [opts]
 * @returns {{ foods: Food[], recipes: Recipe[], table: TableRow[] }}
 */
export function quickResults(state, query, { limit = 8, lang = 'zh-Hans', nameOf = (food, hit) => foodAlias(food, hit) } = {}) {
  const q = fold(query);
  if (!q) return { foods: [], recipes: [], table: [] };
  const foods = foodSuggestions(state, query, { limit });
  if (foods.length < limit) foods.push(...foodsInside(state, query, foods).slice(0, limit - foods.length));
  const recipes = searchRecipes(state, query, collatorFor(lang), { nameFirst: true }).slice(0, limit).map(x => x.recipe);
  /** @type {TableRow[]} */
  const table = [];
  const seen = new Set();
  for (const hit of searchTable(query, { limit: limit * 3 })) {
    if (table.length >= limit) break;
    if (!hit.name.includes(q)) continue;
    const name = nameOf(hit.food, hit.name);
    const key = normName(name);
    if (!key || seen.has(key) || foodOf(state, name)) continue;
    seen.add(key);
    table.push({ kind: 'table', food: hit.food, name, portion: tablePortion(hit.food) });
  }
  return { foods, recipes, table };
}

/**
 * 点「＋」（马上记 1 份）、点这一行（详细面板一开始的样子）交给 addLogEntry / logSheet 的：
 *   常吃的 = logFromFood（带 fromFood、一份是多少、是不是估算的）；食谱 = logFromRecipe（带 recipeId、估算的 estimated、estNote）；
 *   「最近」的一样：食谱还在用食谱现在的，常吃的里有这个名字用记住的，都没有用那一条的每份、一份是多少、是不是估算的；
 *   营养表的一样 = 页面给的名字、tablePortion 的每份、页面写好的一份的说明，估算的。
 * 食谱不在了（列出来以后别的设备删了）照名字记，不连食谱。返回 null：常吃的那一条不在了
 * @param {State} state @param {QuickRow} row @param {{ date: string, meal: Meal }} where @returns {LogInput | null}
 */
export function quickLogInput(state, row, { date, meal }) {
  /** @type {LogInput | null} */
  let x = null;
  if (row.kind === 'food') x = logFromFood(state, row.id);
  else if (row.kind === 'recipe') x = logFromRecipe(state, row.id) || (row.title ? { title: row.title, recipeId: null, servings: 1, per: null } : null);
  else if (row.kind === 'recent') {
    const f = foodOf(state, row.title);
    x = (row.recipeId && logFromRecipe(state, row.recipeId)) || (!row.recipeId && f ? logFromFood(state, f.id) : null)
      // 不是从常吃的那一条填的（fromFood 空着）：同名的常吃的有数就不被这一条的数冲掉（addLogEntry 只记填了的）
      || { title: row.title, recipeId: null, servings: 1, per: row.per, serving: row.serving, estimated: row.estimated && hasNutrition(row.per), fromFood: null };
  } else if (row.kind === 'table') {
    x = { title: row.name, recipeId: null, servings: 1, per: row.portion.per, serving: row.serving || '', estimated: hasNutrition(row.portion.per), fromFood: null };
  }
  return x ? { ...x, date, meal } : null;
}
