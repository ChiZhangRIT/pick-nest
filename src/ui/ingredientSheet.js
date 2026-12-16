// 一样食材的面板（第 20 步）：「设置 → 食材」点一行、食谱页点一样食材、估算的明细里点名字都打开它。从上到下：
//   名字（写的带说明的「鱼豆腐（切块）」标题是「鱼豆腐」，下面说一句按它算）、几道食谱几样清单上的东西用着；
//   分类：下拉框「自动（蔬果）」/ 能给食材清单用的分类 /「未分类」，选了马上存（core/ingredients.js 的 setIngredientCategory：清单上还没买的跟着换），
//     提示条「「藕」改成了蔬果，清单上 2 样跟着改了」能撤销；选了自己加的分类说一句食谱里照自动的排（食谱只认预置的几类）；
//   营养：现在按什么算（表里的「莲藕」· 74 千卡 / 100 g、指定成的、自己填的、表里没有），「指定成…」「自己填」（ui/estimateSheet.js 的 pickSheet / ownSheet），
//     自己说过的「用回自动认的」（只清营养，自己填的一个多重留着：core/estimate.js 的 clearIngredientNutrition）；
//   一个多重：自己填的、表里的每个单位一行，「改」开一个面板（weightSheet：每个单位一格，淡淡写着表里的，清空就是用回表里的，「加一个单位」，几个一起存）；
//   常备品开关；常去的商店（「自动（按买过的：H Mart）」/ 没删除、没归档的店；指定的店后来归档了照样列着、标「已归档」；只管以后加的）；
//   「别名」（第 21 步）：列出别名、每个「拿掉」；「加别名」（aliasPicker：搜已有的食材或者写一个新名字，有自己设置的先说会并进来）；
//     从「食材」页打开的还有「合并到…」（选另一样：这一样变成它的别名）；
//   「在食谱里改名」（2026-12-15，以前是「食谱」页左上角的「食材替换」）：食谱里写的几种写法一种一行（core/ingredients.js 的 recipeSpellings），
//     点了打开改名的面板（ui/replaceIngredient.js）；改完旧的那一样没有食谱用了，面板换成新名字的（设置都带过去了），再问要不要把旧的设成它的别名；
//   最下面「删除这一样的设置」（忘掉：先问，说清会清掉什么、还有几道食谱几样东西用着；danger，焦点先给「取消」；什么也没记过的不显示）。
// 写的名字是别名（「莲藕」是「藕」的别名）：面板只有一句「是「藕」的别名」（下面写着「藕」现在的分类；点了在同一个面板里换成「藕」的）和「不再是别名」。
// 都是一次 ctx.mutate，提示条能撤销。面板不在页面里：数据变了（撤销、同步）由打开它的页面在 onChange 里调返回的 refresh()；自己改了的马上重画。
// 名字是用户写的（食谱里、清单上），一律 textContent。
import { h, icon } from './dom.js';
import { t, listJoin } from '../i18n.js';
import { field, showErr, discardGuard, onEnter, composing } from './form.js';
import { kcalText, nowrapParts } from './logSheet.js';
import { pickSheet, ownSheet, tableName } from './estimateSheet.js';
import { ingredientRow, ingredientIndex, previewIngredientCategory, setIngredientCategory, setIngredientStore, forgetPreview, forgetIngredient,
  aliasInfo, aliasInto, aliasPreview, unalias, recipeSpellings } from '../core/ingredients.js';
import { canonicalName, canonicalKey, ingredientKey, ingredientMemory, ingredientMems, countedFrom, setStaple, headName } from '../core/memory.js';
import { renameSheet } from './replaceIngredient.js';
import { resolveIngredient, ingredientRecord, saveIngredientFood, clearIngredientNutrition } from '../core/estimate.js';
import { categoriesFor } from '../core/categories.js';
import { categoryGroup } from '../core/recipes.js';
import { catalogCategory } from '../core/catalog.js';
import { unitKey, nameHead } from '../core/nutrition.js';
import { formatQty } from '../core/parse.js';
import { categoryName, normName, live, byOrder, hash64, GROCERY_CATEGORIES } from '../core/store.js';
import { collatorFor } from '../core/group.js';
import { own, isObj } from '../core/util.js';

/** 分类显示成什么：没有、删掉了 → 「未分类」 @param {any} state @param {string | null} id */
function catLabel(state, id) {
  const c = id ? own(isObj(state.data.categories) ? state.data.categories : {}, id) : null;
  return c && !c.deleted ? categoryName(c, t) : t('ing.catNone');
}
/** 商店的名字（删掉了 → ''） @param {any} state @param {string | null} id */
function storeName(state, id) {
  const s = id ? own(isObj(state.data.stores) ? state.data.stores : {}, id) : null;
  return s && !s.deleted ? s.name : '';
}
/**
 * 设别名的确认框里说的（aliasPreview 的结果；「加别名」「合并到…」和改名以后问的同一套）：会并进来的、照那一样的、常吃的会变成食材的营养、带着几个别名。
 * an / inn：提示里写的两个名字。返回 { message, danger }：别名自己设了、那一样也设了的（kept）会从别名上清掉，以后拿掉别名也不回来；
 * 常吃的会变成食材的营养：都是删东西，焦点先给「取消」
 * @param {import('../core/ingredients.js').AliasResult} p @param {string} an @param {string} inn @param {string} lang
 */
