// 「在食谱里改名」的面板（2026-12-15 起从一样食材的面板 ui/ingredientSheet.js 里点一种写法打开；以前是「食谱」页左上角的「食材替换」，先搜一样）：
//   上面「换成」（原来的名字选中了：直接打新的就是改名），下面用到它的食谱和那几行（replacePreview：名字一样的，不是包含——换「生抽」不会动「生抽王」）。
//   「改名」= 一次 ctx.mutate（core/ingredients.js 的 renameIngredient：所有食谱里这几行一起改名，数量、单位、备注不变；旧的那一样的设置带到新名字上），能撤销。
//   清单上的东西不改（那是当时加的；面板上说一句）。
//   「换成」放在食谱列表上面：常用的调料几十道食谱都用，列表在上面的话输入框、出错的提示都在屏幕外面，点「改名」像没反应。
//   写的新名字有的食谱里已经有了（replaceDuplicates）→ 说一句「会有两行」，不拦着（腌料、调味各一份盐本来就可以两行）。
//   会带过去哪几样设置也说一句（renamePreview；新名字自己设了的照它的）：点了就改、不再问，先看得到。
// 写了新名字再关面板先问（和别的编辑面板一样）。面板不在页面里：数据变了页面重画不打断它；点「改名」时按那时的数据算。
// 改完交给 done(结果, 新名字)：要不要设成别名由打开它的面板问（renameIngredient 的 alias）。
import { h } from './dom.js';
import { t, listJoin } from '../i18n.js';
import { field, showErr, discardGuard, onEnter } from './form.js';
import { replacePreview, replaceDuplicates, recipeName } from '../core/recipes.js';
import { renameIngredient, renamePreview } from '../core/ingredients.js';
import { headName } from '../core/memory.js';
import { collatorFor } from '../core/group.js';
import { qtyLabel } from '../core/parse.js';

/**
 * renameSheet(ctx, 写的名字, { done })：打开面板，返回面板。done(结果, 新名字)：改好了、面板关上以后
 * @param {any} ctx @param {string} from @param {{ done?: (res: ReturnType<typeof renameIngredient>, to: string) => void }} [opts]
 */
export function renameSheet(ctx, from, { done } = {}) {
  const lang = ctx.lang(), collator = collatorFor(lang);
  const parts = (/** @type {string[]} */ xs) => listJoin(xs.map(k => t('ing.part.' + k)), lang);
  const previewEl = h('ul.group.rep-preview', null, replacePreview(ctx.state, from, collator).map(({ recipe, rows }) => h('li.group-row.rep-rec', null,
    h('span.rep-rec-text', null,
      h('span.rep-rec-name', null, recipeName(recipe, t)),
      rows.map(g => h('span.rep-row', null, [g.name.trim(), qtyLabel(g.qty, g.unit), g.note].filter(Boolean).join(' · ')))))));
  const toIn = h('input.f-in.rep-to', { type: 'text', autocomplete: 'off', maxlength: 200, enterkeyhint: 'done', value: from, dataset: { fid: 'rep-to' },
    onkeydown: onEnter(() => go()), oninput: () => { showErr(toRow, null); drawNotes(); } });
  const toRow = field(t('ing.renTo'), toIn, { help: t('ing.renHelp') });
  const dupNote = h('p.f-help.rep-dup', { role: 'status', hidden: true });
  const carryNote = h('p.f-help.rep-carry', { hidden: true });
  const body = h('div.form.rep-2', null, toRow, dupNote, carryNote, h('div.f-row.rep-in', null, h('div.f-label', null, t('ing.renIn')), previewEl));

  const goBtn = h('button.btn.primary', { type: 'button', dataset: { fid: 'rep-go' }, onclick: () => go() }, t('ing.renGo'));
  const dirty = () => toIn.value.trim() !== from.trim();
  const s = ctx.sheet(body, {
    title: t('ing.renTitle', { name: from }), cls: 'rep-sheet',
    beforeClose: discardGuard(ctx, dirty, () => s),
    foot: [h('button.btn', { type: 'button', dataset: { fid: 'rep-cancel' }, onclick: () => s.tryClose() }, t('common.cancel')), goBtn],
  });

  /** 新名字在哪几道食谱里已经有了（换了会有两行：三道以内写名字，多了写几道）；会带过去哪几样设置 */
  function drawNotes() {
    const to = toIn.value.trim();
    const dup = to ? replaceDuplicates(ctx.state, from, to, collator) : [];
    dupNote.hidden = !dup.length;
    dupNote.textContent = !dup.length ? '' : dup.length <= 3
      ? t('ing.renDup', { name: to, recipes: listJoin(dup.map(r => t('ing.renDupName', { name: recipeName(r, t) })), lang) })
      : t('ing.renDupN', { name: to, n: dup.length });
    const p = to ? renamePreview(ctx.state, from, to) : { moved: [], kept: [] };
    const into = to ? headName(ctx.state, to) : '';
    carryNote.textContent = [p.moved.length ? t('ing.renCarry', { name: headName(ctx.state, from), to: into, parts: parts(p.moved) }) : null,
      p.kept.length ? t('ing.aliasKeeps', { into, parts: parts(p.kept) }) : null].filter(Boolean).join(lang === 'en' ? ' ' : '');
    carryNote.hidden = !carryNote.textContent;
  }
  function go() {
    const to = toIn.value.trim();
    if (!to) { showErr(toRow, 'ing.err.renTo'); toIn.focus(); return; }
    // 按现在的数据算（面板开着时别的设备可能改过）：一行也不会变 = 和原来的一样
    if (!replacePreview(ctx.state, from).some(x => x.rows.some(g => g.name !== to))) { showErr(toRow, 'ing.err.renSame'); toIn.focus(); return; }
    const res = ctx.mutate(st => renameIngredient(st, from, to, Date.now()), { undoLabel: t('ing.renDone', { name: from.trim(), to }) });
    s.close();
    if (done) done(res, to);
  }

  drawNotes();
  // 光标放进「换成」、选中原来的名字：直接打新的就是改名
  toIn.focus();
  if (toIn.select) toIn.select();
  return s;
}
