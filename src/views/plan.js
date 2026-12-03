// 「日历」（#/calendar，旧的 #/plan 照样打开；第二版叫「计划」，第 13 步改名）：每天吃了什么、一周吃什么。三种看法（顶上「日 | 周 | 月」）：
//   一天（第 18 步，像 MyFitnessPal 的「Today」）：‹ › 换一天，标题「今天 · 12月3日」/「昨天 · …」/「周五 · 12月5日」，不在今天时「今天」回来。
//         上面一张合计卡（热量吃了 / 目标、还剩或超了、进度条，蛋白质 / 碳水 / 脂肪各一格：ui/dayLog.js 的 summaryCard），
//         下面早饭 / 午饭 / 晚饭 / 加餐一块一块：名字、这一顿多少千卡（core/log.js 的 mealTotals）、「记」（ui/quickLog.js：最近、常吃的点「＋」一下就记上），
//         这一顿记过的（点了改），再下面是这一天计划在这一顿、还没记的菜：「吃了」一下就记 1 份（logFromPlan，不开面板，提示条能撤销；
//         一个数也没有的、一整道或有没算进去的食材的估算照旧打开面板：core/log.js 的 quickReady），
//         记上了就只剩记上的那一条（不再列「已记」的计划，同一道菜不写两遍）。最下面「＋ 安排一道菜」（ui/dishSheet.js，日子是这一天）：日视图里也能排菜。
//         看着今天过了半夜（App 在后台放了一夜）跟着到新的今天（catchUp），「记」不会记到昨天去。
//   一周：周一到周日七天，‹ › 换一周、「今天」回到这一周（已经在这一周就滚到今天）；每天一张卡片，按早饭、午饭、晚饭、加餐列出这一天的菜（连着食谱的写食谱名，
//         没连的写写的那句，比如「出去吃」；下面几人份、备注），右上角「+」给这一天加一道菜；卡片下半是「吃了什么」（ui/dayLog.js），菜右边的「吃了」和日视图一样一下就记上；
//         最上面写这一周平均每天多少千卡（记了的日子）。
//   一个月：月历（周一开头，每天有几道菜就几个点，最多 3 个，下面一行是那天吃了多少千卡，超过目标的琥珀色），点一天在下面列出那一天（和一周里的卡片一样）。
// 新打开这一页（点底栏、别处链接进来，app 调 land；不是后退回来、不是重画）一律是今天的日视图，现在这一顿在第一屏下面时滚到看得见它：记饮食最常用的就是今天这一页，
// 从哪儿开始记一样常吃的都是底栏「日历」→ 那一顿的「记」→「＋」三下。在页面里换到周、月，点进食谱再返回还是那个看法；看法、看到哪一天 / 哪一周记在这次打开 App 期间（ui，不放地址里），
// 第 18 步起不再存 picknest.local.planView（新打开反正是今天的日视图，存了也用不上；旧版还读它，留着不动）。
// 点一道菜打开面板（ui/dishSheet.js）：打开食谱、改人数、挪到别的日子（页面翻过去、滚到那一天）、删除（10 秒内能撤销）。右上角「生成购物清单」（ui/planList.js），
// 一开始是正在看的那一天所在的一周。
// 自己管更新（返回 onChange）：数据变了（同步来的、撤销、面板里存的）只重画下面的日子，焦点按 data-fid 放回去。
// ⌘N：日视图里打开现在这一顿（mealAt）的「记」，周、月里加一道菜。不管哪种布局都是一栏（双栏只给清单、商店、食谱三边）。日子是本地日期（core/dates.js：按日历算，夏令时不差一天）。
// 第 12 步：连着的食谱有成品图时，这一行右边一张小图（ui/photo.js；这一页的 object URL 页面清理时放掉）。
import { h, icon, topBar } from '../ui/dom.js';
import { t } from '../i18n.js';
import { entriesOn, dayCounts, dishName, MEALS } from '../core/plan.js';
import { loggedFrom, totalsByDay, goalsOf, mealTotals, logFromPlan, addLogEntry, mealAt, quickReady } from '../core/log.js';
import { logSection, weekAvgLine, logRow, summaryCard } from '../ui/dayLog.js';
import { logSheet, kcalText } from '../ui/logSheet.js';
import { quickLog } from '../ui/quickLog.js';
import { liveRecipe } from '../core/recipes.js';
import { formatQty } from '../core/parse.js';
import { todayDay, addDays, weekStart, weekDays, addMonths, monthStart, monthGrid, weekdayName, weekdayLetters, fmtPlanDay, fmtDayRange, fmtMonth, fmtDayTitle } from '../core/dates.js';
import { dishSheet } from '../ui/dishSheet.js';
import { photoPool } from '../ui/photo.js';
import { planListSheet } from '../ui/planList.js';
import { isNewKey, isTextField } from '../ui/form.js';

