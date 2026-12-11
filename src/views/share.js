// 设置 → 分享到 PickNest（#/settings/share，第 23 步）。推入的页面（ui/dom.js 的 pushFrame）。从上到下：
//   说明（在别的 App 里点「分享」→「存到 PickNest」进收件匣、点了「AI 导入」才用 AI；为什么要用 iOS 的快捷指令）；
//   同步没开：先要开（去「多设备同步」）；开着：快捷指令要写进的仓库——只写仓库名，同步的令牌哪儿都不写、不复制（这一页常被截图、给别人看）；
//   收件匣：「检查收件匣」（ctx.inbox.refresh force）和现在有的几则（时间 · 文字 · 几张图），「到「食谱」里看收件箱」；
//     inbox/ 里有认不出名字的文件（捷径写错了名字）：说有几个、举一个例子、常见的几种写错法（不删它们）；
//   第一步：给快捷指令建一个专用的令牌（和同步的分开：快捷指令里的令牌能读写整个仓库，谁拿到这个快捷指令都能用）；令牌只显示一次，先贴进捷径再用这一页的「复制」；
//   第二步：在「快捷指令」App 里做快捷指令（动作的名字照这种语言的 iOS 写，每一步也写了它是做什么的：iOS 版本不同名字会差一点）。
//     顺序：令牌放进第一个「文本」→ 编号 → 一样一样分成图和字 → 先传字、再一张张传图（缩小、转 JPEG）→ 每次上传后查有没有存上（没存上就说 GitHub 的原话、停下）→ 都存上了才通知。
//     要填的几段字旁边有「复制」：日期格式、网址的开头（填好了这个仓库；没开同步时不给复制）、头部的名字和 Accept 的值、JSON 的字段名和 message 的值、
//     查有没有存上要取的两个键（令牌不在这里：用户从 GitHub 贴进捷径，这一页不碰）；
//   第三步：试一下（没收到时怎么查）；安全（不要分享这个快捷指令、丢了怎么办、到期了怎么办）。
// 没做现成的 .shortcut 文件（「加入捷径」的链接）：要用 Apple 的服务签名，开发的这台电脑上签不了，也没法在 iPhone 上验证它对不对——手动的步骤是一定走得通的那条路。
// 返回 onChange（什么也不做：数据变了不重画这一页，读到一半不跳）；收件匣变了只换「收件匣」那一块（ctx.on('inbox')）。
import { h, icon, pushFrame, copyText, linkTo } from '../ui/dom.js';
import { t } from '../i18n.js';
import { shareWhen, inboxErrText } from '../ui/inbox.js';
import { GH_API, INBOX_DIR } from '../core/sync.js';

const TOKEN_URL = 'https://github.com/settings/personal-access-tokens/new';
export const DATE_FORMAT = 'yyyyMMdd-HHmmss';
/** 快捷指令里「获取 URL 内容」的网址开头（后面接编号和 .jpg / .txt） @param {string} repo */
export const inboxUrl = (repo) => `${GH_API}/repos/${repo}/contents/${INBOX_DIR}/`;

