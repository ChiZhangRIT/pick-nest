// 第 18 步的页面（假 DOM + 真的 state.js，只用内存）：「日历」的日视图（合计卡、四顿、计划的菜「吃了」一下就记、‹ › 换一天、日 / 周 / 月、安排一道菜、⌘N），
// 快速记的面板（最近、常吃的、打字搜常吃的 / 食谱 / 营养表，「＋」马上记、能撤销、面板不关，点一行打开填好的详细面板、自己填），详细面板的「一份是」和并成一行的日子；
// 三种语言。全是编的数据
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as planView from '../src/views/plan.js';
import * as state from '../src/core/state.js';
import { saveRecipe } from '../src/core/recipes.js';
import { addEntry, entriesOn } from '../src/core/plan.js';
import { addLogEntry, logOn, setGoals, mealAt } from '../src/core/log.js';
import { foodOf, foodId } from '../src/core/foods.js';
import { findFood } from '../src/core/nutrition.js';
import { todayDay, addDays, weekStart, fmtDayTitle, fmtPlanDay } from '../src/core/dates.js';
import { setLang, t } from '../src/i18n.js';
import { Element, all, find, installDom } from './helpers/dom.mjs';

const settle = async (n = 5) => { for (let i = 0; i < n; i++) await new Promise(r => setTimeout(r, 0)); };
const cls = (el, c) => (el.className || el.attrs.class || '').split(' ').includes(c);
const byCls = (root, c) => find(root, el => cls(el, c));
const allCls = (root, c) => all(root, el => cls(el, c));
const fid = (root, f) => root.querySelector(`[data-fid="${f}"]`);
const type = async (el, text) => { el.focus(); el.value = text; await el.fire('input'); };
const S = () => state.getState();
const TODAY = todayDay();
let clock = Date.now() - 3600_000;
const now = () => (clock += 1000);
const NB = ' ';

/** 鸡胸肉沙拉（填了每人份）、燕麦粥（没填、也估算不出来）；今天午饭计划了沙拉、早饭计划了燕麦粥；今天早饭记了燕麦粥；以前记过拿铁（大杯）、牛肉面；目标 1800 千卡、蛋白质 90 g */
function seed(s) {
  const salad = saveRecipe(s, null, { name: '鸡胸肉沙拉', servings: '1', ings: [{ name: '鸡胸肉', qty: '150', unit: 'g' }], nutrition: { kcal: '320', protein: '38', carbs: '12', fat: '11' } }, now()).id;
  const oat = saveRecipe(s, null, { name: '燕麦粥', servings: '1', ings: [{ name: '燕麦' }, { name: '牛奶' }] }, now()).id;
  const pSalad = addEntry(s, { date: TODAY, meal: 'lunch', recipeId: salad, servings: '1' }, now()).id;
  const pOat = addEntry(s, { date: TODAY, meal: 'breakfast', recipeId: oat, servings: '1' }, now()).id;
  addLogEntry(s, { date: addDays(TODAY, -3), meal: 'breakfast', title: '牛肉面', per: { kcal: '650', protein: '32' } }, now());
  addLogEntry(s, { date: addDays(TODAY, -2), meal: 'breakfast', title: '拿铁', serving: '大杯', per: { kcal: '190', protein: '10' } }, now());
  addLogEntry(s, { date: addDays(TODAY, -1), meal: 'breakfast', title: '拿铁', serving: '大杯', per: { kcal: '190', protein: '10' } }, now());
  const oatLog = addLogEntry(s, { date: TODAY, meal: 'breakfast', title: '燕麦粥', per: { kcal: '330', protein: '14', carbs: '50', fat: '7' } }, now()).id;
  setGoals(s, { kcal: '1800', protein: '90' }, now());
  return { salad, oat, pSalad, pOat, oatLog };
}

