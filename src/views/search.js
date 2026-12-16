// 搜索（#/search?q=）：一次搜三样（2026-12-15 起；以前只搜清单）——
//   清单里的东西（core/search.js 的 searchItems：名字和备注，简繁、大小写、全角半角都算；归档的清单也在里面，标「已归档」）放最前：
//     按清单分组（组名是清单的图标和名字，点了进那张清单），每组里要买、以后再说、已买（画淡）；
//   食谱（core/recipes.js 的 searchRecipes，和「食谱」页一样搜名字、食材、标签；nameFirst：名字对上的在前），点了进那道食谱；
//   食材（core/ingredients.js 的 ingredientIndex，和「设置 → 食材」一样搜名字、写过的写法、别名），点了打开那一样的面板（ui/ingredientSheet.js，有「合并到…」）。
//   食谱、食材各先列 PEEK 个，多了「显示全部 n 道 / n 样」就地展开（换了搜索词又收起来）。命中的字标出来（<mark>，用 textContent，不拼 HTML）。
// 点圆圈勾掉 / 取消、点这一行别的地方打开编辑面板、左右滑，和清单页一样（ui/checklist.js）。手机上是推入的页面（有返回）；宽屏双栏时在右栏，左栏是首页。
// 打字时只换下面的结果和地址栏（ctx.replaceHash：重新载入、后退回来还是这次搜的），输入框不重画；数据变了也只重画结果（返回 onChange）。
// 输入法还在选字时不搜（拼音字母会先搜出一堆英文的），选好字再搜。
// 打开时焦点放进搜索框：从首页的入口点进来时（ui/dom.js 的 linkTo，在点按里就换页）iPhone 也会弹出键盘；
// 后退回来（不是点按）时 iPhone 不弹键盘，结果照样看得到，想改搜索词直接打字（iPad、Mac 的键盘）。
import { h, icon, linkTo, backText } from '../ui/dom.js';
import { t, listJoin } from '../i18n.js';
import { listName, categoryName, normName, hash64 } from '../core/store.js';
import { own, isObj } from '../core/util.js';
import { searchRecipes, recipeName, recipeTagLabels } from '../core/recipes.js';
import { ingredientIndex } from '../core/ingredients.js';
import { ingredientSheet } from '../ui/ingredientSheet.js';
import { recipeMeta } from './recipes.js';
import { listTile } from '../ui/listTile.js';
import { searchItems, searchTerms, hitCount, highlight } from '../core/search.js';
import { collatorFor } from '../core/group.js';
import { checklist, storeChip } from '../ui/checklist.js';
import { composing } from '../ui/form.js';

/**
 * 去搜索的链接（首页标题下面的入口、侧栏的「搜索」）：在点按里就换页（linkTo），iPhone 上搜索框的键盘才弹得出来。
 * 已经在搜索页上（双栏、侧栏的布局里入口和搜索页同时看得见）：只把焦点给搜索框，不换成空的 #/search（搜索词和结果会被清掉，还多一条历史记录）
 */
export const searchLink = (ctx) => linkTo(ctx, '/search', () => (ctx.route.name === 'search' ? document.querySelector('.search-input') : null));

/** 食谱、食材各先列几个（多了「显示全部」） */
export const PEEK = 5;
/** 食材那一行的 data-fid：键是用户写的字（可能有引号），按哈希给 @param {string} key */
const ingFid = (key) => 'sr-ing-' + hash64(key);

