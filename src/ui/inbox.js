// 收件匣的面板（第 23 步：「食谱」页最上面「收件箱 · 3 条分享」点开）：捷径从别的 App 分享进来的，一则一张卡片，新的在前——
// 时间（core/dates.js 的 fmtWhen；id 里的时间读不出来的写「时间不明」）、哪个网站（链接的 host）、字的开头几行（textContent，CSS 截成四行）、图的缩略图
// （滚到看得见才下载，一次最多下两张；object URL 由 ui/photo.js 的 blobUrls 管，关面板时放掉；像素太多的不显示），下面「AI 导入」「删除」。
// 什么也不自动识别：点了「AI 导入」才把这一则的字、图取下来（core/inbox.js 的 importInput 挑好链接、截好上限；取不下来的图跳过、上面说一句），
// 关掉这个面板、打开 AI 导入的面板（onImport），那里点「开始识别」才发请求；导入的食谱保存了才删这一则（views/recipeEdit.js），
// 面板里「关闭」、编辑页「取消」它就还在。
// 「删除」：马上不列，提示条上 10 秒能「撤销」，过了才真的删仓库里的文件（ctx.inbox.drop 的 delay；本机记着，关掉 App 下次照样删），不用先问
// （和日历里删一道菜一样：能撤销的不弹确认框）。
// 刚分享的（core/inbox.js 的 shareFresh：捷径可能还在传图）写着「还在传」，等一会儿（收件匣自己再列一次）才能导入。
// 照片被捷径当成了文字（字里只有 IMG_1234.HEIC 这种文件名、又没有图、也没有链接）：卡片上说图没传上来，多半是旧的、手动做的捷径，
// 去「分享到 PickNest」重新加入现成的。现成的捷径分享里有链接时本来就不传图（只读那个网页），这时文件名不算没传上来。
// 打开时马上列一次（ctx.inbox.refresh force）；离线、出错写在上面（照上次列到的显示，东西都留着）。收件匣变了（列好了、删了、撤销了）只换变了的卡片：
// 图不重下、焦点不丢。
import { h, icon } from './dom.js';
import { t, has } from '../i18n.js';
import { fmtWhen, fmtClock } from '../core/dates.js';
import { cleanShareText, hostOf, importInput, photoNamesIn, shareFresh, INBOX_DELETE_DELAY_MS } from '../core/inbox.js';
import { cleanUrl, AI_MAX_IMAGES } from '../core/aiImport.js';
import { blobUrls } from './photo.js';
import { syncErrText } from './syncBadge.js';

const THUMB_JOBS = 2;          // 缩略图一次最多下载几张：一则十几张图一起下，正要点的「AI 导入」要取的那几张反而排在后面
const LABEL_MAX = 24;          // 读屏念的按钮名字里带上字的开头几个字（两则同一分钟分享的也分得开）

/** 收件匣出错的说法：收件匣自己的（inbox.err.*），没有的照同步的（syncErr.*） @param {{ code: string, vars?: Record<string, any> } | null | undefined} err @param {string} lang */
export function inboxErrText(err, lang) {
  if (!err) return '';
  const code = String(err.code || 'unknown');
  const vars = { ...(err.vars || {}) };
  if (vars.until) vars.time = fmtClock(vars.until, lang);
  return has('inbox.err.' + code) ? t('inbox.err.' + code, vars) : syncErrText(err, lang);
}
/** 一则分享的时间（说给人听的）；id 里读不出来 → 「时间不明」 @param {{ at: number | null }} share @param {string} lang */
export const shareWhen = (share, lang) => (share && share.at ? fmtWhen(share.at, lang) : t('inbox.noTime'));

/**
 * inboxSheet(ctx, { onImport })：onImport(from) 打开 AI 导入的面板（ui/aiImport.js 的 from：share、when、text、url、images、notes）。
 * 返回 { close, refresh, isOpen }
 * @param {any} ctx @param {{ onImport: (from: any) => void }} o
 */