/** 假 ctx（照 app.js，和 logView.test.mjs 的一样）：面板记下内容和按钮，不开真的 <dialog>；数据变了在微任务里调页面的 onChange */
function setup({ lang = 'zh-Hans', extraDom = {} } = {}) {
  const dom = installDom(extraDom);
  setLang(lang);
  state.load({ storage: null });
  planView.resetPlanView();
  let ids = {};
  state.mutate(s => { ids = seed(s) || {}; });
  const env = { ...dom, ids, toasts: [], navs: [], sheets: [], confirms: [], answer: true, handle: null };
  const ctx = env.ctx = {
    t, lang: () => lang, layout: () => 'phone',
    get state() { return S(); }, get local() { return state.getLocal(); },
    setLocal: (p) => state.setLocal(p),
    mutate: (fn, o) => { const r = state.mutate(fn, o); if (o && o.undoLabel) env.toasts.push({ msg: o.undoLabel, undo: true }); return r; },
    toast: (msg, o = {}) => env.toasts.push({ msg, ...o }),
    confirm: async (o) => { env.confirms.push(o); return env.answer; },
    navigate: (p, o) => env.navs.push(o && o.replace ? 'replace:' + p : p), back: (p) => env.navs.push('back:' + p),
    backLabel: (f) => f, guard: () => {},
    sheet(content, opts = {}) {
      const el = new Element('dialog');
      const api = { el, body: el, opts, open: true, title: opts.title,
        close() { if (!api.open) return; api.open = false; env.sheets = env.sheets.filter(x => x !== api); if (opts.onClose) opts.onClose(); },
        tryClose() { if (!opts.beforeClose || opts.beforeClose() !== false) api.close(); },
        setTitle(x) { api.title = x; } };
      const node = typeof content === 'function' ? content(api) : content;
      if (node) el.append(node);
      if (opts.foot) el.append(...opts.foot);
      env.sheets.push(api);
      return api;
    },
  };
  const off = state.subscribe(() => queueMicrotask(() => { if (env.handle && env.handle.onChange) env.handle.onChange(); }));
  env.mount = (view, params) => {
    if (env.handle && env.handle.cleanup) env.handle.cleanup();
    env.main = new Element('section');
    const ret = view.render(env.main, params, ctx);
    env.handle = ret && typeof ret === 'object' ? ret : null;
    return env.main;
  };
  env.sheet = () => env.sheets.at(-1);
  env.done = () => { for (const sh of [...env.sheets].reverse()) sh.close(); const h = env.handle; env.handle = null; if (h && h.cleanup) h.cleanup(); off(); dom.restore(); };
  return env;
}
const meal = (main, m) => find(main, el => cls(el, 'dv-meal') && el.dataset.meal === m);
// 记过的一行：名字、看的那一行（短写法，aria-hidden）、千卡
const logRows = (root) => allCls(root, 'lg-row').map(b => [byCls(b, 'pd-name').textContent, byCls(b, 'pd-sub')?.children[0].textContent ?? '', byCls(b, 'lg-kcal').textContent]);
const planRows = (root) => allCls(root, 'dv-plan').map(li => [byCls(li, 'pd-name').textContent, byCls(li, 'pd-sub').textContent, byCls(li, 'pd-eat') ? '吃了' : '?']);
const qlRows = (sh) => allCls(sh.el, 'ql-row').filter(r => !byCls(r, 'ql-own')).map(r => [byCls(r, 'ql-name').textContent, byCls(r, 'ql-meta')?.textContent ?? '', !!byCls(r, 'ql-add')]);
/** 输入框所在的那一项（.f-row） */
const rowOf = (el) => { let p = el; while (p && !cls(p, 'f-row')) p = p.parent; return p; };
const groups = (sh) => allCls(sh.el, 'ql-group').map(g => g.querySelector('h3').textContent);