/** @param {{ swipe?: object }} [deps]  测试用：交给 ui/swipe.js 的 createSwipes 的 env */
export function render(main, params, ctx, deps = {}) {
  let q = String((params.query && params.query.q) || '');
  const cl = checklist(ctx, main, deps.swipe);
  /** 「显示全部」展开了的（这次搜的；换了搜索词收起来） */
  const more = { rcp: false, ing: false };
  /** @type {{ refresh: () => void, isOpen: () => boolean } | null} 开着的食材面板 */
  let sheet = null;

  // 顶栏吸顶（和清单页一样），双栏右栏里 CSS 把返回藏起来（左栏就是上一页）；标题能接焦点（重画后按过的控件没了，焦点给它）
  const navbar = h('header.navbar.lp-nav', null, h('button.back', { type: 'button', onclick: () => ctx.back('/') }, icon('back'), backText(ctx, t('nav.lists'))));
  const head = h('div.page.push-head', null, h('h1.push-title', { tabindex: -1, dataset: { fid: 'lp-title' } }, t('nav.search')));
  const input = h('input.add-input.search-input', { type: 'search', value: q, 'aria-label': t('search.label'), placeholder: t('search.ph'),
    autocomplete: 'off', autocorrect: 'off', autocapitalize: 'off', spellcheck: 'false', enterkeyhint: 'search', maxlength: 200, dataset: { fid: 'search-q' },
    oninput: (e) => { if (!composing(e)) changed(); }, oncompositionend: () => changed(), onkeydown: (e) => onKey(e) });
  // 和快速添加同一个样子、同样吸在顶栏下面
  const bar = h('div.page.add-bar.search-bar', null, h('div.add-wrap', null, icon('search', { cls: 'add-ic' }), input));
  const found = h('p.search-found', { role: 'status' });         // 读屏听得到「找到 3 样」
  const body = h('div.page.lp-body.search-body');

  function onKey(e) {
    if (composing(e)) return;
    // 回车：收起键盘看结果（搜索是边打边搜的）；Esc：清空
    if (e.key === 'Enter') { e.preventDefault(); input.blur(); }
    else if (e.key === 'Escape' && input.value) { e.preventDefault(); input.value = ''; changed(); }
  }
  function changed() {
    if (input.value === q) return;
    q = input.value;
    more.rcp = more.ing = false;
    ctx.replaceHash('/search' + (q.trim() ? '?q=' + encodeURIComponent(q) : ''));
    drawBody();
  }

  const hl = (text) => highlight(text, q).map(s => (s.hit ? h('mark', null, s.text) : s.text));
  /** 食材：名字开头就是搜索词的在前，再是名字里有的，只是写法、别名对上的在最后（各自按名字排） */
  function ingHits(collator) {
    const head = searchTerms(q).join(' '), terms = searchTerms(q);
    const rank = (/** @type {any} */ r) => { const n = normName(r.name); return n.startsWith(head) || n.startsWith(terms[0]) ? 0 : terms.every(w => n.includes(w)) ? 1 : 2; };
    return ingredientIndex(ctx.state, { query: q, collator }).flatMap(g => g.rows)
      .map(r => ({ r, k: rank(r) })).sort((a, b) => a.k - b.k || collator.compare(a.r.name, b.r.name)).map(x => x.r);
  }
  /** 一组（食谱 / 食材）：组名、先列 PEEK 个，多了「显示全部」（点了就地展开，焦点给接着的那一行） */
  function section(kind, title, rows, rowEl, moreLabel) {
    const open = more[kind] || rows.length <= PEEK;
    const list = h('ul.group.sr-list-' + kind, { 'aria-label': title }, (open ? rows : rows.slice(0, PEEK)).map(rowEl));
    const btn = open ? null : h('button.link-btn.sr-more', { type: 'button', dataset: { fid: 'sr-more-' + kind }, onclick: () => {
      more[kind] = true;
      drawBody();
      const ul = body.querySelector('.sr-list-' + kind), next = ul && ul.querySelectorAll('.group-row')[PEEK];
      if (next) next.focus();
    } }, moreLabel);
    return h('section.grp.sr-grp.sr-kind-' + kind, null, h('h2.sr-head.sr-kind', null, title), list, btn);
  }
  function recipeRow({ recipe: r, ings }) {
    const tags = recipeTagLabels(r, t);
    return h('li', null, h('a.group-row.go.rcp-row.sr-rcp', { href: '#/r/' + encodeURIComponent(r.id), dataset: { fid: 'sr-rcp-' + r.id } },
      h('span.rcp-text', null,
        h('span.rcp-name', null, hl(recipeName(r, t))),
        h('span.rcp-meta', null, ings.length ? hl(t('rcp.uses', { names: listJoin(ings) })) : recipeMeta(r)),
        tags.length ? h('span.rcp-tags', null, tags.map(x => h('span.tag.rcp-tag', null, hl(x)))) : null)));
  }
  function ingredientRow(r) {
    const cats = isObj(ctx.state.data.categories) ? ctx.state.data.categories : {}, c = r.category.id ? own(cats, r.category.id) : null;
    const meta = [c && !c.deleted ? categoryName(c, t) : t('ing.groupNone'), r.aliases.length ? t('ing.aliasLine', { names: listJoin(r.aliases.map(a => a.name), ctx.lang()) }) : null]
      .filter(Boolean).join(' · ');
    return h('li', null, h('button.group-row.go.rcp-row.sr-ing', { type: 'button', 'aria-haspopup': 'dialog', dataset: { fid: ingFid(r.key) },
      onclick: () => { sheet = ingredientSheet(ctx, r.name, { onClose: () => refocus(r.key), merge: true }); } },
      h('span.rcp-text', null, h('span.rcp-name', null, hl(r.name)), h('span.rcp-meta', null, hl(meta)))));
  }
  // 食材面板关上：焦点回到那一行（改了名、合并了，结果重画过，按 data-fid 找新的；不在了回到搜索框）
  function refocus(key) {
    const el = body.querySelector(`[data-fid="${ingFid(key)}"]`) || input;
    if (document.activeElement !== el) el.focus();
  }
  function drawBody() {
    const terms = searchTerms(q), collator = collatorFor(ctx.lang());
    const groups = terms.length ? searchItems(ctx.state, q, collator) : [];
    const recipes = terms.length ? searchRecipes(ctx.state, q, collator, { nameFirst: true }) : [];
    const ings = terms.length ? ingHits(collator) : [];
    const n = hitCount(groups);
    const parts = [n ? t('search.nItems', { n }) : null, recipes.length ? t('search.nRecipes', { n: recipes.length }) : null,
      ings.length ? t('search.nIngs', { n: ings.length }) : null].filter(Boolean);
    // 没找到时大字在下面，这里只给读屏念（不然一样的话写两遍）
    found.textContent = !terms.length ? '' : parts.length ? t('search.found', { parts: listJoin(parts, ctx.lang()) }) : t('search.none', { q: q.trim() });
    found.classList.toggle('sr-only', !parts.length);
    cl.draw(() => {
      if (!terms.length) { body.replaceChildren(h('p.empty.search-hint', null, t('search.hint'))); return; }
      if (!parts.length) {
        body.replaceChildren(h('div.empty.lp-empty', null, h('p', null, h('b', null, t('search.none', { q: q.trim() }))), h('p.small', null, t('search.noneHint'))));
        return;
      }
      body.replaceChildren(...groups.map(g => h('section.grp.sr-grp', null,
        h('h2.sr-head', null,
          h('a.sr-list', { href: '#/l/' + encodeURIComponent(g.list.id) },
            listTile(g.list, 'sr-list-ic'), h('span.sr-list-name', null, listName(g.list, t)),
            g.archived ? h('span.tag', null, t('search.archived')) : null)),
        h('ul.group.items', null, g.hits.map(({ item, note }) => cl.row(item,
          // 「以后再说」的标出来（清单页上它们在单独一组里）；商店照清单页的规则，只标不在默认商店买的
          [item.status === 'later' ? h('span.tag.sr-later', null, t('item.st.later')) : null, storeChip(ctx, item, g.list.defaultStoreId)],
          { name: hl(item.name), note: note ? hl(note) : null }))))),
      ...[recipes.length ? section('rcp', t('nav.recipes'), recipes, recipeRow, t('search.moreRecipes', { n: recipes.length })) : null,
        ings.length ? section('ing', t('search.ingsH'), ings, ingredientRow, t('search.moreIngs', { n: ings.length })) : null].filter(Boolean));
    });
  }

  main.append(navbar, head, bar, found, body);
  drawBody();
  input.focus({ preventScroll: true });

  return {
    // 正在滑一行：滑完再重画；开着的食材面板跟着重画
    onChange: () => cl.whenIdle(() => { cl.keepFocus(drawBody); if (sheet && sheet.isOpen()) sheet.refresh(); }),
    // 离开时点过、还没挪的，马上改（和清单页一样）
    cleanup: () => { cl.flush(); cl.destroy(); },
    flush: () => cl.flush(),
  };
}
