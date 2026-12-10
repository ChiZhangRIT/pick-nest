// 一道食谱（#/r/<id>）：名字、几人份 · 几样食材、来源（http / https 的链接在新标签页打开，别的照写）、「加到清单」（面板在 ui/addToList.js）、
// 「加到计划」（选哪一天、哪一顿、几人份：和计划页加一道菜是同一个面板 ui/dishSheet.js，食谱已经选好；默认今天的晚饭）、
// 食材（名字、用量、备注，可选的、常备品标出来）、做法、备注，最下面「删除食谱」（先问，软删除进最近删除，10 秒内能撤销）。
// 顶栏：返回（双栏右栏里 CSS 藏起来：左栏「食谱」就是上一页）、「编辑」（#/r/<id>/edit）。
// 食谱不在了（地址错了、别的设备删掉了）→ 回「食谱」并提示。
// 自己管更新（返回 onChange）：数据变了就地重画（焦点按 data-fid 放回）；删除时先离开再删，不然重画时会当成「不在了」再提示一次。
// 第 12 步：有成品图的最上面一张大图（ui/photo.js：本机没有、开着同步时写「正在下载图片…」，拿不到写「这台设备上没有这张图」；
// 这一页的 object URL 页面清理时放掉）。
// 第 13 步：填了每人份营养的，食材下面一块「每人份营养」（520 千卡 · 蛋白质 25 g · …；在编辑里填）。
// 第 15 步：没填的按食材估算（core/estimate.js）：「每人份约 520 千卡 · …（估算，2 样没算进去）」，点了打开估算的明细（ui/estimateSheet.js：
//   每样多少克、没算进去的、指定成… / 自己填、用手动的）；面板开着时数据变了（撤销、同步）跟着重画。手动填了的以手动的为准，不显示估算。
//   没写几人份的估算的是一整道菜：标题写「营养（整道菜）」，不写「每人份营养」。
// 第 20 步：食材的先后照 core/recipes.js 的 orderedIngredients（没手动排过的按现在的分类：在清单上、「设置 → 食材」里把「藕」改成蔬果，这里马上重排）；
//   每一样的名字是按钮（读屏念「「藕」的设置」），点了打开这一样的面板（ui/ingredientSheet.js）；面板开着时数据变了跟着重画。
import { h, icon, backText } from '../ui/dom.js';
import { t } from '../i18n.js';
import { liveRecipe, recipeName, deleteRecipe, recipeTagLabels, orderedIngredients } from '../core/recipes.js';
import { isStaple } from '../core/memory.js';
import { qtyLabel } from '../core/parse.js';
import { sourceParts } from '../core/aiImport.js';
import { addToListSheet } from '../ui/addToList.js';
import { dishSheet } from '../ui/dishSheet.js';
import { todayDay } from '../core/dates.js';
import { recipeMeta } from './recipes.js';
import { photoPool } from '../ui/photo.js';
import { nutritionLine, nowrapParts } from '../ui/logSheet.js';
import { hasNutrition } from '../core/foods.js';
import { estimateRecipe } from '../core/estimate.js';
import { estimateSheet, estimateText } from '../ui/estimateSheet.js';
import { ingredientSheet } from '../ui/ingredientSheet.js';