function aliasWords(p, an, inn, lang) {
  const parts = (/** @type {string[]} */ xs) => listJoin(xs.map(k => t('ing.part.' + k)), lang);
  const message = [p.moved.length ? t('ing.aliasMoves', { alias: an, into: inn, parts: parts(p.moved) }) : null,
    p.kept.length ? t('ing.aliasKeeps', { into: inn, parts: parts(p.kept) }) : null,
    p.converts ? t('ing.aliasConverts', { into: inn }) : null,
    p.aliases ? t('ing.aliasCarry', { name: an, n: p.aliases }) : null].filter(Boolean).join(lang === 'en' ? ' ' : '');
  return { message, danger: p.kept.length > 0 || p.converts };
}

/**
 * 问一句要不要把 alias（食谱里已经没有了的旧名字）设成 to 的别名——以后清单上写它也算成 to 那一样；答应了就设（aliasInto：设置并过去，一次 ctx.mutate、
 * 提示条能撤销），「不用」什么也不改。说法和「加别名」的确认框一样（aliasWords），前面先说设上以后怎样。
 * 面板里「在食谱里改名」以后问（设置已经带过去了：「把「生抽」设成「酱油」的别名？」）；edit：编辑页直接改了名字、存好以后问（设置还在旧名字上：
 * 「把「火龙果」的设置带到「红龙果」，并设成别名？」，views/recipeEdit.js 用 core/ingredients.js 的 renamedInSave 挑出要问的）。返回 Promise<boolean>：设了没有
 * @param {any} ctx @param {string} alias @param {string} to @param {{ edit?: boolean }} [opts]
 */
export async function askAlias(ctx, alias, to, { edit = false } = {}) {
  const lang = ctx.lang(), into = headName(ctx.state, to);
  const p = aliasPreview(ctx.state, alias, to);
  if (!p.ok || !p.changed) return false;
  const w = aliasWords(p, alias, into, lang);
  const message = [t(edit ? 'ing.editAliasLead' : 'ing.renAliasLead', { alias, into }), w.message].filter(Boolean).join(lang === 'en' ? ' ' : '');
  const title = t(edit ? 'ing.editAliasQ' : 'ing.aliasQ', { alias, into });
  if (!(await ctx.confirm({ title, message, confirmLabel: t('ing.aliasGo'), cancelLabel: t('ing.renAliasNo'), ...(w.danger ? { danger: true } : {}) }))) return false;
  const label = t('ing.aliasSet', { alias, into }) + (p.items ? t('ing.moved', { n: p.items }) : '');
  ctx.mutate(x => aliasInto(x, alias, to, Date.now()), { undoLabel: label });
  return true;
}

/**
 * ingredientSheet(ctx, 写的名字, { onChange, onClose, merge })：打开面板。onChange：自己改了数据以后（打开它的面板要跟着重画时给，比如估算的明细）。
 * onClose：关上以后——打开它的那个按钮多半在改的时候跟着重画、换掉了（「食材」页那一行挪到了别的组），浏览器把焦点还给不在了的按钮
 * 就落到 <body> 上，键盘、读屏的人回到页面最上面；打开的地方在这里把焦点放回同一个 data-fid 的新按钮。
 * merge：有「合并到…」（「食材」页打开的；食谱页、估算明细里打开的是看那一样食材，不在那里把它并掉）。
 * 返回 { refresh, isOpen }；名字是空的 → null
 */
