// @ts-check
// 「设置 → 食材」（第 20 步）：收录了的每一样食材（ingredientIndex：没删除的食谱里写的、食材清单上记过的 memory、自己说过营养的 foods），
//   一样一行——按这一样食材的键去重（memory.js 的 canonicalKey：「鱼豆腐（切块）」「魚豆腐」在「鱼豆腐」那一行里），按分类分组、未分类在最前；
//   面板用的一行 ingredientRow。改：分类（setIngredientCategory：清单上还没买的跟着换）、常去的商店（setIngredientStore）、常备品（memory.js 的 setStaple）、
//   营养和一个多重（第 15 步 estimate.js 的 saveIngredientFood / clearIngredientFood）、忘掉（forgetPreview / forgetIngredient）。
// 不是新的集合：设置在 memory（分类、常备品、指定的商店、买过的次数）和 foods 的 kind 'ingredient'（营养、一个多重）里，两条用同一个键（docs/DATA_MODEL.md「食材」）。
// 写法和 items.js 一样：直接改传进来的 state（页面在 ctx.mutate 里调用，撤销靠提示条），记录经过 writeRecord / deletedRecord。
import { normName, live, writeRecord, deletedRecord } from './store.js';
import { own, isObj, str } from './util.js';
import { canonicalKey, canonicalName, memoryOf, memoryId, ingredientMemory, variantMems, newestFirst, categoryFrom, storeFrom, changeIngredient, patchMemory } from './memory.js';
import { resolveIngredient } from './estimate.js';
import { foodId, liveFood, hasNutrition } from './foods.js';
import { ingredientGroup } from './recipes.js';
import { catalogCategory } from './catalog.js';
import { categoriesFor } from './categories.js';
import { liveList, defaultsFor, categoryFits } from './items.js';
import { searchTerms } from './search.js';
import { collatorFor } from './group.js';
import { nameHead } from './nutrition.js';

/** @typedef {import('./store.js').State} State */
/** @typedef {import('./store.js').Memory} Memory */
/** @typedef {import('./store.js').Food} Food */
/** @typedef {import('./recipes.js').IngGroup} IngGroup */
/** @typedef {import('./estimate.js').EstSource} EstSource */
/**
 * @typedef {{ key: string, name: string, category: { id: string | null, set: boolean }, group: IngGroup,
 *   nutrition: { kcal: number | null, source: EstSource | null }, staple: boolean, store: { id: string | null, set: boolean },
 *   recipes: number, items: number, own: boolean, spellings: string[] }} IngredientRow
 * 一样食材。key：食材的键；name：显示的名字（canonical 那条 memory 的写法 → foods 那条的 → 食谱里用得最多的写法 → 清单上的 → 键；都是逗号、括号前面那段）；
 * category：set 是自己选过的（id 是 null = 选了「未分类」），没选过的 id 是自动认的（对照表，可能是 null）；group：食谱里排在哪一组；
 * 分类、常备品、商店按这一样的所有写法读（memory.js 的 ingredientMems：canonical 那一条 → 别的写法上以前记的，改得晚的在前）；
 * nutrition：每 100 g 的热量和从哪来的（mine 自己填的、manual 指定成的、table 表里自动认的、null 没有）；store：set 是自己指定的，不然是按买过的；
 * recipes：几道没删除的食谱用到；items：没删除的食材清单上几样要买 / 以后再说的；own：记过东西（canonical 的 memory、foods，或者别的写法上记着分类、常备品）：
 * 「忘掉」只在这时有；spellings：写过的几种写法（搜索也看它们）
 */

/** @param {Map<string, number>} m @param {string} k */
const bump = (m, k) => { if (k) m.set(k, (m.get(k) || 0) + 1); };
/** 用得最多的那个（一样多取先来的）；没有 → '' @param {Map<string, number>} m */
const top = (m) => { let best = '', n = 0; for (const [k, v] of m) if (v > n) { best = k; n = v; } return best; };
/** 还没买的（要买、以后再说，没删除） @param {any} it */
const openItem = (it) => !!it && !it.deleted && (it.status === 'need' || it.status === 'later');
/** 这个键的 foods 那一条（kind 'ingredient'、没删除）；没有 → null @param {State} state @param {string} key @returns {Food | null} */
function keyFood(state, key) {
  const f = liveFood(state, foodId(key));
  return f && f.kind === 'ingredient' ? f : null;
}
/** 别的写法那一条上记着第 20 步以前按整个名字记的设置（分类、常备品、指定的商店） @param {Memory} m */
const hasOldSettings = (m) => m.categorySet === true || !!m.categoryId || m.staple === true || !!m.storeId;
/**
 * 只有食材才会记着的设置：常备品（从食谱加到清单时标的）、自己指定的商店（「设置 → 食材」里选的）、选过一个能给食材清单用的分类
 * @param {State} state @param {Memory} m
 */
