// 「管理标签」的面板（「食谱」页筛选下面）：菜系、风格两组，每组先列有食谱用着的标签（显示出来的名字、几道食谱用），
//   标题旁「＋添加」创建独立选项；尚未用到的自定义标签也能改名、删除，保存在同步设置里。
//   每个能「改名」（所有用到的食谱一起改；改成这一组里已有的就合成一个：core/recipes.js 的 checkTagRename / renameTag）、
//   「删除」（所有食谱上去掉，食谱本身不删；是预设的还从选项里拿掉：deleteTag；先问一句、说清几道，焦点先给「取消」）；
//   再列没有食谱用、没删的预设，只有「删除」（键改不了，没有改名；食谱上没有要去掉的，不问，提示条上能撤销）；
//   最下面收着的「已删除的（n）」：删掉的预设，「恢复」只是又列在编辑页的选项里，不加回食谱上。
//   改名、删除、恢复都是一次 ctx.mutate，提示条上能撤销（toast() 把提示条挪进面板，按得到）。
// 预设的键写在代码里、旧数据里存着，删不掉：删掉 = 藏起来（setTagHidden，同步的设置里一个预设一个键），没有另外的「删除」记录。
// 预设显示成界面语言写出来的字（tagLabel），存的是键，所以改了界面语言这里跟着变。
// 面板不在页面里：数据变了（撤销、别的设备同步来的）由打开它的页面调返回的 refresh() 重画；自己改了的马上重画，焦点按 data-fid 放回去——
//   删掉、恢复的那一行从这个列表里没了，焦点给旁边那一行（不然掉到面板外面，键盘、读屏要从头找）。
import { h, icon } from './dom.js';
import { t } from '../i18n.js';
import { nameSheet } from './nameSheet.js';
import { tagOverview, tagLabel, tagId, createTag, checkTagRename, renameTag, deleteTag, setTagHidden } from '../core/recipes.js';
import { hash64, TAG_GROUPS } from '../core/store.js';
import { collatorFor } from '../core/group.js';

/** 一个标签的按钮 id：标签是用户写的，里面可能有引号，不能直接放进选择器，用 tagId 的哈希 @param {string} kind @param {string} g @param {string} tag */
export const tagFid = (kind, g, tag) => `tm-${kind}-${g}-${hash64(tagId(g, tag))}`;
/** 一组的「已删除的（n）」折叠按钮 @param {string} g */
export const deletedFid = (g) => `tm-deleted-${g}`;

