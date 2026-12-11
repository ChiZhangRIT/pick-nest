// 「食谱」（#/recipes）：搜索框（名字和食材，简繁互通：core/recipes.js 的 searchRecipes）+ 食谱一行一张卡片（名字，下面「2 人份 · 8 样食材」；
// 名字没搜到、是食材搜到的写「用到：五花肉」），点了进那道食谱（#/r/<id>）；右上角「新建食谱」（#/r/new，⌘N 也是）。
// 自己管更新（返回 onChange）：打字时只换下面的卡片，数据变了（同步来的、撤销）也只重画卡片，搜索框不重画，打字不会被打断。
// 搜索词记在这次打开 App 期间（ui.q，不放地址里）：双栏时点左栏的一道食谱，左栏会跟着右栏重新挂载（地址换成 #/r/…），
// 放地址里的话搜索词就没了；手机上点进去再返回也还是刚才搜的。
// 宽屏双栏时在左栏（params.pane === 'list'）：右栏正在看 / 编辑的那道（params.selected）高亮。
// 第 11 步：卡片上写着标签，右边一个购物车按钮直接打开「加到清单」（ui/addToList.js；点卡片别的地方照旧打开这道食谱：
// 按钮在链接外面，不能套在 <a> 里）；搜索框下面按标签筛选（core/recipes.js 的 usedTags 列用到的、searchRecipes 的 tags 筛：
// 一组里任一、两组都要；选的也记在这次打开期间）；左上角「食材替换」（ui/replaceIngredient.js）。
// 数据变了先比一下要画的东西（卡片、筛选）有没有变，没变不重画：加到清单、标常备品这种和食谱无关的修改，不把焦点从刚点的购物车上弄丢。
// 第 12 步：有成品图的卡片左边一张圆角小图（ui/photo.js：这一页的 object URL 页面清理时放掉；本机没有、在下载的是淡淡的占位）。
// 标签：预设存的是键，卡片、筛选上一律用 tagLabel 按界面语言写出来；筛选记的是 tagId（同一个标签不管哪种语言的写法都是一个）。
// 筛选下面一行：「清除筛选」（在筛的时候）和「管理标签」（ui/tagSheet.js：添加、改名、删除，删掉的预设能恢复；没有食谱也能先建标签）。
// 第 17 步：右上角「新建食谱」左边「AI 导入」（ui/aiImport.js 的面板；没食谱时也有）。识别好了打开新建食谱的编辑页（views/recipeEdit.js 的 handOff：
// 地址带一次性的记号，编辑页自己拿、自己另存成草稿），什么也不自动保存；发之前面板先问：已经有一份没保存的新食谱（会被换掉），
// 或者双栏右栏开着的编辑页改了没保存（会被放弃）。问过、说了换掉的，换页时不再问一遍（ctx.navigate 的 discard）。
// 第 23 步：收件匣有分享时，大标题下面一行「收件箱 · 3 条分享」（ctx.inbox：开着同步、捷径写进仓库 inbox/ 的；没有就不画），点开收件匣的面板（ui/inbox.js），
// 那里点「AI 导入」打开同一个 AI 导入的面板（from：那一则的字、链接、图）。这一页开着时听 'inbox'：app 在一轮同步成功以后才去列（有人在看才列），
// 刚打开这一页也列一次（20 秒内列过的不再列）；收件匣变了只换这一行。
import { h, icon, linkTo, topBar } from '../ui/dom.js';
import { t, listJoin } from '../i18n.js';
import { searchRecipes, recipeName, recipeTags, recipeTagLabels, usedTags, tagLabel, tagId } from '../core/recipes.js';
import { live, hash64, TAG_GROUPS } from '../core/store.js';
import { collatorFor } from '../core/group.js';
import { formatQty } from '../core/parse.js';
import { composing, isNewKey, isTextField } from '../ui/form.js';
import { addToListSheet } from '../ui/addToList.js';
import { replaceSheet } from '../ui/replaceIngredient.js';
import { photoPool } from '../ui/photo.js';
import { tagSheet } from '../ui/tagSheet.js';
import { aiImportSheet } from '../ui/aiImport.js';
import { handOff, hasNewDraft } from './recipeEdit.js';
import { inboxSheet } from '../ui/inbox.js';