test('日视图：新打开是今天；合计卡（吃了 / 目标、还剩、三样营养素、细进度条、估算写「约」）；四顿（千卡、「记」）、记过的（一份是多少）、计划还没记的菜（「吃了」）；吸顶的栏是第一个', async () => {
  const env = setup();
  try {
    state.mutate(s => addLogEntry(s, { date: TODAY, meal: 'snack', title: '苹果', servings: '2', serving: '1 个（约 182 g）', estimated: true, per: { kcal: '95', protein: '0.5' } }, now()));
    const main = env.mount(planView, { name: 'plan' });
    assert.ok(cls(main.children[0], 'top-bar'), '每个画面最上面一行是吸顶的栏（「生成购物清单」在里面）');
    assert.ok(fid(main.children[0], 'plan-gen'));
    assert.equal(main.querySelector('h1').textContent, '日历');
    assert.deepEqual(['plan-v-day', 'plan-v-week', 'plan-v-month'].map(f => [fid(main, f).textContent, fid(main, f).attrs['aria-pressed']]), [['日', 'true'], ['周', 'false'], ['月', 'false']]);
    assert.equal(byCls(main, 'plan-range').textContent, fmtDayTitle(TODAY, 'zh-Hans'));
    assert.match(byCls(main, 'plan-range').textContent, /^今天 · /);
    assert.equal(fid(main, 'plan-today').attrs['aria-disabled'], 'true', '已经在看今天');
    assert.deepEqual([fid(main, 'plan-prev').attrs['aria-label'], fid(main, 'plan-next').attrs['aria-label']], ['前一天', '后一天']);
    // 合计卡
    const sum = byCls(main, 'dv-sum');
    assert.deepEqual([byCls(sum, 'dv-sum-kcal').textContent, byCls(sum, 'dv-sum-left').textContent], [`约${NB}520 / 1800${NB}千卡`, `还剩 1280${NB}千卡`]);
    assert.equal(byCls(sum, 'lg-bar').querySelector('span').style.width, '29%');
    assert.deepEqual(allCls(sum, 'lg-mac').map(m => [byCls(m, 'lg-mac-label').textContent, byCls(m, 'lg-mac-val').textContent, !!byCls(m, 'lg-bar')]),
      [['蛋白质', '15 / 90 g', true], ['碳水', '50 g', false], ['脂肪', '7 g', false]], '照 App 原来的顺序；没设目标的没有进度条');
    assert.ok(!byCls(sum, 'dv-goals'), '设了目标：不放去设置的链接');
    // 四顿
    assert.deepEqual(allCls(main, 'dv-meal').map(m => [m.querySelector('h3').textContent, byCls(m, 'dv-meal-kcal')?.textContent ?? '']),
      [['早饭', `330${NB}千卡`], ['午饭', ''], ['晚饭', ''], ['加餐', `约${NB}190${NB}千卡`]]);
    assert.deepEqual(['breakfast', 'lunch', 'dinner', 'snack'].map(m => fid(main, 'dv-log-' + m).attrs['aria-label']), ['记到早饭', '记到午饭', '记到晚饭', '记到加餐']);
    assert.equal(fid(main, 'dv-log-lunch').textContent, '记');
    assert.deepEqual(logRows(meal(main, 'breakfast')), [['燕麦粥', '蛋白 14 · 碳水 50 · 脂肪 7 g', `330${NB}千卡`]]);
    assert.deepEqual(logRows(meal(main, 'snack')), [['苹果', '2 份 · 每份 1 个（约 182 g） · 蛋白 1 g', `约${NB}190${NB}千卡`]], '不是 1 份：「2 份 · 每份 一份是多少」');
    // 几份和「每份…」各是一个不折开的小段：放不下一行时在点后面折，不在「（约 182」中间
    assert.deepEqual(allCls(find(meal(main, 'snack'), el => cls(el, 'pd-sub')), 'lg-nw').map(x => x.textContent).slice(0, 2), ['2 份', '每份 1 个（约 182 g）']);
    assert.ok(!byCls(meal(main, 'snack'), 'pd-meal'), '在那一顿下面：不再写哪一顿');
    // 计划的菜在它那一顿下面
    assert.deepEqual(planRows(meal(main, 'lunch')), [['鸡胸肉沙拉', '计划的 · 1 人份', '吃了']]);
    assert.deepEqual(planRows(meal(main, 'breakfast')), [['燕麦粥', '计划的 · 1 人份', '吃了']]);
    assert.equal(fid(main, 'pd-eat-' + env.ids.pSalad).attrs['aria-label'], '吃了「鸡胸肉沙拉」，记下来');
    assert.ok(byCls(meal(main, 'lunch'), 'dv-plan-ic'), '计划的菜前面一个日历图标');
    assert.equal(fid(main, 'dv-plan-add').textContent, '安排一道菜');
  } finally { env.done(); }
});

test('「吃了」一下就记 1 份（不开面板），提示条能撤销、焦点给刚记的那一条、那道计划不再另列一行；一个数也没有的打开面板填；点菜名照旧打开那道菜', async () => {
  const env = setup();
  try {
    const main = env.mount(planView, { name: 'plan' });
    await fid(main, 'pd-eat-' + env.ids.pSalad).click();
    assert.equal(env.sheets.length, 0, '不开面板');
    const e = logOn(S(), TODAY).find(x => x.planId === env.ids.pSalad);
    assert.deepEqual([e.title, e.meal, e.servings, e.kcal, e.protein, e.recipeId, e.estimated], ['鸡胸肉沙拉', 'lunch', 1, 320, 38, env.ids.salad, false]);
    assert.deepEqual(env.toasts.at(-1), { msg: '已记「鸡胸肉沙拉」到午饭', undo: true });
    assert.equal(env.doc.activeElement, fid(env.main, 'lg-' + e.id), '焦点给刚记的那一条（「吃了」没了）');
    assert.deepEqual(planRows(meal(env.main, 'lunch')), [], '记上了：只剩记上的那一条，同一道菜不写两遍');
    assert.deepEqual(logRows(meal(env.main, 'lunch')).map(r => r[0]), ['鸡胸肉沙拉']);
    assert.equal(byCls(meal(env.main, 'lunch'), 'dv-meal-kcal').textContent, `320${NB}千卡`);
    state.undo();
    await settle();
    assert.equal(logOn(S(), TODAY).filter(x => x.planId === env.ids.pSalad).length, 0, '撤销');
    assert.ok(fid(env.main, 'pd-eat-' + env.ids.pSalad), '又能「吃了」');
    // 燕麦粥没填每人份、也估算不出来：打开面板填（记一条什么数也没有的没用）
    await fid(env.main, 'pd-eat-' + env.ids.pOat).click();
    assert.equal(env.sheet().title, '记一样吃的');
    assert.equal(byCls(env.sheet().el, 'dish-chosen-name').textContent, '燕麦粥');
    env.sheet().close();
    // 点菜名：改这道菜的面板
    await fid(env.main, 'pd-' + env.ids.pSalad).click();
    assert.equal(env.sheet().title, '鸡胸肉沙拉');
    assert.ok(fid(env.sheet().el, 'dish-sv'));
  } finally { env.done(); }
});