const ingredientSettings = (state, m) => m.staple === true || !!m.storeId || (m.categorySet === true && !!m.categoryId && categoryFits(state, m.categoryId, 'grocery'));

/**
 * @typedef {{ recipes: Set<string>, recipeNames: Map<string, number>, listNames: Map<string, number>, foodName: string, spellings: Set<string>, items: number, oldSettings: boolean,
 *   variants: Memory[] }} Entry variants：这个键别的写法的 memory（没删除的，什么 kind 都算；和 memory.js 的 variantMems 一样，一次收好，不用每一行再翻一遍所有的 memory）
 */
/** @returns {Entry} */
const blankEntry = () => ({ recipes: new Set(), recipeNames: new Map(), listNames: new Map(), foodName: '', spellings: new Set(), items: 0, oldSettings: false, variants: [] });

/**
 * 三处收录的名字合在一起，按食材的键（canonicalKey）分：only 给了就只看那一个键。清单上的东西只给已经有的那几行数几样（不单独成一行）。
 * memory 只收食材的：kind 是 grocery 的、在食材清单上有过的（什么状态都算）、记着只有食材才有的设置的——第 20 步以前 kind 是最近一次加进去的那张清单的
 * （现在加进过食材清单的一直是 grocery：memory.js 的 recordUse），旧数据里「水」在食材清单上加过、后来又在一般清单上加了一次，kind 就成了 general，
 * 可它还在食材清单上、设置也还在用，不能从这一页上消失（找不到也就改不了、忘不掉）
 * @param {State} state @param {string | null} [only] @returns {Map<string, Entry>}
 */
function gather(state, only = null) {
  /** @type {Map<string, Entry>} */
  const m = new Map();
  if (only) m.set(only, blankEntry());
  const at = (/** @type {string} */ name) => {
    const key = canonicalKey(state, name);
    if (!key || (only && key !== only)) return null;
    let e = m.get(key);
    if (!e) { e = blankEntry(); m.set(key, e); }
    return e;
  };
  // 食材清单上的东西（没删除的清单、没删除的东西）：哪几个键在上面有过、每个键几样还没买
  /** @type {Map<string, boolean>} 清单 id → 是不是没删除的食材清单 */
  const grocery = new Map();
  const isGrocery = (/** @type {unknown} */ id) => {
    const k = String(id);
    if (!grocery.has(k)) { const l = liveList(state, k); grocery.set(k, !!l && l.kind === 'grocery'); }
    return /** @type {boolean} */ (grocery.get(k));
  };
  /** @type {Map<string, number>} */
  const onList = new Map();
  for (const it of live(state, 'items')) {
    if (!isGrocery(it.listId)) continue;
    const key = canonicalKey(state, it.name);
    if (!key || (only && key !== only)) continue;
    onList.set(key, (onList.get(key) || 0) + (openItem(it) ? 1 : 0));
  }
  for (const r of live(state, 'recipes')) {
    for (const g of Array.isArray(r.ings) ? r.ings : []) {
      const name = str(g && g.name).trim();
      const e = name ? at(name) : null;
      if (!e) continue;
      e.recipes.add(r.id); bump(e.recipeNames, nameHead(name)); e.spellings.add(name);
    }
  }
  /** @type {Map<string, Memory[]>} */
  const variants = new Map();
  for (const x of live(state, 'memory')) {
    const name = str(x.name).trim();
    if (!name) continue;
    const key = canonicalKey(state, name);
    if (!key || (only && key !== only)) continue;
    if (x.id !== memoryId(key)) { const vs = variants.get(key); if (vs) vs.push(x); else variants.set(key, [x]); }
    if (x.kind !== 'grocery' && !onList.has(key) && !ingredientSettings(state, x)) continue;
    const e = /** @type {Entry} */ (at(name));
    bump(e.listNames, nameHead(name)); e.spellings.add(name);
    if (x.id !== memoryId(key) && hasOldSettings(x)) e.oldSettings = true;
  }
  for (const f of live(state, 'foods')) {
    const name = str(f.name).trim();
    if (f.kind !== 'ingredient' || !name) continue;
    const e = at(name);
    if (!e) continue;
    if (!e.foodName) e.foodName = nameHead(name);
    e.spellings.add(name);
  }
  for (const [key, n] of onList) { const e = m.get(key); if (e) e.items = n; }
  for (const [key, vs] of variants) { const e = m.get(key); if (e) e.variants = vs.sort(newestFirst); }
  return m;
}