/** tagSheet(ctx) → { sheet, refresh, isOpen } */
export function tagSheet(ctx) {
  const body = h('div.tm');
  let open = true;
  // 「已删除的」展开没有：只记在这次打开面板期间（多半是收着的，要找回来才点开）
  /** @type {Record<string, boolean>} */
  const showDeleted = { cuisine: false, style: false };
  /** @type {Record<string, any>} 每组画出来的那一块：要的按钮都不在了，焦点给这一组的第一个按钮 */
  let secs = {};
  const s = ctx.sheet(body, { title: t('rcp.tagManage'), cls: 'tm-sheet', onClose: () => { open = false; } });

  function draw() {
    const ov = tagOverview(ctx.state, collatorFor(ctx.lang()), t);
    secs = {};
    body.replaceChildren(...TAG_GROUPS.map(g => {
      const { used, custom, unused, deleted } = ov[g];
      // 「已删除的」都恢复完了那一块就没了；以后再删一个，又是收着的
      if (!deleted.length) showDeleted[g] = false;
      const name = (/** @type {string} */ tag) => tagLabel(g, tag, t);
      // 这一行没了以后焦点给谁：下一行、上一行的同一种按钮
      const near = (/** @type {{ tag: string }[]} */ list, /** @type {number} */ i, /** @type {string} */ kind) =>
        [list[i + 1], list[i - 1]].filter(Boolean).map(x => tagFid(kind, g, x.tag));
      const sec = h('section.tm-sec', { 'aria-label': t('rcp.tag.' + g) },
        h('div.tm-heading', null, h('h3.group-h', null, t('rcp.tag.' + g)),
          h('button.btn.small.tm-add', { type: 'button', dataset: { fid: 'tm-add-' + g }, 'aria-label': t('rcp.tagAddFor', { group: t('rcp.tag.' + g) }),
            onclick: () => add(g) }, icon('plus'), t('rcp.tagAddGo'))),
        used.length
          ? h('ul.group.tm-list', null, used.map(({ tag, n, preset }, i) => h('li.group-row.tm-row', null,
            h('span.tm-text', null, h('span.tm-name', null, name(tag)), h('span.tm-n', null, t('rcp.tagUsedN', { n }))),
            h('span.tm-acts', null,
              h('button.btn.small.tm-ren', { type: 'button', 'aria-label': t('rcp.tagRenameFor', { name: name(tag) }), dataset: { fid: tagFid('ren', g, tag) },
                onclick: () => rename(g, tag) }, t('rcp.tagRename')),
              h('button.btn.small.danger.tm-del', { type: 'button', 'aria-label': t('rcp.tagDeleteFor', { name: name(tag) }), dataset: { fid: tagFid('del', g, tag) },
                onclick: () => removeUsed(g, tag, n, preset, near(used, i, 'ren')) }, t('common.delete'))))))
          : h('p.f-help.tm-none', null, t('rcp.tagNone')),
        custom.length ? h('div.tm-custom', null,
          h('h4.tm-sub', null, t('rcp.tagCustomUnused')),
          h('ul.group.tm-list', null, custom.map(({ tag }, i) => h('li.group-row.tm-row', null,
            h('span.tm-text', null, h('span.tm-name', null, name(tag))),
            h('span.tm-acts', null,
              h('button.btn.small.tm-ren', { type: 'button', dataset: { fid: tagFid('ren', g, tag) }, 'aria-label': t('rcp.tagRenameFor', { name: name(tag) }),
                onclick: () => rename(g, tag) }, t('rcp.tagRename')),
              h('button.btn.small.danger.tm-del', { type: 'button', dataset: { fid: tagFid('del', g, tag) }, 'aria-label': t('rcp.tagDeleteFor', { name: name(tag) }),
                onclick: () => removeIdle(g, tag, near(custom, i, 'ren')) }, t('common.delete'))))))) : null,
        unused.length ? h('div.tm-unused', null,
          h('h4.tm-sub', null, t('rcp.tagUnused')),
          h('ul.group.tm-list', null, unused.map(({ tag }, i) => h('li.group-row.tm-row', null,
            h('span.tm-text', null, h('span.tm-name', null, name(tag))),
            h('button.link-btn.tm-del', { type: 'button', 'aria-label': t('rcp.tagDeleteFor', { name: name(tag) }), dataset: { fid: tagFid('del', g, tag) },
              onclick: () => removeIdle(g, tag, near(unused, i, 'del')) }, t('common.delete')))))) : null,
        deleted.length ? h('div.tm-deleted', null,
          h('button.sec-toggle', { type: 'button', 'aria-expanded': String(showDeleted[g]), dataset: { fid: deletedFid(g) },
            onclick: () => { showDeleted[g] = !showDeleted[g]; refresh([deletedFid(g)]); } },
          icon('chev', { cls: 'sec-chev' }), h('span', null, t('rcp.tagDeletedN', { n: deleted.length }))),
          showDeleted[g] ? h('ul.group.tm-list', { 'aria-label': t('rcp.tagDeletedN', { n: deleted.length }) }, deleted.map(({ tag }, i) => h('li.group-row.tm-row.off', null,
            h('span.tm-text', null, h('span.tm-name', null, name(tag))),
            h('button.link-btn.tm-res', { type: 'button', 'aria-label': t('deleted.restoreName', { name: name(tag) }), dataset: { fid: tagFid('res', g, tag) },
              onclick: () => restore(g, tag, near(deleted, i, 'res')) }, t('deleted.restore'))))) : null) : null);
      secs[g] = sec;
      return sec;
    }), h('p.f-help.tm-help', null, t('rcp.tagUnusedHelp')));
  }
  /**
   * 重画。焦点：want 里第一个还在的按钮；一个也不在了，给 g 这一组的第一个按钮（给了 g 的话）；都没有就放回原来那个按钮（还在的话）
   * @param {string[]} [want] @param {string | null} [g]
   */
  function refresh(want = [], g = null) {
    if (!open) return;
    const a = document.activeElement, was = a && a.dataset && body.contains(a) ? a.dataset.fid : null;
    draw();
    const byFid = (/** @type {string | null} */ f) => (f ? body.querySelector(`[data-fid="${f}"]`) : null);
    let el = null;
    for (const f of want) if ((el = byFid(f))) break;
    if (!el && want.length && g && secs[g]) el = secs[g].querySelector('.tm-ren') || secs[g].querySelector('.tm-del') || secs[g].querySelector('.tm-add');
    if (!el) el = byFid(was);
    if (el) el.focus({ preventScroll: true });
  }

  function add(g) {
    nameSheet(ctx, { title: t('rcp.tagAddFor', { group: t('rcp.tag.' + g) }), label: t('rcp.tagName'), help: t('rcp.tagAddHelp'), focus: true,
      submitLabel: t('rcp.tagAddGo'),
      save: ({ name }) => {
        const result = ctx.mutate(st => createTag(st, g, name, Date.now()), { undoLabel: t('rcp.tagAdded', { name: tagLabel(g, name, t) }) });
        if (!result.ok) return { ok: false, errors: { name: result.error } };
        setTimeout(() => refresh([tagFid('ren', g, result.value), tagFid('del', g, result.value)], g), 0);
        return { ok: true };
      } });
  }

  function rename(g, tag) {
    const from = tagLabel(g, tag, t);
    nameSheet(ctx, { title: t('rcp.tagRenameFor', { name: from }), label: t('rcp.tagName'), value: from, help: t('rcp.tagRenameHelp'), focus: true,
      save: ({ name }) => {
        // 按这时的数据算（面板开着时别的设备可能改过）
        const c = checkTagRename(ctx.state, g, tag, name);
        if (!c.ok) return { ok: false, errors: { name: c.error } };
        const to = tagLabel(g, c.value, t);
        ctx.mutate(st => renameTag(st, g, tag, name, Date.now()), { undoLabel: t(c.merge ? 'rcp.tagMerged' : 'rcp.tagRenamed', { name: from, to }) });
        // 名字面板关掉以后焦点回到改好的那一行的「改名」
        setTimeout(() => refresh([tagFid('ren', g, c.value)]), 0);
        return { ok: true };
      } });
  }
  // 有食谱用着的：先问（几道食谱上会去掉；预设还说以后不再是选项）。删掉的预设挪进收着的「已删除的」，焦点给旁边那一行的「改名」（和以前一样）
  async function removeUsed(g, tag, n, preset, near) {
    const name = tagLabel(g, tag, t);
    const ok = await ctx.confirm({ title: t('rcp.tagDelTitle', { name }), message: t(preset ? 'rcp.tagDelMsgPreset' : 'rcp.tagDelMsg', { n }),
      confirmLabel: t('common.delete'), danger: true });
    if (!ok || !open) return;
    ctx.mutate(st => deleteTag(st, g, tag, Date.now()), { undoLabel: t('rcp.tagDeleted', { name }) });
    refresh([...near, deletedFid(g)], g);
  }
  // 没有食谱用的标签：只移除选项，不问；提示条能撤销，预设还可在「已删除的」里恢复。
  function removeIdle(g, tag, near) {
    ctx.mutate(st => deleteTag(st, g, tag, Date.now()), { undoLabel: t('rcp.tagDeleted', { name: tagLabel(g, tag, t) }) });
    refresh([...near, deletedFid(g)], g);
  }
  // 恢复：又列在选项里（上面「没用到的预设」），食谱上不加回去。「已删除的」只剩这一个时那一块没了，焦点给它回到上面的那一行
  function restore(g, tag, near) {
    ctx.mutate(st => setTagHidden(st, g, tag, false, Date.now()), { undoLabel: t('rcp.tagRestored', { name: tagLabel(g, tag, t) }) });
    refresh([...near, tagFid('del', g, tag)], g);
  }

  draw();
  return { sheet: s, refresh: () => refresh(), isOpen: () => open };
}