export function ingredientSheet(ctx, written, { onChange = null, onClose = null, merge = false } = {}) {
  const lang = ctx.lang();
  if (!ingredientRow(ctx.state, written)) return null;
  const box = h('div.form.ing-sheet');
  let open = true;
  /** 这一样的名字（写到 canonical 那一条、营养那一条都按它） */
  const nameOf = () => { const r = ingredientRow(ctx.state, written); return r ? r.name : canonicalName(ctx.state, written); };
  const changed = () => { refresh(); if (onChange) onChange(); };

  function draw() {
    // 写的名字是别名：只说是哪一样的别名（点了换成那一样的面板）、「不再是别名」
    const ali = aliasInfo(ctx.state, written);
    if (ali) { drawAlias(ali); return; }
    const row = ingredientRow(ctx.state, written);
    if (!row) { s.close(); return; }
    s.setTitle(row.name);
    const st = ctx.state, name = row.name;
    const res = resolveIngredient(st, name);

    // ---------- 上面一句：按哪一样算、谁用着 ----------
    const used = [row.recipes ? t('ing.usedRecipes', { n: row.recipes }) : null, row.items ? t('ing.usedItems', { n: row.items }) : null].filter(Boolean);
    const head = h('div.ing-head', null,
      normName(written) !== normName(name) ? h('p.f-help.ing-based', null, t('ing.basedOn', { written: String(written).trim(), name })) : null,
      h('p.f-help.ing-used', null, used.length ? used.join(' · ') : t('ing.usedNone')));

    // ---------- 分类 ----------
    const cats = categoriesFor(st, 'grocery');
    const auto = row.category.set ? null : row.category.id;
    const catSel = h('select.f-in', { dataset: { fid: 'ing-cat' }, onchange: () => setCategory(catSel.value) },
      // 自己选过分类时，「自动」是对照表认的那个（改回自动以后就是它）
      h('option', { value: 'auto' }, t('ing.catAuto', { name: catLabel(st, row.category.set ? catalogCategory(st, name) : auto) })),
      cats.map(c => h('option', { value: c.id }, categoryName(c, t))),
      h('option', { value: 'none' }, t('ing.catNone')));
    catSel.value = !row.category.set ? 'auto' : row.category.id && cats.some(c => c.id === row.category.id) ? row.category.id : 'none';
    // 选的是自己加的分类：食谱只认预置的几类，照自动的排。没选过、自动的分类和食谱里自动排的那一组不一样（豆腐：清单上在「蔬果」，
    // 食谱里在「蛋奶豆制品」）也说一句：不然选一个看着和「自动（蔬果）」一样的「蔬果」，食谱里它突然挪到了蒜旁边
    const chosen = row.category.set && row.category.id ? own(st.data.categories, row.category.id) : null;
    const custom = !!chosen && !GROCERY_CATEGORIES.includes(chosen.sys);
    const group = t('ing.grp.' + row.group);
    const help = custom ? t('ing.catCustom', { group }) : !row.category.set && categoryGroup(st, auto) !== row.group ? t('ing.catGroupAuto', { group }) : t('ing.catHelp');
    const catRow = field(t('ing.category'), catSel, { help });

    // ---------- 营养 ----------
    const per = row.nutrition.kcal != null ? t('ing.per100', { kcal: kcalText(row.nutrition.kcal) }) : t('ing.noNut');
    const food = res.food ? tableName(res.food, lang, name) : '';
    const srcLine = row.nutrition.source === 'mine' ? t('ing.src.mine', { per }) : row.nutrition.source === 'manual' ? t('ing.src.manual', { food, per })
      : row.nutrition.source === 'table' ? t('ing.src.table', { food, per }) : t('ing.src.none');
    const line = { key: 'ing', name, unit: '', mine: res.mine, food: res.food, source: res.source };
    const nut = h('section.ing-sec.ing-nut', null, h('h3.group-h', null, t('ing.nut')), h('p.ing-src', null, srcLine),
      h('div.est-acts', null,
        h('button.link-btn', { type: 'button', 'aria-label': t('est.pickLabel', { name }), dataset: { fid: 'ing-pick' }, onclick: () => pickSheet(ctx, line, changed) }, t('est.pick')),
        h('button.link-btn', { type: 'button', 'aria-label': t('est.ownLabel', { name }), dataset: { fid: 'ing-own' }, onclick: () => ownSheet(ctx, line, changed, { weight: false }) }, t('est.own')),
        // 「用回自动认的」只管营养：一个多重在下面一块，不跟着清掉（clearIngredientNutrition）
        res.source === 'mine' || res.source === 'manual' ? h('button.link-btn', { type: 'button', 'aria-label': t('est.autoLabel', { name }), dataset: { fid: 'ing-auto' },
          onclick: () => { ctx.mutate(x => clearIngredientNutrition(x, name, Date.now()), { undoLabel: t('est.cleared', { name }) }); changed(); } }, t('est.auto')) : null));

    // ---------- 一个多重 ----------
    const mineG = res.mine && isObj(res.mine.grams) ? res.mine.grams : {}, tableG = res.food ? res.food.grams : {};
    const wt = [...Object.entries(mineG).map(([u, g]) => t('ing.weight', { unit: u, g: formatQty(g) })),
      ...Object.entries(tableG).filter(([u]) => mineG[u] == null).map(([u, g]) => t('ing.weightTable', { unit: u, g: formatQty(g) }))];
    const weights = h('section.ing-sec.ing-weights', null,
      h('div.ing-sec-head', null, h('h3.group-h', null, t('ing.weights')),
        row.nutrition.source ? h('button.link-btn', { type: 'button', 'aria-label': t('ing.weightsLabel', { name }), dataset: { fid: 'ing-weights' },
          onclick: () => weightSheet(ctx, name, changed) }, t('ing.weightsEdit')) : null),
      // 每个单位一段不折开（「一根 115 g（表里的）」不折成两行），只在「 · 」后面折
      h('p.ing-src', null, ...(!row.nutrition.source ? [t('ing.weightsNeedNut')] : wt.length ? nowrapParts(wt.join(' · ')) : [t('ing.weightsNone')])));

    // ---------- 常备品 ----------
    // 名字只是「常备品」（和 keepAwake.js 的开关一样给 aria-label）：不给的话名字是按钮里所有的字，下面那句又被 aria-describedby 念一遍
    const staple = h('button.group-row.ing-switch', { type: 'button', role: 'switch', 'aria-checked': String(row.staple), 'aria-label': t('ing.staple'), 'aria-describedby': 'ing-staple-hint',
      dataset: { fid: 'ing-staple' }, onclick: () => {
        const on = !row.staple;
        ctx.mutate(x => setStaple(x, name, on, Date.now()), { undoLabel: t(on ? 'ing.stapleOn' : 'ing.stapleOff', { name }) });
        changed();
      } },
    h('span.ing-switch-text', null, h('span.ing-switch-t', null, t('ing.staple')), h('span.ing-switch-hint', { id: 'ing-staple-hint' }, t('ing.stapleHint'))),
    h('span.awake-switch', { 'aria-hidden': 'true' }));

    // ---------- 常去的商店 ----------
    // 指定的：这一行生效的（别的写法上记着的也算，和列表、食谱用的一样）；canonical 那一条指定的店后来归档了，照样选着、标「已归档」
    const cm = ingredientMemory(st, name), pickedId = row.store.set ? row.store.id : cm && cm.storeId ? cm.storeId : null;
    const stores = live(st, 'stores').filter(x => !x.archived || x.id === pickedId).sort(byOrder);
    const bought = countedFrom(st, ingredientMems(st, name));
    const storeSel = h('select.f-in', { dataset: { fid: 'ing-store' }, onchange: () => setStore(storeSel.value) },
      h('option', { value: 'auto' }, bought ? t('ing.storeAuto', { store: storeName(st, bought) }) : t('ing.storeAutoNone')),
      stores.map(x => h('option', { value: x.id }, x.archived ? t('item.storeArchived', { name: x.name }) : x.name)));
    storeSel.value = pickedId && stores.some(x => x.id === pickedId) ? pickedId : 'auto';
    const storeRow = field(t('ing.store'), storeSel, { help: t('ing.storeHelp') });

    // ---------- 别名（第 21 步） ----------
    const aliases = h('section.ing-sec.ing-aliases', null,
      h('div.ing-sec-head', null, h('h3.group-h', null, t('ing.aliases')),
        h('button.link-btn', { type: 'button', 'aria-label': t('ing.aliasAddLabel', { name }), 'aria-haspopup': 'dialog', dataset: { fid: 'ing-alias-add' },
          onclick: () => aliasPicker(ctx, { mode: 'add', name, key: row.key, done: changed }) }, t('ing.aliasAdd'))),
      row.aliases.length ? h('ul.group.ing-alias-list', null, row.aliases.map(a => h('li.group-row.ing-alias', null,
        h('span.ing-alias-name', null, a.name),
        h('button.link-btn.ing-unalias', { type: 'button', 'aria-label': t('ing.aliasRemoveLabel', { alias: a.name }), dataset: { fid: 'ing-unalias-' + hash64(a.key) },
          onclick: () => removeAlias(a.name) }, t('ing.aliasRemove'))))) : null,
      h('p.f-help.ing-alias-help', null, t(row.aliases.length ? 'ing.aliasHelp' : 'ing.aliasNone', { name })),
      merge ? h('div.est-acts', null, h('button.link-btn', { type: 'button', 'aria-label': t('ing.mergeLabel', { name }), 'aria-haspopup': 'dialog', dataset: { fid: 'ing-merge' },
        onclick: () => aliasPicker(ctx, { mode: 'into', name, key: row.key, done: changed }) }, t('ing.mergeInto'))) : null);

    // ---------- 在食谱里改名 ----------
    // 一种写法一行（「盐」「盐（腌料）」、别名「海盐」各一行，几道食谱用到）；没有食谱用到的不画（改名只改食谱里写的字，清单上的不改）
    const spells = recipeSpellings(st, name, collatorFor(lang));
    const rename = spells.length ? h('section.ing-sec.ing-rename', null, h('h3.group-h', null, t('ing.rename')),
      h('ul.group.rep-hits.ing-ren-list', null, spells.map(x => h('li', null,
        h('button.group-row.rep-hit.go.ing-ren', { type: 'button', 'aria-haspopup': 'dialog', 'aria-label': t('ing.renameLabel', { name: x.name, n: x.n }),
          dataset: { fid: renFid(x.name) }, onclick: () => renameIt(x.name) },
          h('span.rep-name', null, x.name), h('span.rep-n', null, t('ing.renameN', { n: x.n })))))),
      h('p.f-help.ing-ren-help', null, t('ing.renameHelp'))) : null;

    // ---------- 忘掉 ----------
    const forget = row.own ? h('div.ing-foot', null, h('button.btn.block.danger', { type: 'button', dataset: { fid: 'ing-forget' }, onclick: () => forgetIt() }, t('ing.forget'))) : null;

    box.replaceChildren(...[head, catRow, nut, weights, h('div.group.ing-staple', null, staple), storeRow, aliases, rename, forget].filter(Boolean));
  }

  /**
   * 别名的面板：是哪一样的别名（点了在同一个面板里换成那一样的：打开它的页面拿着的还是这一个面板，数据变了照样重画）、「不再是别名」。
   * 那一行下面写着那一样现在的分类：别名的面板上最常想知道的就是「它算哪一类」，不用再点一下。读屏念的名字说点了去哪（看得见的字在最前面）
   */
  function drawAlias(ali) {
    s.setTitle(ali.name);
    const into = ali.into, main = ingredientRow(ctx.state, into);
    box.replaceChildren(...[
      normName(nameHead(written)) !== normName(written) ? h('p.f-help.ing-based', null, t('ing.basedOn', { written: String(written).trim(), name: ali.name })) : null,
      h('div.group.ing-alias-of', null, h('button.group-row.go.ing-alias-go', { type: 'button', 'aria-label': t('ing.aliasOfLabel', { into }),
        ...(main ? { 'aria-describedby': 'ing-alias-of-cat' } : {}), dataset: { fid: 'ing-alias-of' },
        onclick: () => { written = into; draw(); const el = box.querySelector('[data-fid="ing-cat"]'); if (el) el.focus(); } },
        h('span.ing-alias-of-text', null, h('span.ing-alias-of-t', null, t('ing.aliasOf', { into })),
          main ? h('span.ing-alias-of-cat', { id: 'ing-alias-of-cat' }, t('ing.aliasOfCat', { cat: catLabel(ctx.state, main.category.id) })) : null))),
      h('p.f-help', null, t('ing.aliasOfHelp', { into })),
      h('div.ing-foot', null, h('button.btn.block', { type: 'button', dataset: { fid: 'ing-unalias' }, onclick: () => {
        ctx.mutate(x => unalias(x, ali.name, Date.now()), { undoLabel: t('ing.unaliased', { alias: ali.name, into }) });
        changed();
        const el = box.querySelector('[data-fid="ing-cat"]');
        if (el) el.focus();
      } }, t('ing.unalias'))),
    ].filter(Boolean));
  }


  function setCategory(v) {
    const choice = v === 'auto' ? 'auto' : v === 'none' ? null : v;
    const name = nameOf();
    // 提示条（撤销靠它）要先写好：先在拷贝上算一遍清单上会跟着换几样、改完是哪一类
    const p = previewIngredientCategory(ctx.state, name, choice);
    if (!p.ok) return;
    const cat = catLabel(ctx.state, p.category ? p.category.id : null);
    const label = t(choice === 'auto' ? 'ing.catAutoSet' : 'ing.catSet', { name, cat }) + (p.moved ? t('ing.moved', { n: p.moved }) : '');
    ctx.mutate(x => setIngredientCategory(x, name, choice, Date.now()), { undoLabel: label });
    changed();
  }
  /** 拿掉一个别名：它变回独立的一样，什么设置也没有（搬过来的不搬回去） @param {string} alias */
  function removeAlias(alias) {
    const name = nameOf();
    ctx.mutate(x => unalias(x, alias, Date.now()), { undoLabel: t('ing.unaliased', { alias, into: name }) });
    changed();
    const el = box.querySelector('[data-fid="ing-alias-add"]');
    if (el && !box.contains(document.activeElement)) el.focus();
  }
  /** 「在食谱里改名」一行的 data-fid（写法是用户写的字，按哈希给） @param {string} n */
  const renFid = (n) => 'ing-ren-' + hash64(normName(n));
  /** 打开改名的面板；改完旧的那一样没有食谱用了（alias）：面板换成新名字的，再问要不要把旧的设成它的别名 @param {string} from */
  function renameIt(from) {
    renameSheet(ctx, from, { done: (res, to) => {
      // 新名字是别的一样的别名（「豉油」是「酱油」的）：换成那一样的面板，不是别名的那一页
      if (res.alias) written = canonicalName(ctx.state, to);
      changed();
      // 点的那一行多半跟着重画、不在了（换成了新名字的面板）：焦点给新名字那一行，没有就给这一节的第一行
      const el = box.querySelector(`[data-fid="${renFid(to)}"]`) || box.querySelector('.ing-ren') || box.querySelector('[data-fid="ing-cat"]');
      if (el) el.focus();
      if (res.alias) offerAlias(res.alias, to);
    } });
  }
  /** 改名以后问一句要不要把旧的那一样设成新名字的别名（askAlias），设了面板跟着重画 @param {string} alias @param {string} to */
  async function offerAlias(alias, to) { if (await askAlias(ctx, alias, to)) changed(); }
  function setStore(v) {
    const name = nameOf(), id = v === 'auto' ? null : v;
    const label = id ? t('ing.storeSet', { name, store: storeName(ctx.state, id) }) : t('ing.storeAutoSet', { name });
    ctx.mutate(x => setIngredientStore(x, name, id, Date.now()), { undoLabel: label });
    changed();
  }
  async function forgetIt() {
    const name = nameOf();
    const p = forgetPreview(ctx.state, name);
    const parts = p.clears.length ? listJoin(p.clears.map(k => t('ing.part.' + k))) : t('ing.part.record');
    const users = [p.recipes ? t('ing.nRecipes', { n: p.recipes }) : null, p.items ? t('ing.nItems', { n: p.items }) : null].filter(Boolean);
    // 两句接在一起：英文中间空一格，中文不空
    const message = t('ing.forgetMsg', { parts }) + (users.length ? (lang === 'en' ? ' ' : '') + t('ing.forgetUsed', { what: listJoin(users) }) : '');
    if (!(await ctx.confirm({ title: t('ing.forgetQ', { name }), message, confirmLabel: t('common.delete'), danger: true }))) return;
    ctx.mutate(x => forgetIngredient(x, name, Date.now()), { undoLabel: t('ing.forgotten', { name }) });
    s.close();
    if (onChange) onChange();
  }

  function refresh() {
    if (!open) return;
    const a = document.activeElement, fid = a && a.dataset && box.contains(a) ? a.dataset.fid : null;
    draw();
    const el = fid ? box.querySelector(`[data-fid="${fid}"]`) : null;
    if (el) el.focus({ preventScroll: true });
  }
  // onClose 晚一步：刚改过数据（忘掉）就关上的，页面还没重画（app 在 microtask 里调 onChange），等它画完再找要给焦点的那一行
  const s = ctx.sheet(box, { title: nameOf(), cls: 'ing-sheet-dlg', onClose: () => { open = false; if (onClose) queueMicrotask(onClose); } });
  draw();
  return { refresh, isOpen: () => open };
}

