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
// 第 19 步 AI 估算营养（core/aiNutrition.js，用第 17 步的 key 和型号）：三个入口都只在点了才发，打字时一律不发——
//   搜索框下面一排吸在顶上（键盘弹起来也在键盘上面）：框空着是「拍营养标签」「拍一盘菜」（<input type=file accept=image/*>：iPhone 能拍也能从相册选，
//   一次一张，先压成和 AI 导入一样的 JPEG：ui/photo.js 的 encodePhoto），打了字换成「AI 估算「牛肉面」」（打字时用不上拍照，也不多占一行）。
//   没填 key 的说一句、给「去设置」（拍照之前就说，不白拍）；离线不发、说一句；
//   等的时候搜索框下面「正在估算…」和「停下」（AbortController；60 秒还没好自己停）；出错就在那儿说（foodErrorMessage，不显示 OpenAI 的原话），打的字不丢。
//   读屏：那一句是一直在页面里的 role=status（只换字，新插进来的 live region 常常不念），出错是 role=alert；AI 说的为什么放在结果最上面（跟着滚走，不钉在顶上）。
//   好了：详细面板（logSheet 的 prefill + ai），上面一条说是 AI 估算的 / 照营养标签读的和这一份的数，点「添加」才记（照常进常吃的）。
//   花了钱的结果、拍的照片都不轻易丢（只在内存里，不存）：同一句话这次打开面板期间问过的不再问；照片出错（超时、断网、太频繁……）给「再试一次」，用同一张再发，
//   不用重拍（菜可能已经吃了）；从结果面板「取消」回来，搜索框下面「刚才 AI 估算的还在。」「看结果」；「去设置」填好 key 回来，同一天同一顿打的字、出错的照片还在。
//   等的时候点了别的一行、那个详细面板还开着：好了不盖一层上去，搜索框下面说「AI 估算好了。」和「看结果」；在那个面板上「添加」了快速记也不关（不然结果就丢了）。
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
import { aiSettings, blobToDataUrl, AiError } from '../core/aiImport.js';
import { estimateFood, foodPrefill, foodErrorMessage, checkFoodInput } from '../core/aiNutrition.js';
import { encodePhoto as realEncode } from './photo.js';

/** 内置表里的单位 → 文案的键（log.unit.*）：「1 个（约 182 g）」的「个」按界面语言写（繁体「個」「大匙」，英文 piece、tbsp……） */
const UNIT_WORD = { 个: 'piece', 块: 'chunk', 片: 'slice', 根: 'stalk', 条: 'strip', 张: 'sheet', 瓣: 'clove', 朵: 'floret', 把: 'bunch', 包: 'pack', 杯: 'cup', 勺: 'tbsp', 小勺: 'tsp' };
/** 每组最多列几样（再多就再打几个字） */
const SHOW_MAX = 8;
/** 「＋」打了勾以后多久变回「＋」 */
const DONE_MS = 1600;
/** AI 出错时可以直接去设置改的：key、型号、权限、额度（和 AI 导入的面板一样） */
const SETTINGS_ERRS = ['noKey', 'auth', 'scope', 'forbidden', 'quota', 'model'];
/** 照片出错时能拿同一张再发一次的（不是照片本身、设置的问题）：停下、超时、断网、太频繁、服务器、没写完、返回坏了、数不像一份 */
const RETRY_ERRS = ['cancelled', 'timeout', 'offline', 'network', 'rate', 'server', 'http', 'incomplete', 'badOutput', 'range', 'unknown'];
/**
 * 「去设置」时留下的（只在内存里、只在这次打开 App 期间，像 AI 导入面板的 kept）：回来打开同一天同一顿的快速记时，打的字、出错的那张照片还在。用一次就清掉
 * @type {{ date: string, meal: string, text: string, shot: { mode: 'label' | 'photo', image: string } | null } | null}
 */
let kept = null;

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
 * quickLog(ctx, { date, meal, onSaved, deps })：打开快速记。onSaved(entry)：从详细面板「添加」以后（页面用来翻到那一天）。
 * deps 测试用：fetch（假的 OpenAI）、encodePhoto（不用浏览器解码）、online()、timeoutMs
 * @param {any} ctx
 * @param {{ date: string, meal: string, onSaved?: ((e: any) => void) | null,
 *   deps?: { fetch?: any, encodePhoto?: (f: Blob) => Promise<{ blob: Blob, w: number, h: number }>, online?: () => boolean, timeoutMs?: number } }} opts
 */
