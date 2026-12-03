// 设置 → 食材（#/settings/ingredients，第 20 步）：收录了的每一样食材（食谱里写的、食材清单上加过的、自己说过营养的；core/ingredients.js 的 ingredientIndex），
// 按分类分组、未分类在最前（一眼看到要补的），组名后面几样；每一行名字、「74 千卡 / 100 g」或「没有营养资料」、小标签（常备、自己指定的店），
// 点了打开这一样的面板（ui/ingredientSheet.js：分类、营养、一个多重、常备品、常去的商店、别名和「合并到…」、忘掉）。
// 别名（第 21 步）不另成一行：名字下面写「别名：莲藕、藕片」，搜别名也找得到那一样。
// 推入的页面（ui/dom.js 的 pushFrame，返回「设置」）。上面一个搜索框（名字、写过的写法，简繁互通）：打字只换列表，不重画搜索框。
// 自己管更新（返回 onChange）：数据变了（面板里改的、撤销、同步）只重画列表，焦点按 data-fid 放回去；开着的面板跟着重画。双栏不重画（一栏的页面）
import { h, icon, pushFrame } from '../ui/dom.js';
import { t, listJoin } from '../i18n.js';
import { onEnter } from '../ui/form.js';
import { ingredientIndex } from '../core/ingredients.js';
import { collatorFor } from '../core/group.js';
import { categoryName, hash64 } from '../core/store.js';
import { own, isObj } from '../core/util.js';
import { ingredientSheet } from '../ui/ingredientSheet.js';
import { kcalText } from '../ui/logSheet.js';

/** 一行的 data-fid：键是用户写的字（可能有引号），按哈希给 @param {string} key */
export const rowFid = (key) => 'ing-' + hash64(key);

export function ingredientsPage(main, params, ctx) {
  const page = pushFrame(main, ctx, t('ing.title'), { cls: 'ings' });
  const collator = collatorFor(ctx.lang());
  const q = h('input.add-input.search-input.ing-q', { type: 'search', 'aria-label': t('ing.search'), placeholder: t('ing.searchPh'), maxlength: 100,
    autocomplete: 'off', autocorrect: 'off', autocapitalize: 'off', spellcheck: 'false', enterkeyhint: 'search', dataset: { fid: 'ing-q' },
    oninput: () => drawList(), onkeydown: onEnter(() => q.blur()) });
  const body = h('div.ing-body');
  /** @type {{ refresh: () => void, isOpen: () => boolean } | null} 开着的面板 */
  let sheet = null;

  const storeName = (id) => { const s = id ? own(isObj(ctx.state.data.stores) ? ctx.state.data.stores : {}, id) : null; return s && !s.deleted ? s.name : ''; };
  // 面板关上时焦点回到这一行：改了分类这一行挪到了别的组、整个列表重画过，浏览器要还焦点的那个按钮已经不在了（落到 <body>，
  // 键盘、读屏的人回到页面最上面）。按 data-fid 找新的那一个，滚到看得见；这一样忘掉以后不再列着的，回到搜索框
  const refocus = (key) => {
    const el = body.querySelector(`[data-fid="${rowFid(key)}"]`) || q;
    if (document.activeElement !== el) el.focus();
  };
  // 名字一整行（长的折成两行，不和小标签抢地方：「Kewpie Japanese Mayonnaise」和「Mitsuwa Marketplace」挤在一行就都只剩一半）；
  // 下面一行是营养，常备品、自己指定的店的小标签跟在后面
  function rowEl(r) {
    const meta = r.nutrition.kcal != null ? t('ing.per100', { kcal: kcalText(r.nutrition.kcal) }) : t('ing.noNut');
    const store = r.store.set ? storeName(r.store.id) : '';
    return h('li.group-row.manage-row.ing-row', null,
      h('button.manage-name.ing-open', { type: 'button', 'aria-haspopup': 'dialog', dataset: { fid: rowFid(r.key) },
        onclick: () => { sheet = ingredientSheet(ctx, r.name, { onClose: () => refocus(r.key), merge: true }); } },
        h('span.ing-text', null, h('span.ing-name', null, r.name),
          r.aliases.length ? h('span.ing-aka', null, t('ing.aliasLine', { names: listJoin(r.aliases.map(a => a.name), ctx.lang()) })) : null,
          h('span.ing-sub', null, h('span.ing-meta' + (r.nutrition.kcal == null ? '.ing-nonut' : ''), null, meta),
            // 常备品和食谱页、「加到清单」里的一样（绿的「常备品」），和灰的店名分得开
            r.staple ? h('span.tag.rcp-staple', null, t('rcp.staple')) : null, store ? h('span.store-chip.ing-store-chip', null, store) : null))));
  }
  function drawList() {
    const groups = ingredientIndex(ctx.state, { query: q.value, collator });
    if (!groups.length) {
      body.replaceChildren(h('p.empty.ing-empty', null, q.value.trim() ? t('ing.noHits', { q: q.value.trim() }) : t('ing.empty')));
      return;
    }
    const cats = isObj(ctx.state.data.categories) ? ctx.state.data.categories : {};
    body.replaceChildren(...groups.map(g => {
      const name = g.id ? categoryName(own(cats, g.id), t) : t('ing.groupNone');
      return h('section.ing-grp', { dataset: { cat: g.id || 'none' } },
        h('h2.group-h', null, t('ing.groupH', { name, n: g.rows.length })),
        h('ul.group.manage-list.ing-list', { 'aria-label': name }, g.rows.map(rowEl)));
    }));
  }

  page.append(h('div.add-wrap.rcp-search-wrap.ing-search', null, icon('search', { cls: 'add-ic' }), q), body, h('p.group-foot.ing-help', null, t('ing.help')));
  drawList();
  return {
    onChange() {
      const a = document.activeElement, fid = a && a.dataset && body.contains(a) ? a.dataset.fid : null;
      drawList();
      const el = fid ? body.querySelector(`[data-fid="${fid}"]`) : null;
      if (el) el.focus({ preventScroll: true });
      if (sheet && sheet.isOpen()) sheet.refresh();
    },
  };
}
