// 记一样吃的 / 改一条的面板（第 13 步）：日历里每天「吃了什么」的「+」、计划里一道菜的「吃了」、点一条记过的（改它）。
//   吃了什么：上面一个框，打字时联想常吃的（core/foods.js 的 foodSuggestions：开头对上的在前，再按记过几次、最近一次；框空着时列「常吃的」）
//       和食谱（searchRecipes，名字对上的在前）；点常吃的 = 名字和每份营养填好；点食谱 = 选上这道（「换一个」），营养用食谱的每人份；
//       都不点就是自己写的（存的时候记进常吃的，下次联想）；写的正好是常吃的名字（没点它）、营养框还空着：自动填上记住的（再改成别的名字、框没动过，就拿掉）。
//       计划里的菜「吃了」：那道食谱已经选好（只写一句的「出去吃」是框里的字，记过的用记住的营养）、那一天那一顿、1 份。
//   哪一天、哪一顿（新记的默认现在这一顿：core/log.js 的 mealAt）、几份（−/+ 每次半份）、每份营养（热量千卡、蛋白质 / 碳水 / 脂肪克，都能不填），
//   不是 1 份时下面写合计；食谱还没填每人份营养时多一个「也记到食谱里」（默认勾着：下次「吃了」直接带上）；备注。
//   第 15 步：食谱没填每人份营养、按食材估算得出来的，框里先填上估算的（说一句「用的是估算的」，哪几样没算进去、是不是一整道：core 的 estNote），
//   没改过就记成 estimated（日历上写「约」），
//   这时没有「也记到食谱里」（食谱本来就用估算，抄成手动的以后就不跟着食材变了）；改了框里的数就是自己填的，又有「也记到食谱里」。
//   改的时候名字是普通的输入框（是抄下来的，改了也不连到别的上），还有「删除这一条」（不用确认，10 秒内能撤销）。
// 营养是记的时候抄下来的：存的是每份 × 份数的合计（core/log.js 的 addLogEntry）；改的时候框里是每份（合计 ÷ 份数，最多一位小数），
//   只交改了的那几个框（core 的 editedTotals：没动的照原来的合计、份数变了按比例变，不会因为框里四舍五入过就变一点；下面的合计也这样算）。
// 第 18 步：快速记（ui/quickLog.js）点一行打开的也是这个面板：prefill 是 core/quickLog.js 的 quickLogInput 给的（名字、每份、一份是多少、估算的都填好，还没记），
//   日子和这一顿已经定好，两行并成一行「12月3日 · 午饭」（compact，点了再展开改）。多一个可以不填的「一份是」（serving：「1 个（约 182 g）」，
//   只给人看、不参与计算；连着食谱的没有：食谱的一份就是每人份）。常吃的记住的是估算的（营养表的、AI 的）：框里的数没改过照旧记成估算的（写「约」）。
// 第 19 步：AI 估算的结果（core/aiNutrition.js 的 foodPrefill）也从快速记打开这个面板（ai：{ mode, note, items }）：上面一条「AI 估算，数字是大概的」
//   （打字、拍一盘菜：没改过照样记成估算的）/「照营养标签读的，请对一下」（不算估算），紧跟着这一份的数，下面是 AI 的说明、拍一盘菜认出的几样（收起来的）——
//   只显示（textContent），不存；AI 没认出名字的焦点给名字框。点「添加」才记，记了照常进常吃的（下次不用再问 AI）。
// 「添加」/「保存」才存；有改动时关面板先问「放弃没保存的修改？」，面板里马上生效的「删除」也先问（closeThen）。面板不在页面里：页面重画不打断输入。
// 显示营养的几个小函数（kcalText、macroText、nutritionLine，画进页面时套 nowrapParts）也在这里：日历的每一天（ui/dayLog.js）、食谱页、设置共用。
import { h, icon } from './dom.js';
import { t, listJoin } from '../i18n.js';
import { field, showErr, discardGuard, closeThen, onEnter, composing } from './form.js';
import { liveLog, validateLogEntry, addLogEntry, editLogEntry, deleteLogEntry, logFromPlan, logFromRecipe, logFromFood, perServing, editedTotals, mealAt, MEALS, NUTRIENTS, LOG_SERVINGS_MAX } from '../core/log.js';
import { foodSuggestions, foodOf, hasNutrition, scaleNutrition, readNutrition } from '../core/foods.js';
import { liveRecipe, recipeName, searchRecipes } from '../core/recipes.js';
import { recipeNutrition } from '../core/estimate.js';
import { collatorFor } from '../core/group.js';
import { formatQty, readQty } from '../core/parse.js';
import { todayDay, fmtPlanDay } from '../core/dates.js';
import { SERVING_MAX } from '../core/foods.js';