test('‹ › 换一天（昨天 / 明天），「今天」回来；换到周 / 月再回来接着看那一天；「＋ 安排一道菜」日子是这一天；没设目标的放一个去设置的链接', async () => {
  const env = setup();
  try {
    const main = env.mount(planView, { name: 'plan' });
    fid(main, 'plan-prev').click();
    assert.match(byCls(main, 'plan-range').textContent, /^昨天 · /);
    assert.equal(fid(main, 'plan-today').attrs['aria-disabled'], 'false');
    assert.deepEqual(byCls(main, 'dv-sum-kcal').textContent, `190 / 1800${NB}千卡`, '昨天的合计');
    fid(main, 'plan-next').click(); fid(main, 'plan-next').click();
    assert.match(byCls(main, 'plan-range').textContent, /^明天 · /);
    assert.equal(allCls(main, 'lg-row').length, 0);
    // 安排一道菜：日子是这一天
    await fid(main, 'dv-plan-add').click();
    let sh = env.sheet();
    assert.deepEqual([sh.title, fid(sh.el, 'dish-date').value], ['加一道菜', addDays(TODAY, 1)]);
    await type(fid(sh.el, 'dish-q'), '出去吃');
    await fid(sh.el, 'dish-meal-lunch').click();
    await fid(sh.el, 'dish-save').click();
    await settle();
    assert.deepEqual(entriesOn(S(), addDays(TODAY, 1)).map(e => e.title), ['出去吃']);
    assert.deepEqual(planRows(meal(env.main, 'lunch')), [['出去吃', '计划的', '吃了']], '日视图里马上看得到');
    // 换到一周：这一天所在的一周；再回到日视图还是这一天
    fid(env.main, 'plan-v-week').click();
    assert.equal(allCls(env.main, 'plan-day')[0].dataset.day, weekStart(addDays(TODAY, 1)));
    fid(env.main, 'plan-v-day').click();
    assert.match(byCls(env.main, 'plan-range').textContent, /^明天 · /);
    fid(env.main, 'plan-v-month').click();
    assert.ok(byCls(env.main, 'pm-cell') && cls(fid(env.main, 'pm-' + addDays(TODAY, 1)), 'sel'), '一个月里选着这一天');
    fid(env.main, 'plan-v-day').click();
    fid(env.main, 'plan-today').click();
    assert.equal(byCls(env.main, 'plan-range').textContent, fmtDayTitle(TODAY, 'zh-Hans'));
    // 「生成购物清单」：从这一天所在的一周开始
    fid(env.main, 'plan-gen').click();
    assert.equal(fid(env.sheet().el, 'pl-from').value, weekStart(TODAY));
    env.sheet().close();
    // 没设目标：只写吃了多少，下面一个去「设置 → 饮食目标」的小链接
    state.mutate(s => setGoals(s, { kcal: '', protein: '' }, now()));
    await settle();
    const sum = byCls(env.main, 'dv-sum');
    assert.deepEqual([byCls(sum, 'dv-sum-kcal').textContent, byCls(sum, 'dv-sum-left') ?? null], [`330${NB}千卡`, null]);
    const link = byCls(sum, 'dv-goals');
    assert.deepEqual([link.textContent, link.attrs.href], ['设个目标（设置 → 饮食目标）', '#/settings/goals']);
    await link.fire('click');
    assert.equal(env.navs.at(-1), '/settings/goals');
  } finally { env.done(); }
});

test('⌘N：日视图里打开现在这一顿的「记」；面板开着时不管', async () => {
  const env = setup({ extraDom: { navigator: { platform: 'MacIntel' } } });
  try {
    env.mount(planView, { name: 'plan' });
    const press = () => { let prevented = false; for (const fn of env.doc.events.keydown || []) fn({ key: 'n', metaKey: true, preventDefault() { prevented = true; } }); return prevented; };
    assert.equal(press(), true);
    assert.equal(env.sheet().title, '记到' + t('plan.meal.' + mealAt()));
  } finally { env.done(); }
});

