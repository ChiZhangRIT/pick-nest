// @ts-check
// memory：买过的东西（跨清单的习惯），每个 normName 一条，id = 'm_' + hash64(normName)。
//   加进清单时 recordUse（uses + 1、lastAt、最近一次的写法、kind）；勾成已买时 recordPurchase（这次的商店 n + 1）；
//   改分类、单位时 recordPrefs（下次同名的东西直接用，改成「未分类」也记得）。常去的商店 usualStore 按「买的次数」算：偶尔换一家买一次不改习惯。
//   输入联想 suggestions 也从这里来。常备品（staple：盐、油、生抽……）也记在这里，按名字，不分食谱：加食谱的食材时默认不勾。
// 第 20 步「一样食材」：分类、常备品、自己指定的商店（storeId）、买过的次数记在**食材的键**（ingredientKey：名字逗号、括号前面那段，
//   和第 15 步营养记的同一个键）那一条上——「鱼豆腐（切块）」「魚豆腐」是同一样，「设置 → 食材」里一行的分类和营养说的才是同一样。
//   单位、uses、写法照旧按写的整个名字。查一样设置一律「canonical 那一条设了的 → 写的这个名字自己那一条设了的（以前按整个名字记的，不迁移）→ 自动的」
//   （categoryChoice、storeChoice、isStaple），写一律写到 canonical 那一条。「设置 → 食材」一行说的是这一样所有的写法：canonical 那一条 →
//   别的写法上以前记的（ingredientMems，改得晚的在前；categoryFrom / storeFrom 对一组记录查），面板上写的才是食谱、清单实际用的。
//   第 21 步的别名走 canonicalKey / canonicalName，现在就是食材的键、写的名字。
//   kind：加进过食材清单的一直是 grocery（recordUse 不往回改：「设置 → 食材」靠它认哪些是食材）。联想只列加进过清单的（uses > 0）。
//   忘掉（core/ingredients.js 的 forgetIngredient）是软删除这一条；以后再记还是这一条，用删掉那条的 createdAt（change）。
// 写法和 items.js 一样：直接改传进来的 state（在 ctx.mutate 里调用），记录经过 writeRecord 盖时间。
import { normName, hash64, writeRecord } from './store.js';
import { own, isObj, str } from './util.js';
import { nameHead } from './nutrition.js';

/** @typedef {import('./store.js').State} State */
/** @typedef {import('./store.js').Memory} Memory */
/** @typedef {import('./store.js').ListKind} ListKind */

/** @param {unknown} name */
export const memoryId = name => 'm_' + hash64(normName(name));
const mems = (/** @type {State} */ s) => (isObj(s.data.memory) ? s.data.memory : {});

/** 这个名字的记录（没删除的）；没有 → null @param {State} state @param {unknown} name @returns {Memory | null} */
export function memoryOf(state, name) {
  if (!normName(name)) return null;
  const m = own(mems(state), memoryId(name));
  return m && !m.deleted ? m : null;
}

// ---------- 一样食材（第 20 步） ----------
/**
 * 食材的键：名字第一个逗号、顿号、括号、「/」前面那段（nutrition.js 的 nameHead；那段是空的用整个名字）的 normName。
 * 「鱼豆腐（切块）」「魚豆腐」「鱼豆腐, 切块」都是「鱼豆腐」：第 15 步的营养本来就按它记，分类、常备品也记在同一个键上，一行里说的才是同一样
 * @param {unknown} name
 */
export const ingredientKey = (name) => normName(nameHead(name));
/** 这一样食材的设置记在哪个键上：第 20 步就是食材的键（第 21 步多走别名） @param {State} state @param {unknown} name */
export const canonicalKey = (state, name) => ingredientKey(name);
/**
 * 显示用、加到清单用的名字：没走别名的就是写的名字（第 20 步都是）。括号里的不去掉：「猪肉（五花）」可能就是要买什么
 * @param {State} state @param {unknown} name
 */
