// @ts-check
// 食谱（第二版）：粘贴一整段食材拆成一行一样（parseIngredients）、按人数换算（scaleIngredients）、「食谱」页的搜索（searchRecipes）、
// 用到某样食材的食谱（recipesUsing：快速添加时的联想）、新建 / 改（validateRecipe、saveRecipe）、删除（deleteRecipe，软删除）、
// 「加到清单」面板里的每一行（recipeLines：常备品、可选的默认不勾，清单上已有的写出来）和确认（addRecipeToList → items.js 的 addNeeds）。
// 写法和 items.js 一样：操作函数直接改传进来的 state（页面在 ctx.mutate 里调用），记录经过 writeRecord / deletedRecord。
// 确定性的规则，不用 AI：粘贴的食材拆不出来就整段当名字（宁可不认，也不认错），加进去以后还能改。
// 第 11 步：标签（菜系、风格；预设存键、tagLabel 显示；tagChoices、usedTags、筛选在 searchRecipes 的 tags；管理标签：改名 / 合并、删除（预设删掉 = 藏起来，能恢复））、食材的默认顺序（ingredientGroup、sortIngredients、placeIngredients；
//   第 20 步起没手动排过的一律跟着现在的分类排：orderedIngredients）、
// 重复的食材（duplicateOf、mergeIngredient）、食材替换（ingredientNames、replacePreview、replaceDuplicates、replaceIngredient）。
// 第 12 步：成品图 photo（{ sha256, mime, w, h, bytes }）跟着 saveRecipe 存，给了才改；图片本身不在这里（core/blobStore.js、core/photo.js）。
import { normName, writeRecord, deletedRecord, newId, live, homeLists, itemId, normalizeTags, normalizePhoto, TAG_GROUPS, GROCERY_CATEGORIES,
  RECIPE_TAG_PRESETS, isPresetTag, presetTagKey, tagId, tagTexts, setSetting, hash64 } from './store.js';
import { STRINGS as RECIPE_STRINGS } from '../strings/recipes.js';
import { own, isObj, str, safeKey } from './util.js';
import { parseQuickAdd, readQty, isRecipeUnit, qtyLabel, QTY_MAX } from './parse.js';
import { searchTerms } from './search.js';
import { collatorFor } from './group.js';
import { catalogSys } from './catalog.js';
import { liveList, addNeeds, totalLabel, needsOf, NEED_MAX } from './items.js';
import { isStaple, setStaple, categoryChoice, canonicalKey, canonicalName, autoNames } from './memory.js';
import { readNutrition, hasNutrition } from './foods.js';

/** @typedef {import('./store.js').State} State */
/** @typedef {import('./store.js').Recipe} Recipe */
/** @typedef {import('./store.js').Ingredient} Ingredient */
/** @typedef {import('./store.js').Item} Item */
/** @typedef {import('./store.js').List} List */
/** @typedef {import('./store.js').Translate} Translate */

/** 几人份最多写到多少（再多多半是写错了，比如把克数写进来） */
export const SERVINGS_MAX = 99;

const col = (/** @type {State} */ s) => (isObj(own(s.data, 'recipes')) ? s.data.recipes : {});
/** 没删除的食谱；没有 → null @param {State} state @param {unknown} id @returns {Recipe | null} */
export function liveRecipe(state, id) {
  const r = typeof id === 'string' ? own(col(state), id) : null;
  return r && !r.deleted ? r : null;
}
/** 食谱的显示名：写的名字 → 「未命名食谱」 @param {Recipe} r @param {Translate} t */
export const recipeName = (r, t) => str(r && r.name).trim() || t('rcp.untitled');