test('快速记：标题「记到午饭」和哪一天、搜索框拿到焦点；框空着列最近、常吃的（不重复）；「＋」马上记 1 份（常吃的的字段），提示条能撤销，打个勾、面板不关；没数的不画「＋」', async () => {
  const env = setup();
  try {
    state.mutate(s => addLogEntry(s, { date: addDays(TODAY, -5), title: '饼干', per: {} }, now()));
    const main = env.mount(planView, { name: 'plan' });
    await fid(main, 'dv-log-lunch').click();
    const sh = env.sheet();
    assert.equal(sh.title, '记到午饭');
    assert.equal(byCls(sh.el, 'ql-when').textContent, fmtDayTitle(TODAY, 'zh-Hans'));
    assert.equal(env.doc.activeElement, fid(sh.el, 'ql-q'), '点按里就 focus：iPhone 弹键盘');
    assert.deepEqual(groups(sh), ['最近']);
    assert.deepEqual(qlRows(sh), [['饼干', '没填热量', false], ['燕麦粥', `330${NB}千卡`, true], ['拿铁', `大杯 · 190${NB}千卡`, true], ['牛肉面', `650${NB}千卡`, true]],
      '新记的在前（按记的先后，不是哪一天吃的）、同名的只留一条；没数的没有「＋」');
    const add = fid(sh.el, 'ql-n-2-add');
    assert.equal(add.attrs['aria-label'], '记一份「拿铁」到午饭');
    await add.click();
    const e = logOn(S(), TODAY).find(x => x.title === '拿铁');
    assert.deepEqual([e.meal, e.servings, e.kcal, e.protein, e.serving, e.foodId, e.recipeId], ['lunch', 1, 190, 10, '大杯', foodId('拿铁'), null]);
    assert.deepEqual(env.toasts.at(-1), { msg: '已记「拿铁」到午饭', undo: true });
    assert.equal(sh.open, true, '面板不关，接着记');
    assert.ok(cls(add, 'done') && byCls(add, 'ic-check'), '这一行打个勾');
    assert.equal(add.attrs['aria-label'], '已记「拿铁」');
    assert.equal(foodOf(S(), '拿铁').uses, 3);
    await settle();
    assert.equal(byCls(meal(env.main, 'lunch'), 'dv-meal-kcal').textContent, `190${NB}千卡`, '日视图跟着变');
    await add.click();
    assert.equal(logOn(S(), TODAY).filter(x => x.title === '拿铁').length, 2, '再点一下：再记一份');
    state.undo();
    assert.equal(logOn(S(), TODAY).filter(x => x.title === '拿铁').length, 1, '撤销');
    // 食谱的「最近」（燕麦粥记的时候没连食谱）：常吃的里有就用记住的
    assert.equal(byCls(sh.el, 'ql-group').querySelectorAll('.ql-row').length, 4);
  } finally { env.done(); }
});