export function inboxSheet(ctx, { onImport }) {
  const lang = ctx.lang();
  const urls = blobUrls();
  let closed = false;
  /** @type {string | null} 正在取哪一则（点了「AI 导入」） */
  let busy = null;
  /** @type {Map<string, { el: any, sig: string, ai: any, del: any, err: any }>} id → 画好的卡片（列表变了时留着没变的那几张） */
  const cards = new Map();
  const statusEl = h('p.small.muted.inb-status', { role: 'status' });
  const errEl = h('p.f-err.inb-err', { role: 'alert', hidden: true });
  const listEl = h('ul.inb-list', { 'aria-label': t('inbox.title') });
  const emptyEl = h('div.inb-empty', { hidden: true },
    h('p', null, h('b', null, t('inbox.empty'))),
    h('p.small', null, t('inbox.emptyHelp')),
    h('button.link-btn.inb-setup', { type: 'button', dataset: { fid: 'inb-setup' }, onclick: () => goSetup() }, t('inbox.setupLink')));
  const s = ctx.sheet(h('div.inb', null, h('p.f-help.inb-help', null, t('inbox.help')), statusEl, errEl, emptyEl, listEl), {
    title: t('inbox.title'), cls: 'inb-sheet',
    onClose: () => { closed = true; off(); if (io) io.disconnect(); queue.length = 0; urls.revoke(); },
  });
  const off = ctx.on ? ctx.on('inbox', () => { if (!closed) draw(); }) : () => {};
  function goSetup() { s.close(); ctx.navigate('/settings/share'); }

  // ---------- 缩略图：滚到看得见才下载，一次最多 THUMB_JOBS 张（没有 IntersectionObserver 的浏览器照顺序下） ----------
  /** @type {Array<() => Promise<void>>} */
  const queue = [];
  let running = 0;
  function pump() {
    while (!closed && running < THUMB_JOBS && queue.length) {
      const job = /** @type {() => Promise<void>} */ (queue.shift());
      running++;
      job().catch(() => {}).finally(() => { running--; pump(); });
    }
  }
  /** @type {WeakMap<any, () => void>} li → 开始下载它 */
  const starts = new WeakMap();
  const IO = globalThis.IntersectionObserver;
  const io = typeof IO === 'function' ? new IO((entries) => {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      io.unobserve(e.target);
      const go = starts.get(e.target);
      if (go) { starts.delete(e.target); go(); }
    }
  }, { rootMargin: '200px 0px' }) : null;
  /** @param {any} li @param {any} file @param {number} i */
  function thumb(li, file, i) {
    const go = () => {
      queue.push(() => ctx.inbox.image(file).then((blob) => {
        if (closed) return;
        li.replaceChildren(h('img', { src: urls.url(blob), alt: t('inbox.imgAlt', { n: i + 1 }), decoding: 'async' }));
      }, (e) => {
        if (closed) return;
        li.replaceChildren(icon('photo', { label: t(e && e.code === 'inboxHuge' ? 'inbox.imgHuge' : 'inbox.imgErr') }));
      }));
      pump();
    };
    if (io) { starts.set(li, go); io.observe(li); } else go();
  }

  /** 读屏念的那一则是什么：字的开头几个字，没有字的是网站、几张图 @param {any} share @param {string} [clean] */
  function what(share, clean = '') {
    const line = clean.split('\n').find(Boolean) || '';
    const head = Array.from(line);
    if (head.length) return head.length > LABEL_MAX ? head.slice(0, LABEL_MAX).join('') + '…' : line;
    return share.images.length ? t('inbox.imgN', { n: share.images.length }) : t('inbox.noText');
  }
  /** @param {any} c @param {any} share @param {string} [clean] */
  function label(c, share, clean) {
    const vars = { when: shareWhen(share, lang), what: what(share, clean) };
    c.ai.setAttribute('aria-label', t('inbox.aiFor', vars));
    c.del.setAttribute('aria-label', t('inbox.deleteFor', vars));
  }

  /** 一张卡片：字和图在后台取（取下来就填上；取过的同一个文件不再下载） @param {any} share @param {boolean} fresh @param {string} sig */
  function card(share, fresh, sig) {
    const hasText = !!(share.text && share.text.size);
    const whenEl = h('h3.inb-when', null, shareWhen(share, lang));
    const hostEl = h('span.inb-host', { hidden: true });
    const textEl = h('p.inb-text' + (hasText ? '' : '.muted'), null, hasText ? t('inbox.textLoading') : t('inbox.noText'));
    // 照片被当成了文字（字里只有文件名、又没有图）：说图没传上来，去重新加入捷径
    const hintEl = h('div.inb-hint', { hidden: true }, h('p', null, t('inbox.photoAsText')),
      h('button.link-btn.inb-hint-go', { type: 'button', dataset: { fid: 'inb-fix-' + share.id }, onclick: () => goSetup() }, t('inbox.photoFix')));
    const shown = share.images.slice(0, AI_MAX_IMAGES);
    const shots = shown.length ? h('ul.inb-shots', null, shown.map((f, i) => { const li = h('li.inb-shot'); thumb(li, f, i); return li; }),
      share.images.length > shown.length ? h('li.inb-more', null, t('inbox.moreImg', { n: share.images.length - shown.length })) : null) : null;
    const errLine = h('p.f-err.small.inb-card-err', { role: 'alert', hidden: true });
    const ai = h('button.btn.small.primary.inb-ai', { type: 'button', dataset: { fid: 'inb-ai-' + share.id }, 'aria-disabled': fresh ? 'true' : null,
      onclick: () => { if (!fresh) importShare(share); } }, icon('spark'), h('span', null, t('ai.import')));
    const del = h('button.btn.small.inb-del', { type: 'button', dataset: { fid: 'inb-del-' + share.id }, onclick: () => remove(share) }, t('common.delete'));
    const el = h('li.card.inb-share', null,
      h('div.inb-head', null, whenEl, hostEl, share.images.length ? h('span.inb-count', null, t('inbox.imgN', { n: share.images.length })) : null),
      textEl, hintEl, shots,
      fresh ? h('p.small.muted.inb-fresh', null, t('inbox.fresh')) : null,
      share.skipped ? h('p.small.muted.inb-skip', null, t('inbox.skipped', { n: share.skipped })) : null,
      errLine,
      h('div.inb-actions', null, ai, del));
    const c = { el, sig, ai, del, err: errLine };
    label(c, share);
    if (hasText) {
      ctx.inbox.text(share).then((raw) => {
        if (closed) return;
        const clean = cleanShareText(raw);
        textEl.textContent = clean || t('inbox.noText');
        textEl.classList.toggle('muted', !clean);
        const host = hostOf(cleanUrl(clean));
        hostEl.textContent = host;
        hostEl.hidden = !host;
        hintEl.hidden = !(photoNamesIn(raw) && !share.images.length && !host);
        label(c, share, clean);
      }, () => { if (!closed) { textEl.textContent = t('inbox.textErr'); textEl.classList.add('muted'); } });
    }
    return c;
  }

  /** 照现在的收件匣画：没变的卡片原样留着（图不重下），变了的换掉，没了的拿走 */
  function draw() {
    const st = ctx.inbox.status();
    const err = st.err ? inboxErrText(st.err, lang) : '';
    errEl.textContent = err;
    errEl.hidden = !err;
    statusEl.textContent = st.loading && !st.shares.length ? t('inbox.loading') : '';
    emptyEl.hidden = !(!st.loading && !st.shares.length && !err);
    const keep = new Set(), t0 = Date.now();
    const els = st.shares.map((share) => {
      keep.add(share.id);
      const fresh = shareFresh(share, t0);
      // 文件变了（后到的图并进来了）、传完了：换一张
      const sig = share.files.map(f => f.sha).join(',') + (fresh ? '|fresh' : '');
      let c = cards.get(share.id);
      if (!c || c.sig !== sig) { c = card(share, fresh, sig); cards.set(share.id, c); }
      return c.el;
    });
    for (const id of [...cards.keys()]) if (!keep.has(id)) cards.delete(id);
    listEl.hidden = !els.length;
    const kids = [...listEl.children];
    // 卡片和先后都没变：不动 DOM（浏览器里把有焦点的按钮拿下来再放回去，焦点就丢了）
    if (kids.length === els.length && kids.every((li, i) => li === els[i])) return;
    // 焦点在要拿走的那张卡片里：给下一张的「AI 导入」（最后一张就给上一张，都没了给面板的 ✕）；在留着的卡片里：换完放回去
    const a = globalThis.document && globalThis.document.activeElement;
    const lostIdx = a ? kids.findIndex((/** @type {any} */ li) => li.contains(a) && !els.includes(li)) : -1;
    const stay = a && lostIdx < 0 && els.some(li => li.contains(a)) ? a : null;
    listEl.replaceChildren(...els);
    if (stay && stay.isConnected !== false && typeof stay.focus === 'function') stay.focus({ preventScroll: true });
    if (lostIdx >= 0) {
      const ids = st.shares.map(x => x.id);
      const next = ids[Math.min(lostIdx, ids.length - 1)];
      const to = next ? cards.get(next).ai : s.el && s.el.querySelector ? s.el.querySelector('.sheet-head button') : null;
      if (to && typeof to.focus === 'function') to.focus({ preventScroll: true });
    }
  }

  /**
   * 「AI 导入」：取下这一则的字和图（取过的不再下载），交给 AI 导入的面板。字取不下来写在这张卡片上，什么也不删；
   * 图取不下来（断网、不是 JPEG、像素太多）的跳过，别的照常交过去、上面说一句（一张坏图不该挡住整则）；什么都没取到的也写在卡片上
   * @param {any} share
   */
  async function importShare(share) {
    if (busy) return;
    const c = cards.get(share.id);
    busy = share.id;
    if (c) { c.err.hidden = true; c.ai.setAttribute('aria-busy', 'true'); }
    statusEl.textContent = t('inbox.preparing');
    try {
      const [text, got] = await Promise.all([ctx.inbox.text(share), Promise.allSettled(share.images.slice(0, AI_MAX_IMAGES).map((/** @type {any} */ f) => ctx.inbox.image(f)))]);
      if (closed) return;
      const images = got.filter(r => r.status === 'fulfilled').map(r => /** @type {PromiseFulfilledResult<Blob>} */ (r).value);
      const bad = got.filter(r => r.status === 'rejected');
      if (!images.length && bad.length && !cleanShareText(text)) throw /** @type {PromiseRejectedResult} */ (bad[0]).reason;
      const inp = importInput({ text, images, skipped: share.skipped, failed: bad.length });
      inp.notes.moreImages = Math.max(0, share.images.length - AI_MAX_IMAGES);
      s.close();
      onImport({ share: share.id, when: shareWhen(share, lang), text: inp.text, url: inp.url, images: inp.images, notes: inp.notes });
    } catch (e) {
      if (closed) return;
      statusEl.textContent = '';
      if (c) { c.err.textContent = inboxErrText(/** @type {any} */ (e), lang); c.err.hidden = false; }
    } finally {
      busy = null;
      if (c) c.ai.removeAttribute('aria-busy');
    }
  }

  /** 「删除」：马上不列，提示条上能撤销；提示条过了才真的删（多等几秒：手指停在提示条上时它不倒计时） @param {any} share */
  function remove(share) {
    ctx.inbox.drop(share.id, { delay: INBOX_DELETE_DELAY_MS + 5000 });
    ctx.toast(t('inbox.deleted'), { ms: INBOX_DELETE_DELAY_MS, action: { label: t('common.undo'), run: () => ctx.inbox.undrop(share.id) } });
  }

  draw();
  ctx.inbox.refresh({ force: true });
  return { close: () => s.close(), refresh: () => { if (!closed) draw(); }, isOpen: () => !closed, el: s.el };
}