/** @typedef {'day' | 'week' | 'month'} PlanLook */
/**
 * 这次打开 App 期间记着：看法、日视图看的那一天、正在看的那一周（或那个月）里的一天、一个月里选的那一天；
 * seen：上面这几个对齐的是哪一天的「今天」（过了半夜，指着那天的几个跟着挪到新的今天：catchUp）
 */
const ui = { view: /** @type {PlanLook} */ ('day'), day: '', anchor: '', sel: '', seen: '' };
/** 测试用：回到今天（view 给了就从那个看法开始：以前的测试按一周写的） @param {PlanLook} [view] */
export function resetPlanView(view = 'day') { ui.view = view; ui.day = ''; ui.anchor = ''; ui.sel = ''; ui.seen = ''; }
/**
 * 过了半夜（App 在后台放了一夜、开着页面过了 12 点）：看的是「今天」的那几个（日视图的那一天、一周里看的那一天、一个月里选的那一天）挪到新的今天。
 * 日视图是记饮食的地方、日子是默认的：昨晚停在「今天 · 12月2日」，早上切回来点「记」→「＋」，不能记到昨天去（提示条只说记到早饭，不说哪一天）。
 * 自己翻到别的日子的不动。挪了返回 true（页面要重画）
 */
function catchUp() {
  const now = todayDay();
  const old = ui.seen;
  ui.seen = now;
  if (!old || old === now) return false;
  let moved = false;
  for (const k of /** @type {const} */ (['day', 'anchor', 'sel'])) if (ui[k] === old) { ui[k] = now; moved = true; }
  return moved;
}
/** 离下一个半夜还有多久（本机时间；多等 2 秒，不卡在 23:59:59.9） */
const toMidnight = () => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 0, 0, 2).getTime() - d.getTime(); };