const MACROS = ['protein', 'carbs', 'fat'];
/** 「520 千卡」「约 520 千卡」；没填 → 「没填热量」 @param {number | null | undefined} n @param {boolean} [approx] */
export const kcalText = (n, approx = false) => (n == null ? t('log.noKcal') : t(approx ? 'log.kcalApprox' : 'log.kcal', { n: formatQty(n) }));
/**
 * 「蛋白质 25 g · 碳水 30 g · 脂肪 35 g」（没填的那几样不写；一样也没有 → ''）。名字、数、单位之间是不折行的空格（U+00A0）：
 * 放不下一行时只在「 · 」那里折，不会折成「脂肪 50 / g」（热量的「620 千卡」在文案里也是）
 * @param {Record<string, any> | null | undefined} x
 */
export const macroText = (x) => MACROS.filter(k => x && x[k] != null).map(k => `${t('log.' + k)}\u00a0${formatQty(/** @type {any} */ (x)[k])}\u00a0g`).join(' · ');
/**
 * 日历里一条记录下面的短写法：「蛋白 14 · 碳水 48 · 脂肪 9 g」（英文「P 14 · C 48 · F 9 g」），克只写在最后一样后面。
 * 一天记三五条，每条写全了要折成三行（「蛋白质 14 g · 碳水 48 g ·」/「脂肪 9 g」）；全写的营养素在合计、面板里有。读屏念 macroText 的
 * @param {Record<string, any> | null | undefined} x
 */
export const macroShort = (x) => {
  const ks = MACROS.filter(k => x && x[k] != null);
  return ks.map((k, i) => `${t('log.' + k + 'Short')}\u00a0${formatQty(/** @type {any} */ (x)[k])}${i === ks.length - 1 ? '\u00a0g' : ''}`).join(' · ');
};
/**
 * 画进页面的「 · 」：点和它前面的空格是一个不折开的小段，放不下一行时只在点后面折（不会有一行以「· 脂肪」开头）。字还是「 · 」
 * @returns {(HTMLElement | string)[]}
 */
export const dot = () => [h('span.lg-dot', null, ' ·'), ' '];
/**
 * 一组营养写成一行：「520 千卡 · 蛋白质 25 g · …」（食谱页的每人份、面板里的合计、联想里的常吃的）；一样也没有 → ''。
 * approx：估算的（第 15 步），热量写「约 520 千卡」
 * @param {Record<string, any> | null | undefined} n @param {boolean} [approx]
 */
export const nutritionLine = (n, approx = false) => [n && n.kcal != null ? kcalText(n.kcal, approx) : null, macroText(n) || null].filter(Boolean).join(' · ');
/**
 * 一行营养画成几个不折开的小段（span.lg-nw，和 ui/dayLog.js 的一样）：放不下一行时只在「 · 」的点后面折。只靠不折行的空格不够：
 * 中文字之间本来就能折，「脂肪 50 g」会折成「脂 / 肪 50 g」。字还是那一行（textContent 不变）
 * @param {string} line
 */
export const nowrapParts = (line) => (line ? line.split(' · ').flatMap((x, i) => [...(i ? dot() : []), h('span.lg-nw', null, x)]) : []);
/**
 * 一条的份数怎么写（第 18 步）：有「一份是多少」的，1 份就写它（「1 个（约 182 g）」），不是 1 份写「2 份 · 每份 1 个（约 182 g）」
 * （「2 × 1 个（约 182 g）」一眼看不出是两个还是一个；「一份是」是用户能改的字，不拿里面的数去乘）；
 * 没说的照旧（1 份不写 → ''，别的「2 份」）
 * @param {{ servings: number, serving?: string }} e
 */
export const servingsText = (e) => {
  const sv = (e.serving || '').trim();
  if (sv) return e.servings === 1 ? sv : t('log.servingsOf', { n: formatQty(e.servings), serving: sv });
  return e.servings !== 1 ? t('log.servingsN', { n: formatQty(e.servings) }) : '';
};

