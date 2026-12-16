// @ts-check
// 「设置 → 食材」（第 20 步）：收录了的每一样食材（ingredientIndex：没删除的食谱里写的、食材清单上记过的 memory、自己说过营养的 foods），
//   一样一行——按这一样食材的键去重（memory.js 的 canonicalKey：「鱼豆腐（切块）」「魚豆腐」在「鱼豆腐」那一行里），按分类分组、未分类在最前；
//   面板用的一行 ingredientRow。改：分类（setIngredientCategory：清单上还没买的跟着换）、常去的商店（setIngredientStore）、常备品（memory.js 的 setStaple）、
//   营养和一个多重（第 15 步 estimate.js 的 saveIngredientFood / clearIngredientFood）、忘掉（forgetPreview / forgetIngredient）。
// 第 21 步的别名：设上（aliasInto：别名自己的设置搬到那一样没设的几样上、再从别名上清掉，别名的别名改指那一样）、确认前先看（aliasPreview）、
//   拿掉（unalias：独立的一样、什么设置也没有）、一样的别名（aliasesOf）、写的名字是不是别名（aliasInfo）。别名不另成一行，列在那一样的一行里（row.aliases）。
// 2026-12-15 的在食谱里改名（以前是「食谱」页的「食材替换」）：几种写法（recipeSpellings）、改名（renameIngredient：食谱里的字 + 设置带到新名字上，
//   和设别名共用 planCarry / applyCarry）、打字时说会带过去什么（renamePreview）。
//   编辑页直接改了名字的：存好以后问要不要把旧的设成新的别名（renamedInSave 挑出要问的）。
// 不是新的集合：设置在 memory（分类、常备品、指定的商店、买过的次数）和 foods 的 kind 'ingredient'（营养、一个多重）里，两条用同一个键（docs/DATA_MODEL.md「食材」）。
// 写法和 items.js 一样：直接改传进来的 state（页面在 ctx.mutate 里调用，撤销靠提示条），记录经过 writeRecord / deletedRecord。
import { normName, live, writeRecord, deletedRecord } from './store.js';
import { own, isObj, str } from './util.js';
import { canonicalKey, canonicalName, memoryOf, memoryId, ingredientMemory, ingredientMems, variantMems, newestFirst, categoryFrom, storeFrom, changeIngredient,
  changeKey, patchMemory, ingredientKey, aliasWalk, aliasStamp, headName } from './memory.js';
import { resolveIngredient, foodBase } from './estimate.js';
import { foodId, liveFood, hasNutrition } from './foods.js';
import { ingredientGroup, ingredientNames, replaceIngredient } from './recipes.js';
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
 *   recipes: number, items: number, own: boolean, spellings: string[], aliases: { key: string, name: string }[] }} IngredientRow
 * 一样食材。key：食材的键；name：显示的名字（canonical 那条 memory 的写法 → foods 那条的 → 食谱里用得最多的写法 → 清单上的 → 键；都是逗号、括号前面那段）；
 * category：set 是自己选过的（id 是 null = 选了「未分类」），没选过的 id 是自动认的（对照表，可能是 null）；group：食谱里排在哪一组；
 * 分类、常备品、商店按这一样的所有写法读（memory.js 的 ingredientMems：canonical 那一条 → 别的写法上以前记的，改得晚的在前）；
 * nutrition：每 100 g 的热量和从哪来的（mine 自己填的、manual 指定成的、table 表里自动认的、null 没有）；store：set 是自己指定的，不然是按买过的；
 * recipes：几道没删除的食谱用到；items：没删除的食材清单上几样要买 / 以后再说的；own：记过东西（canonical 的 memory、foods，或者别的写法上记着分类、常备品）：
 * 「忘掉」只在这时有；spellings：写过的几种写法（搜索也看它们，别名也在里面）；aliases：第 21 步，这一样的别名（按名字排），别名不另成一行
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