/**
 * 选一样食材设别名（第 21 步）：mode 'add'（「加别名」：选的那一样变成 name 的别名）/ 'into'（「合并到…」：name 变成选的那一样的别名）。
 * 搜「食材」页的那些（ingredientIndex：名字、写过的写法、别名都算；不列它自己，它的别名本来就在它那一行里不另列），按名字排、开头对上的在前；
 * 写的字不是哪一样的名字时多一个「把「…」加成别名」（新的一样；现在是别的一样的别名的，说一句会改过来）。
 * 选了：先在拷贝上算一遍（aliasPreview），别名那边有自己的设置、带着别名的先问（说哪几样并进来、哪几样照那一样的），再一次 ctx.mutate，提示条能撤销
 * @param {any} ctx @param {{ mode: 'add' | 'into', name: string, key: string, done: () => void }} opts
 */
export function aliasPicker(ctx, { mode, name, key, done }) {
  const lang = ctx.lang(), collator = collatorFor(lang);
  const q = h('input.f-in.rep-q.ali-q', { type: 'search', placeholder: t('ing.pickPh'), 'aria-label': t('ing.pickPh'), autocomplete: 'off', autocorrect: 'off',
    autocapitalize: 'off', spellcheck: 'false', enterkeyhint: 'search', maxlength: 100, dataset: { fid: 'ali-q' },
    oninput: (e) => { if (!composing(e)) drawHits(); }, oncompositionend: () => drawHits(),
    // 回车只在没有歧义时选（drawHits 的 enterBtn：「把「…」加成别名」那一项、名字就是写的那一样）：选了就改数据，搜到的第一个不一定是要的
    // （「藕」的「加别名」里打「藕」，第一个是「藕粉」）。别的时候和「指定成…」的搜索一样只收起键盘，看下面搜到的
    onkeydown: onEnter(() => { if (enterBtn) enterBtn.click(); else q.blur(); }) });
  const note = h('p.f-help.rep-none.ali-note', { role: 'status' });
  const hitsEl = h('ul.group.rep-hits.ali-hits');

  const typedText = () => String(q.value || '').trim();
  /** 回车选哪一个（没有歧义的那个；没有 → null） @type {any} */
  let enterBtn = null;
  /** 能选的几样：不是它自己；按名字，开头就是搜索词的在前 */
  function options() {
    const head = normName(typedText());
    return ingredientIndex(ctx.state, { query: typedText(), collator }).flatMap(g => g.rows).filter(r => r.key !== key)
      .sort((a, b) => (head ? Number(!normName(a.name).startsWith(head)) - Number(!normName(b.name).startsWith(head)) : 0) || collator.compare(a.name, b.name));
  }
  function drawHits() {
    const typed = typedText(), rows = options().slice(0, 50);
    const items = [];
    let msg = '';
    enterBtn = null;
    if (typed) {
      const ik = ingredientKey(typed), ck = canonicalKey(ctx.state, typed);
      if (ik === key) msg = t('ing.pickSelf', { name });
      // 写的已经是这一样的别名：加别名时说已经是了；合并到…时也这么说（它在这一样的一行里，不在下面列着，不说的话看着像「找不到」）
      else if (ck === key) msg = t('ing.pickAlready', { q: nameHead(typed), name });
      // 「合并到…」写的是别的一样的别名：那一样本来就在下面（搜别名也找得到），不另给一个
      else if (!rows.some(r => r.key === ik) && (mode === 'add' || ck === ik)) {
        // 写的是别的一样的别名：加成这一样的别名就是从那一样那里挪过来
        const other = ck !== ik ? canonicalName(ctx.state, typed) : '';
        const label = mode === 'add' ? t('ing.pickNew', { q: nameHead(typed) }) : t('ing.pickNewInto', { q: nameHead(typed) });
        const btn = h('button.group-row.rep-hit.go.ali-new', { type: 'button', dataset: { fid: 'ali-new' },
          onclick: () => (mode === 'add' ? choose(typed, name, nameHead(typed), name) : choose(name, typed, name, other || nameHead(typed))) },
          h('span.rep-name', null, label), other && mode === 'add' ? h('span.rep-n', null, t('ing.pickMove', { into: other })) : null);
        items.push(h('li', null, btn));
        enterBtn = btn;
      }
    }
    const exact = typed && !msg ? ingredientKey(typed) : '';
    rows.forEach((r) => {
      const btn = h('button.group-row.rep-hit.go.ali-hit', { type: 'button', dataset: { fid: 'ali-hit-' + hash64(r.key) },
        onclick: () => (mode === 'add' ? choose(r.name, name, r.name, name) : choose(name, r.name, name, r.name)) },
        h('span.rep-name', null, r.name),
        r.aliases.length ? h('span.rep-n', null, t('ing.aliasLine', { names: listJoin(r.aliases.map(a => a.name), lang) })) : null);
      // 写的就是这一样（名字、带说明的写法）：回车选它
      if (exact && !enterBtn && r.key === exact) enterBtn = btn;
      items.push(h('li', null, btn));
    });
    if (!msg && !items.length) msg = typed ? t('ing.noHits', { q: typed }) : t('ing.pickNone');
    note.textContent = msg;
    note.hidden = !msg;
    hitsEl.hidden = !items.length;
    hitsEl.replaceChildren(...items);
  }
  /** alias 变成 into 的别名：有要并进去的先问。an / inn：提示里写的两个名字 @param {string} alias @param {string} into @param {string} an @param {string} inn */
  async function choose(alias, into, an, inn) {
    const p = aliasPreview(ctx.state, alias, into);
    if (!p.ok) { note.textContent = t(p.reason === 'loop' ? 'ing.pickSelf' : 'ing.pickNone', { name: inn }); note.hidden = false; return; }
    if (!p.changed) { note.textContent = t('ing.pickAlready', { q: an, name: inn }); note.hidden = false; return; }
    if (p.moved.length || p.kept.length || p.aliases) {
      const { message, danger } = aliasWords(p, an, inn, lang);
      if (!(await ctx.confirm({ title: t('ing.aliasQ', { alias: an, into: inn }), message, confirmLabel: t('ing.aliasGo'), ...(danger ? { danger: true } : {}) }))) return;
    }
    const label = t('ing.aliasSet', { alias: an, into: inn }) + (p.items ? t('ing.moved', { n: p.items }) : '');
    ctx.mutate(x => aliasInto(x, alias, into, Date.now()), { undoLabel: label });
    s.close();
    done();
  }
  const s = ctx.sheet(h('div.form.ali', null,
    h('p.f-help.ali-help', null, t(mode === 'add' ? 'ing.pickHelpAdd' : 'ing.pickHelpInto', { name })),
    h('div.add-wrap.rep-search', null, icon('search', { cls: 'add-ic' }), q), note, hitsEl), {
    title: t(mode === 'add' ? 'ing.pickTitleAdd' : 'ing.pickTitleInto', { name }), cls: 'rep-sheet ali-sheet',
    foot: [h('button.btn', { type: 'button', onclick: () => s.close() }, t('common.cancel'))],
  });
  drawHits();
  q.focus();
  return s;
}