/** q：搜索词；tags：按标签筛选选了的（组 → tagId 的集合） */
const ui = { q: '', tags: { cuisine: new Set(), style: new Set() } };

/** 卡片下面那一行：「2 人份 · 8 样食材」（没写人数就只写几样） */
export const recipeMeta = (r) => [r.servings ? t('rcp.servingsN', { n: formatQty(r.servings) }) : null, t('rcp.ingN', { n: r.ings.filter(g => g.name.trim()).length })].filter(Boolean).join(' · ');

/** @param {{ storage?: any, ai?: any }} [deps]  测试用：假的 localStorage（有没有没保存的新食谱）、AI 导入面板的假 fetch / 压缩 */
export function render(main, params, ctx, deps = {}) {
  const sel_ = (r) => !!params.selected && params.selected === r.id;
  const newRecipe = linkTo(ctx, '/r/new');
  const input = h('input.add-input.search-input.rcp-search', { type: 'search', value: ui.q, 'aria-label': t('rcp.searchLabel'), placeholder: t('rcp.searchPh'),
    autocomplete: 'off', autocorrect: 'off', autocapitalize: 'off', spellcheck: 'false', enterkeyhint: 'search', maxlength: 200, dataset: { fid: 'rcp-q' },
    oninput: (e) => { if (!composing(e)) changed(); }, oncompositionend: () => changed(),
    onkeydown: (e) => {
      if (composing(e)) return;
      if (e.key === 'Enter') { e.preventDefault(); input.blur(); }
      else if (e.key === 'Escape' && input.value) { e.preventDefault(); input.value = ''; changed(); }
    } });
  const found = h('p.sr-only', { role: 'status' });          // 读屏听得到「找到 3 道食谱」
  const body = h('div.page.rcp-body');
  const photos = photoPool(ctx, main);

  function changed() {
    if (input.value === ui.q) return;
    ui.q = input.value;
    drawBody();
  }
  // 筛选的一排：每组用到的标签一个开关（aria-pressed），有选了的时候最后一个「清除筛选」
  const filterEl = h('div.rcp-filter', { role: 'group', 'aria-label': t('rcp.filter') });
  /** @type {ReturnType<typeof tagSheet> | null} 开着的「管理标签」 */
  let tagMgr = null;
  const clearBtn = h('button.link-btn.rcp-fclear', { type: 'button', hidden: true, dataset: { fid: 'rcp-fclear' }, onclick: () => clearFilter() }, t('rcp.filterClear'));
  const manageBtn = h('button.link-btn.rcp-tagmgr', { type: 'button', dataset: { fid: 'rcp-tagmgr' }, onclick: () => { tagMgr = tagSheet(ctx); } }, t('rcp.tagManage'));
  const toolsEl = h('div.rcp-ftools', null, clearBtn, manageBtn);
  // 「食材替换」：还没有食谱时不画（没有可换的）
  const replaceBtn = h('button.tb-btn.rcp-replace', { type: 'button', dataset: { fid: 'rcp-replace' }, onclick: () => replaceSheet(ctx) }, t('rcp.replace'));
  let lastSig = null;
  function drawBody() {
    const collator = collatorFor(ctx.lang());
    const all = live(ctx.state, 'recipes').length;
    const used = usedTags(ctx.state, collator, t);
    // 选了的标签已经没有食谱用了（删掉、改掉了）：去掉，不然筛着一个看不见的标签，什么都列不出来、也没处取消
    for (const g of TAG_GROUPS) for (const k of [...ui.tags[g]]) if (!used[g].some(x => tagId(g, x.name) === k)) ui.tags[g].delete(k);
    const sel = { cuisine: [...ui.tags.cuisine], style: [...ui.tags.style] };
    const filtering = sel.cuisine.length + sel.style.length > 0;
    const hits = searchRecipes(ctx.state, ui.q, collator, { tags: filtering ? sel : null });
    const q = ui.q.trim();
    // 要画的东西没变（只是清单、计划、常备品变了）：不重画，焦点、读屏的位置都不动
    const sig = JSON.stringify([all, q, sel, used, params.selected || null, ctx.lang(), hits.map(({ recipe: r, ings }) => [r.id, r.name, r.servings, r.ings.length, recipeTags(r), ings, r.photo && r.photo.sha256])]);
    if (sig === lastSig) return;
    lastSig = sig;
    replaceBtn.hidden = !all;
    // 还没有食谱时也能先建标签，之后在编辑食谱时选用。
    toolsEl.hidden = false;
    found.textContent = (q || filtering) && all ? (hits.length ? t('rcp.foundN', { n: hits.length }) : q ? t('rcp.notFound', { q }) : t('rcp.filterNone')) : '';
    drawFilter(used, filtering);
    if (!all) {
      body.replaceChildren(h('div.empty.rcp-empty', null, icon('recipe'), h('p', null, h('b', null, t('rcp.none'))), h('p.small', null, t('rcp.noneHint'))));
      return;
    }
    if (!hits.length) {
      body.replaceChildren(h('div.empty.lp-empty', null,
        h('p', null, h('b', null, q ? t('rcp.notFound', { q }) : t('rcp.filterNone'))),
        h('p.small', null, filtering ? t('rcp.filterNoneHint') : t('rcp.notFoundHint')),
        filtering ? h('button.btn.small.rcp-fclear', { type: 'button', dataset: { fid: 'rcp-fclear2' }, onclick: () => clearFilter() }, t('rcp.filterClear')) : null));
      return;
    }
    body.replaceChildren(h('ul.group.rcp-list', { 'aria-label': t('nav.recipes') }, hits.map(({ recipe: r, ings }) => {
      const name = recipeName(r, t), tags = recipeTagLabels(r, t);
      return h('li.rcp-li' + (sel_(r) ? '.sel' : ''), null,
        h('a.group-row.rcp-row' + (sel_(r) ? '.sel' : ''), { href: '#/r/' + encodeURIComponent(r.id), dataset: { id: r.id, fid: 'rcp-open-' + r.id }, 'aria-current': sel_(r) ? 'page' : null },
          r.photo ? photos.view(r.photo, { cls: '.rcp-thumb' }) : null,
          h('span.rcp-text', null,
            h('span.rcp-name', null, name),
            h('span.rcp-meta', null, ings.length ? t('rcp.uses', { names: listJoin(ings) }) : recipeMeta(r)),
            tags.length ? h('span.rcp-tags', null, tags.map(x => h('span.tag.rcp-tag', null, x))) : null)),
        // 购物车：直接打开「加到清单」（44px 的点按区域，读屏念「把「红烧肉」加到清单」）
        h('button.icon-btn.rcp-cart', { type: 'button', 'aria-label': t('rcp.cartFor', { name }), dataset: { fid: 'rcp-cart-' + r.id },
          onclick: () => addToListSheet(ctx, r.id) }, icon('cart')));
    })));
  }
  function drawFilter(used, filtering) {
    const groups = TAG_GROUPS.filter(g => used[g].length);
    filterEl.hidden = !groups.length;
    clearBtn.hidden = !filtering;
    filterEl.replaceChildren(...groups.map(g => h('div.rcp-frow', { role: 'group', 'aria-label': t('rcp.tag.' + g) },
      h('span.rcp-flabel', { 'aria-hidden': 'true' }, t('rcp.tag.' + g)),
      h('span.rcp-fchips', null, used[g].map(({ name }) => {
        // fid 用 tagId 的哈希：标签是用户写的，里面可能有引号，不能直接放进选择器
        const k = tagId(g, name), on = ui.tags[g].has(k), f = `rcp-f-${g}-${hash64(k)}`;
        return h('button.chip.rcp-fchip', { type: 'button', 'aria-pressed': String(on), dataset: { fid: f },
          onclick: () => { if (on) ui.tags[g].delete(k); else ui.tags[g].add(k); refocus(f); } }, tagLabel(g, name, t));
      })))));
  }
  function clearFilter() {
    for (const g of TAG_GROUPS) ui.tags[g].clear();
    refocus(null);
    input.focus({ preventScroll: true });
  }
  /** 筛选变了：重画，焦点回到刚点的那个标签（重画以后是新的按钮） */
  function refocus(fid) {
    drawBody();
    const el = fid ? main.querySelector(`[data-fid="${fid}"]`) : null;
    if (el) el.focus({ preventScroll: true });
  }

  /** @param {any} [from] 收件匣里的一则分享（第 23 步） */
  function openAi(from = null) {
    const editingNew = () => !!ctx.route && ctx.route.name === 'recipeEdit' && ctx.route.sub === 'new';
    aiImportSheet(ctx, {
      from,
      // 发之前先问（面板里）：双栏右栏开着的编辑页改了没保存（ctx.guarded：换页时会问的那种）——是新建食谱的就是要换掉的那份草稿，
      // 是改一道食谱的就是要放弃的修改；不然看本机另存的新食谱草稿
      pending: () => {
        if (ctx.guarded && ctx.guarded()) return editingNew() ? 'draft' : 'edits';
        return !editingNew() && hasNewDraft(deps.storage) ? 'draft' : null;
      },
      // 问过、说了换掉的：换页时不再问「放弃没保存的修改？」（再问一次点了「继续编辑」，花了钱的结果就没了）
      onDraft: (w, ai, agreed) => ctx.navigate('/r/new?ai=' + handOff(w, ai), agreed ? { discard: true } : {}),
      deps: deps.ai || {},
    });
  }

  // ---------- 收件匣（第 23 步） ----------
  // 一行按钮：有分享时才显示（没开同步、没设快捷指令、都删完了：整行不画，不占地方）
  const inboxText = h('span.rcp-inbox-text');
  const inboxBtn = h('button.group-row.go.rcp-inbox', { type: 'button', dataset: { fid: 'rcp-inbox' }, onclick: () => openInbox() }, icon('inbox'), inboxText);
  const inboxRow = h('div.group.rcp-inbox-wrap', { hidden: true }, inboxBtn);
  /** @type {ReturnType<typeof inboxSheet> | null} */
  let inbox = null;
  function drawInbox() {
    const st = ctx.inbox ? ctx.inbox.status() : null;
    const n = st && st.on ? st.shares.length : 0;
    inboxRow.hidden = !n;
    if (!n) return;
    inboxText.textContent = t('inbox.line', { n });
    inboxBtn.setAttribute('aria-label', t('inbox.lineLabel', { n }));
  }
  function openInbox() {
    if (!ctx.inbox) return;
    inbox = inboxSheet(ctx, { onImport: (from) => openAi(from) });
  }

  // ⌘N（别的系统 Ctrl+N）= 新建食谱；面板开着、正在别的输入框里打字时不管（和清单页的 ⌘N 一样）
  function onShortcut(e) {
    if (!isNewKey(e) || document.querySelector('dialog[open]')) return;
    if (isTextField(document.activeElement)) return;
    e.preventDefault();
    ctx.navigate('/r/new');
  }
  document.addEventListener('keydown', onShortcut);

  main.append(
    topBar(
      replaceBtn,
      h('span.tb-group', null,
        // 字放在 span 里：英文的字长，窄的手机上只留图标（styles.css），读屏照样念 aria-label
        h('button.tb-btn.rcp-ai', { type: 'button', 'aria-label': t('ai.import'), dataset: { fid: 'rcp-ai' }, onclick: () => openAi() }, icon('spark'), h('span.tb-label', null, t('ai.import'))),
        h('a.tb-btn.rcp-new', { href: '#/r/new', 'aria-label': t('rcp.new'), onclick: newRecipe, dataset: { fid: 'rcp-new' } }, icon('plus'), h('span.tb-label', null, t('rcp.new'))))),
    h('header.page-head', null,
      h('h1.lt', null, t('nav.recipes')),
      inboxRow,
      h('div.add-wrap.rcp-search-wrap', null, icon('search', { cls: 'add-ic' }), input),
      filterEl, toolsEl),
    found, body);
  drawBody();
  drawInbox();
  if (ctx.inbox) {
    // 听着 'inbox'（app 看有没有人在听，决定一轮同步以后要不要去列）；刚打开这一页列一次（20 秒内列过的不列）
    ctx.on('inbox', () => drawInbox());
    ctx.inbox.refresh();
  }
  return {
    onChange() {
      const a = document.activeElement, fid = a && a.dataset && main.contains(a) ? a.dataset.fid : null;
      drawBody();
      if (tagMgr && tagMgr.isOpen()) tagMgr.refresh();
      // 重画了（食谱真的变了）：焦点放回原来那个控件（卡片、购物车、筛选的标签）
      if (fid && !main.contains(a)) { const el = main.querySelector(`[data-fid="${fid}"]`); if (el) el.focus({ preventScroll: true }); }
    },
    cleanup: () => { document.removeEventListener('keydown', onShortcut); photos.revoke(); if (inbox && inbox.isOpen()) inbox.close(); },
  };
}