test('快速记：打字列常吃的、食谱（每人份）、营养表（「1 个（约 182 g）· 约 95 千卡」）；营养表的「＋」记成估算的、进常吃的；点一行打开填好的详细面板，添加以后两个面板都关；自己填「…」', async () => {
  const env = setup();
  try {
    const main = env.mount(planView, { name: 'plan' });
    await fid(main, 'dv-log-snack').click();
    const sh = env.sheet();
    await type(fid(sh.el, 'ql-q'), '苹果');
    assert.deepEqual(groups(sh), ['营养表（估算）']);
    const apple = /** @type {any} */ (findFood('苹果'));
    const rows = qlRows(sh);
    assert.deepEqual(rows[0], ['苹果', `1 个（约 182 g） · 约${NB}95${NB}千卡`, true]);
    assert.equal(byCls(sh.el, 'ql-own').textContent, '自己填「苹果」');
    await fid(sh.el, 'ql-t-' + apple.id + '-add').click();
    const e = logOn(S(), TODAY).find(x => x.title === '苹果');
    assert.deepEqual([e.meal, e.kcal, e.protein, e.estimated, e.serving, e.recipeId], ['snack', 95, 0.5, true, `1 个（约 182 g）`, null]);
    assert.deepEqual([foodOf(S(), '苹果').estimated, foodOf(S(), '苹果').serving, foodOf(S(), '苹果').per.kcal], [true, `1 个（约 182 g）`, 95], '记进常吃的：下次不用再查表');
    // 再打一遍：苹果在常吃的里，营养表里不再列
    await type(fid(sh.el, 'ql-q'), '苹果');
    assert.deepEqual(groups(sh), ['常吃的', '营养表（估算）']);
    assert.ok(!fid(sh.el, 'ql-t-' + apple.id), '和常吃的同名：不再列表里的');
    // 食谱：每人份
    await type(fid(sh.el, 'ql-q'), '沙拉');
    assert.equal(groups(sh)[0], '食谱', '常吃的、食谱、营养表的顺序');
    assert.deepEqual(qlRows(sh)[0], ['鸡胸肉沙拉', `320${NB}千卡`, true]);
    // 点一行：详细面板，日子和这一顿一行（点了展开）、名字、1 份、每份、一份是多少都填好，还没记
    await type(fid(sh.el, 'ql-q'), '鸡蛋');
    const egg = /** @type {any} */ (findFood('鸡蛋'));
    const before = logOn(S(), TODAY).length;
    await fid(sh.el, 'ql-t-' + egg.id).click();
    const lg = env.sheet();
    assert.notEqual(lg, sh);
    assert.equal(logOn(S(), TODAY).length, before, '还没记');
    const when = fid(lg.el, 'lg-when');
    assert.equal(when.textContent, fmtPlanDay(TODAY, 'zh-Hans', { weekday: false }) + ' · 加餐');
    assert.deepEqual([rowOf(fid(lg.el, 'lg-date')).hidden, rowOf(fid(lg.el, 'lg-meal-lunch')).hidden], [true, true], '日子、哪一顿两行收起来');
    assert.deepEqual([fid(lg.el, 'lg-q').value, fid(lg.el, 'lg-sv').value, fid(lg.el, 'lg-kcal').value, fid(lg.el, 'lg-serving').value], ['鸡蛋', '1', '72', `1 个（约 50 g）`]);
    assert.equal(byCls(lg.el, 'lg-food-est').hidden, false, '说一句是估算的');
    assert.equal(env.doc.activeElement, fid(lg.el, 'lg-save'), '有数的：焦点给「添加」');
    await when.click();
    assert.deepEqual([when.hidden, rowOf(fid(lg.el, 'lg-date')).hidden, rowOf(fid(lg.el, 'lg-meal-lunch')).hidden], [true, false, false], '点了展开成原来的两行');
    assert.equal(env.doc.activeElement, fid(lg.el, 'lg-date'));
    await fid(lg.el, 'lg-meal-breakfast').click();
    await type(fid(lg.el, 'lg-sv'), '2');
    await fid(lg.el, 'lg-save').click();
    assert.deepEqual([lg.open, sh.open], [false, false], '添加以后两个面板都关：回到日视图看得到刚记的');
    const eg = logOn(S(), TODAY).find(x => x.title === '鸡蛋');
    assert.deepEqual([eg.meal, eg.servings, eg.kcal, eg.estimated, eg.serving], ['breakfast', 2, 144, true, `1 个（约 50 g）`]);
    assert.match(env.toasts.at(-1).msg, /^已记到 .+的早饭$/);
    // 自己填「…」：名字填好的详细面板，焦点给热量框；写了数就是自己填的
    await settle();
    await fid(env.main, 'dv-log-dinner').click();
    const q2 = env.sheet();
    await type(fid(q2.el, 'ql-q'), '公司食堂');
    await fid(q2.el, 'ql-own').click();
    const own = env.sheet();
    assert.deepEqual([fid(own.el, 'lg-q').value, fid(own.el, 'lg-kcal').value, byCls(own.el, 'lg-food-est').hidden], ['公司食堂', '', true]);
    assert.equal(env.doc.activeElement, fid(own.el, 'lg-kcal'));
    await type(fid(own.el, 'lg-kcal'), '720');
    await type(fid(own.el, 'lg-serving'), '一份套餐');
    await fid(own.el, 'lg-save').click();
    const c = logOn(S(), TODAY).find(x => x.title === '公司食堂');
    assert.deepEqual([c.meal, c.kcal, c.estimated, c.serving, foodOf(S(), '公司食堂').serving], ['dinner', 720, false, '一份套餐', '一份套餐']);
  } finally { env.done(); }
});

test('详细面板的「一份是」：改一条时能改、能清空（日视图上那一行跟着变）；连着食谱的没有这一格', async () => {
  const env = setup();
  try {
    let id = '';
    state.mutate(s => { id = addLogEntry(s, { date: TODAY, meal: 'lunch', title: '酸奶', serving: '1 杯', per: { kcal: '146' } }, now()).id; });
    const main = env.mount(planView, { name: 'plan' });
    await fid(main, 'lg-' + id).click();
    let sh = env.sheet();
    assert.equal(fid(sh.el, 'lg-serving').value, '1 杯');
    assert.equal(fid(sh.el, 'lg-serving').attrs.maxlength, '60');
    await type(fid(sh.el, 'lg-serving'), '1 杯（150 g）');
    await fid(sh.el, 'lg-save').click();
    await settle();
    assert.deepEqual(logRows(meal(env.main, 'lunch'))[0].slice(0, 2), ['酸奶', '1 杯（150 g）']);
    assert.equal(foodOf(S(), '酸奶').serving, '1 杯（150 g）');
    // 连着食谱的：没有「一份是」
    await fid(env.main, 'lg-' + env.ids.oatLog).click();
    sh = env.sheet();
    assert.equal(rowOf(fid(sh.el, 'lg-serving')).hidden, false, '没连食谱的（燕麦粥是手动写的）有');
    sh.close();
    await fid(env.main, 'pd-eat-' + env.ids.pSalad).click();
    await settle();
    const salad = logOn(S(), TODAY).find(x => x.planId === env.ids.pSalad);
    await fid(env.main, 'lg-' + salad.id).click();
    sh = env.sheet();
    assert.equal(rowOf(fid(sh.el, 'lg-serving')).hidden, true, '食谱的一份就是每人份');
  } finally { env.done(); }
});