/** 显示的名字：canonical 那条 memory 的写法 → foods 那条的 → 食谱里用得最多的写法 → 清单上的 → 键 @param {State} state @param {string} key @param {Entry} e */
function rowName(state, key, e) {
  const cm = memoryOf(state, key);
  return (cm && nameHead(cm.name)) || e.foodName || top(e.recipeNames) || top(e.listNames) || key;
}
/** 一行的设置从哪几条读：canonical 那一条 → 别的写法（改得晚的在前）：和 memory.js 的 ingredientMems 一样 @param {State} state @param {string} key @param {Entry} e */
const rowMems = (state, key, e) => { const cm = memoryOf(state, key); return cm ? [cm, ...e.variants] : e.variants; };
/**
 * 分类：这一样的所有写法里选过的（set），不然是自动认的（旧版记下的分类 → 对照表）
 * @param {State} state @param {string} name 显示的名字 @param {Memory[]} ms rowMems @returns {{ id: string | null, set: boolean }}
 */
function rowCategory(state, name, ms) {
  const cat = categoryFrom(ms);
  return cat.set ? { id: cat.id, set: true } : { id: cat.id || catalogCategory(state, name) || null, set: false };
}
/** @param {State} state @param {string} key @param {Entry} e @param {string} [name] 显示的名字（算过了就给） @returns {IngredientRow} */
function makeRow(state, key, e, name = rowName(state, key, e)) {
  const cm = memoryOf(state, key);
  const ms = rowMems(state, key, e);
  const r = resolveIngredient(state, name);
  return {
    key, name,
    category: rowCategory(state, name, ms),
    group: ingredientGroup(state, name),
    nutrition: { kcal: r.per100 && typeof r.per100.kcal === 'number' ? r.per100.kcal : null, source: r.source },
    staple: ms.some(m => m.staple === true),
    store: storeFrom(state, ms),
    recipes: e.recipes.size, items: e.items,
    own: !!cm || !!keyFood(state, key) || e.oldSettings,
    spellings: [...e.spellings],
  };
}

/**
 * 一样食材的一行（面板用；收录没收录都给：食谱页点的、刚忘掉的）。名字空的 → null
 * @param {State} state @param {unknown} name @returns {IngredientRow | null}
 */
export function ingredientRow(state, name) {
  const key = canonicalKey(state, name);
  if (!key) return null;
  return makeRow(state, key, /** @type {Entry} */ (gather(state, key).get(key)));
}

/** 能给食材清单用的分类 → 第几个（分组的先后）；删掉的、只给一般清单用的不在里面 @param {State} state */
const usableCategories = (state) => new Map(categoriesFor(state, 'grocery').map((c, i) => [c.id, i]));
/** 这一行分在哪一组：分类不在（删掉的、只给一般清单用的）、没有的都是未分类（null） @param {Map<string, number>} usable @param {IngredientRow} row */
const groupOf = (usable, row) => (row.category.id && usable.has(row.category.id) ? row.category.id : null);

/**
 * 「设置 → 食材」的列表：按分类分组，**未分类在最前**（一眼看到要补的），再按分类的顺序；组里按名字（collator），一样的按键。
 * query：normName 后按空格拆，每个词都要在名字或写过的某种写法里（简繁、大小写互通）；先按名字筛，对上的才算营养、分类
 * （打一个字就筛一遍：几百样都去认营养表的话，iPhone 上打字一卡一卡的）。返回有东西的那几组 [{ id：分类 id（未分类是 null）, rows }]
 * @param {State} state @param {{ query?: unknown, collator?: Intl.Collator }} [opts]
 * @returns {{ id: string | null, rows: IngredientRow[] }[]}
 */
export function ingredientIndex(state, { query = '', collator = collatorFor('zh-Hans') } = {}) {
  const terms = searchTerms(query);
  const usable = usableCategories(state);
  /** @type {Map<string | null, IngredientRow[]>} */
  const groups = new Map();
  for (const [key, e] of gather(state)) {
    const name = rowName(state, key, e);
    if (terms.length) {
      const texts = [name, key, ...e.spellings].map(x => normName(x));
      if (!terms.every(w => texts.some(x => x.includes(w)))) continue;
    }
    const row = makeRow(state, key, e, name);
    const g = groupOf(usable, row);
    if (!groups.has(g)) groups.set(g, []);
    /** @type {IngredientRow[]} */ (groups.get(g)).push(row);
  }
  const order = (/** @type {string | null} */ id) => (id == null ? -1 : /** @type {number} */ (usable.get(id)));
  return [...groups].sort((a, b) => order(a[0]) - order(b[0]))
    .map(([id, rows]) => ({ id, rows: rows.sort((a, b) => collator.compare(a.name, b.name) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)) }));
}

