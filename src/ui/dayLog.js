// 日历里每一天的「吃了什么」（第 13 步；views/plan.js 的每张卡片、一个月里选中的那天都用它）：
//   按早饭、午饭、晚饭、加餐列出这一天记的（名字；几份、蛋白质 / 碳水 / 脂肪（短写法 macroShort，读屏念全的）、备注；右边千卡，估算的写「约」），
//   点一条打开面板改它（ui/logSheet.js）；
//   下面是合计，设了目标的和目标比（还差多少 / 超了多少，热量和每样营养素各一条细进度条）；右上角「+ 记一样吃的」。
//   一周的平均（weekAvgLine，不算还没过完的今天）也在这里。数怎么算都在 core/log.js（sumEntries、goalProgress、weekAverage），这里只画。
// 显示的数：千卡整数、克最多一位小数（存的时候已经整理过，formatQty 不再四舍五入出别的）；写法（kcalText、macroText）在 ui/logSheet.js。
// 第 18 步：日视图（views/plan.js）上面的合计卡 summaryCard（像 MyFitnessPal：热量吃了 / 目标、还剩或超了、进度条，蛋白质 / 碳水 / 脂肪各一格），
//   每一顿下面记过的一行也用这里的 logRow（和一周的卡片同一个写法；一份是多少写在份数那里：「1 个（约 182 g）」「2 份 · 每份 1 包（30 g）」）。
import { h, icon, linkTo } from './dom.js';
import { t } from '../i18n.js';
import { logOn, sumEntries, goalProgress, goalsOf, weekAverage, dayTotals, MEALS } from '../core/log.js';
import { formatQty } from '../core/parse.js';
import { fmtPlanDay, todayDay } from '../core/dates.js';
import { logSheet, kcalText, macroText, macroShort, dot, servingsText } from './logSheet.js';

/** 细进度条（读屏不念：旁边的字已经写了多少 / 目标多少） @param {{ ratio: number | null, over: number | null }} p */
const bar = (p) => (p.ratio == null ? null
  : h('div.lg-bar' + (p.over ? '.over' : ''), { 'aria-hidden': 'true' }, h('span', { style: { width: Math.round(p.ratio * 100) + '%' } })));

/** 合计和目标：热量一行（「1450 / 1800 千卡」「还差 350」/「超了 120」），营养素一样一格（有数或者设了目标的才画） */
function totalsBlock(tot, goals) {
  const [kc, ...macs] = goalProgress(tot, goals);
  const kcalVal = kc.goal != null ? t(tot.estimated ? 'log.kcalApprox' : 'log.kcal', { n: `${formatQty(tot.kcal)} / ${formatQty(kc.goal)}` }) : kcalText(tot.kcal, tot.estimated);
  const shown = macs.filter(p => p.goal != null || tot.missing[p.key] < tot.n);
  return h('div.lg-totals', null,
    h('div.lg-tot-k', null,
      h('span.lg-tot-label', null, t('log.total')),
      h('span.lg-tot-val', null, kcalVal),
      kc.goal != null ? h('span.lg-tot-goal' + (kc.over ? '.over' : ''), null, kc.over ? t('log.over', { n: formatQty(kc.over) }) : t('log.left', { n: formatQty(kc.left) })) : null),
    bar(kc),
    shown.length ? h('div.lg-macs', null, shown.map(p => h('div.lg-mac' + (p.over ? '.over' : ''), null,
      h('span.lg-mac-label', null, t('log.' + p.key)),
      h('span.lg-mac-val', null, p.goal != null ? `${formatQty(p.value)} / ${formatQty(p.goal)} g` : `${formatQty(p.value)} g`),
      bar(p)))) : null,
    tot.missing.kcal ? h('p.lg-missing', null, t('log.missingN', { n: tot.missing.kcal })) : null);
}

/**
 * 记过的一条（一周的卡片、日视图共用）：名字；份数（或者一份是多少）、蛋白质 / 碳水 / 脂肪（短写法，读屏念全的）、备注；右边千卡（估算的写「约」）。
 * 点了打开面板改它。meal：左边写哪一顿（一周的卡片；同一顿的第二条起 cont：只给读屏念）；日视图在那一顿下面，不写（null）
 * @param {any} ctx @param {any} e @param {{ meal?: string | null, cont?: boolean, onSaved?: ((e: any) => void) | null }} [opts]
 */
export function logRow(ctx, e, { meal = null, cont = false, onSaved = null } = {}) {
  // 每一样一个不折开的小段（「脂肪 9 g」不会折成「脂 / 肪 9 g」），放不下一行时在「 · 」后面折。营养素是短写法（「蛋白 14 · 碳水 48 · 脂肪 9 g」）：
  // 看的是这一行（aria-hidden），读屏念全写的那一句
  // 几份也按「 · 」分段：「2 份 · 每份 1 个（约 182 g）」放不下一行时在点后面折，不在「（约 182」中间
  const sv = servingsText(e) || null, note = e.note.trim().split('\n')[0] || null;
  const short = macroShort(e), parts = [...(sv ? sv.split(' · ') : []), ...(short ? short.split(' · ') : []), note].filter(Boolean);
  const sub = parts.length ? [h('span', { 'aria-hidden': 'true' }, parts.flatMap((x, j) => [...(j ? dot() : []), h('span.lg-nw', null, x)])),
    h('span.sr-only', null, [sv, macroText(e) || null, note].filter(Boolean).join(' · '))] : null;
  return h('button.group-row.go.lg-row', { type: 'button', dataset: { fid: 'lg-' + e.id, id: e.id }, onclick: () => logSheet(ctx, { id: e.id, onSaved }) },
    meal == null ? null : !cont ? h('span.pd-meal', null, meal) : h('span.pd-meal.cont', null, h('span.sr-only', null, meal)),
    h('span.pd-text', null, h('span.pd-name', null, e.title.trim() || t('plan.untitled')), sub ? h('span.pd-sub', null, sub) : null),
    h('span.lg-kcal' + (e.kcal == null ? '.none' : ''), null, kcalText(e.kcal, e.estimated)));
}