export function render(main, params, ctx) {
  const id = params.id;
  const rec = () => liveRecipe(ctx.state, id);
  let leaving = false;
  function gone() {
    if (leaving) return;
    leaving = true;
    queueMicrotask(() => { ctx.navigate('/recipes', { replace: true }); ctx.toast(t('rcp.gone')); });
  }
  if (!rec()) { gone(); return undefined; }

  const navbar = h('header.navbar.lp-nav', null,
    h('button.back', { type: 'button', onclick: () => ctx.back('/recipes') }, icon('back'), backText(ctx, t('nav.recipes'))),
    h('div.nav-acts', null, h('button.tb-btn', { type: 'button', dataset: { fid: 'rcp-edit' }, onclick: () => ctx.navigate('/r/' + encodeURIComponent(id) + '/edit') }, icon('pencil'), t('rcp.edit'))));
  const content = h('div.rcp-page');
  const photos = photoPool(ctx, main);
  /** @type {{ refresh: () => void, isOpen: () => boolean } | null} 开着的估算明细 */
  let estSheet = null;
  /** @type {{ refresh: () => void, isOpen: () => boolean } | null} 开着的一样食材的面板 */
  let ingSheet = null;
  // 一样食材的面板关上时：改了分类这一页整个重画过、那一样还可能挪了位置，浏览器要还焦点的那个按钮已经不在了（落到 <body>）。
  // 按 data-fid 找新的那一个（滚到看得见）
  const refocus = (fid) => { const el = main.querySelector(`[data-fid="${fid}"]`); if (el && document.activeElement !== el) el.focus(); };
  // 标签（第 11 步）：菜系在前、风格在后，读屏先念「标签」
  function tagsOf(r) {
    const all = recipeTagLabels(r, t);            // 预设存的是键，按界面语言写出来
    return all.length ? h('ul.rcp-tags.rcp-page-tags', { 'aria-label': t('rcp.tags') }, all.map(x => h('li.tag.rcp-tag', null, x))) : null;
  }
  /** 每人份营养：手动填的照写；没填的按食材估算（「每人份约 …（估算，2 样没算进去）」，点了看明细）；估算也没有（没写食材）→ null */
  function nutritionOf(r) {
    const sec = (body, whole = false) => h('section.page.rcp-sec', null, h('h2.group-h', null, t(whole ? 'est.wholeH' : 'log.perServing')), body);
    if (hasNutrition(r.nutrition)) return sec(h('div.card.rcp-prose.rcp-nut', null, nowrapParts(nutritionLine(r.nutrition))));
    const est = estimateRecipe(ctx.state, r);
    const txt = estimateText(est);
    if (!txt) return null;
    // 没写几人份：估算的是一整道菜，标题不写「每人份」
    return sec(h('button.card.rcp-est', { type: 'button', dataset: { fid: 'rcp-est' }, onclick: () => { estSheet = estimateSheet(ctx, { recipeId: id }); } },
      h('span.rcp-est-text', null, h('span.rcp-est-main', null, ...nowrapParts(txt.main)), txt.note ? h('span.rcp-est-note', null, txt.note) : null),
      h('span.sr-only', null, t('est.open'))), est.whole);
  }
  function draw() {
    const r = rec();
    const sources = sourceParts(r.source);
    const ings = orderedIngredients(ctx.state, r).filter(g => g.name.trim());
    const text = (cls, s) => h('div.card.rcp-prose' + cls, null, s);
    // 没写做法、备注的那两块是 null：replaceChildren 会把 null 写成字「null」（只有 h() 跳过 null），先 filter 掉
    content.replaceChildren(...[
      r.photo ? h('div.page.rcp-hero-wrap', null, photos.view(r.photo, { cls: '.rcp-hero', hero: true, alt: t('rcp.photo.alt', { name: recipeName(r, t) }) })) : null,
      h('div.page.lp-head.rcp-head', null,
        h('h1.lp-name', { tabindex: -1, dataset: { fid: 'lp-title' } }, recipeName(r, t)),
        h('p.rcp-sub', null, recipeMeta(r)),
        tagsOf(r),
        // 来源：几个链接一个一行、长了折行（只当 http / https 打开：新标签页、不带来源），别的（「妈妈教的」、坏链接）照原文写
        sources.length ? h('div.rcp-sources', null, sources.map(p => (p.href
          ? h('a.rcp-source', { href: p.href, target: '_blank', rel: 'noopener noreferrer' }, icon('open'), h('span', null, p.text))
          : h('p.rcp-source', null, p.text)))) : null,
        h('div.rcp-acts', null,
          // 还没写食材：「加到清单」不当主按钮（打开也没什么可加的），主要的事是去「编辑」
          h('button.btn.rcp-add' + (ings.length ? '.primary' : ''), { type: 'button', dataset: { fid: 'rcp-add' }, onclick: () => addToListSheet(ctx, id) }, icon('cart'), t('rcp.addToList')),
          h('button.btn.rcp-plan', { type: 'button', dataset: { fid: 'rcp-plan' }, onclick: () => dishSheet(ctx, { recipeId: id, date: todayDay(), meal: 'dinner' }) }, icon('calendar'), t('rcp.addToPlan')))),
      h('section.page.rcp-sec', null,
        h('h2.group-h', null, t('rcp.ings')),
        ings.length ? h('ul.group.rcp-ings', null, ings.map(g => h('li.group-row.rcp-ing', null,
          h('span.rcp-ing-text', null,
            h('span.rcp-ing-name', null,
              h('button.rcp-ing-btn', { type: 'button', 'aria-haspopup': 'dialog', 'aria-label': t('ing.open', { name: g.name.trim() }), dataset: { fid: 'rcp-ing-' + g.key },
                onclick: () => { ingSheet = ingredientSheet(ctx, g.name, { onClose: () => refocus('rcp-ing-' + g.key) }); } }, g.name),
              g.optional ? h('span.tag', null, t('rcp.optional')) : null,
              isStaple(ctx.state, g.name) ? h('span.tag.rcp-staple', null, t('rcp.staple')) : null),
            g.note ? h('span.rcp-ing-note', null, g.note) : null),
          h('span.rcp-ing-qty', null, qtyLabel(g.qty, g.unit)))))
          : h('p.group-foot', null, t('rcp.ingsEmpty'))),
      nutritionOf(r),
      r.steps.trim() ? h('section.page.rcp-sec', null, h('h2.group-h', null, t('rcp.steps')), text('.rcp-steps', r.steps.trim())) : null,
      r.note.trim() ? h('section.page.rcp-sec', null, h('h2.group-h', null, t('rcp.note')), text('.rcp-note', r.note.trim())) : null,
      h('div.page.rcp-foot', null, h('button.btn.block.danger', { type: 'button', dataset: { fid: 'rcp-del' }, onclick: () => remove() }, t('rcp.delete'))),
    ].filter(Boolean));
  }

  async function remove() {
    const r = rec();
    if (!r) return;
    const name = recipeName(r, t);
    if (!(await ctx.confirm({ title: t('rcp.deleteQ', { name }), message: t('rcp.deleteMsg'), confirmLabel: t('common.delete'), danger: true }))) return;
    leaving = true;                 // 先离开再删：不在这页画「不在了」
    ctx.back('/recipes');
    ctx.mutate(s => deleteRecipe(s, id, Date.now()), { undoLabel: t('rcp.deleted', { name }) });
  }

  main.append(navbar, content);
  draw();
  return {
    onChange() {
      if (leaving) return;
      if (!rec()) { gone(); return; }
      const a = document.activeElement, fid = a && a.dataset && main.contains(a) ? a.dataset.fid : null;
      draw();
      const el = fid ? main.querySelector(`[data-fid="${fid}"]`) : null;
      if (el) el.focus({ preventScroll: true });
      if (estSheet && estSheet.isOpen()) estSheet.refresh();
      if (ingSheet && ingSheet.isOpen()) ingSheet.refresh();
    },
    cleanup: () => photos.revoke(),
  };
}
