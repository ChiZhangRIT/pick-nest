// 快速记（第 18 步）：日视图里每一顿的「记」打开的面板，日子和这一顿已经定好（标题「记到午饭」，下面一行是哪一天）。
//   搜索框（点按里就 focus：iPhone 弹键盘）空着时列「最近」（记过的名字，新记的在前）和「常吃的」（已经在「最近」里的不重复）；
//   每一行是名字和「一份是多少 · 千卡」（一眼看完；蛋白质这些在点开的详细面板里）。
//   打了字列常吃的、食谱（每人份，没填的是估算的「约」）、营养表（一份是这一样的常用单位「1 个（约 182 g）」，没有的是 100 g，算估算写「约」），
//   最后一行「自己填「…」」= 名字填好的详细面板。列什么都是 core/quickLog.js 的纯函数，这里只画。
//   每一行：点这一行 = 详细面板（ui/logSheet.js，日子、这一顿、1 份、每份营养、一份是多少都填好，还没记；「添加」以后两个面板都关上，回到日视图看得到刚记的）；
//   右边「＋」= 马上记 1 份（addLogEntry，常吃的带 fromFood、食谱带 recipeId、估算的带 estimated），提示条「已记「拿铁」到午饭」能撤销，
//   这一行打个勾、面板不关，接着记下一样（同一样再点一下就是再记一份）；提示条在面板标题那一行上，不盖住下面的「＋」。
//   一个数也没有的、食谱的估算要先看一眼的（一整道菜、有没算进去的食材：core/log.js 的 quickReady）不画「＋」：点这一行，详细面板上填、看说明。
//   面板一直一样高、哪一天和搜索框吸在顶上（键盘弹起来时结果在框下面、键盘上面看得到；往下翻结果收起键盘）。
//   营养表的一样记了以后照样进常吃的（addLogEntry 的规矩），下次在「最近」「常吃的」里，不用再查表。
// 记了以后列表不跟着重排（刚点的那一行不会跳走）；再打字、清空搜索框才按现在的数据重列。
import { h, icon } from './dom.js';
import { t } from '../i18n.js';
import { onEnter, composing } from './form.js';
import { recentFoods, frequentFoods, quickResults, quickLogInput } from '../core/quickLog.js';
import { addLogEntry, quickReady } from '../core/log.js';
import { hasNutrition } from '../core/foods.js';
import { recipeName } from '../core/recipes.js';
import { fmtDayTitle } from '../core/dates.js';
import { formatQty } from '../core/parse.js';
import { logSheet, kcalText, macroShort, nowrapParts } from './logSheet.js';
import { tableName } from './estimateSheet.js';

/** 内置表里的单位 → 文案的键（log.unit.*）：「1 个（约 182 g）」的「个」按界面语言写（繁体「個」「大匙」，英文 piece、tbsp……） */
const UNIT_WORD = { 个: 'piece', 块: 'chunk', 片: 'slice', 根: 'stalk', 条: 'strip', 张: 'sheet', 瓣: 'clove', 朵: 'floret', 把: 'bunch', 包: 'pack', 杯: 'cup', 勺: 'tbsp', 小勺: 'tsp' };
/** 每组最多列几样（再多就再打几个字） */
const SHOW_MAX = 8;
/** 「＋」打了勾以后多久变回「＋」 */
const DONE_MS = 1600;

/**
 * 营养表里一样的一份怎么写（存进「一份是」的就是这个字）：「1 个（约 182 g）」/「100 g」。克数 10 g 以上取整
 * @param {import('../core/quickLog.js').Portion} p
 */
export function portionText(p) {
  if (p.unit === 'g') return t('log.portion100');
  const word = /** @type {Record<string, string>} */ (UNIT_WORD)[p.unit];
  const g = p.grams >= 10 ? Math.round(p.grams) : Math.round(p.grams * 10) / 10;
  return t('log.portion', { unit: word ? t('log.unit.' + word) : p.unit, g: formatQty(g) });
}