export function quickLog(ctx, { date, meal, onSaved = null, deps = {} }) {
  const lang = ctx.lang();
  const fetchFn = deps.fetch || ((/** @type {any[]} */ ...a) => globalThis.fetch(...a));
  const encode = deps.encodePhoto || realEncode;
  const online = deps.online || (() => !globalThis.navigator || globalThis.navigator.onLine !== false);
  const mealName = t('plan.meal.' + meal);
  const where = { date, meal: /** @type {any} */ (meal) };
  /** @type {Map<HTMLElement, any>} 打了勾的「＋」→ 变回去的计时 */
  const timers = new Map();
  // 「去设置」以前留下的：同一天同一顿才接着用；用一次就清掉（换了一顿打开的不是那件事）
  const back = kept && kept.date === date && kept.meal === meal ? kept : null;
  kept = null;

  const q = h('input.f-in.ql-q', { type: 'text', value: back ? back.text : '', maxlength: 200, placeholder: t('log.quickPh'), 'aria-label': t('log.quickSearch'), autocomplete: 'off', autocorrect: 'off',
    enterkeyhint: 'search', dataset: { fid: 'ql-q' },
    // 改了字：上一次 AI 的出错、没 key 的那句收起来（说的是刚才那句话）；「估算好了」「还在」留着
    oninput: (e) => { if (!composing(e)) { if (aiErr) clearAi(); draw(); } }, oncompositionend: () => { if (aiErr) clearAi(); draw(); },
    // 回车（iPhone 的「搜索」）只收起键盘：不替人选第一个（营养表里搜到的第一个不一定是想记的那样）
    onkeydown: onEnter(() => q.blur()) });
  const list = h('div.ql-list', { 'aria-live': 'off' });
  // ---------- AI 估算（第 19 步）：搜索框下面一排按钮和进度、出错那一块，跟着搜索框吸在顶上（等的时候往下翻也看得到「停下」） ----------
  /** @type {{ ctl: AbortController, mode: string } | null} 正在估算的那一次 */
  let aiRun = null;
  /** 从这里打开的详细面板（等 AI 的时候点了别的一行打开的）：估算好了它还开着，就不再盖一层上去 @type {any} */
  let detail = null;
  const detailOpen = () => !!detail && (detail.open === true || !!(detail.el && detail.el.open));
  let closed = false;
  /** 搜索框下面现在是出错 / 没 key 的那句（改了字就收起来） */
  let aiErr = false;
  /** 这次打开期间问过的那几句话 → 结果（从详细面板「取消」回来再点同一句不再发） @type {Map<string, any>} */
  const memo = new Map();
  /** 最近发出去的那张照片（压好的 data URL，只在内存里）：出错了「再试一次」用它，不用重拍 @type {{ mode: 'label' | 'photo', image: string } | null} */
  let shot = back && back.shot ? back.shot : null;
  /** 出错的是这张照片（「去设置」时留给下次） @type {{ mode: 'label' | 'photo', image: string } | null} */
  let errShot = null;
  /** 好了、还没看过的结果（等的时候别的面板开着）：在那个面板上「添加」了快速记也不关 @type {any} */
  let unseen = null;
  /** @param {'label' | 'photo'} mode */
  const fileIn = (mode) => h('input', { type: 'file', accept: 'image/*', hidden: true, dataset: { fid: 'ql-file-' + mode },
    onchange: (e) => { const f = (e.target.files || [])[0]; e.target.value = ''; if (f) startAi(mode, f); } });
  const files = { label: fileIn('label'), photo: fileIn('photo') };
  /** @param {'label' | 'photo'} mode @param {string} ic */
  const shotBtn = (mode, ic) => h('button.btn.small.ql-ai-btn', { type: 'button', 'aria-label': t('ai.food.' + mode + 'Aria'), dataset: { fid: 'ql-ai-' + mode },
    onclick: () => pickPhoto(mode) }, icon(ic), h('span', null, t('ai.food.' + mode)));
  const labelBtn = shotBtn('label', 'label'), photoBtn = shotBtn('photo', 'camera');
  // 打了字：这一排换成「AI 估算「…」」（字太长省略，读屏念 textContent 全文）
  const aiName = h('span');
  const aiBtn = h('button.btn.small.ql-ai-btn.ql-ai-go', { type: 'button', hidden: true, dataset: { fid: 'ql-ai-text' }, onclick: () => startAi('text') }, icon('spark'), aiName);
  // 一直在页面里的 role=status（只换字）；旁边的「停下」「看结果」、下面的出错、「再试一次」「去设置」都在它外面
  const live = h('p.ai-status.ql-ai-live', { role: 'status' });
  const act = h('div.ql-ai-act');
  const errBox = h('div.ql-ai-errs');
  const tail = h('div.ql-ai-tail');
  const aiBox = h('div.ql-ai', null, h('div.ql-ai-run', null, live, act), errBox, tail);
  /** AI 说的为什么（不是吃的、没认出标签……）：放在结果最上面，跟着滚走 */
  const why = h('p.ql-ai-why', { hidden: true });
  // 往下翻结果时收起键盘（像系统的搜索）：iPhone 的键盘不让面板变矮，挡着的那几行不收起键盘就翻不到
  list.addEventListener('touchmove', () => { if (document.activeElement === q) q.blur(); }, { passive: true });
  // 哪一天和搜索框吸在面板顶上（styles.css 的 .ql-top），面板一直一样高：搜索框不跟着结果多少上下跳
  const s = ctx.sheet(h('div.ql', null, h('div.ql-top', null, h('p.ql-when', null, fmtDayTitle(date, lang)), q,
    h('div.ql-ai-btns', null, labelBtn, photoBtn, aiBtn, files.label, files.photo), aiBox), list), {
    title: t('log.quickTitle', { meal: mealName }), cls: 'ql-sheet',
    // 估算中关掉面板（✕、Esc、点外面）= 停下
    onClose: () => { closed = true; if (aiRun) aiRun.ctl.abort(); for (const id of timers.values()) clearTimeout(id); timers.clear(); },
  });
  // 「＋」以后的提示条（能撤销）放在标题那一行上，不盖住下面接着要点的「＋」（ui/dom.js 的 placeToast）
  const sheetHead = s.el && s.el.querySelector ? s.el.querySelector('.sheet-head') : null;
  if (sheetHead) sheetHead.dataset.toastSlot = '1';

  /** 从详细面板「添加」了：两个面板都关上，回到日视图；AI 还在估算、好了还没看的，快速记留着（不然花了钱的结果就丢了） @param {any} entry */
  function saved(entry) {
    if (!aiRun && !unseen) s.close();
    if (onSaved) onSaved(entry);
  }
  /** 点这一行：详细面板，填好、还没记 @param {any} prefill */
  function openDetail(prefill) {
    if (!prefill) { draw(); return; }
    detail = logSheet(ctx, { date, meal, prefill, compact: true, onSaved: saved });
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
    // 框空着：拍照的两个；打了字：「AI 估算「…」」
    labelBtn.hidden = photoBtn.hidden = !!typed;
    aiBtn.hidden = !typed;
    aiName.textContent = typed ? t('ai.food.estimate', { name: typed }) : '';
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
      // 最后一行：自己填（名字填好的详细面板）。AI 估算在上面吸顶的那一排里（键盘弹起来也看得到）
      blocks.push(h('ul.group.ql-ul.ql-own-list', null, h('li.ql-row', null,
        h('button.ql-open.ql-own', { type: 'button', dataset: { fid: 'ql-own' }, onclick: () => openDetail({ title: typed, recipeId: null, servings: 1, per: null }) },
          icon('pencil'), h('span.ql-name', null, t('log.quickOwn', { name: typed }))))));
    }
    const a = document.activeElement, fid = a && a.dataset && list.contains(a) ? a.dataset.fid : null;
    list.replaceChildren(...(why.hidden ? [] : [why]), ...blocks);
    if (fid) { const el = list.querySelector(`[data-fid="${fid}"]`); if (el) el.focus({ preventScroll: true }); }
  }

  // ---------- AI 估算 ----------
  /** 估算中：拍照的两个、「AI 估算」变灰（再点不发第二次） */
  function paintBusy() {
    for (const b of [labelBtn, photoBtn, aiBtn]) { if (aiRun) b.setAttribute('aria-disabled', 'true'); else b.removeAttribute('aria-disabled'); }
  }
  /**
   * 搜索框下面那一块：status 是 live 的那一句（spin：前面转圈），btn 是它右边的一个按钮；err 是出错的那句（role=alert），
   * reason 是 AI 说的为什么（放在结果最上面）；more 是下面一排按钮（「再试一次」「去设置」）。isErr：改了字就收起来
   * @param {{ status?: string, spin?: boolean, btn?: HTMLElement | null, err?: string, reason?: string, more?: (HTMLElement | null)[], isErr?: boolean }} [o]
   */
  function showAi({ status = '', spin = false, btn = null, err = '', reason = '', more = [], isErr = false } = {}) {
    if (live.textContent !== status) live.textContent = status;
    live.classList.toggle('on', spin);
    act.replaceChildren(...(btn ? [btn] : []));
    errBox.replaceChildren(...(err ? [h('p.f-err', { role: 'alert' }, err)] : []));
    const tails = more.filter(Boolean);
    tail.replaceChildren(...tails);
    aiErr = isErr;
    aiBox.classList.toggle('on', !!(status || btn || err || tails.length));
    if (why.textContent !== reason || why.hidden !== !reason) {
      why.textContent = reason;
      why.hidden = !reason;
      if (reason) list.insertBefore(why, list.children[0] || null); else why.remove();
    }
  }
  const clearAi = () => showAi();
  const goSet = () => h('button.link-btn.ql-ai-set', { type: 'button', dataset: { fid: 'ql-ai-set' },
    onclick: () => { kept = { date, meal, text: q.value, shot: errShot }; s.close(); ctx.navigate('/settings/ai'); } }, t('ai.goSettings'));
  /** 照片出错了再发一次：同一张（不用重拍） */
  const retryBtn = () => h('button.link-btn.ql-ai-retry', { type: 'button', dataset: { fid: 'ql-ai-retry' },
    onclick: () => { if (shot) startAi(shot.mode, null, shot.image); } }, t('ai.food.retry'));
  /** 结果的「看结果」（好了没看的、「取消」回来的） @param {any} view */
  const openBtn = (view) => h('button.link-btn.ql-ai-stop', { type: 'button', dataset: { fid: 'ql-ai-open' }, onclick: () => { clearAi(); openAi(view); } }, t('ai.food.open'));
  /** 没填 key：只说一句、给「去设置」（和 AI 导入一样） */
  const showNoKey = () => { errShot = null; showAi({ status: t('ai.food.noKey'), more: [goSet()], isErr: true }); };
  /**
   * 出错：一句人话；不是吃的、没认出标签这些写上 AI 说的为什么；key、型号这类给「去设置」；照片的、再发一次可能就好的给「再试一次」（同一张）
   * @param {unknown} e @param {'text' | 'label' | 'photo'} [mode]
   */
  function showAiErr(e, mode = 'text') {
    const code = e instanceof AiError ? e.code : 'unknown';
    const reason = e instanceof AiError && typeof e.vars.note === 'string' ? e.vars.note : '';
    errShot = mode !== 'text' && shot && shot.mode === mode ? shot : null;
    showAi({ err: foodErrorMessage(e, t, aiSettings(ctx.local).model), reason, isErr: true,
      more: [errShot && RETRY_ERRS.includes(code) ? retryBtn() : null, SETTINGS_ERRS.includes(code) ? goSet() : null] });
  }
  /**
   * 停下、出错、好了：「停下」那个按钮没了，焦点掉到了外面的话放回来（「再试一次」、点的那个按钮；打了字以后拍照的按钮藏起来了，给「AI 估算」）；
   * 用户正在别处（搜索框里打字）就不动
   * @param {'text' | 'label' | 'photo'} mode
   */
  function refocus(mode) {
    const a = document.activeElement;
    if (a && a !== document.body && s.el && typeof s.el.contains === 'function' && s.el.contains(a)) return;
    const el = [tail.querySelector('[data-fid="ql-ai-retry"]'), mode === 'label' ? labelBtn : mode === 'photo' ? photoBtn : aiBtn, aiBtn, labelBtn].find(x => x && !x.hidden);
    if (el) el.focus({ preventScroll: true });
  }
  /** 「拍营养标签」「拍一盘菜」：先查 key、网络（不白拍一张），再打开系统的选图（拍照或相册） @param {'label' | 'photo'} mode */
  function pickPhoto(mode) {
    if (aiRun) return;
    clearAi();
    if (!aiSettings(ctx.local).key) { showNoKey(); return; }
    if (!online()) { showAiErr(new AiError('offline')); return; }
    files[mode].click();
  }
  /**
   * 发出去：text 是现在框里的字；label / photo 是选来的那一张（file，先压成 JPEG），或者「再试一次」的那张（again，压好的 data URL）。
   * 好了打开填好的详细面板；停下、关面板、出错都不丢框里的字、拍的照片
   * @param {'text' | 'label' | 'photo'} mode @param {Blob | null} [file] @param {string} [again]
   */
  async function startAi(mode, file = null, again = '') {
    if (aiRun) return;
    clearAi();
    const cfg = aiSettings(ctx.local);
    if (!cfg.key) { showNoKey(); return; }
    const typed = mode === 'text' ? checkFoodInput({ mode, text: q.value }) : null;
    if (typed && typed.error) { showAiErr(new AiError(typed.error)); return; }
    const said = typed ? typed.text : '';
    if (said && memo.has(said)) { openAi(memo.get(said)); return; }
    // 刚选来的照片先压好、留着再查网络（离线时 estimateFood 不发、报 offline）：断了网也能「再试一次」，不用重拍
    if (!file && !online()) { showAiErr(new AiError('offline'), mode); return; }
    const ctl = new AbortController();
    aiRun = { ctl, mode };
    const running = mode === 'text' ? t('ai.food.running.text', { name: said }) : t('ai.food.running.' + mode);
    const stopBtn = h('button.link-btn.ql-ai-stop', { type: 'button', dataset: { fid: 'ql-ai-stop' }, onclick: () => ctl.abort() }, t('ai.stop'));
    showAi({ status: file ? t('ai.food.photoBusy') : running, spin: true, btn: stopBtn });
    paintBusy();
    try {
      let image = again;
      if (file) {
        let out = null;
        try { out = await encode(file); } catch (e) { out = null; }
        if (ctl.signal.aborted) throw new AiError('cancelled');
        if (!out) { aiRun = null; paintBusy(); if (!closed) { showAi({ err: t('ai.food.photoBad'), isErr: true }); refocus(mode); } return; }
        image = await blobToDataUrl(out.blob);
        shot = { mode: /** @type {'label' | 'photo'} */ (mode), image };
        showAi({ status: running, spin: true, btn: stopBtn });
      }
      const res = await estimateFood({ key: cfg.key, model: cfg.model, mode, text: said, image, lang, fetch: fetchFn, signal: ctl.signal, online,
        ...(deps.timeoutMs ? { timeoutMs: deps.timeoutMs } : {}) });
      aiRun = null;
      if (closed) return;
      paintBusy();
      clearAi();
      const view = { res, mode, said };
      if (said) memo.set(said, view);
      // 等的时候点了别的一行、详细面板还开着：不盖一层上去，这里说一声「估算好了」，点了再打开
      if (detailOpen()) {
        unseen = view;
        showAi({ status: t('ai.food.ready'), btn: openBtn(view) });
        refocus(mode);
        return;
      }
      openAi(view);
    } catch (e) {
      aiRun = null;
      if (closed) return;
      paintBusy();
      showAiErr(e, mode);
      refocus(mode);
    }
  }
  /**
   * 结果 → 详细面板（还没记；「添加」以后两个面板都关上）。「取消」回来：搜索框下面「刚才 AI 估算的还在。」「看结果」（照片的不用重拍、重花钱）
   * @param {{ res: any, mode: 'text' | 'label' | 'photo', said: string }} view
   */
  function openAi(view) {
    unseen = null;
    const { res, mode, said } = view;
    detail = logSheet(ctx, { date, meal, prefill: foodPrefill(res, { mode, typed: said }), compact: true, ai: { mode, note: res.note, items: res.items },
      onSaved: saved, onClose: (ok) => { if (!ok && !closed && !aiRun) showAi({ status: t('ai.food.again'), btn: openBtn(view) }); } });
  }

  draw();
  // 「去设置」回来：照片还在的说一句、给「再试一次」
  if (shot) showAi({ status: t('ai.food.shotKept'), more: [retryBtn()] });
  q.focus();
  return s;
}