export const canonicalName = (state, name) => str(name).trim();
/**
 * 自动认（对照表、食谱的组）时依次试哪几个名字：canonical 的名字 → 写的名字 → 写的名字逗号、括号前面那段（「藕（切片）」：一个字的「藕」只认整个名字）。
 * 一样的只试一次
 * @param {State} state @param {unknown} name @returns {string[]}
 */
export function autoNames(state, name) {
  const out = [], seen = new Set();
  for (const n of [canonicalName(state, name), str(name).trim(), nameHead(name)]) { const k = normName(n); if (k && !seen.has(k)) { seen.add(k); out.push(n); } }
  return out;
}
/** canonical 那一条记录上的 name（新建时用）：canonical 名字的 nameHead（「鱼豆腐（切块）」记在「鱼豆腐」上） @param {State} state @param {unknown} name */
const headName = (state, name) => nameHead(canonicalName(state, name));
/** canonical 那一条（没删除的）；没有 → null @param {State} state @param {unknown} name */
export const ingredientMemory = (state, name) => memoryOf(state, canonicalKey(state, name));

/**
 * 查一样设置从哪几条读，按先后：canonical 那一条、写的这个名字自己那一条（以前按整个名字记的「鸡蛋（散养）」，不迁移，只当后备）；同一条只算一次
 * @param {State} state @param {unknown} name @returns {Memory[]}
 */
function settingMems(state, name) {
  const a = ingredientMemory(state, name), b = memoryOf(state, name);
  return /** @type {Memory[]} */ ([a, b].filter((m, i, xs) => m && xs.indexOf(m) === i));
}
/**
 * 这一样的别的写法：键和它一样、不是 canonical 那一条的记录（没删除的）。「设置 → 食材」改分类、取消常备品、忘掉时一起清掉它们身上以前记的
 * @param {State} state @param {unknown} name @returns {Memory[]}
 */
export function variantMems(state, name) {
  const key = canonicalKey(state, name), cid = memoryId(key);
  if (!key) return [];
  return /** @type {Memory[]} */ (Object.values(mems(state)).filter(m => m && !m.deleted && m.id !== cid && canonicalKey(state, m.name) === key));
}
/**
 * 「设置 → 食材」一行（一样食材，不是某一个写法）的设置从哪几条读：canonical 那一条 → 别的写法那几条（改得晚的在前，一样按 id：每台设备一样）。
 * 食谱、清单是按写的名字查的（canonical → 写的名字自己那一条）：canonical 没设、只有「鸡蛋（散养）」上以前记着的，那几样实际用的就是它，
 * 面板上也得写着它——不然下拉框是「自动」，用户想去掉那个旧的分类，选「自动」根本不算改
 * @param {State} state @param {unknown} name @returns {Memory[]}
 */