/**
 * quickLog(ctx, { date, meal, onSaved })：打开快速记。onSaved(entry)：从详细面板「添加」以后（页面用来翻到那一天）
 * @param {any} ctx @param {{ date: string, meal: string, onSaved?: ((e: any) => void) | null }} opts
 */
export function quickLog(ctx, { date, meal, onSaved = null }) {
  const lang = ctx.lang();
  const mealName = t('plan.meal.' + meal);
  const where = { date, meal: /** @type {any} */ (meal) };
  /** @type {Map<HTMLElement, any>} 打了勾的「＋」→ 变回去的计时 */
  const timers = new Map();

  const q = h('input.f-in.ql-q', { type: 'text', value: '', maxlength: 200, placeholder: t('log.quickPh'), 'aria-label': t('log.quickSearch'), autocomplete: 'off', autocorrect: 'off',
    enterkeyhint: 'search', dataset: { fid: 'ql-q' },
    oninput: (e) => { if (!composing(e)) draw(); }, oncompositionend: () => draw(),
    // 回车（iPhone 的「搜索」）只收起键盘：不替人选第一个（营养表里搜到的第一个不一定是想记的那样）
    onkeydown: onEnter(() => q.blur()) });
  const list = h('div.ql-list', { 'aria-live': 'off' });
  // 往下翻结果时收起键盘（像系统的搜索）：iPhone 的键盘不让面板变矮，挡着的那几行不收起键盘就翻不到
  list.addEventListener('touchmove', () => { if (document.activeElement === q) q.blur(); }, { passive: true });
  // 哪一天和搜索框吸在面板顶上（styles.css 的 .ql-top），面板一直一样高：搜索框不跟着结果多少上下跳
  const s = ctx.sheet(h('div.ql', null, h('div.ql-top', null, h('p.ql-when', null, fmtDayTitle(date, lang)), q), list), {
    title: t('log.quickTitle', { meal: mealName }), cls: 'ql-sheet',
    onClose: () => { for (const id of timers.values()) clearTimeout(id); timers.clear(); },
  });
  // 「＋」以后的提示条（能撤销）放在标题那一行上，不盖住下面接着要点的「＋」（ui/dom.js 的 placeToast）
  const sheetHead = s.el && s.el.querySelector ? s.el.querySelector('.sheet-head') : null;
  if (sheetHead) sheetHead.dataset.toastSlot = '1';

  /** 点这一行：详细面板，填好、还没记；「添加」以后快速记也关上 @param {any} prefill */
  function openDetail(prefill) {
    if (!prefill) { draw(); return; }
    logSheet(ctx, { date, meal, prefill, compact: true, onSaved: (entry) => { s.close(); if (onSaved) onSaved(entry); } });
  }
  /** 「＋」：马上记 1 份，这一行打个勾（一会儿变回「＋」），面板不关 @param {any} row @param {string} name @param {HTMLElement} btn @param {string} label */
  function add(row, name, btn, label) {
    const input = quickLogInput(ctx.state, row, where);
    if (!quickReady(input)) { openDetail(input); return; }
    const res = ctx.mutate(st => addLogEntry(st, input, Date.now()), { undoLabel: t('log.quickAdded', { name: input.title, meal: mealName }) });
    if (!res || !res.ok) return;
    btn.classList.add('done');
    btn.replaceChildren(icon('check'));
    btn.setAttribute('aria-label', t('log.quickDone', { name }));
    clearTimeout(timers.get(btn));
    timers.set(btn, setTimeout(() => { timers.delete(btn); btn.classList.remove('done'); btn.replaceChildren(icon('plus')); btn.setAttribute('aria-label', label); }, DONE_MS));
  }

  /**
   * 一行：名字，下面一份是多少 · 千卡（估算的「约」；只写了营养素没写热量的写短写法的营养素）；右边「＋」（有数的才有）。
   * 一行一眼看完（像 MyFitnessPal 的列表）：蛋白质这些在点开的详细面板里。写的数就是点「＋」会记的（quickLogInput：常吃的是记住的、食谱是现在的每人份）
   * @param {any} row @param {string} name @param {string} fid
   */
  function rowEl(row, name, fid) {
    const input = quickLogInput(ctx.state, row, where);
    const per = input && input.per, can = quickReady(input);
    const est = !!input && input.estimated === true;
    // 食谱的估算要先看一眼的（没有「＋」）：这里就说为什么——一整道菜的数（「整道菜约 980 千卡」）、几样没算进去（和详细面板联想里的写法一样）
    const note = input && input.estNote, whole = !!(note && note.whole), left = note && !whole ? note.missing.length : 0;
    const kc = per && per.kcal != null ? (whole ? t('est.wholeLine', { line: kcalText(per.kcal) }) : kcalText(per.kcal, est))
      : hasNutrition(per) ? macroShort(per) : t('log.noKcal');
    const metaLine = [input && input.serving ? input.serving : null, kc + (left ? t('est.noteMissing', { n: left }) : '')].filter(Boolean).join(' · ');
    const label = t('log.quickAddLabel', { name, meal: mealName });
    const addBtn = can ? h('button.icon-btn.ql-add', { type: 'button', 'aria-label': label, dataset: { fid: fid + '-add' }, onclick: () => add(row, name, addBtn, label) }, icon('plus')) : null;
    return h('li.ql-row', null,
      h('button.ql-open', { type: 'button', dataset: { fid }, onclick: () => openDetail(quickLogInput(ctx.state, row, where)) },
        h('span.ql-name', null, name), metaLine ? h('span.ql-meta', null, nowrapParts(metaLine)) : null),
      addBtn);
  }
  /** @param {string} title @param {HTMLElement[]} rows */
  const group = (title, rows) => h('section.ql-group', null, h('h3.group-h', null, title), h('ul.group.ql-ul', null, rows));

  function draw() {
    const typed = q.value.trim();
    /** @type {HTMLElement[]} */
    const blocks = [];
    if (!typed) {
      const recent = recentFoods(ctx.state, { limit: 10 });
      const freq = frequentFoods(ctx.state, recent, { limit: SHOW_MAX });
      if (recent.length) blocks.push(group(t('log.recent'), recent.map((r, i) => rowEl(r, r.title, 'ql-n-' + i))));
      if (freq.length) blocks.push(group(t('log.frequent'), freq.map(f => rowEl({ kind: 'food', id: f.id }, f.name, 'ql-f-' + f.id))));
      if (!blocks.length) blocks.push(h('p.f-help.ql-empty', null, t('log.quickEmpty')));
    } else {
      const res = quickResults(ctx.state, typed, { limit: SHOW_MAX, lang, nameOf: (food, hit) => tableName(food, lang, hit) });
      if (res.foods.length) blocks.push(group(t('log.frequent'), res.foods.map(f => rowEl({ kind: 'food', id: f.id }, f.name, 'ql-f-' + f.id))));
      if (res.recipes.length) blocks.push(group(t('nav.recipes'), res.recipes.map(r => rowEl({ kind: 'recipe', id: r.id, title: r.name.trim() }, recipeName(r, t), 'ql-r-' + r.id))));
      if (res.table.length) blocks.push(group(t('log.tableGroup'), res.table.map(x => rowEl({ ...x, serving: portionText(x.portion) }, x.name, 'ql-t-' + x.food.id))));
      // 最后一行：自己填（名字填好的详细面板）
      blocks.push(h('ul.group.ql-ul.ql-own-list', null, h('li.ql-row', null,
        h('button.ql-open.ql-own', { type: 'button', dataset: { fid: 'ql-own' }, onclick: () => openDetail({ title: typed, recipeId: null, servings: 1, per: null }) },
          icon('pencil'), h('span.ql-name', null, t('log.quickOwn', { name: typed }))))));
    }
    const a = document.activeElement, fid = a && a.dataset && list.contains(a) ? a.dataset.fid : null;
    list.replaceChildren(...blocks);
    if (fid) { const el = list.querySelector(`[data-fid="${fid}"]`); if (el) el.focus({ preventScroll: true }); }
  }

  draw();
  q.focus();
  return s;
}