/**
 * 日视图上面的合计卡（第 18 步，像 MyFitnessPal 的「Today」）：热量一大行（吃了 / 目标、右边还剩 / 超了，进度条），下面蛋白质 / 碳水 / 脂肪三格
 * （吃了 / 目标、细进度条；这一天记了东西、可这一样一条也没写的是「—」，不是 0）；有没填热量的说一句；一个目标也没设的下面一个去「设置 → 饮食目标」的小链接。
 * 数都是 core/log.js 算的（dayTotals、goalsOf、goalProgress），这里只画
 * @param {any} ctx @param {string} day
 */
export function summaryCard(ctx, day) {
  const tot = dayTotals(ctx.state, day), goals = goalsOf(ctx.state);
  const [kc, ...macs] = goalProgress(tot, goals);
  const known = (/** @type {string} */ k) => !tot.n || tot.missing[k] < tot.n;
  const kcalNum = known('kcal') ? formatQty(tot.kcal) : '—';
  const kcalVal = t(tot.estimated && known('kcal') ? 'log.kcalApprox' : 'log.kcal', { n: kc.goal != null ? `${kcalNum} / ${formatQty(kc.goal)}` : kcalNum });
  const noGoals = Object.values(goals).every(v => v == null);
  return h('section.dv-sum', { 'aria-label': t('log.summary') },
    h('div.dv-sum-top', null,
      // 不是标题：卡片本身有名字（aria-label），这里是标题的话读屏的标题列表里四顿（h3）就成了「热量」下面的小节
      h('span.dv-sum-label', null, t('log.kcalName')),
      kc.goal != null ? h('span.dv-sum-left' + (kc.over ? '.over' : ''), null, kc.over ? t('log.overKcal', { n: formatQty(kc.over) }) : t('log.leftKcal', { n: formatQty(kc.left) })) : null),
    h('p.dv-sum-kcal', null, kcalVal),
    bar(kc),
    h('div.lg-macs.dv-macs', null, macs.map(p => h('div.lg-mac' + (p.over ? '.over' : ''), null,
      h('span.lg-mac-label', null, t('log.' + p.key)),
      h('span.lg-mac-val', null, `${known(p.key) ? formatQty(p.value) : '—'}${p.goal != null ? ' / ' + formatQty(p.goal) : ''} g`),
      bar(p)))),
    tot.missing.kcal ? h('p.lg-missing', null, t('log.missingN', { n: tot.missing.kcal })) : null,
    noGoals ? h('a.dv-goals', { href: '#/settings/goals', dataset: { fid: 'dv-goals' }, onclick: linkTo(ctx, '/settings/goals') }, t('log.setGoals')) : null);
}

/**
 * 一天的「吃了什么」：标题 + 「+」、按顿列出的每一条、合计和目标。onSaved(entry)：面板存好以后（页面用来翻到那一天）
 * @param {any} ctx @param {string} day @param {{ lang: string, onSaved?: (e: any) => void }} opts
 */
export function logSection(ctx, day, { lang, onSaved = null }) {
  const entries = logOn(ctx.state, day);
  // 写着字（不只是一个「+」）：卡片右上角那个「+」是加一道菜，两个一样的「+」分不清
  const add = h('button.link-btn.lg-add', { type: 'button', 'aria-label': t('log.addTo', { date: fmtPlanDay(day, lang) }), dataset: { fid: 'lg-add-' + day },
    onclick: () => logSheet(ctx, { date: day, onSaved }) }, icon('plus'), h('span', null, t('log.add')));
  const head = h('div.lg-head', null, h('h4.lg-title', null, t('log.eaten')), entries.length ? null : h('span.lg-none', null, t('log.none')), add);
  if (!entries.length) return h('div.lg', null, head);
  const rows = [];
  for (const m of MEALS) {
    // 同一顿的第二条起不再写「午饭」（看着是一组），读屏照样念
    entries.filter(e => e.meal === m).forEach((e, i) => rows.push(h('li', null, logRow(ctx, e, { meal: t('plan.meal.' + m), cont: i > 0, onSaved }))));
  }
  return h('div.lg', null, head, h('ul.group.pd-list.lg-list', null, rows), totalsBlock(sumEntries(entries), goalsOf(ctx.state)));
}

/**
 * 一周的平均（周视图最上面）：记了热量的日子平均每天多少，设了目标写上目标。今天还没过完、不算（记了东西就写「不算今天」）；
 * 这一周今天以前还没记 → null
 * @param {any} ctx @param {string} day
 */
export function weekAvgLine(ctx, day) {
  const a = weekAverage(ctx.state, day, { today: todayDay() });
  if (!a.days || a.kcal == null) return null;
  const goal = goalsOf(ctx.state).kcal;
  return h('p.lg-week', null, t(a.skipsToday ? 'log.weekAvgNoToday' : 'log.weekAvg', { kcal: formatQty(a.kcal), n: a.days }),
    goal != null ? h('span.lg-week-goal', null, ...dot(), h('span.lg-nw', null, t('log.goalKcal', { n: formatQty(goal) }))) : null);
}