/** 这一条 memory 是一个键自己的那一条（不是带说明的整个名字的）、上面有 aliasOf：别名那一条 @param {Memory} m */
const aliasRecord = (m) => !!m && !m.deleted && typeof m.aliasOf === 'string' && m.id === memoryId(ingredientKey(m.name));
/**
 * @typedef {{ recipes: Set<string>, recipeNames: Map<string, number>, listNames: Map<string, number>, foodName: string, spellings: Set<string>, items: number, oldSettings: boolean,
 *   variants: Memory[], aliases: Map<string, string>, aliasText: string }} Entry variants：这个键别的写法的 memory（没删除的，什么 kind 都算；和 memory.js 的 variantMems 一样，一次收好，不用每一行再翻一遍所有的 memory）；
 * aliases：别名的键 → 名字（第 21 步）；aliasText：别名上写的「是哪一样的别名」（这一样自己没有记录时显示的名字）
 */
/** @returns {Entry} */
const blankEntry = () => ({ recipes: new Set(), recipeNames: new Map(), listNames: new Map(), foodName: '', spellings: new Set(), items: 0, oldSettings: false, variants: [],
  aliases: new Map(), aliasText: '' });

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
  // 同一个写法在食谱、清单、memory 里出现很多次：走别名（几次查表）只算一次
  /** @type {Map<string, string>} */
  const keys = new Map();
  const keyOf = (/** @type {string} */ name) => { let k = keys.get(name); if (k === undefined) { k = canonicalKey(state, name); keys.set(name, k); } return k; };
  const at = (/** @type {string} */ name) => {
    const key = keyOf(name);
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
    const key = keyOf(it.name);
    if (!key || (only && key !== only)) continue;
    onList.set(key, (onList.get(key) || 0) + (openItem(it) ? 1 : 0));
  }
  for (const r of live(state, 'recipes')) {
    for (const g of Array.isArray(r.ings) ? r.ings : []) {
      const name = str(g && g.name).trim();
      const e = name ? at(name) : null;
      if (!e) continue;
      // 别名的写法（「莲藕」在「藕」那一行里）不拿来当这一行的名字，只给搜索
      e.recipes.add(r.id); e.spellings.add(name);
      if (ingredientKey(name) === keyOf(name)) bump(e.recipeNames, nameHead(name));
    }
  }
  /** @type {Map<string, Memory[]>} */
  const variants = new Map();
  for (const x of live(state, 'memory')) {
    const name = str(x.name).trim();
    if (!name) continue;
    const key = keyOf(name);
    if (!key || (only && key !== only)) continue;
    if (x.id !== memoryId(key)) { const vs = variants.get(key); if (vs) vs.push(x); else variants.set(key, [x]); }
    const alias = aliasRecord(x) && ingredientKey(name) !== key;
    if (!alias && x.kind !== 'grocery' && !onList.has(key) && !ingredientSettings(state, x)) continue;
    const e = /** @type {Entry} */ (at(name));
    e.spellings.add(name);
    if (alias) { e.aliases.set(ingredientKey(name), nameHead(name)); if (!e.aliasText) e.aliasText = nameHead(str(x.aliasOf)); }
    else if (ingredientKey(name) === key) bump(e.listNames, nameHead(name));
    if (x.id !== memoryId(key) && hasOldSettings(x)) e.oldSettings = true;
  }
  for (const f of live(state, 'foods')) {
    const name = str(f.name).trim();
    if (f.kind !== 'ingredient' || !name) continue;
    const e = at(name);
    if (!e) continue;
    if (!e.foodName && ingredientKey(name) === keyOf(name)) e.foodName = nameHead(name);
    e.spellings.add(name);
  }
  for (const [key, n] of onList) { const e = m.get(key); if (e) e.items = n; }
  for (const [key, vs] of variants) { const e = m.get(key); if (e) e.variants = vs.sort(newestFirst); }
  return m;
}

/**
 * 显示的名字：canonical 那条 memory 的写法 → foods 那条的 → 食谱里用得最多的写法 → 清单上的 → 别名上写的「是哪一样的别名」→ 键。
 * 别名的写法不算（「莲藕」的食谱多，「藕」那一行也还叫「藕」）
 * @param {State} state @param {string} key @param {Entry} e
 */