/** 设置首页那一行下面写的：一共几样、几样未分类（只算分类，不算营养：设置首页每次数据变了都要数一遍） @param {State} state */
export function ingredientSummary(state) {
  const usable = usableCategories(state);
  let n = 0, uncategorized = 0;
  for (const [key, e] of gather(state)) {
    n++;
    const id = rowCategory(state, rowName(state, key, e), rowMems(state, key, e)).id;
    if (!id || !usable.has(id)) uncategorized++;
  }
  return { n, uncategorized };
}

/**
 * 改分类（「设置 → 食材」的面板）：choice 是分类 id（能给食材清单用的）、null（未分类）或 'auto'（去掉选过的，回到对照表自动认的）。
 * 写到这一样 canonical 的那一条（没有就新建；'auto' 而且没有记录的不新建）；这一样别的写法上以前按整个名字记的分类也去掉（不然那几样还按旧的分）。
 * **清单上还没买的跟着换**：没删除的食材清单上、是这一样的、要买 / 以后再说的东西换成这次的分类（'auto' 换成 defaultsFor 现在给的），
 * 已买、清掉的不动（买过的记录）——用户把「藕」改成「蔬果」就是说清单上那一行也在「蔬果」里，还得一样一样去改就白改了。
 * 值没变的不盖新时间。返回 { ok, moved：清单上改了几样 }；choice 不对、名字空的 → { ok: false, moved: 0 }
 * @param {State} state @param {unknown} name @param {string | null} choice @param {number} [now]
 */
export function setIngredientCategory(state, name, choice, now = Date.now()) {
  const key = canonicalKey(state, name);
  if (!key || (choice !== 'auto' && choice !== null && !categoryFits(state, choice, 'grocery'))) return { ok: false, moved: 0 };
  if (choice !== 'auto' || ingredientMemory(state, name)) {
    changeIngredient(state, name, m => {
      if (choice === 'auto') { m.categoryId = null; delete m.categorySet; } else { m.categoryId = choice; m.categorySet = true; }
    }, now);
  }
  for (const v of variantMems(state, name)) if (v.categorySet === true || v.categoryId) patchMemory(state, v, x => { x.categoryId = null; delete x.categorySet; }, now);
  let moved = 0;
  for (const it of live(state, 'items')) {
    if (!openItem(it)) continue;
    const list = liveList(state, it.listId);
    if (!list || list.kind !== 'grocery' || canonicalKey(state, it.name) !== key) continue;
    const to = choice === 'auto' ? defaultsFor(state, list, it.name, null).categoryId : choice;
    if ((it.categoryId || null) === (to || null)) continue;
    writeRecord(state, 'items', { ...it, categoryId: to || null }, now);
    moved++;
  }
  return { ok: true, moved };
}

/**
 * 改分类之前先算（面板的提示条要先写好「清单上 2 样跟着改了」，撤销靠它）：清单上会跟着换几样、改完以后的分类（'auto' 时是自动认的那个）。不改数据：
 * 在一份拷贝上照 setIngredientCategory 做一遍，说的和真改的一定一样
 * @param {State} state @param {unknown} name @param {string | null} choice
 * @returns {{ ok: boolean, moved: number, category: { id: string | null, set: boolean } | null }}
 */
export function previewIngredientCategory(state, name, choice) {
  const sim = /** @type {State} */ (structuredClone(state));
  const r = setIngredientCategory(sim, name, choice, Date.now());
  const row = r.ok ? ingredientRow(sim, name) : null;
  return { ...r, category: row ? row.category : null };
}

/**
 * 常去的商店（「设置 → 食材」的面板）：storeId 是一家没删除、没归档的店 → 记成自己指定的（canonical 那一条的 storeId）；null → 去掉（回到按买过的），
 * 这一样别的写法上记着的也去掉（写的名字查时 canonical 没指定就用它们的：面板上的「自动」就对不上了）。
 * 只管以后加的（defaultsFor、联想里写的店）：清单上已经有的不动——东西的商店是「这一次」在哪买，可能是特意选的。返回是否改了
 * @param {State} state @param {unknown} name @param {string | null} storeId @param {number} [now]
 */