test('三种语言：繁体（記到午餐、還剩、個、約、大卡）、英文（Log Lunch、Previous day、piece）', async () => {
  for (const [lang, want] of [
    ['zh-Hant-TW', { title: '記到午餐', log: '記到午餐', seg: ['日', '週', '月'], left: `還剩 1470${NB}大卡`, portion: `1 個（約 182 g） · 約${NB}95${NB}大卡`, table: '營養表（估算）', prev: '前一天', apple: '蘋果' }],
    ['en', { title: 'Log Lunch', log: 'Log food for Lunch', seg: ['Day', 'Week', 'Month'], left: `1470${NB}kcal left`, portion: `1 piece (~182 g) · ~95${NB}kcal`, table: 'Nutrition Table (estimates)', prev: 'Previous day', apple: 'apple' }],
  ]) {
    const env = setup({ lang });
    try {
      const main = env.mount(planView, { name: 'plan' });
      assert.deepEqual(['plan-v-day', 'plan-v-week', 'plan-v-month'].map(f => fid(main, f).textContent), want.seg, lang);
      assert.equal(byCls(main, 'plan-range').textContent, fmtDayTitle(TODAY, lang));
      assert.equal(byCls(main, 'dv-sum-left').textContent, want.left, lang);
      assert.equal(fid(main, 'plan-prev').attrs['aria-label'], want.prev);
      assert.equal(fid(main, 'dv-log-lunch').attrs['aria-label'], want.log, lang);
      await fid(main, 'dv-log-lunch').click();
      const sh = env.sheet();
      assert.equal(sh.title, want.title, lang);
      await type(fid(sh.el, 'ql-q'), want.apple);
      assert.equal(groups(sh).at(-1), want.table, lang);
      assert.equal(qlRows(sh)[0][1], want.portion, lang);
      if (lang === 'zh-Hant-TW') assert.equal(qlRows(sh)[0][0], '蘋果', '表裡的名字按字轉成繁體');
    } finally { env.done(); }
  }
});

test('过了半夜：看着今天的日视图跟着到新的今天（切回来时、点「记」时都对一下），「记」→「＋」记到新的今天；自己翻到别的日子的不动', async () => {
  const env = setup();
  const realNow = Date.now;
  try {
    const main = env.mount(planView, { name: 'plan' });
    assert.match(byCls(main, 'plan-range').textContent, /^今天 · /);
    // App 在后台放了一夜，早上切回来（没点底栏、不调 land）
    const D1 = addDays(TODAY, 1), D2 = addDays(TODAY, 2);
    Date.now = () => realNow() + 86400_000;
    assert.equal(todayDay(), D1);
    await env.doc.fire('visibilitychange');
    assert.equal(byCls(main, 'plan-range').textContent, fmtDayTitle(D1, 'zh-Hans'));
    assert.match(byCls(main, 'plan-range').textContent, /^今天 · /, '不是「昨天 · …」');
    assert.deepEqual(logRows(main), [], '新的一天还没记');
    assert.equal(fid(main, 'plan-today').attrs['aria-disabled'], 'true');
    await fid(main, 'dv-log-breakfast').click();
    let sh = env.sheet();
    assert.equal(byCls(sh.el, 'ql-when').textContent, fmtDayTitle(D1, 'zh-Hans'));
    await fid(sh.el, 'ql-n-1-add').click();
    assert.deepEqual(logOn(S(), D1).map(e => [e.title, e.meal]), [['拿铁', 'breakfast']], '记到新的今天，不是昨天');
    sh.close();
    // 又过了一夜，切回来的事件没赶上（页面还写着昨天的「今天」）：点「记」时先对一下，记到新的今天，页面也跟着翻过去
    Date.now = () => realNow() + 2 * 86400_000;
    await fid(env.main, 'dv-log-lunch').click();
    sh = env.sheet();
    assert.equal(byCls(sh.el, 'ql-when').textContent, fmtDayTitle(D2, 'zh-Hans'));
    assert.equal(byCls(env.main, 'plan-range').textContent, fmtDayTitle(D2, 'zh-Hans'));
    sh.close();
    // 自己翻到前一天看：过了半夜不动（看的是那一天，不是「今天」）
    fid(env.main, 'plan-prev').click();
    assert.equal(byCls(env.main, 'plan-range').textContent, fmtDayTitle(D1, 'zh-Hans'));
    Date.now = () => realNow() + 3 * 86400_000;
    await env.doc.fire('visibilitychange');
    assert.equal(byCls(env.main, 'plan-range').textContent, fmtDayTitle(D1, 'zh-Hans'), '还是那一天（标题跟着写「周…」）');
  } finally { Date.now = realNow; env.done(); }
});