/** 月历上一天最多画几个点（再多也是 3 个，读屏念几道菜） */
const DOTS_MAX = 3;
const VIEWS = /** @type {PlanLook[]} */ (['day', 'week', 'month']);
const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/** @param {any} main @param {any} params @param {any} ctx @param {{ ai?: any }} [deps]  测试用：快速记里 AI 估算的假 OpenAI（ui/quickLog.js 的 deps） */
export function render(main, params, ctx, deps = {}) {
  const lang = ctx.lang();
  const today = () => todayDay();
  catchUp();
  if (!ui.day) ui.day = today();
  if (!ui.anchor) ui.anchor = today();
  if (!ui.sel) ui.sel = ui.anchor;
  const view = () => ui.view;
  /** 重画以后焦点给谁（data-fid）：「吃了」记上以后按钮没了，焦点给刚记的那一条 */
  let focusNext = '';

  // ---------- 顶上：生成购物清单、大标题、日 / 周 / 月、‹ 哪一天 / 哪一周 › 今天 ----------
  /** 现在看的是哪一天（日视图的那一天、一周里看的那一天、一个月里选的那一天）：生成购物清单从它所在的一周开始，换看法时接着看它 */
  const focusDay = () => (view() === 'day' ? ui.day : view() === 'month' ? ui.sel : ui.anchor);
  const genBtn = h('button.tb-btn', { type: 'button', dataset: { fid: 'plan-gen' }, onclick: () => { const w = weekStart(focusDay()); planListSheet(ctx, { from: w, to: addDays(w, 6) }); } },
    icon('cart'), h('span.tb-label', null, t('plan.generate')));
  const segBtns = VIEWS.map(v => h('button', { type: 'button', dataset: { v, fid: 'plan-v-' + v }, onclick: () => setView(v) }, t('plan.' + v)));
  const seg = h('div.seg.plan-seg', { role: 'group', 'aria-label': t('plan.view') }, segBtns);
  const prev = h('button.icon-btn.plan-prev', { type: 'button', dataset: { fid: 'plan-prev' }, onclick: () => shift(-1) }, icon('back'));
  const next = h('button.icon-btn.plan-next', { type: 'button', dataset: { fid: 'plan-next' }, onclick: () => shift(1) }, icon('chev'));
  const title = h('h2.plan-range', { 'aria-live': 'polite' });
  const todayBtn = h('button.btn.small.plan-today', { type: 'button', dataset: { fid: 'plan-today' }, onclick: () => goToday() }, t('plan.today'));
  const body = h('div.page.plan-body');
  const photos = photoPool(ctx, main);

  /** @param {PlanLook} v */
  function setView(v) {
    if (view() === v) return;
    // 换看法接着看同一处：日视图的那一天、一周里看的那一天（翻过的一周是今天或者周一）、一个月里选的那一天
    const d = focusDay();
    if (v === 'day') ui.day = d;
    else if (v === 'week') ui.anchor = d;
    else ui.anchor = ui.sel = d;
    ui.view = v;
    draw();
    // 换到一周：接着看的那一天的卡片滚上来（周四的卡片在两屏半以下；周一本来就在上面，不滚）
    if (v === 'week' && d !== weekStart(d)) { const el = body.querySelector(`section[data-day="${d}"]`); if (el && el.scrollIntoView) el.scrollIntoView({ block: 'start' }); }
  }
  function shift(dir) {
    if (view() === 'day') ui.day = addDays(ui.day, dir);
    else if (view() === 'week') {
      // 一周里看的那一天：翻到的一周有今天就是今天，没有是周一（换到日视图、一个月时接着看它）
      const w = addDays(weekStart(ui.anchor), dir * 7);
      ui.anchor = w === weekStart(today()) ? today() : w;
    }
    else {
      ui.anchor = addMonths(ui.anchor, dir);
      // 换到的月里有今天就选今天，没有选 1 号
      ui.sel = monthStart(today()) === ui.anchor ? today() : ui.anchor;
    }
    draw();
  }
  function goToday() {
    if (view() === 'day') { ui.day = today(); draw(); return; }
    ui.anchor = ui.sel = today(); draw();
    // 一周里：滚到今天的卡片（已经在这一周时不然点了什么也不动；从别的一周翻回来停在原来的位置也看不到今天）
    toToday(reducedMotion() ? 'auto' : 'smooth', true);
  }
  /**
   * 一周里今天的卡片滚到最上面。今天是周一：卡片本来就在上面，点「今天」滚回顶上
   * （卡片、大标题滚到 start 时让开吸顶的第一行靠 styles.css 的 scroll-margin：.plan-day、.page-head）
   * @param {ScrollBehavior} [behavior] @param {boolean} [byButton]
   */
  function toToday(behavior = 'auto', byButton = false) {
    if (view() !== 'week' || weekStart(ui.anchor) !== weekStart(today())) return;
    const el = today() === weekStart(today()) ? (byButton ? head : null) : body.querySelector(`section[data-day="${today()}"]`);
    if (el && el.scrollIntoView) el.scrollIntoView({ block: 'start', behavior });
  }
  const showsToday = () => (view() === 'day' ? ui.day === today() : view() === 'week' ? weekStart(ui.anchor) === weekStart(today()) : monthStart(ui.anchor) === monthStart(today()));

  function drawHead() {
    const v = view();
    for (const b of segBtns) { const on = b.dataset.v === v; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); }
    const w = weekStart(ui.anchor);
    // aria-live：只在真的换了一天 / 一周 / 一个月时改字，不然每次加、删一道菜读屏都把日子重念一遍
    const range = v === 'day' ? fmtDayTitle(ui.day, lang) : v === 'week' ? fmtDayRange(w, addDays(w, 6), lang) : fmtMonth(ui.anchor, lang);
    if (title.textContent !== range) title.textContent = range;
    const dir = v === 'day' ? 'Day' : v === 'week' ? 'Week' : 'Month';
    prev.setAttribute('aria-label', t('plan.prev' + dir));
    next.setAttribute('aria-label', t('plan.next' + dir));
    // 已经在看今天（日视图、一个月里选着今天）：「今天」点了也不动，灰掉（不藏：藏起来标题会左右跳）。一周里一直能点：已经在这一周就滚到今天
    todayBtn.setAttribute('aria-disabled', String(v === 'day' ? ui.day === today() : v === 'month' && showsToday() && ui.sel === today()));
  }

  // ---------- 一天（第 18 步）：合计卡、四顿、安排一道菜 ----------
  /**
   * 这一顿的「记」：快速记（日子和这一顿定好）。先对一下过没过半夜（切回来没赶上重画也不会记到昨天）
   * @param {string} meal
   */
  const openQuick = (meal) => { if (catchUp()) draw(); return quickLog(ctx, { date: ui.day, meal, onSaved: follow, deps: deps.ai || {} }); };
  /**
   * 计划里这道菜「吃了」（日视图、一周、一个月的卡片一样）：照 logFromPlan 马上记 1 份（不开面板），提示条能撤销；
   * 一个数也没有的（食谱没填、估算不出来、只写一句又没记过）、要先看一眼的估算（一整道、有没算进去的食材）打开面板（core/log.js 的 quickReady）——
   * 记一条什么数也没有的没用，还得再点开改；整锅的数当 1 份、只算了酱油的数记上去也不对。要改份数、营养就点记上的那一条（焦点放在它上面）
   * @param {string} planId
   */
  function ate(planId) {
    const d = logFromPlan(ctx.state, planId);
    if (!d) { ctx.toast(t('plan.gone')); return; }
    if (!quickReady(d)) { logSheet(ctx, { planId, onSaved: follow }); return; }
    const res = ctx.mutate(st => addLogEntry(st, d, Date.now()), { undoLabel: t('log.quickAdded', { name: d.title, meal: t('plan.meal.' + d.meal) }) });
    if (res && res.ok) { focusNext = 'lg-' + res.id; draw(); }
  }
  /**
   * 日视图里计划的一道菜（还没记的）：日历图标、菜名、「计划的 · 几人份 · 备注」；右边「吃了」。
   * 记过的不再列：记上的那一条就在这一顿下面，再列一行「已记」同一道菜写两遍（像 MyFitnessPal，这一顿下面只有吃了的）；
   * 要挪、删这道计划去周、月里点它
   * @param {any} e
   */
  function planRow(e) {
    const r = liveRecipe(ctx.state, e.recipeId);
    const name = dishName(ctx.state, e, t);
    const sub = [t('plan.planned'), r && e.servings ? t('rcp.servingsN', { n: formatQty(e.servings) }) : null, e.note.trim().split('\n')[0] || null].filter(Boolean).join(' · ');
    return h('li.pd-li.dv-plan', null,
      h('button.group-row.go.pd-dish.dv-dish', { type: 'button', dataset: { fid: 'pd-' + e.id, id: e.id }, onclick: () => dishSheet(ctx, { id: e.id, onSaved: follow }) },
        icon('calendar', { cls: 'dv-plan-ic' }),
        h('span.pd-text', null, h('span.pd-name' + (r ? '' : '.plain'), null, name), h('span.pd-sub', null, sub)),
        r && r.photo ? photos.view(r.photo, { cls: '.pd-thumb' }) : null),
      h('button.btn.small.pd-eat', { type: 'button', 'aria-label': t('log.ateLabel', { name }), dataset: { fid: 'pd-eat-' + e.id }, onclick: () => ate(e.id) }, t('log.ate')));
  }
  function drawDay() {
    const day = ui.day;
    const plans = entriesOn(ctx.state, day);
    const meals = mealTotals(ctx.state, day).map(({ meal, entries, totals }) => {
      const name = t('plan.meal.' + meal);
      const mine = plans.filter(e => e.meal === meal && !loggedFrom(ctx.state, e.id));
      // 这一顿的千卡：记了、至少一条写了热量才写
      const kcal = totals.n && totals.missing.kcal < totals.n ? kcalText(totals.kcal, totals.estimated) : '';
      const rows = [...entries.map(e => h('li', null, logRow(ctx, e, { onSaved: follow }))), ...mine.map(planRow)];
      return h('section.dv-meal', { dataset: { meal } },
        h('div.dv-meal-head', null,
          h('h3.dv-meal-name', null, name),
          kcal ? h('span.dv-meal-kcal', null, kcal) : null,
          h('button.btn.small.dv-log', { type: 'button', 'aria-label': t('log.logTo', { meal: name }), dataset: { fid: 'dv-log-' + meal }, onclick: () => openQuick(meal) },
            icon('plus'), h('span', null, t('log.logShort')))),
        rows.length ? h('ul.group.pd-list.dv-list', null, rows) : null);
    });
    body.replaceChildren(summaryCard(ctx, day), h('div.dv-meals', null, meals),
      h('button.btn.block.dv-plan-add', { type: 'button', dataset: { fid: 'dv-plan-add' }, onclick: () => dishSheet(ctx, { date: day, meal: 'dinner', onSaved: follow }) },
        icon('plus'), h('span', null, t('plan.planDish'))));
  }

  // ---------- 一周、一个月里的一天：卡片 ----------
  function dayCard(day) {
    const isToday = day === today();
    const list = entriesOn(ctx.state, day);
    const add = h('button.icon-btn.pd-add', { type: 'button', 'aria-label': t('plan.addTo', { date: fmtPlanDay(day, lang) }), dataset: { fid: 'pd-add-' + day },
      onclick: () => dishSheet(ctx, { date: day, meal: 'dinner', onSaved: follow }) }, icon('plus'));
    const head = h('div.pd-head', null,
      h('h3.pd-title', null, h('span.pd-wd', null, weekdayName(day, lang)), h('span.pd-date', null, fmtPlanDay(day, lang, { weekday: false })),
        isToday ? h('span.tag.pd-today', null, t('plan.today')) : null),
      add);
    const rows = [];
    for (const m of MEALS) {
      const mine = list.filter(e => e.meal === m);
      mine.forEach((e, i) => {
        const r = liveRecipe(ctx.state, e.recipeId);
        const name = dishName(ctx.state, e, t);
        const sub = [r && e.servings ? t('rcp.servingsN', { n: formatQty(e.servings) }) : null, e.note.trim().split('\n')[0] || null].filter(Boolean).join(' · ');
        // 同一顿的第二道起不再写「晚饭」（看着是一组），读屏照样念
        rows.push(h('li.pd-li', null, h('button.group-row.go.pd-dish', { type: 'button', dataset: { fid: 'pd-' + e.id, id: e.id }, onclick: () => dishSheet(ctx, { id: e.id, onSaved: follow }) },
          i === 0 ? h('span.pd-meal', null, t('plan.meal.' + m)) : h('span.pd-meal.cont', null, h('span.sr-only', null, t('plan.meal.' + m))),
          h('span.pd-text', null, h('span.pd-name' + (r ? '' : '.plain'), null, name,
            // 已经从这道菜记过「吃了」（可以再记：两个人分着吃、第二天吃剩的）
            loggedFrom(ctx.state, e.id) ? h('span.tag.pd-logged', null, t('log.logged')) : null), sub ? h('span.pd-sub', null, sub) : null),
          // 连着的食谱有成品图：右边一张小图（第 12 步；看一眼就认得是哪道）
          r && r.photo ? photos.view(r.photo, { cls: '.pd-thumb' }) : null),
          // 「吃了」在这一行外面（不是点这道菜改它）：和日视图一样一下就记上 1 份（ate；一个数也没有的打开面板填）。
          // 记过的照样有：两个人分着吃、第二天吃剩的再记一份
          h('button.btn.small.pd-eat', { type: 'button', 'aria-label': t('log.ateLabel', { name }), dataset: { fid: 'pd-eat-' + e.id },
            onclick: () => ate(e.id) }, t('log.ate'))));
      });
    }
    return h('section.plan-day' + (isToday ? '.today' : ''), { dataset: { day } }, head,
      rows.length ? h('ul.group.pd-list', null, rows) : h('p.pd-empty', null, t('plan.empty')),
      logSection(ctx, day, { lang, onSaved: follow }));
  }
  /**
   * 存好的菜、记好的一条在别的日子（挪过去了、加到了别的一周）：翻到那一天，并滚到看得见——停在原来的位置的话，周日挪到下周一，
   * 翻过去以后还在页面底下，挪过去的那道和这一周的标题都在屏幕外面。翻到别的一天 / 一周 / 月先回到顶上（看得到是哪一天），再把那一天滚进来
   */
  function follow(entry) {
    if (!entry || !entry.date) return;
    let flipped = false;
    if (view() === 'day') { if (entry.date !== ui.day) { ui.day = entry.date; flipped = true; } }
    else if (view() === 'week' && weekStart(entry.date) !== weekStart(ui.anchor)) { ui.anchor = entry.date; flipped = true; }
    else if (view() === 'month') { ui.sel = entry.date; if (monthStart(entry.date) !== monthStart(ui.anchor)) { ui.anchor = monthStart(entry.date); flipped = true; } }
    draw();
    if (flipped && head.scrollIntoView) head.scrollIntoView({ block: 'start' });
    if (view() === 'day') return;
    const card = body.querySelector(`section[data-day="${entry.date}"]`);
    if (card && card.scrollIntoView) card.scrollIntoView({ block: 'nearest', behavior: reducedMotion() ? 'auto' : 'smooth' });
  }

  // ---------- 一周、一个月 ----------
  function drawWeek() {
    // 这一周平均每天吃了多少（只算记了的日子；还没记就不写）
    body.replaceChildren(...[weekAvgLine(ctx, ui.anchor), h('div.plan-week', null, weekDays(ui.anchor).map(dayCard))].filter(Boolean));
  }
  function drawMonth() {
    const grid = monthGrid(ui.anchor);
    const counts = dayCounts(ctx.state, grid[0][0].day, grid.at(-1)[6].day);
    const eaten = totalsByDay(ctx.state, grid[0][0].day, grid.at(-1)[6].day), goal = goalsOf(ctx.state).kcal;
    if (monthStart(ui.sel) !== monthStart(ui.anchor)) ui.sel = monthStart(today()) === monthStart(ui.anchor) ? today() : monthStart(ui.anchor);
    const cell = ({ day, inMonth }) => {
      const n = counts.get(day) || 0, on = day === ui.sel;
      // 那天吃了多少千卡（记了、至少一条写了热量的才有）
      const tt = eaten.get(day), kc = tt && tt.missing.kcal < tt.n ? tt.kcal : null;
      const label = [n ? t('plan.cellN', { name: fmtPlanDay(day, lang), n }) : fmtPlanDay(day, lang), kc != null ? t('log.cellKcal', { n: formatQty(kc) }) : null]
        .filter(Boolean).join(lang === 'en' ? ', ' : '，');
      return h('button.pm-cell' + (inMonth ? '' : '.out') + (day === today() ? '.today' : '') + (on ? '.sel' : ''),
        { type: 'button', 'aria-label': label, 'aria-pressed': String(on), dataset: { fid: 'pm-' + day, day },
          // 别的月的日子（前后补上的）：翻到那个月再选上
          // 这个月里的：只换下面那天的卡片，顶上「今天」灰不灰也跟着变（选了别的一天，「今天」又能点了）
          onclick: () => { ui.sel = day; if (!inMonth) ui.anchor = monthStart(day); draw(); } },
        h('span.pm-num', null, String(+day.slice(8))),
        h('span.pm-dots', { 'aria-hidden': 'true' }, Array.from({ length: Math.min(n, DOTS_MAX) }, () => h('span.pm-dot'))),
        // 一直画（空的也画）：每格一样高；超过目标的琥珀色
        h('span.pm-kcal' + (goal != null && kc != null && kc > goal ? '.over' : ''), { 'aria-hidden': 'true' }, kc != null ? formatQty(kc) : ''));
    };
    body.replaceChildren(
      h('div.pm', null,
        h('div.pm-head', { 'aria-hidden': 'true' }, weekdayLetters(lang).map(x => h('span', null, x))),
        h('div.pm-grid', null, grid.flat().map(cell))),
      dayCard(ui.sel));
  }
  function draw() {
    const a = document.activeElement, fid = focusNext || (a && a.dataset && body.contains(a) ? a.dataset.fid : null);
    focusNext = '';
    drawHead();
    body.classList.toggle('is-day', view() === 'day');
    if (view() === 'day') drawDay(); else if (view() === 'week') drawWeek(); else drawMonth();
    if (fid) { const el = body.querySelector(`[data-fid="${fid}"]`); if (el && document.activeElement !== el) el.focus({ preventScroll: true }); }
  }

  // ⌘N（别的系统 Ctrl+N）：日视图里打开现在这一顿的「记」（记饮食最常用）；一周里加一道菜到今天（不在这一周就是这一周的周一），一个月里加到选中的那天
  // （和「食谱」页的 ⌘N 新建食谱一样）。面板开着、正在别的输入框里打字时不管
  function onShortcut(e) {
    if (!isNewKey(e) || document.querySelector('dialog[open]') || isTextField(document.activeElement)) return;
    e.preventDefault();
    if (view() === 'day') { openQuick(mealAt()); return; }
    if (catchUp()) draw();
    const day = view() === 'month' ? ui.sel : weekStart(ui.anchor) === weekStart(today()) ? today() : weekStart(ui.anchor);
    dishSheet(ctx, { date: day, meal: 'dinner', onSaved: follow });
  }
  document.addEventListener('keydown', onShortcut);

  const head = h('header.page-head', null,
    h('div.lt-row', null, h('h1.lt', null, t('nav.plan')), seg),
    h('div.plan-nav', null, prev, title, next, todayBtn));
  // 过了半夜：切回来（App 在后台放了一夜）、开着页面到了 12 点，看着今天的跟着到新的今天（catchUp）。后台里计时器会停，所以两样都要
  function onVisible() { if (document.visibilityState !== 'hidden' && catchUp()) draw(); }
  document.addEventListener('visibilitychange', onVisible);
  /** @type {any} */
  let midnight = null;
  function armMidnight() {
    midnight = setTimeout(() => { if (catchUp()) draw(); armMidnight(); }, toMidnight());
    // Node 里跑测试时不让这个计时器拖着不退出（浏览器里返回的是数字，没有 unref）
    if (midnight && typeof midnight.unref === 'function') midnight.unref();
  }
  armMidnight();

  main.append(topBar(h('span'), genBtn), head, body);
  draw();
  // land：新打开（点底栏、链接进来）一律是今天的日视图——上次换到了周、月、翻到了别的一天，这次打开照样从今天记起。
  // 现在这一顿在第一屏下面（合计卡、早饭、午饭占了一屏，晚饭、加餐的「记」在底栏后面）：滚到刚好看得见这一顿（nearest：看得见就不动，
  // 合计卡尽量留在上面；让开底栏靠 styles.css 的 .dv-meal 的 scroll-margin），底栏「日历」→「记」→「＋」三下不用先滚
  return {
    onChange: () => { catchUp(); draw(); },
    land: () => {
      catchUp();
      if (view() !== 'day' || ui.day !== today()) { ui.view = 'day'; ui.day = today(); draw(); }
      const sec = body.querySelector(`section[data-meal="${mealAt()}"]`);
      if (sec && sec.scrollIntoView) sec.scrollIntoView({ block: 'nearest' });
    },
    cleanup: () => { document.removeEventListener('keydown', onShortcut); document.removeEventListener('visibilitychange', onVisible); clearTimeout(midnight); photos.revoke(); },
  };
}