/** 搜出来每种最多列几样（框里能滚，再多就再打几个字） */
const SHOW_MAX = 6;
/** 框里的每份：最多一位小数（合计 ÷ 份数可能除不尽：100 千卡 3 份是 33.3） @param {number | null | undefined} v */
const numIn = (v) => (v == null ? '' : formatQty(Math.round(v * 10) / 10));
const FIELD = { kcal: 'log.kcalField', protein: 'log.proteinField', carbs: 'log.carbsField', fat: 'log.fatField' };

/**
 * logSheet(ctx, { id })：改这一条；logSheet(ctx, { planId })：计划里这一道菜「吃了」；logSheet(ctx, { date, meal, recipeId })：记一样（recipeId 给了是已经选好的食谱）；
 * logSheet(ctx, { date, meal, prefill, compact: true })：快速记点了一行（prefill 是 quickLogInput 给的，只有名字的是「自己填「…」」）；
 * 再给 ai（{ mode: 'text' | 'label' | 'photo', note, items }）是 AI 估算的结果（第 19 步，prefill 是 foodPrefill 给的）。
 * onSaved(entry)：存好以后（日历用来翻到那一天）。onClose(saved)：面板关上时（存了是 true；快速记用来知道 AI 的结果是不是「取消」掉的）。
 * 要改的、计划里的那道不在了 → null（说一句）
 */