// ---------- 粘贴食材 ----------
// 表情（小红书的笔记里到处都是）：「✅食材：」「✨用料✨」「💡做法：」「🥩五花肉 500g」「1️⃣ 鸡蛋 2个」「▪️牛腩」……每一行先把表情换成空格再拆：
// 开头的就和列表符号一样去掉了，标题、「做法」照样认得出来。名字里留着表情的话，和清单上的「五花肉」、常备品、用到它的食谱都对不上
// （normName 不去表情），加到清单还会多出一条「🥩五花肉」。连着的变体选择符（U+FE0F）、零宽连接（👩‍🍳）、肤色、旗帜、按键数字（1️⃣、写反了的 1⃣️）一起去掉
const PICTO = /(?:[0-9#*]\uFE0F?\u20E3|[\p{Extended_Pictographic}\p{Emoji_Modifier}\p{Regional_Indicator}\uFE0E\uFE0F\u200D\u20E3\u{E0020}-\u{E007F}])+/gu;
// 开头的「食材：」「【调料】」「Ingredients:」这类（后面要跟冒号、空白或者结束：「调料包 1 个」是一样东西）
const HEAD_WORDS = '(?:食材|用料|配料|材料|主料|辅料|调料|调味料|ingredients?)(?:清单|表)?';
const HEAD = new RegExp('^\\s*(?:[【\\[（(]\\s*' + HEAD_WORDS + '\\s*[】\\]）)]\\s*[:：]?\\s*|' + HEAD_WORDS + '\\s*(?:[:：]\\s*|\\s+|$))', 'i');
// 到了「做法」「步骤」这一行，后面就不是食材了（整篇笔记贴进来时，做法不要拆成一堆「食材」）
const STOP = /^[\s【\[（(#]*(?:做法|步骤|制作方法|制作步骤|烹饪步骤|烹饪方法|方法|instructions?|directions?|method|steps?)\s*\d*[\s】\]）)]*(?:[:：]|$)/i;
// 序号和列表符号：「1.」「1、」「(1)」「①」「-」「•」「·」「★」……；「1.5斤」的「1.」不是序号（表情在这之前已经换成空格了）
const BULLET = /^\s*(?:\d{1,2}[.、)）](?!\d)|[（(]\d{1,2}[）)]|[①-⑳❶-❿]|[-–—•·*●○▪◦✓✔☐□▶►★☆◆◇▸▹※])\s*/;
const stripBullets = (/** @type {string} */ s) => { for (let i = 0; i < 3; i++) s = s.replace(BULLET, ''); return s; };
// 不算数量的说法：写进备注
const VAGUE = ['适量', '少许', '若干', '少量', '适当', '一些', '酌量', '些许', '一小撮', '一点点', '一点', 'to taste', 'as needed'];
const VAGUE_RE = VAGUE.map(v => v.replace(/ /g, '\\s+')).join('|');
const VAGUE_END = new RegExp('^(.*?)\\s*(' + VAGUE_RE + ')$', 'i');
const VAGUE_START = new RegExp('^(' + VAGUE_RE + ')\\s*(.+)$', 'i');
const OPTIONAL = /^(?:可选|可不放|可省略|可加可不加|选用|optional)$/i;
const CJK = /[㐀-鿿豈-﫿]/;
const PAREN = /[（(]([^（）()]*)[）)]/g;
// 一行里的几样：「、」「，」「；」「｜」；有汉字的行英文逗号也算，「柠檬汁 15ml / 蜂蜜 10g」的斜杠后面是汉字时也算（「250ml / 1杯」是同一样的两种写法，不拆）
const SPLIT_CJK = /[、，；;,｜|]|\s+[/／]\s*(?=[㐀-鿿豈-﫿])/;
const SPLIT_LATIN = /[、，；;｜|]/;
// 空格隔开的几样：「约」「每」这种开头的是左边那样的补充（左边写了数量时放进括号当备注），「各」开头的是左边那几样共用的数量
const APPROX_NEXT = /^(?:约|大约|共|每|左右)/;
const EACH_NEXT = /^各/;
// 一整个空格隔开的词就是「适量」「to taste」这种：它不是一样食材，是左边那样的用量
const VAGUE_ONLY = new RegExp('^(?:' + VAGUE_RE + ')$', 'i');
// 单独一个「约」「大约」：后面那个词才是它说的用量（「鸡翅 8 个 约 400g」），先连成一个「约400g」
const APPROX_ALONE = /^(?:约|大约|共|每)$/;
// 写在用量后面的处理方法（「葱 1 根 切段」「大蒜 3 瓣 拍碎」）：是左边那样的备注，不是一样食材。只认这些固定的说法——
// 「切达芝士」也是「切」开头的
const PREP = /^(?:切(?:成)?(?:小|大|薄|厚|细|粗)?[段块丝片末丁碎条圈花半粒]|拍(?:碎|扁|松)|剁(?:碎|末|蓉|成末)|去(?:骨|皮|籽|核|壳|蒂|头|筋|根|虾线)|打散|洗净|泡(?:发|软)|焯水|备用|剥(?:皮|壳)|磨(?:碎|粉)|擦丝|撕(?:碎|开)|掰(?:开|碎))$/;
// 单独的连接词（「淀粉 1 勺 加 水 2 勺」「葱 和 姜」）：前后是两样，它自己不是一样
const JOINER = /^(?:加|和|与|與|及|以及|还有|還有|跟|[+＋&])$/;
// 认不出的用量（「一小把」「几颗」「小半碗」「两三个」）：左边还没写数量时接着左边——整段当名字（不猜），不要拆出一样叫「几颗」的。
// 不认「千」「百」开头的（千张、百叶是食材），去掉前面的数字和大小以后要正好是一个单位（小葱、大米、八角都不算）
const ROUGH_QTY = /^(?:[一二两三四五六七八九十几半]+[小大]?|[小大]半?)(.+)$/;
const roughQty = (/** @type {string} */ w) => { const m = ROUGH_QTY.exec(w); return !!m && isRecipeUnit(m[1]); };
// 连着写的「鸡翅8个约400g」：「约…」也是补充；「牛奶 250ml / 1杯」斜杠后面是同一样的另一种写法
const APPROX = /(?:大约|约)\s*\d|\s[/／]\s*\d/;
const trimPunct = (/** @type {string} */ s) => s.replace(/^[\s。.!！~～]+|[\s。.!！~～]+$/g, '');
const asRecipe = { kind: 'grocery', recipe: true };

/**
 * @typedef {{ name: string, qty: number | null, unit: string, note: string, optional: boolean }} ParsedIng
 * qty：null = 没写数量（「适量」「少许」在 note 里）；unit 是原文的写法；optional：写了「可选」「optional」
 */

/**
 * 一段（一样食材）→ ParsedIng；什么也没有 → null。each：名字结尾是「各」（「生抽、老抽各1勺」「葱、姜各适量」）；
 * vague：数量是「适量」这种时的原话（没有数量才有）
 * @param {string} seg @param {boolean} cjkLine
 */
function parseSegment(seg, cjkLine) {
  let s = trimPunct(seg.replace(HEAD, ''));
  if (!s || s.startsWith('#') || !/[\p{L}\p{N}]/u.test(s)) return null;      // 话题标签、只有标点 / 表情的
  const notes = [];
  let optional = false;
  // 括号里的是补充：「五花肉 500g（带皮）」「生抽2勺(约30ml)」；「（可选）」是可选
  s = s.replace(PAREN, (m, inner) => {
    const x = inner.trim();
    if (OPTIONAL.test(x)) optional = true; else if (x) notes.push(x);
    return ' ';
  }).replace(/\s+/g, ' ').trim();
  // 英文的逗号后面多半是怎么处理（「1 onion, diced」）：当备注
  if (!cjkLine && s.includes(',')) { const i = s.indexOf(','); notes.push(s.slice(i + 1).trim()); s = s.slice(0, i).trim(); }
  // 「鸡翅8个约400g」「牛奶 250ml / 1杯」：左边已经是数量 + 单位，「约400g」「1杯」进备注（不然认成 400 g、名字是「鸡翅8个约」）
  const ax = APPROX.exec(s);
  if (ax && ax.index > 0) {
    const left = s.slice(0, ax.index).trim(), lp = parseQuickAdd(left, asRecipe);
    if (lp.qty != null && lp.name !== left) { notes.push(s.slice(ax.index).replace(/^\s*[/／]\s*/, '').trim()); s = left; }
  }
  let vague = '';
  let m = VAGUE_END.exec(s);
  if (m && m[1].trim()) { vague = m[2]; s = m[1]; }
  else if ((m = VAGUE_START.exec(s))) { vague = m[1]; s = m[2]; }
  if (vague) s = s.replace(/[\s:：]+$/, '');                                   // 「盐：适量」的冒号不是名字
  s = trimPunct(s);
  if (!s) return null;
  const p = parseQuickAdd(s, asRecipe);
  let name = p.name, each = false;
  if ((p.qty != null || vague) && /.各$/.test(name)) { name = name.slice(0, -1).replace(/[\s:：]+$/, ''); each = true; }
  if (!name) return null;
  return { name, qty: p.qty, unit: p.unit, note: [vague, ...notes].filter(Boolean).join(' '), optional, each, vague: p.qty == null ? vague : '' };
}

/** 这个词自己就是一个数量（「500」「500g」「两个」「半斤」「1/4」），可以接在一样东西的名字后面 @param {string} tok */
const qtyTok = (tok) => { const p = parseQuickAdd('料 ' + tok, asRecipe); return p.qty != null && p.name === '料'; };
/** 还没有名字：只有数量、单位、「适量」（「3」「3 个」「两个」）——后面的词是它的名字（「3 个 鸡蛋」） @param {string} s */
const nameless = (s) => VAGUE_ONLY.test(s) || s.split(' ').every(x => /^[\d./]+$/.test(x) || isRecipeUnit(x) || qtyTok(x));
const LATIN_END = /[A-Za-z]$/, LATIN_START = /^[A-Za-z]/, WORD_START = /^[\p{L}]/u;

/**
 * 一行汉字的里面再按空格拆：每个空格都能拆（「葱 姜 蒜」是三样，「五花肉 500 葱 2 姜 3」是三样、数量是各自后面的数字），
 * 只有接着左边那样的词不拆——左边还没写数量时它的数量（「五花肉 500」「鸡蛋 两个」）、左边那个数量的单位（「鸡蛋 3 个」）、
 * 带分数的后一半（「面粉 1 1/2 杯」）、「适量」「少许」、「约」「各」开头的补充、括号这种不是字开头的；左边还只有数量（「3 个 鸡蛋」）；
 * 两个英文词中间（「chicken breast」：一行里有汉字，英文的名字也照样是一个）。左边写了数量以后又是数字开头的，是下一样（「五花肉 500g 2 个 鸡蛋」）。
 * 「可选」「optional」、用量后面的处理方法（「切段」「拍碎」）放进左边那样的括号（可选 / 备注）；单独的「加」「和」只是隔开两样；
 * 左边还没认出数量时，认不出的用量（「2-3 个」「一小把」「几颗」）也接着左边，整段当名字（不猜，也不拆出一样叫「个」「几颗」的）
 * @param {string} seg
 */
function splitSpaces(seg) {
  const toks = seg.split(/\s+/).filter(Boolean);
  // 「to taste」「as needed」是两个词的一个说法：先连起来，不然 to 会被当成一样
  for (let i = 0; i < toks.length - 1; i++) if (VAGUE_ONLY.test(toks[i] + ' ' + toks[i + 1])) toks.splice(i, 2, toks[i] + ' ' + toks[i + 1]);
  // 「约 400g」「约 400 g」：连成「约400g」，下面整个放进左边的括号（不然「约」进了备注、400g 成了下一样）
  for (let i = 0; i < toks.length - 1; i++) {
    if (!APPROX_ALONE.test(toks[i])) continue;
    let x = toks[i] + toks[i + 1], n = 2;
    if (/\d$/.test(x) && i + 2 < toks.length && isRecipeUnit(toks[i + 2])) { x += toks[i + 2]; n = 3; }
    toks.splice(i, n, x);
  }
  const out = [];
  let cur = '';
  for (const tok of toks) {
    if (!cur) { if (!JOINER.test(tok)) cur = tok; continue; }
    const bare = cur.replace(PAREN, ' ').replace(/\s+/g, ' ').trim();       // 括号里的备注不影响认数量：「五花肉 500g（带皮）」
    const p = parseQuickAdd(bare, asRecipe);
    const hasQty = p.qty != null && p.name !== bare;
    const vm = !hasQty ? VAGUE_END.exec(bare) : null;
    const vague = !!(vm && vm[1].trim());
    // 认的时候看去掉括号的：「适量（可选）」也是「适量」
    const word = tok.replace(PAREN, '').trim();
    const parens = (tok.match(PAREN) || []).join('');
    let join = true;
    if (JOINER.test(tok)) { out.push(cur); cur = ''; continue; }                              // 「淀粉 1 勺 加 水 2 勺」
    if (word && (OPTIONAL.test(word) || PREP.test(word))) { cur += '（' + word + '）' + parens; continue; }   // 「香菜 可选」「葱 1 根 切段」
    if (nameless(bare)) join = true;
    else if (VAGUE_ONLY.test(word)) join = true;                                               // 「盐 适量」「盐 适量（可选）」
    else if (hasQty && !p.unit && /^\d+\/\d+$/.test(tok) && /(?:^|\s)\d+$/.test(bare)) join = true;   // 「面粉 1 1/2 杯」
    else if (hasQty && !p.unit && word && isRecipeUnit(word)) join = true;                     // 「鸡蛋 3 个」
    else if (!hasQty && !vague && word && qtyTok(word)) join = true;                           // 「五花肉 500」
    else if (!hasQty && !vague && word && (isRecipeUnit(word) || roughQty(word))) join = true; // 「鸡蛋 2-3 个」「花椒 一小把」：整段当名字
    else if (EACH_NEXT.test(tok)) join = true;                                                 // 「葱 姜 各适量」
    // 「猪蹄 2只 约1kg」：后面的「约1kg」是补充，放进括号（parseSegment 当备注），不然数量会认成 1 kg
    else if (APPROX_NEXT.test(tok)) { if (hasQty || vague) { cur += '（' + tok + '）'; continue; } }
    else if (hasQty && /^\d/.test(tok)) join = false;                                         // 数字开头的下一样
    else if (WORD_START.test(tok)) join = LATIN_END.test(bare) && LATIN_START.test(tok);
    if (join) cur += ' ' + tok;
    else { out.push(cur); cur = tok; }
  }
  if (cur) out.push(cur);
  return out;
}

/**
 * 粘贴的一整段食材 → 一行一样。表情先换成空格；按换行拆，一行里再按「、」「，」「；」「｜」拆（有汉字的行英文逗号、后面是汉字的「 / 」也算；
 * 英文的行逗号后面当备注），有汉字的行里「五花肉500g 冰糖20g」这样空格隔开的几样也拆开；去掉开头的「食材：」「主料」「【调料】」、
 * 序号（「1.」「1、」「①」「-」「•」）；每段用 parseQuickAdd（食材清单的规则，多认食谱的单位：勺、两、cup……）拆出数量和单位；
 * 「适量」「少许」「若干」「一点」不算数量，写进备注；括号里的、连着写的「约400g」写进备注（「可选」是可选）。
 * 「葱、姜、蒜 适量」「生抽、老抽各1勺」：写了「适量」/「各…」的那一段，也给紧挨在它前面、什么也没写的几段（往前到写了数量或备注的就停）。
 * 到了「做法」「步骤」那一行就停。拆不出数量就整段当名字（不猜）；空的、只有标点和表情的、#话题 扔掉
 * @param {unknown} text
 * @returns {ParsedIng[]}
 */
export function parseIngredients(text) {
  /** @type {ParsedIng[]} */
  const out = [];
  for (const raw of str(text).split(/\r?\n/)) {
    let line = raw.replace(PICTO, ' ').trim();
    if (STOP.test(stripBullets(line))) break;
    for (let i = 0; i < 3; i++) line = line.replace(BULLET, '').replace(HEAD, '');
    if (!line) continue;
    const cjk = CJK.test(line);
    const segs = line.split(cjk ? SPLIT_CJK : SPLIT_LATIN).flatMap(x => (cjk ? splitSpaces(x.trim()) : [x.trim()]));
    /** @type {any[]} */
    const got = segs.map(x => parseSegment(x.replace(BULLET, ''), cjk)).filter(Boolean);
    // 往前给：「生抽、老抽各1勺，蚝油1勺，盐少许」的生抽是 1 勺（不是后面盐的「少许」），「葱、姜、蒜 适量，盐 1小勺」的葱、姜是适量
    got.forEach((g, i) => {
      const share = g.each && g.qty != null;
      if (!share && !g.vague) return;
      for (let j = i - 1; j >= 0 && got[j].qty == null && !got[j].note; j--) {
        if (share) { got[j].qty = g.qty; got[j].unit = g.unit; } else got[j].note = g.vague;
      }
    });
    for (const g of got) out.push({ name: g.name, qty: g.qty, unit: g.unit, note: g.note, optional: g.optional });
    if (out.length >= 200) break;
  }
  return out.slice(0, 200);
}

// ---------- 按人数换算 ----------
/**
 * 用量按人数换算：qty × servings / recipe.servings（太小的至少 0.01）；qty 是 null 的、食谱没写人数的、servings 不对的原样。
 * 只去掉浮点的零头（六位小数），不在这里按两位四舍五入：每道菜各记一份，加起来才显示（qtyParts / qtyLabel 再四舍五入）——
 * 3 人份的炒饭（洋葱 1 个）做三天、每天 1 人份，先各自四舍五入成 0.33 再相加就是「0.99 个」
 * 换算出来的可以超过 9999（那是输入框的上限：2000 ml 水 2 人份 → 10 人份就是 10000 ml），只在 NEED_MAX 封顶（防写坏的数据）
 * @param {{ servings: number | null, ings: Ingredient[] }} recipe @param {unknown} servings
 * @returns {Ingredient[]}
 */
export function scaleIngredients(recipe, servings) {
  const base = recipe && recipe.servings;
  const want = typeof servings === 'number' && Number.isFinite(servings) && servings > 0 ? servings : null;
  const f = base && base > 0 && want ? want / base : 1;
  return ((recipe && recipe.ings) || []).map(g => ({ ...g, qty: g.qty == null ? null : f === 1 ? g.qty : Math.min(NEED_MAX, Math.max(0.01, Math.round(g.qty * f * 1e6) / 1e6)) }));
}

// ---------- 搜索、联想 ----------
/** @param {Intl.Collator} collator */
const byRecipeName = (collator) => (/** @type {Recipe} */ a, /** @type {Recipe} */ b) => collator.compare(a.name.trim(), b.name.trim()) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * 「食谱」页的搜索：名字、食材、标签都搜，normName 折过再比（简繁、大小写、全角半角）。几个词（空格隔开）每个都要出现在名字、某一样食材或某个标签里。
 * 返回 [{ recipe, ings：命中的食材名（原文，名字里没命中时页面写「用到：…」）}]，按名字排（collator）；空的搜索词 → 全部。
 * nameFirst（计划里选一道菜）：名字开头就是它的在最前，再是名字里有的，只是食材、标签里有的在最后（各自还按名字排）——
 * 搜「鸡」回车选第一道，要的是鸡胸肉沙拉，不是只因为用到鸡蛋排在前面的番茄炒蛋。
 * tags（「食谱」页按标签筛选）：{ cuisine: [...], style: [...] }，见 matchesTags
 * @param {State} state @param {unknown} query @param {Intl.Collator} [collator] @param {{ nameFirst?: boolean, tags?: Partial<Record<string, string[]>> | null }} [opts]
 * @returns {{ recipe: Recipe, ings: string[] }[]}
 */
export function searchRecipes(state, query, collator = collatorFor('zh-Hans'), { nameFirst = false, tags = null } = {}) {
  const terms = searchTerms(query);
  const all = /** @type {Recipe[]} */ (live(state, 'recipes')).filter(r => !tags || matchesTags(r, tags)).sort(byRecipeName(collator));
  if (!terms.length) return all.map(recipe => ({ recipe, ings: [] }));
  const out = [];
  for (const recipe of all) {
    const name = normName(recipe.name), ings = recipe.ings.map(g => normName(g.name)), tg = TAG_GROUPS.flatMap(g => recipeTags(recipe)[g].flatMap(x => tagTexts(g, x)));
    if (!terms.every(w => name.includes(w) || ings.some(x => x.includes(w)) || tg.some(x => x.includes(w)))) continue;
    const rank = !terms.every(w => name.includes(w)) ? 2 : name.startsWith(terms.join(' ')) || name.startsWith(terms[0]) ? 0 : 1;
    out.push({ recipe, ings: recipe.ings.filter((g, i) => terms.some(w => ings[i].includes(w))).map(g => g.name), rank });
  }
  // sort 是稳定的：同一档里还是按名字
  if (nameFirst) out.sort((a, b) => a.rank - b.rank);
  return out.map(({ recipe, ings }) => ({ recipe, ings }));
}

/**
 * 用到这样食材的食谱（快速添加时联想「用到它的食谱」）：食谱里有一样的 normName 和它一样，或者包含它（它至少两个字：「肉」不联想「五花肉」），
 * 或者是同一样食材（第 21 步：canonicalKey 一样——打「藕」也联想用「莲藕」「藕（切片）」的）。没删除的，按名字排
 * @param {State} state @param {unknown} name @param {Intl.Collator} [collator]
 * @returns {Recipe[]}
 */
export function recipesUsing(state, name, collator = collatorFor('zh-Hans')) {
  const key = normName(name);
  if (!key) return [];
  const long = [...key].length >= 2, ck = canonicalKey(state, name);
  return /** @type {Recipe[]} */ (live(state, 'recipes'))
    .filter(r => r.ings.some(g => { const k = normName(g.name); return k === key || (long && k.includes(key)) || (!!ck && canonicalKey(state, g.name) === ck); }))
    .sort(byRecipeName(collator));
}

// ---------- 标签（第 11 步；预设存成键、管理标签：改名 / 合并 / 删除 / 恢复删掉的预设） ----------
// 预设（RECIPE_TAG_PRESETS）存的是键 '#italian'，整理、认字在 store.js（normalizeTags、presetTagKey、tagId）；显示一律用 tagLabel
export { RECIPE_TAG_PRESETS, isPresetTag, presetTagKey, tagId };
/** 没给 t 的时候（测试、排序的默认）按简体写 @param {string} key */
const zhT = (key) => /** @type {Record<string, string>} */ (RECIPE_STRINGS['zh-Hans'])[key] || key;
/**
 * 一个标签显示成什么：预设按界面语言（t('rcp.tag.<组>.<键>')），自己写的照原样（去掉前后空白）
 * @param {string} group @param {unknown} tag @param {Translate | ((key: string) => string)} [t]
 */
export const tagLabel = (group, tag, t = zhT) => (isPresetTag(group, tag) ? /** @type {(k: string) => string} */ (t)(`rcp.tag.${group}.${String(tag).slice(1)}`) : str(tag).trim());
/** 食谱的两组标签（整理过的：旧的食谱、坏的数据都是两个数组；预设是键） @param {Recipe} r @returns {import('./store.js').RecipeTags} */
export const recipeTags = (r) => normalizeTags(r && r.tags);
/** 一道食谱所有标签显示出来的字（菜系在前） @param {Recipe} r @param {Translate | ((key: string) => string)} [t] */
export const recipeTagLabels = (r, t = zhT) => { const tg = recipeTags(r); return TAG_GROUPS.flatMap(g => tg[g].map(x => tagLabel(g, x, t))); };
const isGroup = (/** @type {unknown} */ g) => TAG_GROUPS.includes(/** @type {any} */ (g));

// 尚未用于食谱的自定义标签也要保存；每个标签一个设置键，离线在两台设备上各加一个不会互相覆盖。
/** @param {string} group @param {unknown} tag */
export const customTagKey = (group, tag) => `customTags.${group}.${hash64(tagId(group, tag))}`;
/** 独立保存的自定义标签；null 是删除标记，随 settingsAt 同步。 @param {State} state @param {string} group @returns {string[]} */
export function customTags(state, group) {
  if (!isGroup(group)) return [];
  return Object.entries(state.settings || {}).flatMap(([key, value]) => {
    if (!key.startsWith(`customTags.${group}.`) || typeof value !== 'string' || !value.trim() || presetTagKey(group, value)) return [];
    const tag = value.trim();
    return key === customTagKey(group, tag) ? [tag] : [];
  });
}
/** 创建可供所有食谱选用的标签；已有的报错，已删除的预设恢复。
 * @param {State} state @param {string} group @param {unknown} name @param {number} [now]
 * @returns {{ ok: true, value: string } | { ok: false, error: string }}
 */
export function createTag(state, group, name, now = Date.now()) {
  const x = str(name).trim();
  if (!x || !isGroup(group)) return { ok: false, error: 'rcp.err.tag' };
  const value = presetTagKey(group, x) || x, id = tagId(group, value);
  if (tagChoices(state, group).some(tag => tagId(group, tag) === id)) return { ok: false, error: 'rcp.err.tagExists' };
  if (isPresetTag(group, value)) setTagHidden(state, group, value, false, now);
  else setSetting(state, customTagKey(group, value), value, now);
  return { ok: true, value };
}

/**
 * 加一个标签（编辑页「自己加」、点选项）：前后的空白去掉；空的 → { ok: false, error }；写的是某个预设（任何一种语言）→ 存它的键；
 * 这一组里已经有同一个（tagId 一样）→ 照旧（不重复加）
 * @param {unknown} tags @param {string} group @param {unknown} name
 * @returns {{ ok: true, tags: import('./store.js').RecipeTags } | { ok: false, error: string }}
 */
export function addTag(tags, group, name) {
  const t = normalizeTags(tags);
  const x = str(name).trim();
  if (!x) return { ok: false, error: 'rcp.err.tag' };
  if (!isGroup(group)) return { ok: false, error: 'rcp.err.tag' };
  const id = tagId(group, x);
  const list = /** @type {string[]} */ (t[/** @type {'cuisine' | 'style'} */ (group)]);
  if (!list.some(y => tagId(group, y) === id)) list.push(presetTagKey(group, x) || x);
  return { ok: true, tags: t };
}
/** 去掉一个标签（tagId 一样的） @param {unknown} tags @param {string} group @param {unknown} name */
export function removeTag(tags, group, name) {
  const t = normalizeTags(tags);
  if (isGroup(group)) {
    const g = /** @type {'cuisine' | 'style'} */ (group), id = tagId(g, name);
    t[g] = t[g].filter(y => tagId(g, y) !== id);
  }
  return t;
}
/** 这一组里有没有这个标签（tagId 比） @param {unknown} tags @param {string} group @param {unknown} name */
export function hasTag(tags, group, name) {
  const t = /** @type {Record<string, string[]>} */ (normalizeTags(tags)), id = tagId(group, name);
  return !!id && isGroup(group) && (t[group] || []).some(y => tagId(group, y) === id);
}

/**
 * 没删除的食谱用到的标签：{ cuisine: [{ name, n }], style: [...] }，name 是存的值（预设是键，页面用 tagLabel 写出来），n 是几道食谱用了它。
 * 同一个（tagId 一样）算一个：自己写的写法用最多的那个（一样多取排在前面的）；按用得多的在前、再按显示出来的字（collator）。
 * 「食谱」页的筛选、管理标签只列这些（没有食谱用的标签筛了也是空的）
 * @param {State} state @param {Intl.Collator} [collator] @param {Translate | ((key: string) => string)} [t]
 */
export function usedTags(state, collator = collatorFor('zh-Hans'), t = zhT) {
  /** @type {Record<string, { name: string, n: number }[]>} */
  const out = {};
  for (const g of TAG_GROUPS) {
    /** @type {Map<string, { n: number, names: Map<string, number> }>} */
    const m = new Map();
    for (const r of /** @type {Recipe[]} */ (live(state, 'recipes'))) {
      for (const x of recipeTags(r)[g]) {
        const k = tagId(g, x), v = x.trim();
        const e = m.get(k) || { n: 0, names: new Map() };
        e.n++; e.names.set(v, (e.names.get(v) || 0) + 1);
        m.set(k, e);
      }
    }
    out[g] = [...m.values()].map(e => {
      const name = [...e.names].sort((a, b) => b[1] - a[1] || collator.compare(a[0], b[0]))[0][0];
      return { name, n: e.n };
    }).sort((a, b) => b.n - a.n || collator.compare(tagLabel(g, a.name, t), tagLabel(g, b.name, t)));
  }
  return /** @type {{ cuisine: { name: string, n: number }[], style: { name: string, n: number }[] }} */ (out);
}

/**
 * 编辑页一组标签里列哪些（存的值，页面用 tagLabel 写出来）：预设（按原来的顺序；删掉的不列）→ 别的食谱用过的（usedTags 的顺序，
 * 删掉的预设有食谱用着也列）→ 这一道自己有、上面都没有的（mine，刚加的）；同一个（tagId）只列一个（先来的）
 * @param {State} state @param {string} group @param {string[]} [mine] @param {Intl.Collator} [collator] @param {Translate | ((key: string) => string)} [t]
 * @returns {string[]}
 */
export function tagChoices(state, group, mine = [], collator = collatorFor('zh-Hans'), t = zhT) {
  const used = /** @type {Record<string, { name: string }[]>} */ (usedTags(state, collator, t))[group] || [];
  const presets = isGroup(group) ? RECIPE_TAG_PRESETS[/** @type {'cuisine' | 'style'} */ (group)].map(k => '#' + k).filter(k => !isTagHidden(state, group, k)) : [];
  const seen = new Set(), out = [];
  for (const x of [...presets, ...used.map(u => u.name), ...customTags(state, group).sort((a, b) => collator.compare(a, b)), ...mine]) {
    const id = tagId(group, x);
    if (!id || seen.has(id)) continue;
    seen.add(id); out.push(presetTagKey(group, x) || str(x).trim());
  }
  return out;
}

/**
 * 按标签筛选：sel 是 { cuisine: [...], style: [...] }（选了的标签，存的值或写出来的字都行）。一组里选了几个是「任一」（川菜或湘菜），两组之间是「都要」
 * （川菜里的快手菜）；一组什么也没选就不管这一组。tagId 比
 * @param {Recipe} r @param {Partial<Record<string, string[]>>} sel
 */
export function matchesTags(r, sel) {
  const t = /** @type {Record<string, string[]>} */ (recipeTags(r));
  return TAG_GROUPS.every(g => {
    const want = (sel && Array.isArray(sel[g]) ? sel[g] : []).map(x => tagId(g, x)).filter(Boolean);
    if (!want.length) return true;
    const have = new Set(t[g].map(x => tagId(g, x)));
    return want.some(k => have.has(k));
  });
}

// 删掉的预设：预设的键写在代码里、旧数据里存着，删不掉，所以「删除」一个预设就是把它藏起来（不再是编辑页的选项，管理标签里列在「已删除的」）。
// 同步的设置里一个预设一个键 hiddenTags.<组>.<键>（true 是删掉了，恢复写 null），各自按 settingsAt 合并：
// 两台设备各删了一个，合并以后两个都删着（整个一份存的话，晚的那份会把另一台删的冲掉）。名字还叫 hidden：同步的数据里早就是这个键
/** @param {string} group @param {string} tag 预设的键 '#…' */
export const hiddenTagKey = (group, tag) => `hiddenTags.${group}.${String(tag).replace(/^#/, '')}`;
/** 这个预设是不是删掉了（藏起来了） @param {State} state @param {string} group @param {unknown} tag */
export function isTagHidden(state, group, tag) {
  const k = presetTagKey(group, tag);
  return !!k && !!state && isObj(state.settings) && own(state.settings, hiddenTagKey(group, k)) === true;
}
/**
 * 藏起（删掉）/ 恢复一个预设（只认预设；自己写的标签只在食谱上，没有「选项」可藏）。意思没变不写（不盖新时间）。返回是否改了。
 * 恢复只是又列在选项里，不会把标签加回食谱上；删掉一个预设用 deleteTag（食谱上的一起去掉）
 * @param {State} state @param {string} group @param {unknown} tag @param {boolean} hidden @param {number} [now]
 */
export function setTagHidden(state, group, tag, hidden, now = Date.now()) {
  const k = presetTagKey(group, tag);
  if (!k || !isGroup(group) || isTagHidden(state, group, k) === !!hidden) return false;
  return setSetting(state, hiddenTagKey(group, k), hidden ? true : null, now);
}

/** @typedef {{ used: { tag: string, n: number, preset: boolean }[], custom: { tag: string }[], unused: { tag: string }[], deleted: { tag: string }[] }} TagGroupOverview */
/**
 * 管理标签的面板列什么，每组：used（有食谱用着的，usedTags 的顺序；删掉的预设又有食谱用了——别的设备同步来的、编辑页自己写的——也在这里，
 * 和别的一样能改名、删除）、unused（没有食谱用、没删的预设）、deleted（删掉的预设、没有食谱用的：「已删除的」里能恢复）；后两样按预设的顺序
 * @param {State} state @param {Intl.Collator} [collator] @param {Translate | ((key: string) => string)} [t]
 * @returns {Record<'cuisine' | 'style', TagGroupOverview>}
 */
export function tagOverview(state, collator = collatorFor('zh-Hans'), t = zhT) {
  const used = usedTags(state, collator, t);
  /** @type {Record<string, TagGroupOverview>} */
  const out = {};
  for (const g of TAG_GROUPS) {
    const ids = new Set(used[g].map(u => tagId(g, u.name)));
    const idle = RECIPE_TAG_PRESETS[g].map(k => '#' + k).filter(k => !ids.has(k));
    out[g] = {
      used: used[g].map(u => ({ tag: u.name, n: u.n, preset: isPresetTag(g, u.name) })),
      custom: customTags(state, g).filter(k => !ids.has(tagId(g, k))).sort((a, b) => collator.compare(a, b)).map(tag => ({ tag })),
      unused: idle.filter(k => !isTagHidden(state, g, k)).map(k => ({ tag: k })),
      deleted: idle.filter(k => isTagHidden(state, g, k)).map(k => ({ tag: k })),
    };
  }
  return /** @type {Record<'cuisine' | 'style', TagGroupOverview>} */ (out);
}

/** 这一组里用着这个标签的没删除的食谱 @param {State} state @param {string} group @param {unknown} tag @returns {Recipe[]} */
export function recipesWithTag(state, group, tag) {
  const id = tagId(group, tag);
  if (!id || !isGroup(group)) return [];
  return /** @type {Recipe[]} */ (live(state, 'recipes')).filter(r => recipeTags(r)[/** @type {'cuisine' | 'style'} */ (group)].some(x => tagId(group, x) === id));
}

/**
 * 改名之前先算：新名字整理成存的值（写的是某个预设的字 → 那个键；不然是自己写的字），会改几道食谱（n），新名字这一组里是不是已经有了（merge：合并成一个）。
 * 空的 → 'rcp.err.tag'；一道也不会变（新名字和原来的是同一个、写法也一样）→ 'rcp.err.tagSame'
 * @param {State} state @param {string} group @param {unknown} from @param {unknown} to
 * @returns {{ ok: true, value: string, n: number, merge: boolean } | { ok: false, error: string }}
 */
export function checkTagRename(state, group, from, to) {
  const x = str(to).trim();
  if (!x || !isGroup(group)) return { ok: false, error: 'rcp.err.tag' };
  const value = presetTagKey(group, x) || x, fromId = tagId(group, from), toId = tagId(group, value);
  const g = /** @type {'cuisine' | 'style'} */ (group);
  const hits = recipesWithTag(state, g, from).filter(r => recipeTags(r)[g].some(y => tagId(g, y) === fromId && y !== value));
  const saved = customTags(state, g).find(tag => tagId(g, tag) === fromId);
  if (!hits.length && (!saved || saved === value)) return { ok: false, error: 'rcp.err.tagSame' };
  const merge = toId !== fromId && [...usedTags(state)[g].map(u => u.name), ...customTags(state, g)].some(tag => tagId(g, tag) === toId);
  return { ok: true, value, n: hits.length, merge };
}
/**
 * 改名（管理标签）：所有没删除的食谱里这个标签一起改（在原来的位置）；新名字这一道里已经有了 → 去掉旧的（合并，不会有两个）。
 * 预设改成自己写的字 / 别的预设以后，原来的预设没有食谱用了，算删掉（藏起来，不然编辑页的选项里又冒出旧名字，像没改成；「已删除的」里能恢复）；撤销一起回来。
 * 一次改完（页面在一个 ctx.mutate 里调，能撤销）。返回 checkTagRename 的结果
 * @param {State} state @param {string} group @param {unknown} from @param {unknown} to @param {number} [now]
 */
export function renameTag(state, group, from, to, now = Date.now()) {
  const c = checkTagRename(state, group, from, to);
  if (!c.ok) return c;
  const g = /** @type {'cuisine' | 'style'} */ (group), fromId = tagId(g, from), toId = tagId(g, c.value);
  for (const r of recipesWithTag(state, g, from)) {
    const tg = recipeTags(r);
    const has = tg[g].some(y => tagId(g, y) === toId && tagId(g, y) !== fromId);
    tg[g] = tg[g].flatMap(y => (tagId(g, y) !== fromId ? [y] : has ? [] : [c.value]));
    writeRecord(state, 'recipes', { ...r, tags: tg }, now);
  }
  const oldKey = presetTagKey(g, from);
  if (oldKey && oldKey !== toId) setTagHidden(state, g, oldKey, true, now);
  if (customTags(state, g).some(tag => tagId(g, tag) === fromId)) {
    if (fromId !== toId) setSetting(state, customTagKey(g, from), null, now);
    if (isPresetTag(g, c.value)) setTagHidden(state, g, c.value, false, now);
    else setSetting(state, customTagKey(g, c.value), c.value, now);
  }
  return c;
}
/**
 * 删除一个标签（管理标签）：所有没删除的食谱上去掉它，食谱本身不动；是预设的还从选项里拿掉（setTagHidden：键删不掉，藏起来就是删了，
 * 不然编辑页的选项里它还在，像没删成）。没有食谱用的预设就只是藏起来。食谱、设置在一次修改里改完（页面一个 ctx.mutate，撤销一起回来）。
 * 删掉的食谱（最近删除里）不改：恢复了还是原来的标签。返回改了几道食谱
 * @param {State} state @param {string} group @param {unknown} tag @param {number} [now]
 */
export function deleteTag(state, group, tag, now = Date.now()) {
  const hits = recipesWithTag(state, group, tag);
  for (const r of hits) writeRecord(state, 'recipes', { ...r, tags: removeTag(r.tags, group, tag) }, now);
  setTagHidden(state, group, tag, true, now);
  if (isGroup(group) && customTags(state, group).some(x => tagId(group, x) === tagId(group, tag))) setSetting(state, customTagKey(group, tag), null, now);
  return hits.length;
}

// ---------- 食材的默认顺序（第 11 步） ----------
/** 食材的几组，按这个顺序排：肉类海鲜 → 蔬果 → 蛋奶豆制品 → 粮油干货 → 调料酱料 → 其他 */
export const ING_GROUPS = /** @type {const} */ (['meat', 'produce', 'dairy', 'pantry', 'condiments', 'other']);
/** @typedef {typeof ING_GROUPS[number]} IngGroup */
// 清单的分类（core/catalog.js 的对照、预置分类的 sys）→ 食材的组。面包、冷冻、零食饮料、日用都归「其他」（做菜时少见：面包糠在粮油干货里）
/** @type {Record<string, IngGroup>} */
const SYS_GROUP = { meat: 'meat', produce: 'produce', dairy: 'dairy', bakery: 'pantry', pantry: 'pantry', condiments: 'condiments' };
// 对照表里没有、做菜常见、靠「最长的键」会分错的（小米辣里有「小米」，干辣椒里有「辣椒」，蒸鱼豉油的结尾是「油」，黄豆酱里有「黄豆」，
// 土豆淀粉里有「土豆」，鱼丸在对照表的冷冻里、做菜时是肉类海鲜，面筋的结尾是「筋」，新鲜的豆子（毛豆、豌豆）不是干货）
/** @type {Map<string, IngGroup>} */
const GROUP_EXTRA = new Map(/** @type {[string, IngGroup][]} */ ([
  ...['牛百叶', '鱼丸', '虾丸', '牛肉丸', '猪肉丸', '虾滑', '鱼滑'].map(k => [k, 'meat']),
  ...['小米辣', '葱姜蒜', '葱姜', '二荆条', '毛豆', '豌豆', '荷兰豆', '青豆', '豇豆', '扁豆', '蚕豆', '甜豆'].map(k => [k, 'produce']),
  ...['粉条', '宽粉', '红薯粉', '淀粉', '玉米淀粉', '土豆淀粉', '红薯淀粉', '生粉', '太白粉', '酵母', '泡打粉', '小苏打', '芝麻', '白芝麻', '黑芝麻', '枸杞', '红枣', '花生米',
    '面筋', '烤麸', '海带', '银耳', '葡萄干', '提子干',
    'cornstarch', 'baking powder', 'baking soda', 'yeast', 'breadcrumbs', 'vanilla extract'].map(k => [k, 'pantry']),
  ...['干辣椒', '辣椒面', '剁椒', '泡椒', '腐乳', '豆腐乳', '豆豉', '豉油', '蒸鱼豉油', '鱼露', '味淋', '味醂', '味噌', '孜然', '桂皮', '香叶', '草果', '丁香', '陈皮',
    '小茴香', '白胡椒', '黑胡椒', '胡椒', '十三香', '红油', '藤椒油', '黄豆酱', '郫县豆瓣', '豆瓣', '腐乳汁', 'cumin', 'paprika', 'cinnamon', 'oregano', 'chili flakes', 'fish sauce', 'mirin', 'miso'].map(k => [k, 'condiments']),
]));
// 豆制品和蛋奶一组（对照表里豆腐在蔬果：超市里它常和菜放在一起；做菜时它是「蛋奶豆制品」）。
// 带「牛」「羊」「猪」的不算：牛百叶是牛肚，不是豆制品
const SOY = ['豆腐', '豆干', '香干', '豆皮', '腐竹', '千张', '百叶', '素鸡', '豆泡', 'tofu'];
const OFFAL = /[牛羊猪]/;
// 对照表也猜不出时，看中文名字的结尾 / 开头（鲫鱼、肋排、菜籽油、蒜末、葱花……）；猜不出的是「其他」
/** @type {[string, IngGroup][]} */
const ENDS = [['盐', 'condiments'], ['糖', 'condiments'], ['醋', 'condiments'], ['酱', 'condiments'], ['酒', 'condiments'], ['粉', 'condiments'],
  ['油', 'pantry'], ['米', 'pantry'], ['饭', 'pantry'], ['面', 'pantry'],
  ['肉', 'meat'], ['鱼', 'meat'], ['虾', 'meat'], ['蟹', 'meat'], ['排', 'meat'], ['腩', 'meat'], ['蹄', 'meat'], ['爪', 'meat'], ['鸡', 'meat'], ['鹅', 'meat'],
  ['肠', 'meat'], ['肝', 'meat'], ['血', 'meat'], ['肚', 'meat'], ['筋', 'meat'], ['丸', 'meat'], ['滑', 'meat'], ['胗', 'meat'],   // 腊肠、猪肝、鸭血、毛肚、牛筋、虾滑：火锅、卤味常见
  ['蛋', 'dairy'], ['奶', 'dairy'],
  ['菜', 'produce'], ['菇', 'produce'], ['笋', 'produce'], ['瓜', 'produce'], ['椒', 'produce'], ['葱', 'produce'], ['姜', 'produce'], ['蒜', 'produce']];
const STARTS = ['葱', '姜', '蒜'];
const HAN = /[㐀-鿿豈-﫿]/;

/** 自动认的组（不看记住的分类）：上面几个做菜常见的 → 豆制品 → 对照表 → 中文名字的结尾、开头 → 其他 @param {string} key normName 过的名字 @returns {IngGroup} */
function autoGroup(key) {
  const extra = GROUP_EXTRA.get(key);
  if (extra) return extra;
  const sys = catalogSys(key);
  if (sys !== 'condiments' && !OFFAL.test(key) && SOY.some(w => key.includes(w))) return 'dairy';
  if (sys) return SYS_GROUP[sys] || 'other';
  if (HAN.test(key)) {
    for (const [end, g] of ENDS) if (key.endsWith(end)) return g;
    if ([...key].length <= 3 && STARTS.includes(key[0])) return 'produce';
  }
  return 'other';
}

/**
 * 一个分类在食谱里算哪一组：预置的食材分类按 SYS_GROUP（面包、冷冻、零食饮料、日用是「其他」）；自己加的、删掉的、没有 → null
 * （食谱不知道它算哪一组，照自动的）。「设置 → 食材」的面板拿它和自动认的组比：分类是「蔬果」、食谱里却排在「蛋奶豆制品」（豆腐）时说一句
 * @param {State} state @param {unknown} id @returns {IngGroup | null}
 */
export function categoryGroup(state, id) {
  const c = typeof id === 'string' && id ? own(isObj(state.data.categories) ? state.data.categories : {}, id) : null;
  return c && !c.deleted && GROCERY_CATEGORIES.includes(c.sys) ? SYS_GROUP[c.sys] || 'other' : null;
}

/**
 * 一样食材归哪一组（默认顺序用）：自己选过分类的（清单上、「设置 → 食材」里改的：memory.js 的 categoryChoice，按这一样食材查，
 * 选的是预置分类；自己加的分类不知道算哪一组，照自动的）→ 上面几个做菜常见的 → 豆制品 → core/catalog.js 的对照（和清单上的分类同一张表）→
 * 中文名字的结尾（「…鱼」「…油」）、开头（「葱花」「姜片」）→ 其他。自动的先按 canonical 的名字认，是「其他」再按写的名字、括号前面那段
 * @param {State} state @param {unknown} name @returns {IngGroup}
 */
export function ingredientGroup(state, name) {
  const key = normName(name);
  if (!key) return 'other';
  // 分错了改一次就记住了：在清单上、「设置 → 食材」里把它改到哪个分类，食谱里也按那个排（没手动排过的食谱马上跟着重排：orderedIngredients）
  const cat = categoryChoice(state, name);
  const chosen = cat.set ? categoryGroup(state, cat.id) : null;
  if (chosen) return chosen;
  // 先按 canonical 的名字认，是「其他」再按写的名字、写的名字括号前面那段（autoNames：「藕（切片）」按「藕」认）
  for (const n of autoNames(state, name)) { const g = autoGroup(normName(n)); if (g !== 'other') return g; }
  return 'other';
}

/**
 * 按组排（ING_GROUPS 的顺序），同一组里保持原来的先后（稳定）。返回新的数组，里面还是原来那几个对象
 * @template {{ name: string }} T @param {State} state @param {T[]} ings @returns {T[]}
 */
export function sortIngredients(state, ings) {
  return ings.map((g, i) => ({ g, i, k: ING_GROUPS.indexOf(ingredientGroup(state, g.name)) })).sort((a, b) => a.k - b.k || a.i - b.i).map(x => x.g);
}

/**
 * 一道食谱的食材按什么顺序显示（第 20 步，用户 2026-12-03 定的）：没手动排过的（ordered 不是 true）一律按现在的分类排（sortIngredients：
 * 清单上、「设置 → 食材」里改了分类马上跟着变，同步来的也是；同一组里照存的先后）；手动 ↑↓ 排过的照存的顺序。
 * 食谱页、编辑页一打开的那几行、「加到清单」（recipeLines）、生成购物清单（planLines）、估算的明细都按它。第 11 步以前存的、没有 ordered 的也排
 * （存的顺序到下次保存前不改）。返回新的数组，里面还是原来那几个对象
 * @template {{ name: string }} T @param {State} state @param {{ ordered?: boolean, ings: T[] }} recipe @returns {T[]}
 */
export function orderedIngredients(state, recipe) {
  const ings = recipe && Array.isArray(recipe.ings) ? recipe.ings : [];
  return recipe && recipe.ordered === true ? ings.slice() : sortIngredients(state, ings);
}

/**
 * 新加的几样放到哪（编辑页：粘贴进来的马上放，「加一样」写的保存时放）：ordered 不是 true（还没手动排过）→ 整张按组排；
 * 是 true（手动 ↑↓ 排过：原来的几行是用户自己的顺序）→ 别的不动，新的（keys）一样一样插到它那一组的最后（这一组还没有的，放在前面几组的最后；前面也没有就放最前）。
 * keys 里一个也不在 ings 里 → 原样。返回新的数组
 * @template {{ key: string, name: string }} T @param {State} state @param {T[]} ings @param {Iterable<string>} keys @param {boolean} ordered @returns {T[]}
 */
export function placeIngredients(state, ings, keys, ordered) {
  const add = new Set(keys);
  if (!ings.some(g => add.has(g.key))) return ings.slice();
  if (!ordered) return sortIngredients(state, ings);
  const rank = (/** @type {T} */ g) => ING_GROUPS.indexOf(ingredientGroup(state, g.name));
  const out = ings.filter(g => !add.has(g.key));
  for (const g of ings) {
    if (!add.has(g.key)) continue;
    const k = rank(g);
    let at = -1;
    out.forEach((x, i) => { if (rank(x) === k) at = i + 1; });
    if (at < 0) out.forEach((x, i) => { if (rank(x) < k) at = i + 1; });
    out.splice(Math.max(0, at), 0, g);
  }
  return out;
}

// ---------- 重复的食材（第 11 步） ----------
/**
 * 这道食谱里已经有的同一样（normName 一样，跳过 skipKey 那一行自己）：第一行；没有、名字空着 → null
 * @template {{ key: string, name: string }} T @param {{ ings: T[] }} recipe @param {unknown} name @param {string | null} [skipKey] @returns {T | null}
 */
export function duplicateOf(recipe, name, skipKey = null) {
  const k = normName(name);
  if (!k) return null;
  return ((recipe && recipe.ings) || []).find(g => g.key !== skipKey && normName(g.name) === k) || null;
}
/**
 * 一整张食材里和上面某一行重复的（normName 一样）→ Map(这一行的 key → 上面第一次出现的那一行的 key)。
 * AI 导入的一整张一次进编辑页时用（第 17 步）：照样提醒「这道菜里已经有…」，只提醒后出现的那几行（和粘贴食材的「上面已经有」一样）
 * @param {{ key: string, name: string }[]} ings @returns {Map<string, string>}
 */
export function repeatedRows(ings) {
  const first = new Map(), out = new Map();
  for (const g of ings) {
    const k = normName(g.name);
    if (!k) continue;
    if (first.has(k)) out.set(g.key, first.get(k)); else first.set(k, g.key);
  }
  return out;
}

/** 两段备注接起来：有一边空的就是另一边；已经写着的不重复写；有汉字用「；」，英文用「; 」 @param {string} a @param {string} b */
function joinNote(a, b) {
  const x = str(a).trim(), y = str(b).trim();
  if (!y || normName(x).includes(normName(y))) return x;
  if (!x) return y;
  return x + (HAN.test(x + y) ? '；' : '; ') + y;
}

/**
 * 「合并」重复的一行（编辑页的提醒）：原来那一行的数量、单位一直留着——两边都写了数量、单位一样（normName 比，「ML」「ml」一样）就相加；
 * 这次没写数量（多半是刚写了名字就点「合并」）只接上这次的备注；单位不一样、原来那一行没写数量、加起来超过 9999（QTY_MAX，保存时会报错）时
 * 这次的数量和单位写进那一行的备注（「2 勺」+「15 ml」→ 2 勺，备注「15 ml」），不悄悄丢掉。这次的备注接在后面。
 * 返回合并好的 { qty, unit, note }（into 的名字、key、别的字段不动）
 * @param {{ qty: number | null, unit: string, note: string }} into @param {{ qty: number | null, unit: string, note: string }} add
 */
export function mergeIngredient(into, add) {
  const keep = { qty: into.qty, unit: into.unit };
  if (add.qty == null) return { ...keep, note: joinNote(into.note, add.note) };
  const sum = into.qty != null && normName(into.unit) === normName(add.unit) ? Math.round((into.qty + add.qty) * 1e6) / 1e6 : null;
  if (sum != null && sum <= QTY_MAX) return { qty: sum, unit: into.unit, note: joinNote(into.note, add.note) };
  return { ...keep, note: joinNote(into.note, [qtyLabel(add.qty, add.unit), str(add.note).trim()].filter(Boolean).join(' ')) };
}

// ---------- 食材替换（第 11 步） ----------
/**
 * 「食材替换」第一步的搜索：没删除的食谱里用到的食材（normName 一样的算一样；写法用最多的那个），名字里有每个搜索词的；
 * [{ name, n：几道食谱用到 }]，名字开头就是搜索词的在前，再按用得多的、名字（collator）。最多 limit 个；空的搜索词列全部
 * @param {State} state @param {unknown} query @param {Intl.Collator} [collator] @param {{ limit?: number }} [opts]
 */
export function ingredientNames(state, query, collator = collatorFor('zh-Hans'), { limit = 50 } = {}) {
  const terms = searchTerms(query);
  /** @type {Map<string, { recipes: Set<string>, names: Map<string, number> }>} */
  const m = new Map();
  for (const r of /** @type {Recipe[]} */ (live(state, 'recipes'))) {
    for (const g of r.ings) {
      const k = normName(g.name);
      if (!k || !terms.every(w => k.includes(w))) continue;
      const e = m.get(k) || { recipes: new Set(), names: new Map() };
      e.recipes.add(r.id); e.names.set(g.name.trim(), (e.names.get(g.name.trim()) || 0) + 1);
      m.set(k, e);
    }
  }
  const head = terms.join(' ');
  return [...m].map(([k, e]) => ({ k, name: [...e.names].sort((a, b) => b[1] - a[1] || collator.compare(a[0], b[0]))[0][0], n: e.recipes.size }))
    .sort((a, b) => (head ? Number(!a.k.startsWith(head)) - Number(!b.k.startsWith(head)) : 0) || b.n - a.n || collator.compare(a.name, b.name))
    .slice(0, limit).map(({ name, n }) => ({ name, n }));
}

/**
 * 换之前先看看：用到这样食材（normName 一样，不是包含）的没删除的食谱和那几行，按食谱名字排
 * @param {State} state @param {unknown} from @param {Intl.Collator} [collator]
 * @returns {{ recipe: Recipe, rows: Ingredient[] }[]}
 */
export function replacePreview(state, from, collator = collatorFor('zh-Hans')) {
  const k = normName(from);
  if (!k) return [];
  return /** @type {Recipe[]} */ (live(state, 'recipes')).sort(byRecipeName(collator))
    .map(recipe => ({ recipe, rows: recipe.ings.filter(g => normName(g.name) === k) })).filter(x => x.rows.length);
}

/**
 * 换成 to 以后哪几道食谱里会有两行一样的：这道食谱里本来就有一行叫 to 的（normName 一样、不是要换的那几行）。按食谱名字排。
 * 只是换个写法（normName(to) 和 from 一样）、to 空着 → []。面板上提醒一句，不拦着（腌料、调味各一份盐本来就可以两行）
 * @param {State} state @param {unknown} from @param {unknown} to @param {Intl.Collator} [collator]
 * @returns {Recipe[]}
 */
export function replaceDuplicates(state, from, to, collator = collatorFor('zh-Hans')) {
  const k = normName(from), t = normName(to);
  if (!k || !t || t === k) return [];
  return replacePreview(state, from, collator).filter(({ recipe }) => recipe.ings.some(g => normName(g.name) === t)).map(x => x.recipe);
}

/**
 * 食材替换：所有没删除的食谱里 normName 和 from 一样的那几行改名成 to（数量、单位、备注、key 都不动）。在一次 ctx.mutate 里（能撤销）。
 * from 是常备品的话，to 也标上、from 的去掉（只是换了写法、normName 一样的是同一条，不动）。清单上的东西、已经加进清单的用量不改
 * （那是当时加的，改名字会让「这道菜已经加过」对不上，也不该悄悄改清单）。返回 { recipes：改了几道, rows：几行 }；to 空着什么也不改
 * @param {State} state @param {unknown} from @param {unknown} to @param {number} [now]
 */
export function replaceIngredient(state, from, to, now = Date.now()) {
  const k = normName(from), name = str(to).trim();
  if (!k || !name) return { recipes: 0, rows: 0 };
  let recipes = 0, rows = 0;
  for (const { recipe } of replacePreview(state, from)) {
    let n = 0;
    const ings = recipe.ings.map(g => (normName(g.name) === k && g.name !== name ? (n++, { ...g, name }) : g));
    if (!n) continue;
    writeRecord(state, 'recipes', { ...recipe, ings }, now);
    recipes++; rows += n;
  }
  // 常备品按这一样食材记（第 20 步：食材的键）：只换写法的、「盐（腌料）」换成「盐」不动；换成别的一样时新的标上，
  // 旧的那一样没有食谱再用了才取消（「盐（腌料）」换成「海盐」，别的食谱里的「盐」还是常备品）
  const fk = canonicalKey(state, from);
  if (canonicalKey(state, name) !== fk && isStaple(state, from)) {
    setStaple(state, name, true, now);
    if (!live(state, 'recipes').some(r => r.ings.some((/** @type {Ingredient} */ g) => canonicalKey(state, g.name) === fk))) setStaple(state, /** @type {string} */ (from), false, now);
  }
  return { recipes, rows };
}

// ---------- 新建、改、删 ----------
/**
 * @typedef {{ key?: unknown, name?: unknown, qty?: unknown, unit?: unknown, note?: unknown, optional?: unknown }} IngInput
 * @typedef {{ name?: unknown, servings?: unknown, steps?: unknown, source?: unknown, note?: unknown, ings?: IngInput[], tags?: unknown, ordered?: unknown, place?: unknown, photo?: unknown, nutrition?: unknown }} RecipeInput
 * 编辑页交来的（数量、几人份可以是输入框里的字）。tags、ordered、photo 没给就不动原来的（别处调 saveRecipe、旧版的草稿不会冲掉成品图）；
 * photo: null 是删掉成品图；place：「加一样」新写的那几行的 key（保存时按类别放好，见 placeIngredients）；nutrition：每人份营养的输入框（第 13 步，给了才改）
 */
const blankRow = (/** @type {IngInput} */ g) => !str(g.name).trim() && !str(g.qty).trim() && !str(g.unit).trim() && !str(g.note).trim();

/**
 * 检查编辑页交来的食谱：名字不能空；几人份空着（没写）或 0 < n ≤ 99；食材一行一样：全空的行扔掉，有别的没名字的报错，
 * 数量空着（适量）或 0 < q ≤ 9999。返回整理好的（clean）或错误（文案的键；食材的错误按交来的第几行：errors.ings[i]）。
 * 给了 tags / ordered / photo / nutrition 才放进 clean（没给的保存时照原来的；每人份营养的错误按营养的键：errors.nutrition.kcal）
 * @param {RecipeInput} input
 * @returns {{ ok: boolean, clean: { name: string, servings: number | null, steps: string, source: string, note: string, ings: IngInput[], tags?: import('./store.js').RecipeTags, ordered?: boolean, photo?: import('./store.js').Photo | null, nutrition?: import('./store.js').Nutrition | null },
 *   errors: { name?: string, servings?: string, ings?: Record<number, string>, nutrition?: Record<string, string> } }}
 */
export function validateRecipe(input) {
  /** @type {{ name?: string, servings?: string, ings?: Record<number, string>, nutrition?: Record<string, string> }} */
  const errors = {};
  const name = str(input.name).trim();
  if (!name) errors.name = 'rcp.err.name';
  const sv = readQty(input.servings);
  if (sv !== null && !(Number.isFinite(sv) && sv > 0 && sv <= SERVINGS_MAX)) errors.servings = 'rcp.err.servings';
  /** @type {Record<number, string>} */
  const ingErr = {};
  const ings = [];
  (Array.isArray(input.ings) ? input.ings : []).forEach((g, i) => {
    if (!isObj(g) || blankRow(g)) return;
    const q = readQty(g.qty);
    if (!str(g.name).trim()) ingErr[i] = 'rcp.err.ingName';
    else if (q !== null && !(Number.isFinite(q) && q > 0 && q <= QTY_MAX)) ingErr[i] = 'rcp.err.ingQty';
    else ings.push({ key: g.key, name: str(g.name).trim(), qty: q, unit: str(g.unit).trim(), note: str(g.note).trim(), optional: g.optional === true });
  });
  if (Object.keys(ingErr).length) errors.ings = ingErr;
  /** @type {ReturnType<typeof validateRecipe>['clean']} */
  const clean = { name, servings: sv !== null && Number.isFinite(sv) ? sv : null, steps: str(input.steps), source: str(input.source).trim(), note: str(input.note), ings };
  if (input.tags !== undefined) clean.tags = normalizeTags(input.tags);
  if (input.ordered !== undefined) clean.ordered = input.ordered === true;
  if (input.photo !== undefined) clean.photo = normalizePhoto(input.photo);
  // 每人份营养（第 13 步，手动填的）：给了才改；一样也没填是 null（没填和填了 0 分得开）。错误按营养的键放在 errors.nutrition
  if (input.nutrition !== undefined) {
    const nut = readNutrition(input.nutrition);
    if (!nut.ok) errors.nutrition = nut.errors;
    clean.nutrition = hasNutrition(nut.value) ? nut.value : null;
  }
  return { ok: !Object.keys(errors).length, clean, errors };
}

/**
 * 保存食谱（编辑页的「保存」）：id 是 null 就新建（newId('r_')）。食材的 key 照留（排顺序、改名都不变），新的行给一个新的；
 * 原来那一行上不认识的字段（新版加的）照样留着。编辑页的保存（给了 input.place：「加一样」新写的那几行）：没手动排过的（ordered 不是 true）
 * 整张按现在的分类排好再存；手动排过的只把 place 里的放进各自那一组的最后（placeIngredients），原来的几行不动。没给 place 的照交来的顺序存
 * （显示时照样按 orderedIngredients 排）。有错什么也不改，返回错误。这道食谱已经删了 → errors.recipe
 * @param {State} state @param {string | null} id @param {RecipeInput} input @param {number} [now]
 * @returns {{ ok: true, id: string, recipe: Recipe } | { ok: false, errors: Record<string, any> }}
 */
export function saveRecipe(state, id, input, now = Date.now()) {
  const prev = id ? liveRecipe(state, id) : null;
  if (id && !prev) return { ok: false, errors: { recipe: 'rcp.err.gone' } };
  const v = validateRecipe(input);
  if (!v.ok) return { ok: false, errors: v.errors };
  /** @type {Map<string, Ingredient>} */
  const old = new Map((prev ? prev.ings : []).map(g => [g.key, g]));
  const seen = new Set();
  let ings = v.clean.ings.map(g => {
    let key = typeof g.key === 'string' && safeKey(g.key) && !seen.has(g.key) ? g.key : '';
    if (!key) do key = newId('g_'); while (seen.has(key));
    seen.add(key);
    return /** @type {Ingredient} */ ({ ...(old.get(key) || {}), ...g, key });
  });
  const ordered = v.clean.ordered !== undefined ? v.clean.ordered : !!(prev && prev.ordered);
  // 编辑页的保存（给了 place）：第 20 步起没手动排过的整张按现在的分类排好再存（显示时本来就这么排：orderedIngredients，存的和看到的一样），
  // 存过的「加一样」、粘贴的也是；手动 ↑↓ 排过的是用户自己的顺序，只把「加一样」新写的放进它那一组的最后。没给 place 的照交来的存
  if (Array.isArray(input.place)) ings = ordered ? placeIngredients(state, ings, input.place.filter(k => typeof k === 'string'), true) : sortIngredients(state, ings);
  const rid = prev ? prev.id : newId('r_');
  const rec = prev ? { ...prev, ...v.clean, ings } : { id: rid, createdAt: now, ...v.clean, ings };
  const recipe = /** @type {Recipe} */ (writeRecord(state, 'recipes', rec, now));
  return { ok: true, id: rid, recipe };
}

/** 删除食谱：软删除（进最近删除，能恢复；加进清单的东西不动）。不在了 → null @param {State} state @param {string} id @param {number} [now] */
export function deleteRecipe(state, id, now = Date.now()) {
  const r = liveRecipe(state, id);
  if (!r) return null;
  return (col(state)[id] = deletedRecord(r, now));
}

// ---------- 加到清单 ----------
/** 能加食材的清单：首页上的食材清单（没删除、没归档，首页的顺序） @param {State} state @returns {List[]} */
export const groceryLists = (state) => homeLists(state).filter(l => l.kind === 'grocery');
/** 默认加到哪张：给了的（快速添加时那张清单）→ 预置的「食材」→ 第一张食材清单；一张都没有 → null @param {State} state @param {string | null} [prefer] */
export function defaultTarget(state, prefer = null) {
  const ls = groceryLists(state);
  return (ls.find(l => l.id === prefer) || ls.find(l => l.id === 'l_groceries') || ls[0] || null)?.id ?? null;
}

/**
 * @typedef {Ingredient & { listName: string, staple: boolean, have: Item | null, haveLabel: string, added: boolean, addedLabel: string, checked: boolean }} RecipeLine
 * listName：加到清单上叫什么（canonicalName，第 21 步：「莲藕」是「藕」的别名 → 「藕」；没有别名的照食谱里写的）；
 * staple：常备品；have：这张清单上已经有的（要买、以后再说，按 listName 找）；haveLabel：它现在显示的数量（「1 个 + 200 g」，没写数量是 ''）；
 * added：have 上已经有这道食谱加过的那一份（needs 里 recipeId 是它）；addedLabel：这道食谱加过的一共多少（「600 g」）；
 * checked：默认勾不勾（常备品、可选的、这道菜已经加过的不勾）
 */
/**
 * 「加到清单」面板里的每一行：按人数换算过的用量（scaleIngredients）、是不是常备品、清单上是不是已经有了、是不是这道菜已经加过。没名字的行不列。
 * 先后照 orderedIngredients（没手动排过的按现在的分类）。
 * 这道菜已经加过的默认不勾：再打开面板多半是来看看加了什么，一下点「加到清单」就把用量翻倍了；真要再做一次，勾上就是再加一份
 * @param {State} state @param {Recipe} recipe @param {{ servings?: number | null, listId?: string | null }} [opts]
 * @returns {RecipeLine[]}
 */
export function recipeLines(state, recipe, { servings = null, listId = null } = {}) {
  const items = isObj(state.data.items) ? state.data.items : {};
  const list = listId ? liveList(state, listId) : null;
  return scaleIngredients({ ...recipe, ings: orderedIngredients(state, recipe) }, servings ?? recipe.servings).filter(g => g.name.trim()).map(g => {
    const staple = isStaple(state, g.name), listName = canonicalName(state, g.name);
    const it = list ? own(items, itemId(state, list.id, listName)) : null;
    const have = it && !it.deleted && (it.status === 'need' || it.status === 'later') ? it : null;
    const mine = have ? needsOf(have).filter(([, n]) => n.recipeId === recipe.id) : [];
    const addedLabel = mine.length ? totalLabel({ qty: null, unit: '', needs: Object.fromEntries(mine) }) : '';
    return { ...g, listName, staple, have, haveLabel: have ? totalLabel(have) : '', added: mine.length > 0, addedLabel, checked: !staple && !g.optional && !mine.length };
  });
}

/**
 * 「加到清单」的确认：先记下这次标 / 取消的常备品（staples：名字 → 是不是），再把勾上的（keys）按人数换算后加进清单（addNeeds，
 * 来源 source 由页面给 'a:<随机>'：每加一次是新的一份，label 抄下食谱名字）。放在 listName 那一样上（第 21 步：「莲藕」「藕」两道菜 → 一行「藕」），
 * 食谱里写的名字不一样时那一份记着它（addNeeds 的 ing → needs.name）。在一次 ctx.mutate 里，一起撤销。
 * 返回 addNeeds 的结果（{ added, updated, ids }）；清单不在 → null
 * @param {State} state @param {Recipe} recipe
 * @param {{ listId: string, servings?: number | null, keys: string[], staples?: Record<string, boolean>, source: string }} opts @param {number} [now]
 */
export function addRecipeToList(state, recipe, { listId, servings = null, keys, staples = {}, source }, now = Date.now()) {
  if (!liveList(state, listId)) return null;
  for (const [name, on] of Object.entries(staples)) setStaple(state, name, on, now);
  const pick = new Set(keys);
  const lines = recipeLines(state, recipe, { servings, listId }).filter(l => pick.has(l.key)).map(l => ({ name: l.listName, qty: l.qty, unit: l.unit, ing: l.name }));
  if (!lines.length) return { added: 0, updated: 0, ids: [] };
  return addNeeds(state, listId, lines, source, { label: recipe.name.trim(), recipeId: recipe.id }, now);
}