/**
 * 「一个多重」：自己填的、表里有的单位一格一个（格子里淡淡写着表里的；清空 = 用回表里的），「加一个单位」多一行（单位 + 克）。
 * 「保存」把改了的几样在一次 ctx.mutate 里存（saveIngredientFood 的 grams + unit），先用不改数据的 ingredientRecord 一样一样查（和「自己填」同一套）
 * @param {any} ctx @param {string} name @param {() => void} done
 */
export function weightSheet(ctx, name, done) {
  const res = resolveIngredient(ctx.state, name);
  const mineG = res.mine && isObj(res.mine.grams) ? res.mine.grams : {}, tableG = res.food ? res.food.grams : {};
  const units = [...new Set([...Object.keys(mineG), ...Object.keys(tableG)])];
  const num = (/** @type {any} */ v) => (v == null ? '' : formatQty(v));
  /** @type {{ unit: string, input: any, unitIn: any, row: any, init: string }[]} */
  const rows = [];
  const list = h('div.ing-wt-list');
  function addRow(unit) {
    const fresh = unit == null;
    // 新加的那一行两个框：单位、克——克的框看得见写着「克」（不然只有读屏知道第二个框是什么）
    const input = h('input.f-in.nut-in', { type: 'text', inputmode: 'decimal', value: fresh ? '' : num(mineG[unit]), placeholder: fresh ? t('ing.gramsName') : num(tableG[unit]),
      autocomplete: 'off', enterkeyhint: 'done', dataset: { fid: 'ing-wt-' + (fresh ? 'new' + rows.length : unit) }, onkeydown: onEnter(() => save()) });
    const unitIn = fresh ? h('input.f-in.ing-wt-unit', { type: 'text', maxlength: 20, placeholder: t('ing.unitPh'), 'aria-label': t('ing.unitName'), autocomplete: 'off',
      enterkeyhint: 'next', dataset: { fid: 'ing-wt-unit' + rows.length } }) : null;
    if (fresh) input.setAttribute('aria-label', t('ing.gramsName'));
    const row = fresh ? field(t('ing.newUnit'), unitIn, { wrap: h('div.ing-wt-new', null, unitIn, input) }) : field(t('ing.unitField', { unit }), input);
    const r = { unit: fresh ? '' : unit, input, unitIn, row, init: input.value };
    input.addEventListener('input', () => showErr(row, null));
    if (unitIn) unitIn.addEventListener('input', () => showErr(row, null));
    rows.push(r);
    list.append(row);
    return r;
  }
  for (const u of units) addRow(u);
  const err = h('p.f-err', { role: 'alert', hidden: true });
  const addBtn = h('button.btn.ing-wt-add', { type: 'button', dataset: { fid: 'ing-wt-add' }, onclick: () => { const r = addRow(null); r.unitIn.focus(); } }, icon('plus'), t('ing.addUnit'));
  /** 要存的：改了的格子、新加的写了单位的 → [{ unit, grams, r }]；单位重了的报错 */
  function changes() {
    const out = [], seen = new Set(units.map(u => unitKey(u)));
    for (const r of rows) {
      if (r.unitIn) {
        const u = r.unitIn.value.trim();
        if (!u && !r.input.value.trim()) continue;
        if (!u) { out.push({ r, error: 'ing.err.unit' }); continue; }
        if (seen.has(unitKey(u))) { out.push({ r, error: 'ing.err.unitDup' }); continue; }
        seen.add(unitKey(u));
        out.push({ r, unit: u, grams: r.input.value });
      } else if (r.input.value.trim() !== r.init) out.push({ r, unit: r.unit, grams: r.input.value });
    }
    return out;
  }
  const dirty = () => rows.some(r => r.input.value.trim() !== r.init || (r.unitIn && r.unitIn.value.trim()));
  function save() {
    const todo = changes();
    let bad = null;
    err.hidden = true;
    for (const c of todo) {
      const e = c.error || (() => { const chk = ingredientRecord(ctx.state, name, { grams: c.grams, unit: c.unit }, Date.now()); return chk.ok ? null : chk.errors.grams || chk.errors.kcal || null; })();
      if (e === 'est.err.needPer') { err.textContent = t('ing.weightsNeedNut'); err.hidden = false; return; }
      showErr(c.r.row, e);
      if (e && !bad) bad = c.r;
    }
    if (bad) { (bad.unitIn && !bad.unitIn.value.trim() ? bad.unitIn : bad.input).focus(); return; }
    if (todo.length) {
      ctx.mutate(st => { for (const c of todo) saveIngredientFood(st, name, { grams: c.grams, unit: c.unit }, Date.now()); }, { undoLabel: t('ing.weightsSaved', { name }) });
    }
    s.close();
    done();
  }
  const s = ctx.sheet(h('div.form.ing-wt', null, list, addBtn, err, h('p.f-help', null, t('ing.weightsHelp'))), {
    title: t('ing.weightsTitle', { name }), cls: 'ing-wt-sheet',
    beforeClose: discardGuard(ctx, dirty, () => s),
    foot: [h('button.btn', { type: 'button', onclick: () => s.tryClose() }, t('common.cancel')),
      h('button.btn.primary', { type: 'button', dataset: { fid: 'ing-wt-save' }, onclick: () => save() }, t('common.save'))],
  });
  if (rows[0]) rows[0].input.focus(); else { const r = addRow(null); r.unitIn.focus(); }
  return s;
}