export function logSheet(ctx, { id = null, date = null, meal = null, planId = null, recipeId = null, prefill = null, compact = false, ai = null, onSaved = null, onClose = null } = {}) {
  const prev = id ? liveLog(ctx.state, id) : null;
  if (id && !prev) { ctx.toast(t('log.gone')); return null; }
  const lang = ctx.lang();
  /** @type {Record<string, any>} 一开始的样子 */
  let d;
  if (prev) d = { title: prev.title, recipeId: prev.recipeId, planId: prev.planId, date: prev.date, meal: prev.meal, servings: prev.servings, per: perServing(prev), note: prev.note };
  else if (planId) {
    d = logFromPlan(ctx.state, planId);
    if (!d) { ctx.toast(t('plan.gone')); return null; }
  } else if (prefill) d = { title: '', recipeId: null, servings: 1, per: null, ...prefill, date: date || todayDay(), meal: meal || mealAt() };
  else d = { ...((recipeId && logFromRecipe(ctx.state, recipeId)) || { title: '', recipeId: null, servings: 1, per: null }), date: date || todayDay(), meal: meal || mealAt() };
  if (prev) d.serving = prev.serving || '';
  const perStr = (/** @type {any} */ per) => Object.fromEntries(NUTRIENTS.map(k => [k, numIn(per && per[k])]));
  let chosen = !prev && d.recipeId ? d.recipeId : null;
  let chosenName = chosen ? d.title : '';
  let curMeal = MEALS.includes(d.meal) ? d.meal : 'dinner';
  let listOff = !!prefill;          // 刚点了一样常吃的（快速记里点的一行也是）：联想先收起来，再打字才出来
  // 营养框是从哪一条常吃的填好的（点了它、写的名字正好是它、计划里只写一句的）：存的时候告诉 core（fromFood），这时空着的框才算用户删掉了；
  // 不是从它填的，空着是没填（不然写「拿铁」直接添加，就把记住的 190 千卡冲成没填）。auto：是写名字时自动填的，vals 是填上的样子
  /** @type {{ id: string, auto: boolean, vals: string, serving?: string } | null} */
  let filled = !prev && d.fromFood ? { id: d.fromFood, auto: false, vals: '' } : null;
  // 营养框是按食材估算的（第 15 步）：vals 是填上的样子，存的时候没动过才记成估算的；note 是没算进去的那几样、是不是一整道（面板上说一句）。
  // 第 18 步：常吃的记住的是估算的（营养表、AI 的）、营养表的一样也一样（note 是 null，面板上说一句「下面是估算的」）
  /** @type {{ vals: string, note: { missing: string[], whole: boolean } | null } | null} */
  let est = !prev && d.estimated ? { vals: '', note: d.estNote || null } : null;
  /** @type {Record<string, any>} */
  const rows = {};
  // AI 估算的（第 19 步）：上面一条先写这一份的数（「约 820 千卡 · 蛋白质 28 g · …」：面板矮的时候下面的框不在第一屏，要核对的数一眼看到；
  // 焦点在「添加」上时读屏也念它：aria-describedby），再是 AI 的说明；拍一盘菜认出的几样收在「认出的 4 样」里（点了展开）。
  // AI 写的名字、多少能折行（英文的长名字），只有热量不折开。都是它写的字，只当文字放、不存
  const aiItems = ai && Array.isArray(ai.items) ? ai.items : [];
  const aiSum = !prev && ai && hasNutrition(d.per) ? h('p.lg-ai-sum', { id: 'lg-ai-sum' }, nowrapParts(nutritionLine(d.per, !!d.estimated))) : null;
  const aiBanner = !prev && ai ? h('div.lp-banner.re-ai.lg-ai', null, h('div.re-ai-text', null, ...[
    h('b', null, t(ai.mode === 'label' ? 'ai.food.bannerLabel' : 'ai.food.bannerEst')),
    aiSum,
    !String(d.title || '').trim() ? h('p.lg-ai-noname', null, t('ai.food.noName')) : null,
    ai.note ? h('p.lg-ai-note', null, ai.note) : null,
    aiItems.length ? h('details.lg-ai-more', null, h('summary', { dataset: { fid: 'lg-ai-more' } }, t('ai.food.itemsN', { n: aiItems.length })),
      h('ul.re-ai-warn.lg-ai-items', null, aiItems.map(x => h('li', null,
        ...[x.name, x.amount].filter(Boolean).flatMap((part, i) => [...(i ? dot() : []), part]),
        ...(x.kcal != null ? [...dot(), h('span.lg-nw', null, kcalText(x.kcal, true))] : []))))) : null,
  ].filter(Boolean))) : null;

  // ---------- 吃了什么：选好的食谱（「换一个」），或者输入框 + 联想 ----------
  const q = h('input.f-in.dish-q', { type: 'text', value: chosen ? '' : d.title, maxlength: 200, placeholder: prev ? '' : t('log.namePh'), autocomplete: 'off', autocorrect: 'off',
    enterkeyhint: 'done', 'aria-label': t('log.name'), dataset: { fid: 'lg-q' },
    oninput: (e) => { listOff = false; if (!composing(e)) { autoFill(); drawResults(); } }, oncompositionend: () => { autoFill(); drawResults(); },
    onkeydown: onEnter(() => save()) });
  const list = h('ul.dish-results', { 'aria-label': t('log.name') });
  const help = h('p.f-help.dish-help', null, prev ? '' : t('log.nameHelp'));
  // 快速记打开的（compact）不写这句：名字已经填好，面板越短越好
  help.hidden = !!prev || compact;
  const picker = h('div.dish-pick', null, q, list, help);
  const chosenBox = h('div.dish-chosen');
  rows.title = field(t('log.name'), h('div.dish-box', null, chosenBox, picker));
  rows.title.control = q;

  function drawResults() {
    if (prev || chosen || listOff) { list.replaceChildren(); list.hidden = true; return; }
    const typed = q.value.trim();
    const foods = foodSuggestions(ctx.state, typed, { limit: SHOW_MAX });
    const recs = typed ? searchRecipes(ctx.state, typed, collatorFor(lang), { nameFirst: true }).slice(0, SHOW_MAX) : [];
    // wrap：食谱的营养后面跟着「（估算，2 样没算进去）」，省略号截掉的正好是这一句：折行，不省略
    const opt = (fid, ic, label, name, meta, run, wrap = false) => h('li', null, h('button.dish-opt', { type: 'button', 'aria-label': label, dataset: { fid }, onclick: run },
      icon(ic), h('span.dish-opt-text', null, h('span.dish-opt-name', null, name), meta ? h('span.dish-opt-meta' + (wrap ? '.wrap' : ''), null, nowrapParts(meta)) : null)));
    list.replaceChildren(...[
      foods.length ? h('li.sug-h', { 'aria-hidden': 'true' }, t('log.frequent')) : null,
      // 常吃的用「记过的」钟表：一列对勾看着像都已经选上、记过了
      ...foods.map(f => opt('lg-f-' + f.id, 'history', t('plan.pickRecipe', { name: f.name }), f.name, nutritionLine(f.per), () => pickFood(f.id))),
      recs.length ? h('li.sug-h', { 'aria-hidden': 'true' }, t('nav.recipes')) : null,
      ...recs.map(({ recipe: r }) => {
        const rn = recipeNutrition(ctx.state, r);
        // 估算的有几样没算进去：跟着写（「约 28 千卡 · …（估算，1 样没算进去）」），别当成准的
        const left = rn && rn.estimate ? rn.estimate.missing.length : 0;
        const meta = rn ? nutritionLine(rn.per, rn.estimated) + (left ? t('est.noteMissing', { n: left }) : '') : '';
        return opt('lg-r-' + r.id, 'recipe', t('plan.pickRecipe', { name: recipeName(r, t) }), recipeName(r, t), meta, () => pickRecipe(r.id), !!(rn && rn.estimated));
      }),
    ].filter(Boolean));
    list.hidden = !foods.length && !recs.length;
  }
  function drawChosen() {
    picker.hidden = !!chosen;
    chosenBox.hidden = !chosen;
    if (chosen) {
      const r = liveRecipe(ctx.state, chosen);
      const name = r ? recipeName(r, t) : chosenName;
      chosenBox.replaceChildren(icon('recipe'), h('span.dish-chosen-name', null, name),
        h('button.link-btn.dish-change', { type: 'button', 'aria-label': t('plan.changeLabel', { name }), dataset: { fid: 'lg-change' },
          onclick: () => { chosen = null; chosenName = ''; q.value = ''; setPer(null); filled = null; est = null; drawChosen(); drawResults(); q.focus(); } }, t('log.change')));
    }
    // 连着食谱的没有「一份是」：食谱的一份就是每人份
    rows.serving.hidden = !!chosen || !!(prev && prev.recipeId);
    drawSaveTo();
  }
  function pickRecipe(rid) {
    const x = logFromRecipe(ctx.state, rid);
    if (!x) { drawResults(); return; }
    chosen = rid; chosenName = /** @type {string} */ (x.title);
    setPer(x.per); filled = null; servIn.value = '';
    est = x.estimated ? { vals: boxVals(), note: x.estNote || null } : null;
    showErr(rows.title, null);
    drawChosen(); drawResults();
    const btn = chosenBox.querySelector('[data-fid="lg-change"]');
    if (btn) btn.focus();
  }
  function pickFood(fid) {
    const x = logFromFood(ctx.state, fid);
    if (!x) { drawResults(); return; }
    q.value = /** @type {string} */ (x.title);
    setPer(x.per);
    servIn.value = /** @type {string} */ (x.serving || '');
    filled = { id: fid, auto: false, vals: '' };
    est = x.estimated ? { vals: boxVals(), note: null } : null;
    listOff = true;
    showErr(rows.title, null);
    drawResults();
    // 焦点给「添加」（最常见的下一步），不给份数框：iPhone 上数字键盘没有换行键、又挡着面板下面的「添加」；改份数有 −/+
    saveBtn.focus();
  }
  /** 写的名字正好是常吃的（没点它）、框还空着：填上记住的；名字又改成别的、自动填的没动过：拿掉 */
  function autoFill() {
    if (prev || chosen) return;
    const f = foodOf(ctx.state, q.value);
    if (filled && f && filled.id === f.id) return;
    const untouched = !!filled && filled.auto && boxVals() === filled.vals;
    if (f && hasNutrition(f.per) && (untouched || NUTRIENTS.every(k => !nutIns[k].value.trim()))) {
      const was = untouched && filled ? filled.serving : undefined;
      setPer(f.per);
      // 一份是多少：框空着（或者是上一个自动填的）才填记住的；名字又改成别的时只拿掉自己填上的
      if (!servIn.value.trim() || servIn.value === was) servIn.value = f.serving || '';
      filled = { id: f.id, auto: true, vals: boxVals(), serving: servIn.value };
      est = f.estimated ? { vals: boxVals(), note: null } : null;
    } else if (untouched) {
      setPer(null);
      if (filled && servIn.value === filled.serving) servIn.value = '';
      filled = null; est = null;
    }
    drawSaveTo();
  }

  // ---------- 哪一天、哪一顿 ----------
  const dateIn = h('input.f-in.dish-date', { type: 'date', value: d.date, min: '2000-01-01', max: '2999-12-31', dataset: { fid: 'lg-date' } });
  rows.date = field(t('plan.date'), dateIn);
  const mealBtns = MEALS.map(m => h('button', { type: 'button', dataset: { fid: 'lg-meal-' + m }, onclick: () => { curMeal = m; paintMeal(); } }, t('plan.meal.' + m)));
  function paintMeal() { mealBtns.forEach((b, i) => { const on = MEALS[i] === curMeal; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); }); }
  paintMeal();
  rows.meal = field(t('plan.meal'), h('div.seg.meal-seg', { role: 'group' }, mealBtns));
  // 快速记打开的（第 18 步）：日子和这一顿已经定好，两行并成一行「12月3日 · 午饭」，点了展开成原来的两行再改
  const whenText = fmtPlanDay(d.date, lang, { weekday: false }) + ' · ' + t('plan.meal.' + curMeal);
  const whenBtn = compact && !prev ? h('button.link-btn.lg-when', { type: 'button', dataset: { fid: 'lg-when' }, 'aria-label': t('log.whenChange', { name: whenText }),
    onclick: () => { whenBtn.hidden = true; rows.date.hidden = false; rows.meal.hidden = false; dateIn.focus(); } },
  icon('calendar'), h('span', null, whenText), icon('chevDown')) : null;
  if (whenBtn) rows.date.hidden = rows.meal.hidden = true;

  // ---------- 几份：−/+ 每次半份（「半碗」「吃了一块半」常有），写的不对标在下面 ----------
  const svIn = h('input.f-in.qty-in', { type: 'text', inputmode: 'decimal', value: formatQty(d.servings), autocomplete: 'off', enterkeyhint: 'done', dataset: { fid: 'lg-sv' },
    'aria-label': t('log.servings'), onkeydown: onEnter(() => save()), oninput: () => { checkSv(); drawSum(); } });
  const svOk = () => { const v = readQty(svIn.value); return svIn.value.trim() === '' || (v != null && Number.isFinite(v) && v > 0 && v <= LOG_SERVINGS_MAX); };
  const checkSv = () => showErr(rows.servings, svOk() ? null : 'log.err.servings');
  const step = (dir) => {
    const cur = readQty(svIn.value);
    svIn.value = formatQty(Math.min(LOG_SERVINGS_MAX, Math.max(0.5, Math.round(((Number.isFinite(cur) && cur ? cur : 1) + dir * 0.5) * 100) / 100)));
    checkSv(); drawSum();
  };
  rows.servings = field(t('log.servings'), svIn, { wrap: h('div.stepper', null,
    h('button.icon-btn.step-btn', { type: 'button', 'aria-label': t('log.svDec'), onclick: () => step(-1) }, icon('minus')),
    svIn,
    h('button.icon-btn.step-btn', { type: 'button', 'aria-label': t('log.svInc'), onclick: () => step(1) }, icon('plus'))) });

  // ---------- 一份是多少（第 18 步）：只给人看，不参与计算（份数还是几份） ----------
  const servIn = h('input.f-in.lg-serving', { type: 'text', value: d.serving || '', maxlength: SERVING_MAX, autocomplete: 'off', enterkeyhint: 'done',
    placeholder: t('log.servingPh'), dataset: { fid: 'lg-serving' }, onkeydown: onEnter(() => save()) });
  rows.serving = field(t('log.serving'), servIn);

  // ---------- 每份营养 ----------
  /** @type {Record<string, any>} */
  const nutIns = {};
  for (const k of NUTRIENTS) {
    // 热量存的是整数：整数的数字键盘（和设置 → 饮食目标、编辑食谱一样）
    nutIns[k] = h('input.f-in.nut-in', { type: 'text', inputmode: k === 'kcal' ? 'numeric' : 'decimal', autocomplete: 'off', enterkeyhint: 'done', dataset: { fid: 'lg-' + k },
      onkeydown: onEnter(() => save()), oninput: () => { const r = readNutrition({ [k]: nutIns[k].value }); showErr(rows[k], r.errors[k] || null); drawSum(); drawSaveTo(); } });
    rows[k] = field(t(FIELD[k]), nutIns[k]);
  }
  const perIn = perStr(d.per);
  /** 改的时候动过的营养框（和打开时不一样的） */
  const nutChanged = () => NUTRIENTS.filter(k => nutIns[k].value.trim() !== perIn[k]);
  function setPer(per) { const s = perStr(per); for (const k of NUTRIENTS) { nutIns[k].value = s[k]; showErr(rows[k], null); } drawSum(); }
  const boxVals = () => NUTRIENTS.map(k => nutIns[k].value.trim()).join('\n');
  const recipeEmpty = h('p.f-help.lg-recipe-empty', null, t('log.perRecipeEmpty'));
  // 改一条估算记下的：日历上写着「约 977 千卡」，打开了框里的数看着和自己填的一样——说一句（没算进去的那几样没记下来，不写）
  const wasEst = prev && prev.estimated ? h('p.f-help.lg-recipe-empty.est.lg-was-est', null, t('log.perWasEstimated')) : null;
  // 常吃的、营养表的估算（第 18 步，没连食谱）：框里还是估算的数时说一句；改了就是自己填的，不再说
  const foodEst = h('p.f-help.lg-recipe-empty.est.lg-food-est', null, t('log.perFoodEst'));
  const saveBox = h('input.atl-box', { type: 'checkbox', checked: true, dataset: { fid: 'lg-save-recipe' } });
  const saveTo = h('label.atl-check.lg-save-to', null, saveBox, h('span', null, t('log.saveToRecipe')));
  /**
   * 估算的那一句：一整道（食谱没写几人份）说是一整道、吃了一部分改份数；有没算进去的写上是哪几样（最多写 4 样）——
   * 「卤鸡腿」的鸡腿不知道一个多重，框里的 28 千卡只是生抽和冰糖的
   * @param {{ missing: string[], whole: boolean } | null} note
   */
  function estHint(note) {
    const names = note ? note.missing : [];
    const more = names.length > 4 ? '…' : '';
    return t(note && note.whole ? 'log.perEstWhole' : 'log.perEstimated')
      + (names.length ? t('log.perEstMissing', { n: names.length, name: listJoin(names.slice(0, 4)) + more }) : '');
  }
  /** 框里还是估算的数（没改过） */
  const asEstimated = () => !!est && boxVals() === est.vals;
  /**
   * 选上的食谱还没填每人份营养（新记的才有）：说一句（用的是估算的 / 这次填一份的），「也记到食谱里」——
   * 框里还是估算的数时没有：存了就成了手动的，以后改了食材、指定了食材不再跟着变
   */
  function drawSaveTo() {
    const r = chosen ? liveRecipe(ctx.state, chosen) : null;
    const show = !!(r && !hasNutrition(r.nutrition));
    recipeEmpty.hidden = !show;
    recipeEmpty.textContent = est ? estHint(est.note) : t('log.perRecipeEmpty');
    recipeEmpty.classList.toggle('est', !!est);
    saveTo.hidden = !show || asEstimated();
    // AI 估算的上面已经有一条「AI 估算，数字是大概的」：不再说一遍
    foodEst.hidden = !!prev || !!chosen || !asEstimated() || !!aiBanner;
  }
  const sumLine = h('p.f-help.lg-sum', { 'aria-live': 'polite' });
  /** 不是 1 份：下面写合计（存的就是它：新记的是每份 × 份数；改的时候和 core 一样，没动的框照原来的合计按份数比例变） */
  function drawSum() {
    const sv = readQty(svIn.value), per = readNutrition(Object.fromEntries(NUTRIENTS.map(k => [k, nutIns[k].value])));
    const ok = sv != null && Number.isFinite(sv) && sv > 0 && sv !== 1 && svOk();
    const tot = !ok ? null : prev ? editedTotals(prev, sv, Object.fromEntries(nutChanged().map(k => [k, per.value[k]]))) : scaleNutrition(per.value, sv);
    const text = tot && hasNutrition(tot) ? t('log.totalIs', { name: nutritionLine(tot) }) : '';
    if (sumLine.textContent !== text) sumLine.replaceChildren(...nowrapParts(text));
    sumLine.hidden = !text;
  }
  const perBox = h('div.f-row.lg-per', null, h('h3.group-h', null, t('log.per')), recipeEmpty, wasEst, foodEst,
    h('div.lg-nut-grid', null, NUTRIENTS.map(k => rows[k])), sumLine, saveTo, h('p.f-help', null, t('log.perHelp')));

  const noteIn = h('input.f-in', { type: 'text', value: d.note || '', maxlength: 500, autocomplete: 'off', enterkeyhint: 'done', dataset: { fid: 'lg-note' }, onkeydown: onEnter(() => save()) });
  rows.note = field(t('plan.note'), noteIn);

  setPer(d.per);
  if (est) est.vals = boxVals();
  const vals = () => ({ title: q.value.trim(), chosen, date: dateIn.value, meal: curMeal, servings: svIn.value.trim(), serving: servIn.value.trim(), note: noteIn.value,
    ...Object.fromEntries(NUTRIENTS.map(k => [k, nutIns[k].value.trim()])) });
  const init = vals();
  const changed = () => { const v = vals(); return Object.keys(init).filter(k => /** @type {any} */ (v)[k] !== /** @type {any} */ (init)[k]); };
  const dirty = () => changed().length > 0;

  const saveBtn = h('button.btn.primary', { type: 'button', dataset: { fid: 'lg-save' }, 'aria-describedby': aiSum ? 'lg-ai-sum' : null, onclick: () => save() }, t(prev ? 'common.save' : 'plan.add'));
  /** 存上了（onClose 告诉打开的地方） */
  let saved = false;
  const body = h('div.form.dish-form.lg-form', null, ...[aiBanner, whenBtn, rows.title, rows.date, rows.meal, rows.servings, rows.serving, perBox, rows.note].filter(Boolean),
    prev ? h('div.sheet-actions', null, h('button.btn.block.danger', { type: 'button', dataset: { fid: 'lg-del' }, onclick: closeThen(ctx, dirty, () => s, () => remove()) }, t('log.delete'))) : null);
  const s = ctx.sheet(body, {
    title: prev ? (prev.title.trim() || t('plan.untitled')) : t('log.add'), cls: 'dish-sheet lg-sheet',
    beforeClose: discardGuard(ctx, dirty, () => s),
    onClose: () => { if (onClose) onClose(saved); },
    foot: [
      h('button.btn', { type: 'button', onclick: () => s.close() }, t('common.cancel')),
      saveBtn,
    ],
  });
  drawChosen();
  drawResults();
  // 快速记点了一行：有数的焦点给「添加」（最常见的下一步），只有名字的（「自己填」）给热量框；AI 没认出名字的给名字框；别的新记的给名字框
  if (prefill) (!chosen && !String(d.title || '').trim() ? q : hasNutrition(d.per) || chosen ? saveBtn : nutIns.kcal).focus();
  else if (!prev && !chosen && !planId) q.focus();

  const where = (e) => ({ date: fmtPlanDay(e.date, lang), meal: t('plan.meal.' + e.meal) });
  function remove() {
    const cur = liveLog(ctx.state, /** @type {string} */ (id));
    if (!cur) { ctx.toast(t('log.gone')); return; }
    ctx.mutate(st => deleteLogEntry(st, cur.id, Date.now()), { undoLabel: t('log.deleted', { name: cur.title.trim() || t('plan.untitled') }) });
  }
  function save() {
    const v = vals();
    const r = chosen ? liveRecipe(ctx.state, chosen) : null;
    const per = Object.fromEntries(NUTRIENTS.map(k => [k, /** @type {any} */ (v)[k]]));
    const input = { date: v.date, meal: v.meal, title: chosen ? (r ? r.name.trim() : chosenName) : v.title, recipeId: chosen, planId: (d.planId) || null,
      servings: v.servings, per, note: v.note, saveToRecipe: !saveTo.hidden && saveBox.checked, fromFood: !chosen && filled ? filled.id : null,
      estimated: asEstimated(), serving: chosen ? '' : v.serving };
    // 先在不改数据的情况下查一遍：有错标在那一项下面，面板不关，焦点给第一个错的
    const check = validateLogEntry(ctx.state, input);
    for (const [k, row] of Object.entries(rows)) showErr(row, check.errors[k] || null);
    const bad = ['title', 'date', 'servings', ...NUTRIENTS].find(k => check.errors[k]);
    if (bad) { rows[bad].control.focus(); return; }
    if (!prev) {
      const res = ctx.mutate(st => addLogEntry(st, input, Date.now()), { undoLabel: t('log.added', where(check.clean)) });
      saved = !!(res && res.ok);
      s.close();
      if (res && res.ok && onSaved) onSaved(res.entry);
      return;
    }
    if (!liveLog(ctx.state, prev.id)) { s.close(); ctx.toast(t('log.gone')); return; }
    /** @type {Record<string, any>} 只放改了的：营养也只放动过的那几格（一格也没动就不给 per：合计不重算，只改份数时按比例变） */
    const patch = {};
    for (const k of changed()) {
      if (NUTRIENTS.includes(/** @type {any} */ (k))) (patch.per ||= {})[k] = /** @type {any} */ (per)[k];
      else if (k !== 'chosen') patch[k] = /** @type {any} */ (input)[k];
    }
    if (!Object.keys(patch).length) { s.close(); return; }
    const moved = 'date' in patch || 'meal' in patch;
    const res = ctx.mutate(st => editLogEntry(st, prev.id, patch, Date.now()), { undoLabel: moved ? t('log.moved', where(check.clean)) : null });
    if (!res.ok) { if (res.errors.entry) { s.close(); ctx.toast(t('log.gone')); } return; }
    saved = true;
    s.close();
    if (onSaved) onSaved(res.entry);
  }
  return s;
}