function rowName(state, key, e) {
  const cm = memoryOf(state, key);
  return (cm && nameHead(cm.name)) || e.foodName || top(e.recipeNames) || top(e.listNames) || e.aliasText || key;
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
/**
 * @param {State} state @param {string} key @param {Entry} e @param {string} [name] 显示的名字（算过了就给） @param {Intl.Collator} [collator] 别名按它排
 * @returns {IngredientRow}
 */
function makeRow(state, key, e, name = rowName(state, key, e), collator = collatorFor('zh-Hans')) {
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
    own: !!cm || !!keyFood(state, key) || e.oldSettings || e.aliases.size > 0,
    spellings: [...e.spellings],
    aliases: [...e.aliases].map(([k, n]) => ({ key: k, name: n })).sort((a, b) => collator.compare(a.name, b.name) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)),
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
    const row = makeRow(state, key, e, name, collator);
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
 * @typedef {'category' | 'nutrition' | 'weights' | 'staple' | 'store' | 'purchases' | 'adds' | 'aliases'} ForgetPart
 * 忘掉时会清掉的几样：选过的分类、营养（自己填的 / 指定成的）、一个多重、常备品、指定的商店、买过的记录（在哪家买过几次）、
 * 加过的记录（canonical 那一条上记的加过几次、记住的单位：快速添加打字时的联想跟着没了）、别名（第 21 步：都变回独立的）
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
  if (row.aliases.length) clears.push('aliases');
  return { name: row.name, clears, recipes: row.recipes, items: row.items };
}

/**
 * 忘掉一样食材（「设置 → 食材」的「删除」）：canonical 的 memory 那一条、foods 的 kind 'ingredient' 那一条（这个键的；以前按整个名字记的也算）软删除，
 * 别的写法那几条上以前记的分类、常备品、指定的商店去掉（记录留着：联想、单位还在）；它的别名都变回独立的（第 21 步：aliasOf 去掉、aliasAt 盖新）。
 * 食谱、清单上的东西都不改（分类照旧）；还有食谱、清单用着的，列表里照样有这一行，按自动的算。不进最近删除（它不是清单上的一样东西），
 * 撤销靠提示条（页面一次 ctx.mutate）。以后再记还是这两条（memory.js 的 change、estimate.js 的 ingredientRecord 用删掉那条的 createdAt）。
 * 返回动了几条；什么也没记过 → 0
 * @param {State} state @param {unknown} name @param {number} [now]
 */
export function forgetIngredient(state, name, now = Date.now()) {
  const key = canonicalKey(state, name);
  if (!key) return 0;
  let n = 0;
  // 先都找好：别名拿掉以后 canonicalKey 就变了
  const cm = ingredientMemory(state, name), foods = ownFoods(state, key), vs = variantMems(state, name), aliases = aliasesOf(state, name);
  if (cm) { state.data.memory[cm.id] = /** @type {Memory} */ (deletedRecord(cm, now)); n++; }
  for (const f of foods) { state.data.foods[f.id] = /** @type {Food} */ (deletedRecord(f, now)); n++; }
  for (const v of vs) {
    if (!hasOldSettings(v)) continue;
    patchMemory(state, v, x => { x.categoryId = null; delete x.categorySet; delete x.staple; delete x.storeId; }, now);
    n++;
  }
  for (const a of aliases) if (unalias(state, a.name, now)) n++;
  return n;
}

// ---------- 别名（第 21 步） ----------
/** 一样食材自己的 foods（kind 'ingredient'、没删除、键是它的，不走别名）：它的键那一条在前 @param {State} state @param {string} key @returns {Food[]} */
function ownFoods(state, key) {
  const id = foodId(key);
  return /** @type {Food[]} */ (live(state, 'foods')).filter(f => f.kind === 'ingredient' && ingredientKey(f.name) === key).sort((a, b) => Number(b.id === id) - Number(a.id === id) || (a.id < b.id ? -1 : 1));
}
/**
 * 一样食材自己的那几条 memory（键是它的，不走别名）：它的键那一条在前，再是带说明的写法（改得晚的在前）。设别名时从这几条搬设置、再清掉
 * @param {State} state @param {string} key @returns {Memory[]}
 */