test('估算要先看一眼的食谱（一整道菜、有没算进去的食材）：快速记里没有「＋」、写着为什么，点这一行打开面板看说明；日视图的「吃了」打开面板', async () => {
  const env = setup();
  try {
    let pot = '', leg = '', pPot = '';
    state.mutate(s => {
      pot = saveRecipe(s, null, { name: '一锅卤肉', ings: [{ name: '五花肉', qty: '500', unit: 'g' }] }, now()).id;
      leg = saveRecipe(s, null, { name: '卤鸡腿', servings: '2', ings: [{ name: '五花肉', qty: '300', unit: 'g' }, { name: '冰糖' }] }, now()).id;
      pPot = addEntry(s, { date: TODAY, meal: 'dinner', recipeId: pot, servings: '1' }, now()).id;
    });
    const main = env.mount(planView, { name: 'plan' });
    // 日视图：一整道菜的「吃了」不一下就记（整锅当 1 份不对），打开面板说是一整道
    await fid(main, 'pd-eat-' + pPot).click();
    let lg = env.sheet();
    assert.equal(lg.title, '记一样吃的');
    assert.match(byCls(lg.el, 'lg-recipe-empty').textContent, /一整道菜/);
    assert.equal(logOn(S(), TODAY).filter(e => e.recipeId === pot).length, 0, '还没记');
    lg.close();
    // 快速记：两样都没有「＋」，写着为什么
    await fid(env.main, 'dv-log-dinner').click();
    const sh = env.sheet();
    await type(fid(sh.el, 'ql-q'), '卤');
    const rows = Object.fromEntries(qlRows(sh).map(r => [r[0], r]));
    assert.match(rows['一锅卤肉'][1], new RegExp(`^整道菜约 \\d+${NB}千卡$`));
    assert.match(rows['卤鸡腿'][1], new RegExp(`^约${NB}\\d+${NB}千卡（估算，1 样没算进去）$`));
    assert.deepEqual([rows['一锅卤肉'][2], rows['卤鸡腿'][2]], [false, false], '不画「＋」');
    await fid(sh.el, 'ql-r-' + leg).click();
    lg = env.sheet();
    assert.notEqual(lg, sh);
    assert.match(byCls(lg.el, 'lg-recipe-empty').textContent, /1 样没算进去：冰糖/);
  } finally { env.done(); }
});

test('快速记：打「一碗牛肉面」也列出记过的「牛肉面」（名字在打的字里面）；一杯油不是一份：营养表里橄榄油是「1 勺」', async () => {
  const env = setup();
  try {
    const main = env.mount(planView, { name: 'plan' });
    await fid(main, 'dv-log-lunch').click();
    const sh = env.sheet();
    await type(fid(sh.el, 'ql-q'), '一碗牛肉面');
    assert.deepEqual(groups(sh), ['常吃的']);
    assert.deepEqual(qlRows(sh), [['牛肉面', `650${NB}千卡`, true]]);
    await type(fid(sh.el, 'ql-q'), '橄榄油');
    const oil = /** @type {any} */ (findFood('橄榄油'));
    assert.deepEqual(qlRows(sh).find(r => r[0] === '橄榄油'), ['橄榄油', `1 勺（约 14 g） · 约${NB}124${NB}千卡`, true]);
    await fid(sh.el, 'ql-t-' + oil.id + '-add').click();
    assert.deepEqual(logOn(S(), TODAY).filter(e => e.title === '橄榄油').map(e => [e.kcal, e.serving]), [[124, '1 勺（约 14 g）']]);
  } finally { env.done(); }
});

test('读屏：合计卡里没有标题（卡片有名字），四顿是日子标题下面同一级的 h3；快速记的哪一天和搜索框在一起（吸在面板顶上）', async () => {
  const env = setup();
  try {
    const main = env.mount(planView, { name: 'plan' });
    const sum = byCls(main, 'dv-sum');
    assert.equal(sum.attrs['aria-label'], '这一天吃了多少');
    assert.deepEqual(all(sum, el => /^h[1-6]$/.test(el.tag)), [], '「热量」不是标题');
    assert.equal(byCls(main, 'plan-range').tag, 'h2');
    assert.deepEqual(allCls(main, 'dv-meal-name').map(x => x.tag), ['h3', 'h3', 'h3', 'h3']);
    await fid(main, 'dv-log-lunch').click();
    const top = byCls(env.sheet().el, 'ql-top');
    assert.ok(byCls(top, 'ql-when') && fid(top, 'ql-q'));
  } finally { env.done(); }
});