export function setIngredientStore(state, name, storeId, now = Date.now()) {
  if (!canonicalKey(state, name)) return false;
  const stores = isObj(state.data.stores) ? state.data.stores : {};
  const s = storeId ? own(stores, storeId) : null;
  if (storeId && (!s || s.deleted || s.archived)) return false;
  const cm = ingredientMemory(state, name);
  let changed = false;
  if ((cm ? cm.storeId || null : null) !== (storeId || null) && (storeId || cm)) {
    changeIngredient(state, name, m => { if (storeId) m.storeId = storeId; else delete m.storeId; }, now);
    changed = true;
  }
  if (!storeId) for (const v of variantMems(state, name)) if (v.storeId) { patchMemory(state, v, x => { delete x.storeId; }, now); changed = true; }
  return changed;
}

/**
 * @typedef {'category' | 'nutrition' | 'weights' | 'staple' | 'store' | 'purchases' | 'adds'} ForgetPart
 * 忘掉时会清掉的几样：选过的分类、营养（自己填的 / 指定成的）、一个多重、常备品、指定的商店、买过的记录（在哪家买过几次）、
 * 加过的记录（canonical 那一条上记的加过几次、记住的单位：快速添加打字时的联想跟着没了）
 */
/**
 * 「删除（忘掉）」之前说清楚：会清掉哪几样（clears，按上面的顺序；什么也没有是 []）、还有几道食谱几样清单上的东西用着（还会列在「食材」里，按自动的算）
 * @param {State} state @param {unknown} name
 * @returns {{ name: string, clears: ForgetPart[], recipes: number, items: number }}
 */
export function forgetPreview(state, name) {
  const row = ingredientRow(state, name);
  if (!row) return { name: '', clears: [], recipes: 0, items: 0 };
  const cm = ingredientMemory(state, name), f = keyFood(state, row.key), vs = variantMems(state, name);
  /** @type {ForgetPart[]} */
  const clears = [];
  if ((cm && (cm.categorySet === true || cm.categoryId)) || vs.some(v => v.categorySet === true || v.categoryId)) clears.push('category');
  if (f && (hasNutrition(f.per) || f.ref)) clears.push('nutrition');
  if (f && isObj(f.grams) && Object.keys(f.grams).length) clears.push('weights');
  if ((cm && cm.staple === true) || vs.some(v => v.staple === true)) clears.push('staple');
  if ((cm && cm.storeId) || vs.some(v => v.storeId)) clears.push('store');
  if (cm && isObj(cm.stores) && Object.keys(cm.stores).length) clears.push('purchases');
  // 加过的次数不是买过：只加进过清单、没勾掉过的说「买过的记录」就说错了。说出来是因为联想里它没了（快速添加打字时不再冒出来）
  if (cm && (cm.uses > 0 || str(cm.unit).trim())) clears.push('adds');
  return { name: row.name, clears, recipes: row.recipes, items: row.items };
}

/**
 * 忘掉一样食材（「设置 → 食材」的「删除」）：canonical 的 memory 那一条、foods 的 kind 'ingredient' 那一条（这个键的；以前按整个名字记的也算）软删除，
 * 别的写法那几条上以前记的分类、常备品、指定的商店去掉（记录留着：联想、单位还在）。食谱、清单上的东西都不改（分类照旧）；
 * 还有食谱、清单用着的，列表里照样有这一行，按自动的算。不进最近删除（它不是清单上的一样东西），撤销靠提示条（页面一次 ctx.mutate）。
 * 以后再记还是这两条（memory.js 的 change、estimate.js 的 ingredientRecord 用删掉那条的 createdAt）。返回动了几条；什么也没记过 → 0
 * @param {State} state @param {unknown} name @param {number} [now]
 */
export function forgetIngredient(state, name, now = Date.now()) {
  const key = canonicalKey(state, name);
  if (!key) return 0;
  let n = 0;
  const cm = ingredientMemory(state, name);
  if (cm) { state.data.memory[cm.id] = /** @type {Memory} */ (deletedRecord(cm, now)); n++; }
  for (const f of live(state, 'foods')) {
    if (f.kind !== 'ingredient' || canonicalKey(state, f.name) !== key) continue;
    state.data.foods[f.id] = /** @type {Food} */ (deletedRecord(f, now)); n++;
  }
  for (const v of variantMems(state, name)) {
    if (!hasOldSettings(v)) continue;
    patchMemory(state, v, x => { x.categoryId = null; delete x.categorySet; delete x.staple; delete x.storeId; }, now);
    n++;
  }
  return n;
}

export { canonicalKey, canonicalName };