function ownMems(state, key) {
  const self = memoryOf(state, key);
  const rest = /** @type {Memory[]} */ (live(state, 'memory')).filter(m => m.id !== memoryId(key) && ingredientKey(m.name) === key).sort(newestFirst);
  return self ? [self, ...rest] : rest;
}

/**
 * 写的这个名字是不是别的一样的别名：{ key：它自己的键, name：它的名字（那一条的写法，括号前面那段）, into：是哪一样的别名（canonicalName）, intoKey }；
 * 不是（没走别名、canonical 就是它自己）→ null
 * @param {State} state @param {unknown} name
 */
export function aliasInfo(state, name) {
  const w = aliasWalk(state, name);
  if (!w.key || w.key === w.path[0]) return null;
  const m = memoryOf(state, w.path[0]);
  return { key: w.path[0], name: (m && nameHead(m.name)) || nameHead(name), into: canonicalName(state, name), intoKey: w.key };
}

/**
 * 一样食材的别名：键自己的那一条上有 aliasOf、走到头是这一样的（链上的也算，循环里别的那几个也算），按名字排 [{ key, name }]
 * @param {State} state @param {unknown} name @param {Intl.Collator} [collator]
 */
export function aliasesOf(state, name, collator = collatorFor('zh-Hans')) {
  const key = canonicalKey(state, name);
  if (!key) return [];
  return /** @type {Memory[]} */ (live(state, 'memory')).filter(m => aliasRecord(m) && ingredientKey(m.name) !== key && canonicalKey(state, m.name) === key)
    .map(m => ({ key: ingredientKey(m.name), name: nameHead(m.name) }))
    .sort((a, b) => collator.compare(a.name, b.name) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

/**
 * @typedef {'category' | 'nutrition' | 'weights' | 'staple' | 'store' | 'purchases'} AliasPart
 * @typedef {{ ok: boolean, changed: boolean, reason: 'empty' | 'loop' | null, moved: AliasPart[], kept: AliasPart[], aliases: number, converts: boolean, items: number }} AliasResult
 * moved：别名的设置里搬到 into 上的几样（into 没设的）；kept：别名设了、into 也设了的几样（照 into 的）；aliases：别名自己的别名几个跟着改指 into；
 * converts：要搬营养、一个多重过去，into 的名字却是一样常吃的（foods 里 kind 'food'）——那一条会变成食材的营养，记饮食时不再联想它（和「自己填」一样，
 * 面板要先说）；items：清单上还没买的几样跟着换了分类
 */
/**
 * @typedef {{ src: Memory[], srcFoods: Food[], intoName: string, moved: AliasPart[], kept: AliasPart[], converts: boolean,
 *   cat: { id: string | null, set: boolean }, moveCat: boolean, nut: Food | null, moveNut: boolean, newGrams: [string, number][],
 *   moveStaple: boolean, store: { id: string | null, set: boolean }, moveStore: boolean, bought: Record<string, { n: number, at: number }> }} Carry
 */
/**
 * 一样食材（键 fromKey，不走别名：它自己的那几条 memory、foods）的设置怎么带到 into 上（不改数据）：into 没设的那几样带过去（moved），
 * into 设了的照 into 的（kept）。purchases：买过的次数两边加起来（设别名：成了同一样；改名不带，那是旧名字买的）。
 * convert：into 的名字是一样常吃的（foods 里 kind 'food'）时营养、一个多重也带——那一条变成食材的营养（converts），设别名的确认框先说过；
 * 不 convert（改名：点了就改，没问过）这两样算 into 自己有的，照它的。先都读好：写了以后 canonicalKey、ingredientMems 就变了
 * @param {State} state @param {string} fromKey @param {unknown} into @param {{ purchases: boolean, convert: boolean }} opts @returns {Carry}
 */
function planCarry(state, fromKey, into, { purchases, convert }) {
  const src = ownMems(state, fromKey), dst = ingredientMems(state, into);
  const srcFoods = ownFoods(state, fromKey), dstFood = keyFood(state, canonicalKey(state, into));
  const intoName = headName(state, into);
  const was = liveFood(state, foodId(intoName));
  const food = !!was && was.kind !== 'ingredient', block = food && !convert;
  /** @type {AliasPart[]} */
  const moved = [], kept = [];
  /** @param {AliasPart} part @param {boolean} has @param {boolean} intoHas */
  const note = (part, has, intoHas) => { if (has) (intoHas ? kept : moved).push(part); return has && !intoHas; };
  const cat = categoryFrom(src);
  const moveCat = note('category', cat.set && (cat.id == null || categoryFits(state, cat.id, 'grocery')), categoryFrom(dst).set);
  const nut = srcFoods.find(f => hasNutrition(f.per) || !!f.ref) || null;
  const moveNut = note('nutrition', !!nut, block || (!!dstFood && (hasNutrition(dstFood.per) || !!dstFood.ref)));
  /** @type {Record<string, number>} */
  const grams = {};
  for (const f of srcFoods) for (const [u, g] of Object.entries(isObj(f.grams) ? f.grams : {})) if (!(u in grams)) grams[u] = g;
  const had = isObj(dstFood && dstFood.grams) ? /** @type {Record<string, number>} */ (/** @type {Food} */ (dstFood).grams) : {};
  const newGrams = block ? [] : Object.entries(grams).filter(([u]) => had[u] == null);
  if (newGrams.length) moved.push('weights');
  if (newGrams.length < Object.keys(grams).length) kept.push('weights');
  const moveStaple = note('staple', src.some(m => m.staple === true), dst.some(m => m.staple === true));
  const store = storeFrom(state, src);
  const moveStore = note('store', store.set, storeFrom(state, dst).set);
  /** @type {Record<string, { n: number, at: number }>} */
  const bought = {};
  if (purchases) for (const m of src) for (const [sid, v] of Object.entries(isObj(m.stores) ? m.stores : {})) {
    if (!v || !(v.n > 0)) continue;
    const cur = own(bought, sid);
    bought[sid] = { n: (cur ? cur.n : 0) + v.n, at: Math.max(cur ? cur.at : 0, v.at || 0) };
  }
  if (Object.keys(bought).length) moved.push('purchases');
  return { src, srcFoods, intoName, moved, kept, converts: food && (moveNut || newGrams.length > 0),
    cat, moveCat, nut, moveNut, newGrams, moveStaple, store, moveStore, bought };
}

/**
 * 照 planCarry 写：into 那一条写上带过去的（ensure：什么也不带也写，没有就新建——设别名时那一样的名字要稳定）、foods 那一条（没有就新建）；
 * 再按 clear 处理 from 那边：'all' 都清掉（设别名：以后按 into 算，留着的也用不上）；'moved' 只清带过去的（改名、旧的那一样没有食谱用了：
 * into 自己设了、没带过去的留在旧的上，不丢；foods 那一条只在营养、一个多重都带过去了才删）；'none' 不动（改名、旧的还有食谱用着：只是抄过去）
 * @param {State} state @param {Carry} p @param {unknown} into @param {number} now @param {'all' | 'moved' | 'none'} clear @param {boolean} [ensure]
 */
function applyCarry(state, p, into, now, clear, ensure = false) {
  const bought = Object.entries(p.bought);
  // into 那一条：它自己有 aliasOf 的（循环里最小的那个）changeIngredient 顺手断开
  if (ensure || p.moveCat || p.moveStaple || p.moveStore || bought.length) {
    changeIngredient(state, into, m => {
      if (p.moveCat) { m.categoryId = p.cat.id; m.categorySet = true; }
      if (p.moveStaple) m.staple = true;
      if (p.moveStore) m.storeId = p.store.id;
      for (const [sid, v] of bought) { const cur = own(m.stores, sid); m.stores[sid] = { ...(cur || {}), n: ((cur && cur.n) || 0) + v.n, at: Math.max((cur && cur.at) || 0, v.at) }; }
    }, now);
  }
  if (p.moveNut || p.newGrams.length) {
    const rec = foodBase(state, p.intoName, now);
    if (p.moveNut && p.nut) { rec.per = structuredClone(p.nut.per); rec.ref = p.nut.ref || null; delete rec.auto; }
    for (const [u, g] of p.newGrams) rec.grams[u] = g;
    writeRecord(state, 'foods', rec, now);
  }
  if (clear === 'none') return;
  const all = clear === 'all';
  if (all || ((p.moveNut || p.newGrams.length) && !p.kept.includes('nutrition') && !p.kept.includes('weights'))) {
    for (const f of p.srcFoods) state.data.foods[f.id] = /** @type {Food} */ (deletedRecord(f, now));
  }
  if (!all && !p.moveCat && !p.moveStaple && !p.moveStore) return;
  for (const m of p.src) patchMemory(state, m, x => {
    if (all || p.moveCat) { x.categoryId = null; delete x.categorySet; }
    if (all || p.moveStaple) delete x.staple;
    if (all || p.moveStore) delete x.storeId;
    if (all) x.stores = {};
  }, now);
}

/**
 * 设别名（「食材」面板的「加别名」是 aliasInto(选的, 这一样)，「合并到…」是 aliasInto(这一样, 选的)，改名以后问的是 aliasInto(旧的, 新的)）：
 * alias 变成 into 的别名。into 先走到头（aliasOf 写那一样的名字，不留「莲藕 → 藕片 → 藕」的链）；alias 的 canonical 已经是它 → 什么也不改（changed: false）；
 * 是同一样、into 走到头是 alias 自己（会成循环）→ 不让（reason 'loop'）。
 * alias 自己的设置（它的键那几条 memory、foods：分类、常备品、指定的商店、买过的次数、营养 / 指定、一个多重）**搬到** into 上 into 没设的那几样
 * （planCarry：into 设了的照 into 的；次数两边加起来；into 没有 foods 那一条就新建），再从 alias 上清掉（memory 去掉那几样、stores 清空，单位、uses、写法留着；
 * foods 软删除）；alias 自己的别名改成直接指着 into。**清单上还没买的跟着换**（和 setIngredientCategory 一样）：没删除的食材清单上、名字走别名经过 alias 的、
 * 要买 / 以后再说的东西，设上以后自动的分类（defaultsFor）变了的换成新的——「莲藕」并进「藕」就是说清单上那一行也在「藕」的分类里。
 * 在一次 ctx.mutate 里，撤销靠提示条
 * @param {State} state @param {unknown} alias @param {unknown} into @param {number} [now] @returns {AliasResult}
 */
export function aliasInto(state, alias, into, now = Date.now()) {
  /** @type {AliasResult} */
  const out = { ok: false, changed: false, reason: null, moved: [], kept: [], aliases: 0, converts: false, items: 0 };
  const aKey = ingredientKey(alias), iKey = canonicalKey(state, into);
  if (!aKey || !iKey) return { ...out, reason: 'empty' };
  if (aKey === iKey) return { ...out, reason: 'loop' };
  if (canonicalKey(state, alias) === iKey) return { ...out, ok: true };
  // 先都读好：设上以后 canonicalKey 就变了
  const deps = /** @type {Memory[]} */ (live(state, 'memory')).filter(m => aliasRecord(m) && ingredientKey(m.name) !== aKey && aliasWalk(state, m.name).path.slice(1).includes(aKey));
  // 清单上会跟着走的：名字走别名经过 alias 的（alias 自己、带说明的写法、它的别名），记下设上以前自动的分类
  const open = live(state, 'items').filter(it => openItem(it) && aliasWalk(state, it.name).path.includes(aKey)).flatMap(it => {
    const list = liveList(state, it.listId);
    return list && list.kind === 'grocery' ? [{ id: it.id, list, before: defaultsFor(state, list, it.name, null).categoryId || null }] : [];
  });
  const p = planCarry(state, aKey, into, { purchases: true, convert: true });
  applyCarry(state, p, into, now, 'all', true);
  const intoName = p.intoName;
  for (const d of deps) patchMemory(state, d, x => { x.aliasOf = intoName; x.aliasAt = aliasStamp(state, d.id, now); }, now);
  changeKey(state, nameHead(alias), m => { m.aliasOf = intoName; m.aliasAt = aliasStamp(state, memoryId(aKey), now); }, now);
  for (const o of open) {
    const it = own(state.data.items, o.id), to = defaultsFor(state, o.list, it.name, null).categoryId || null;
    if (to === o.before || (it.categoryId || null) === to) continue;
    writeRecord(state, 'items', { ...it, categoryId: to }, now);
    out.items++;
  }
  return { ...out, ok: true, changed: true, moved: p.moved, kept: p.kept, converts: p.converts, aliases: deps.length };
}

/**
 * 设别名之前先看（面板的确认框要说哪几样会并进来、哪几样照 into 的、带几个别名一起过来）：在一份拷贝上照 aliasInto 做一遍，不改数据
 * @param {State} state @param {unknown} alias @param {unknown} into @returns {AliasResult}
 */
export const aliasPreview = (state, alias, into) => aliasInto(/** @type {State} */ (structuredClone(state)), alias, into, Date.now());

/**
 * 拿掉别名：alias 变回独立的一样（aliasOf 去掉、aliasAt 盖新：合并时拿掉的要赢过更早的设上）。它自己什么设置也没有（设上时搬走了），按自动的算；
 * 搬过去的不搬回来（into 上的可能后来又改过）。不是别名 → false
 * @param {State} state @param {unknown} alias @param {number} [now]
 */
export function unalias(state, alias, now = Date.now()) {
  const k = ingredientKey(alias), m = k ? memoryOf(state, k) : null;
  if (!m || typeof m.aliasOf !== 'string') return false;
  patchMemory(state, m, x => { delete x.aliasOf; x.aliasAt = aliasStamp(state, m.id, now); }, now);
  return true;
}

// ---------- 在食谱里改名（2026-12-15：以前是「食谱」页左上角的「食材替换」） ----------
/**
 * 一样食材在食谱里的几种写法（面板「在食谱里改名」一节一种一行）：没删除的食谱里写的、是这一样的（canonicalKey 一样：带说明的「盐（腌料）」、
 * 别名「海盐」都算），normName 一样的算一种——改名就按它换（recipes.js 的 replacePreview）。[{ name：用得最多的写法, n：几道食谱 }]，用得多的在前
 * @param {State} state @param {unknown} name @param {Intl.Collator} [collator] @returns {{ name: string, n: number }[]}
 */
export function recipeSpellings(state, name, collator = collatorFor('zh-Hans')) {
  const key = canonicalKey(state, name);
  if (!key) return [];
  return ingredientNames(state, '', collator, { limit: Infinity }).filter(x => canonicalKey(state, x.name) === key);
}

/**
 * 改名会把哪几样设置带到新名字上（面板打字时说一句，不改数据）：moved 带过去的、kept 新名字自己设了照它的（和 renameIngredient 一样算）。
 * 只换写法（canonicalKey 一样）、新名字空着 → 都是 []
 * @param {State} state @param {unknown} from @param {unknown} to @returns {{ moved: AliasPart[], kept: AliasPart[] }}
 */
export function renamePreview(state, from, to) {
  const fromKey = canonicalKey(state, from), toKey = canonicalKey(state, to);
  if (!fromKey || !toKey || toKey === fromKey) return { moved: [], kept: [] };
  const p = planCarry(state, fromKey, to, { purchases: false, convert: false });
  return { moved: p.moved, kept: p.kept };
}

/**
 * 在食谱里改名（一样食材的面板）：recipes.js 的 replaceIngredient 把所有食谱里写的 from 换成 to，再把旧的那一样的设置带到新名字上
 * （planCarry：分类、营养 / 指定、一个多重、常备品、指定的商店，新名字没设的那几样；新名字是一样常吃的不带营养、一个多重：点了就改，没问过）。
 * 旧的那一样还有食谱用着（别的写法：「盐（腌料）」换成「海盐」，别的食谱里还有「盐」）→ 只抄过去，旧的照旧；没有了 → 搬过去（带过去的从旧的上清掉，
 * 新名字自己设了、没带过去的留在旧的上：不丢）。买过的次数不带：那是旧名字买的（设成别名时才加过去）。只换写法（canonicalKey 一样：「盐（腌料）」换成「盐」、
 * 别名「莲藕」换成「藕」）什么设置也不动。清单上的东西不改。一次 ctx.mutate，撤销靠提示条。
 * 返回 { recipes, rows, moved, kept, alias }：alias 是旧的那一样的名字——已经没有食谱用它、和新名字不是同一样时给，面板接着问要不要设成新名字的别名
 * （以后清单上写它也算成新的那一样）；不然 null
 * @param {State} state @param {unknown} from @param {unknown} to @param {number} [now]
 * @returns {{ recipes: number, rows: number, moved: AliasPart[], kept: AliasPart[], alias: string | null }}
 */
export function renameIngredient(state, from, to, now = Date.now()) {
  // 先读好：旧的那一样是哪个键、叫什么（canonical 的名字：「莲藕」是「藕」的别名时是「藕」）
  const fromKey = canonicalKey(state, from), oldName = headName(state, from);
  const r = replaceIngredient(state, from, to, now);
  /** @type {{ recipes: number, rows: number, moved: AliasPart[], kept: AliasPart[], alias: string | null }} */
  const out = { ...r, moved: [], kept: [], alias: null };
  if (!r.rows || !fromKey || canonicalKey(state, to) === fromKey) return out;
  const used = live(state, 'recipes').some(x => Array.isArray(x.ings) && x.ings.some((/** @type {any} */ g) => canonicalKey(state, g && g.name) === fromKey));
  const p = planCarry(state, fromKey, to, { purchases: false, convert: false });
  applyCarry(state, p, to, now, used ? 'none' : 'moved');
  return { ...out, moved: p.moved, kept: p.kept, alias: used ? null : oldName };
}

/**
 * 编辑页存了以后要问的（直接在编辑页把「火龙果」改成「红龙果」：改的只是字，设置还在旧名字上）：这次保存里改了名字的食材——同一行（key 一样）、
 * 写的名字换成了别的一样（canonicalKey 不一样；只换写法的不算），旧的那一样已经没有食谱用、又记着东西（ingredientRow 的 own：设置、加进过清单；
 * 或者清单上还有）。不记着什么的（打错了字马上改掉的）不问：设成别名也用不上。[{ alias：旧的那一样的名字（headName）, to：新写的名字 }]，
 * 一样只问一次，按食谱里的先后。before / after：存以前、存好的食材；state 是存好以后的
 * @param {State} state @param {unknown} before @param {unknown} after @returns {{ alias: string, to: string }[]}
 */
export function renamedInSave(state, before, after) {
  const was = new Map((Array.isArray(before) ? before : []).map((/** @type {any} */ g) => [g && g.key, str(g && g.name).trim()]));
  /** @type {{ alias: string, to: string }[]} */
  const out = [];
  const seen = new Set();
  for (const g of Array.isArray(after) ? after : []) {
    const from = was.get(g && g.key), to = str(g && g.name).trim();
    if (!from || !to || normName(from) === normName(to)) continue;
    const fk = canonicalKey(state, from);
    if (!fk || seen.has(fk) || fk === canonicalKey(state, to)) continue;
    seen.add(fk);
    if (live(state, 'recipes').some(r => Array.isArray(r.ings) && r.ings.some((/** @type {any} */ x) => canonicalKey(state, x && x.name) === fk))) continue;
    const row = ingredientRow(state, from);
    if (row && (row.own || row.items > 0)) out.push({ alias: headName(state, from), to });
  }
  return out;
}

export { canonicalKey, canonicalName };