/** @param {any} main @param {any} params @param {any} ctx */
export function sharePage(main, params, ctx) {
  const lang = ctx.lang();
  const page = pushFrame(main, ctx, t('share.title'), { cls: 'set shr' });
  const sync = ctx.sync ? ctx.sync.status() : { on: false };
  const repo = sync.on && sync.repo ? String(sync.repo) : '';
  const shownRepo = repo || t('share.repoPh');
  let dead = false;

  /**
   * 一段要填进快捷指令的字 + 「复制」。value 是复制的，shown 是显示的（可以多一句说明）；copy: false 只显示不复制（没开同步时的网址：仓库是个例子）
   * @param {string} label @param {string} value @param {string} fid @param {{ shown?: any, copy?: boolean }} [o]
   */
  function copyRow(label, value, fid, { shown = null, copy = true } = {}) {
    const name = value.trim();
    return h('div.shr-copy', null,
      h('span.shr-copy-label', null, label),
      h('span.shr-copy-line', null,
        h('code.shr-copy-val', null, shown || value),
        copy ? h('button.btn.small.shr-copy-btn', { type: 'button', 'aria-label': t('share.copyFor', { name }), dataset: { fid },
          onclick: async () => { const ok = await copyText(value); if (!dead) ctx.toast(ok ? t('share.copied', { name }) : t('sync.copyFail')); } },
          icon('copy'), h('span', null, t('share.copy'))) : null));
  }
  /** 一步：一句话、下面几个小项（sub 的键）、要复制的几段 @param {string} key @param {{ vars?: Record<string, any>, sub?: string[], extra?: any[] }} [o] */
  const step = (key, { vars = {}, sub = [], extra = [] } = {}) => h('li', null, h('p', null, t(key, vars)),
    sub.length ? h('ul.shr-sub', null, sub.map(k => h('li', null, t(k)))) : null, ...extra);

  // ---------- 收件匣 ----------
  const checkOut = h('div.shr-check-out', { role: 'status' });
  const checkBtn = h('button.btn.shr-check', { type: 'button', dataset: { fid: 'shr-check' }, onclick: () => check() }, t('share.check'));
  let checked = false;
  function drawCheck() {
    if (dead) return;
    const st = ctx.inbox ? ctx.inbox.status() : { on: false, shares: [], stray: [], loading: false, err: null, at: null };
    checkBtn.disabled = !!st.loading;
    checkBtn.textContent = st.loading ? t('share.checking') : t('share.check');
    if (!st.on || (!checked && !st.at)) { checkOut.replaceChildren(); return; }
    const kids = [];
    if (st.err) kids.push(h('p.f-err.small', null, inboxErrText(st.err, lang)));
    if (st.at || st.shares.length) {
      if (!st.shares.length) kids.push(h('p.small', null, t('share.checkEmpty')));
      else {
        kids.push(h('p.small', null, t('share.checkN', { n: st.shares.length })));
        kids.push(h('ul.shr-shares', null, st.shares.map(s => h('li', null, [shareWhen(s, lang), s.text && s.text.size ? t('share.hasText') : null,
          s.images.length ? t('inbox.imgN', { n: s.images.length }) : null].filter(Boolean).join(' · ')))));
        kids.push(h('a.link-btn.shr-open', { href: '#/recipes', onclick: linkTo(ctx, '/recipes'), dataset: { fid: 'shr-open' } }, t('share.openInbox')));
      }
    }
    // 名字不对的文件（捷径哪儿写错了）：不认、不删，说一声可能是哪儿错了
    const stray = st.stray || [];
    if (stray.length) {
      kids.push(h('div.shr-stray', { role: 'note' },
        h('p.small', null, t('share.stray', { n: stray.length, ex: stray[0] })),
        h('ul.shr-sub', null, ['share.stray1', 'share.stray2', 'share.stray3', 'share.stray4', 'share.stray5', 'share.stray6'].map(k => h('li', null, t(k))))));
    }
    checkOut.replaceChildren(...kids);
  }
  async function check() {
    if (!ctx.inbox) return;
    checked = true;
    const p = ctx.inbox.refresh({ force: true });
    drawCheck();
    await p;
    drawCheck();
  }

  const syncCard = repo
    ? h('p.small.shr-repo', null, t('share.repo', { repo }))
    : h('div.card.shr-nosync', null, h('p', null, t('share.needSync')),
      h('a.btn.primary', { href: '#/settings/sync', onclick: linkTo(ctx, '/settings/sync'), dataset: { fid: 'shr-sync' } }, t('share.goSync')));

  const url = inboxUrl(shownRepo);
  // append 会把 null 写成字「null」（只有 h() 跳过 null）：没开同步时没有「收件匣」那一块
  page.append(...[
    h('p.sy-lead.shr-lead', null, t('share.lead')),
    h('p.sy-lead.shr-lead', null, t('share.how')),
    syncCard,
    repo ? h('section.set-sec.shr-sec', null, h('h2.group-h', null, t('share.checkH')),
      h('div.card.shr-check-card', null, checkBtn, checkOut)) : null,
    h('section.set-sec.shr-sec', null, h('h2.group-h', null, t('share.tokenH')),
      h('div.card', null,
        h('ol.sy-steps.shr-steps', null, step('share.tok1'), step('share.tok2'), step('share.tok3', { vars: { repo: shownRepo } }), step('share.tok4'), step('share.tok5')),
        h('p.small.shr-why', null, t('share.tokenWhy')),
        h('p', null, h('a', { href: TOKEN_URL, target: '_blank', rel: 'noopener' }, t('sync.tokenLink'))))),
    h('section.set-sec.shr-sec', null, h('h2.group-h', null, t('share.scH')),
      h('div.card', null,
        h('p.small.muted.shr-note', null, t('share.scNote')),
        h('ol.sy-steps.shr-steps', null,
          step('share.sc1'), step('share.sc2'), step('share.sc3'),
          step('share.sc4', { extra: [copyRow(t('share.c.format'), DATE_FORMAT, 'shr-c-format')] }),
          step('share.sc5'),
          step('share.sc6', { sub: ['share.sc6a', 'share.sc6b', 'share.sc6c'] }),
          step('share.sc7', { sub: ['share.sc7a', 'share.sc7b', 'share.sc7c', 'share.sc7d'], extra: [
            // 没开同步：网址里的仓库只是个例子，不给复制（复制了也传不进去）
            copyRow(t('share.c.url'), url, 'shr-c-url', repo ? {} : { copy: false, shown: h('span', null, url, h('span.shr-ph', null, ' ' + t('share.c.urlOff'))) }),
            copyRow(t('share.c.authName'), 'Authorization', 'shr-c-auth'),
            copyRow(t('share.c.authValue'), 'Bearer ', 'shr-c-bearer', { copy: false, shown: h('span', null, 'Bearer ', h('span.shr-var', null, t('share.c.tokenVar'))) }),
            copyRow(t('share.c.acceptName'), 'Accept', 'shr-c-accept'),
            copyRow(t('share.c.acceptValue'), 'application/vnd.github+json', 'shr-c-accept-v'),
            copyRow(t('share.c.message'), 'message', 'shr-c-message'),
            copyRow(t('share.c.messageValue'), 'PickNest', 'shr-c-message-v'),
            copyRow(t('share.c.content'), 'content', 'shr-c-content')] }),
          step('share.sc8', { sub: ['share.sc8a', 'share.sc8b', 'share.sc8c', 'share.sc8d'] }),
          step('share.sc9', { sub: ['share.sc9a', 'share.sc9b', 'share.sc9c'], extra: [
            copyRow(t('share.c.commit'), 'commit', 'shr-c-commit'),
            copyRow(t('share.c.errKey'), 'message', 'shr-c-errkey')] }),
          step('share.sc10')))),
    h('section.set-sec.shr-sec', null, h('h2.group-h', null, t('share.testH')),
      h('div.card', null, h('ol.sy-steps.shr-steps', null, step('share.test1'), step('share.test2'), step('share.test3')))),
    h('section.set-sec.shr-sec', null, h('h2.group-h', null, t('share.safeH')),
      h('ul.group-foot.sy-notes', null, ['share.safe1', 'share.safe2', 'share.safe3', 'share.safe4'].map(k => h('li', null, t(k))))),
  ].filter(Boolean));
  drawCheck();
  if (ctx.on) ctx.on('inbox', drawCheck);
  return { onChange() {}, cleanup() { dead = true; } };
}