export function ingredientMems(state, name) {
  const cm = ingredientMemory(state, name);
  const vs = variantMems(state, name).sort(newestFirst);
  return cm ? [cm, ...vs] : vs;
}
/** 别的写法那几条的先后：改得晚的在前，一样按 id（「设置 → 食材」的列表一次收好所有的写法，用同一个先后） @param {Memory} a @param {Memory} b */
export const newestFirst = (a, b) => (b.updatedAt || 0) - (a.updatedAt || 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * 几条记录里（按先后）记住的分类：第一个选过的（categorySet；选了「未分类」也是选过：id 是 null）→ { id, set: true }；
 * 都没选过 → { id：第一个旧版（还没有 categorySet 时）记下的分类或 null, set: false }
 * @param {Memory[]} ms @returns {{ id: string | null, set: boolean }}
 */
export function categoryFrom(ms) {
  const m = ms.find(x => x.categorySet === true);
  if (m) return { id: m.categoryId || null, set: true };
  const old = ms.find(x => x.categoryId);
  return { id: old ? old.categoryId : null, set: false };
}
/**
 * 记住的分类：canonical 那一条 → 写的名字自己那一条（categoryFrom）
 * @param {State} state @param {unknown} name @returns {{ id: string | null, set: boolean }}
 */
export const categoryChoice = (state, name) => categoryFrom(settingMems(state, name));

/** 能默认选上的商店：在、没删除、没归档 @param {State} state @param {unknown} id */
function pickable(state, id) {
  const s = typeof id === 'string' ? own(isObj(state.data.stores) ? state.data.stores : {}, id) : null;
  return !!s && !s.deleted && !s.archived;
}
/**
 * 按买过的次数常去的商店：n 最多的，一样多取最近买的（at 新的），再一样按 id（每台设备一样）。跳过已删除、已归档、不存在的商店
 * @param {State} state @param {Memory | null | undefined} mem @returns {string | null}
 */
function countedStore(state, mem) {
  if (!mem || !isObj(mem.stores)) return null;
  let best = null, bn = 0, bat = -1;
  for (const [id, v] of Object.entries(mem.stores)) {
    if (!pickable(state, id) || !v || !(v.n > 0)) continue;
    if (v.n > bn || (v.n === bn && (v.at > bat || (v.at === bat && best !== null && id < best)))) { best = id; bn = v.n; bat = v.at; }
  }
  return best;
}
/**
 * 常去的商店：自己指定的（storeId，第 20 步；删掉、归档了不算）→ 按买的次数（countedStore：偶尔换一家买一次不改习惯）。没有 → null
 * @param {State} state @param {Memory | null | undefined} mem
 * @returns {string | null}
 */
export function usualStore(state, mem) {
  if (!mem) return null;
  return pickable(state, mem.storeId) ? /** @type {string} */ (mem.storeId) : countedStore(state, mem);
}
/**
 * 几条记录里（按先后）新加时用哪家店：第一个自己指定的（没删除、没归档）→ { id, set: true }；再按买过的次数（countedFrom）→ { id, set: false }；
 * 都没有 → { id: null, set: false }（清单的默认商店由 items.js 的 defaultsFor 接着找）
 * @param {State} state @param {Memory[]} ms @returns {{ id: string | null, set: boolean }}
 */
export function storeFrom(state, ms) {
  for (const m of ms) if (pickable(state, m.storeId)) return { id: /** @type {string} */ (m.storeId), set: true };
  return { id: countedFrom(state, ms), set: false };
}
/** 几条记录里（按先后）第一个按买过的次数有常去的商店的（不看自己指定的）；没有 → null @param {State} state @param {Memory[]} ms */
export function countedFrom(state, ms) {
  for (const m of ms) { const id = countedStore(state, m); if (id) return id; }
  return null;
}
/**
 * 这一样东西新加时用哪家店：canonical 那一条 → 写的名字自己那一条（storeFrom）
 * @param {State} state @param {unknown} name @returns {{ id: string | null, set: boolean }}
 */
export const storeChoice = (state, name) => storeFrom(state, settingMems(state, name));
/** 按买过的次数常去的商店（不看自己指定的；先 canonical 那一条）：「设置 → 食材」的「自动（按买过的：H Mart）」写它；没有 → null @param {State} state @param {unknown} name */
export const purchasedStore = (state, name) => countedFrom(state, settingMems(state, name));

/**
 * 改一条记录：没有就从头开始一条（writeRecord 保证修改时间比删除新）。删掉的（「设置 → 食材」里忘掉的）再记还是这一条：
 * 从空的开始，但用删掉那条的 createdAt——从头建的话 createdAt 不一样，合并会把另一台设备上还没忘掉的那条的设置补回来（和 foods 的 ingredientRecord 一样）
 * @param {State} state @param {string} name @param {ListKind | null} kind @param {(m: Record<string, any>) => void} fn @param {number} now
 */
function change(state, name, kind, fn, now) {
  if (!normName(name)) return null;
  const id = memoryId(name), prev = own(mems(state), id);
  const born = prev && Number(prev.createdAt) >= 0 ? Number(prev.createdAt) : now;
  const m = prev && !prev.deleted ? structuredClone(prev)
    : { id, name, kind: kind || 'grocery', categoryId: null, unit: '', qty: null, stores: {}, uses: 0, lastAt: 0, createdAt: born };
  fn(m);
  return /** @type {Memory} */ (writeRecord(state, 'memory', m, now));
}
/**
 * 改这一样食材 canonical 的那一条（「设置 → 食材」）：没有就新建（kind 'grocery'、uses 0：只是记住了设置，不算买过）。值没变不盖新时间
 * @param {State} state @param {unknown} name @param {(m: Record<string, any>) => void} fn @param {number} [now]
 */
export const changeIngredient = (state, name, fn, now = Date.now()) => change(state, headName(state, name), 'grocery', fn, now);
/** 直接改一条已有的记录（别的写法那几条：键不一定是现在的名字算出来的） @param {State} state @param {Memory} m @param {(m: Record<string, any>) => void} fn @param {number} now */
export function patchMemory(state, m, fn, now) {
  const x = structuredClone(m);
  fn(x);
  return /** @type {Memory} */ (writeRecord(state, 'memory', x, now));
}

/**
 * 加进清单（新加或恢复）时：uses + 1、lastAt、最近一次的写法、清单的类型（写的名字那一条：联想跟着写法）。
 * kind 加进过食材清单的一直是 grocery（第 20 步）：「设置 → 食材」靠它认哪些是食材，「水」在一般清单上又加了一次就从那一页上消失的话，
 * 它的分类、商店还在用，却找不到、改不了
 * @param {State} state @param {string} name @param {ListKind} kind @param {number} [now]
 */
export function recordUse(state, name, kind, now = Date.now()) {
  return change(state, str(name).trim(), kind, m => { m.uses = (m.uses || 0) + 1; m.lastAt = now; m.name = str(name).trim(); if (m.kind !== 'grocery') m.kind = kind; }, now);
}

/**
 * 勾成已买：这次的商店 n + 1、at 更新；没指定商店不计。记在这一样食材 canonical 的那一条上（「按买过的」是这一样东西在哪买：
 * 「鸡蛋（散养）」「鸡蛋」都算）
 * @param {State} state @param {string} name @param {string | null} storeId @param {ListKind} kind @param {number} [now]
 */
export function recordPurchase(state, name, storeId, kind, now = Date.now()) {
  if (!storeId) return null;
  return change(state, headName(state, name), kind, m => { const cur = own(m.stores, storeId); m.stores[storeId] = { ...(cur || {}), n: ((cur && cur.n) || 0) + 1, at: now }; }, now);
}

/**
 * 取消刚才那次购买（点错了又点回来；什么时候算「刚才」由 items.js 的 UNTICK_MS 定）：n - 1，减到 0 就去掉，不然点两下就多算一次。
 * at 不动（不知道上一次是什么时候）。从 canonical 那一条减；那里没有这一家（第 20 步以前记在写的名字上的）从写的名字那一条减
 * @param {State} state @param {string} name @param {string | null} storeId @param {number} [now]
 */
export function unrecordPurchase(state, name, storeId, now = Date.now()) {
  if (!storeId) return null;
  const m = settingMems(state, name).find(x => own(x.stores, storeId) && x.stores[storeId].n > 0);
  if (!m) return null;
  return patchMemory(state, m, x => { const n = x.stores[storeId].n - 1; if (n > 0) x.stores[storeId] = { ...x.stores[storeId], n }; else delete x.stores[storeId]; }, now);
}

/**
 * 改了分类、单位：记下来，下次同名的东西直接用。只记给了的键（prefs 里没有 unit 就不动单位）。
 * 分类记一个 categorySet：改成「未分类」（categoryId 是 null）和「没改过」（也是 null）要分得开，不然分错的又猜回来。
 * 分类记在这一样食材 canonical 的那一条（食谱里、「设置 → 食材」都按它），单位记在写的名字那一条（「藕片 1 袋」「藕 2 节」）。
 * 返回写的名字那一条（只改了分类时是 canonical 那一条）
 * @param {State} state @param {string} name @param {ListKind} kind @param {{ categoryId?: string | null, unit?: string }} prefs @param {number} [now]
 */
export function recordPrefs(state, name, kind, prefs, now = Date.now()) {
  let out = null;
  if ('categoryId' in prefs) out = change(state, headName(state, name), kind, m => { m.categoryId = prefs.categoryId || null; m.categorySet = true; }, now);
  if ('unit' in prefs) out = change(state, name, kind, m => { m.unit = str(prefs.unit).trim(); }, now);
  return out;
}

/** 这个名字是不是常备品：canonical 那一条或写的名字自己那一条标过 staple @param {State} state @param {unknown} name */
export const isStaple = (state, name) => settingMems(state, name).some(m => m.staple === true);

/**
 * 标 / 取消常备品（「加到清单」面板里每一行的「常备品」、「设置 → 食材」）：按这一样食材记，以后所有食谱、计划都认。取消就去掉这个键（没标过的记录上没有它）。
 * 标在 canonical 那一条上（还没有就新建一条，uses 是 0：只是记住了，不算买过）；取消时 canonical、这一样别的写法（写的名字自己那一条也是）上标着的都去掉
 * ——不然查法的后备又把它算成常备品；写的这个名字查出来不是常备品也照样去掉：「设置 → 食材」那一行看的是所有写法（ingredientMems），
 * 「鸡蛋」那一行亮着是因为「鸡蛋（散养）」上以前标过。值没变不盖新时间
 * @param {State} state @param {string} name @param {boolean} on @param {number} [now]
 */
export function setStaple(state, name, on, now = Date.now()) {
  const nm = str(name).trim();
  if (!normName(nm)) return null;
  if (on) return isStaple(state, nm) ? ingredientMemory(state, nm) : change(state, headName(state, nm), 'grocery', m => { m.staple = true; }, now);
  for (const m of new Set([...settingMems(state, nm), ...variantMems(state, nm)])) if (m.staple === true) patchMemory(state, m, x => { delete x.staple; }, now);
  return ingredientMemory(state, nm);
}

/**
 * @typedef {object} Suggestion
 * @property {string} id         memory 的 id
 * @property {string} name       最近一次的写法
 * @property {string | null} storeId  常去的商店（这一样食材的：自己指定的 → 按买过的）
 * @property {boolean} inList    已经是这张清单上「要买」的（没删除）
 */

/**
 * 打字时的联想：从加过的东西（所有清单）里找。名字开头就对上的排在中间对上的前面；再按加过的次数、最近加的时间。空的 → 没有。
 * 只列加进过清单的（uses > 0）：只记着设置的那几条（常备品、「设置 → 食材」里改的、按食材的键记的次数）名字是括号前面那段，
 * 买过「鸡蛋（散养）」以后打「鸡」不该冒出一个从来没打过的「鸡蛋」
 * @param {State} state @param {string} listId @param {unknown} query @param {{ limit?: number }} [opts]
 * @returns {Suggestion[]}
 */
export function suggestions(state, listId, query, { limit = 8 } = {}) {
  const q = normName(query);
  if (!q) return [];
  const need = new Set();
  for (const it of Object.values(isObj(state.data.items) ? state.data.items : {})) if (it && !it.deleted && it.listId === listId && it.status === 'need') need.add(normName(it.name));
  /** @type {{ m: Memory, key: string, rank: number }[]} */
  const hits = [];
  for (const m of Object.values(mems(state))) {
    if (!m || m.deleted || !(m.uses > 0)) continue;
    const key = normName(m.name);
    if (!key) continue;
    const rank = key.startsWith(q) ? 0 : key.includes(q) ? 1 : -1;
    if (rank >= 0) hits.push({ m, key, rank });
  }
  hits.sort((a, b) => a.rank - b.rank || b.m.uses - a.m.uses || b.m.lastAt - a.m.lastAt || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return hits.slice(0, Math.max(0, limit)).map(({ m, key }) => ({ id: m.id, name: m.name, storeId: storeChoice(state, m.name).id, inList: need.has(key) }));
}
