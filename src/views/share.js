// 设置 → 分享到 PickNest（#/settings/share，第 23 步；2026-12-12 起是现成的捷径）。推入的页面（ui/dom.js 的 pushFrame）。从上到下：
//   说明（在别的 App 里点「分享」→「存到 PickNest」进收件匣、点了「AI 导入」才用 AI；为什么要用捷径）；
//   同步没开：先要开（去「多设备同步」），下面什么都没有（捷径用的就是同步的仓库和令牌）；
//   开着：三步加入捷径——① 复制设置码（core/inbox.js 的 shortcutConfig：仓库 + 同步的令牌，只复制、不显示：这一页常被截图）
//     ② 「加入捷径」打开 iCloud 上的捷径（SHORTCUT_URL），下面「没有反应？复制链接」好贴到 Safari 里
//     ③ 捷径问一句（SHORTCUT_QUESTION，照原样引用），长按粘贴设置码；第一次用时 iOS 问的两句（连 api.github.com、通知）；换了令牌、到期了重新复制、重新加入；
//   试一下：去 Safari / 小红书分享一次，回来「检查收件箱」（ctx.inbox.refresh force）和现在有的几则（时间 · 文字 · 几张图），「到「食谱」里看收件箱」；
//     inbox/ 里有认不出名字的文件：说有几个、举一个例子——现在多半是以前手动做的旧捷径写的，删掉它、重新加入（不删那些文件）；
//   安全：捷径里存着同步的令牌、谁拿到捷径都能读写整个仓库、怎么撤销、公开的捷径文件里没有令牌。
// 用户 2026-12-12 定的：不再让人照步骤自己做捷径，也不让人在捷径里改动作、变量、网址；用户要做的最多是点安装、贴一次设置码、答应系统的权限。
// 返回 onChange（什么也不做：数据变了不重画这一页，读到一半不跳）；收件匣变了只换「收件匣」那一块（ctx.on('inbox')）。
import { h, icon, pushFrame, copyText, linkTo } from '../ui/dom.js';
import { t } from '../i18n.js';
import { shareWhen, inboxErrText } from '../ui/inbox.js';
import { shortcutConfig, SHORTCUT_URL, SHORTCUT_QUESTION } from '../core/inbox.js';

/** @param {any} main @param {any} params @param {any} ctx */
export function sharePage(main, params, ctx) {
  const lang = ctx.lang();
  const page = pushFrame(main, ctx, t('share.title'), { cls: 'set shr' });
  const sync = ctx.sync ? ctx.sync.status() : { on: false };
  const cfg = sync.on && ctx.local ? ctx.local.sync : null;
  const repo = shortcutConfig(cfg) ? String(cfg.repo) : '';
  let dead = false;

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
    // 名字不对的文件：现成的捷径不会写错，多半是以前手动做的那一个（还在分享表单里）。不认、不删，说一声换掉它
    const stray = st.stray || [];
    if (stray.length) {
      kids.push(h('div.shr-stray', { role: 'note' },
        h('p.small', null, t('share.stray', { n: stray.length, ex: stray[0] })),
        h('ul.shr-sub', null, ['share.stray1', 'share.stray2'].map(k => h('li', null, t(k))))));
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

  // ---------- 三步加入捷径 ----------
  /** ① 复制设置码：点的时候再读本机的同步设置（这一页开着时换过令牌的，复制的是新的）；令牌不进页面，只进剪贴板 */
  async function copyConfig() {
    const code = shortcutConfig(ctx.local ? ctx.local.sync : null);
    const ok = !!code && await copyText(code);
    if (!dead) ctx.toast(ok ? t('share.cfgCopied') : t('sync.copyFail'), { ms: 7000 });
  }
  /** 「加入捷径」没反应时（主屏幕 App 里打开的小浏览器没接住）：复制 iCloud 链接，用户贴到 Safari 里打开 */
  async function copyLink() {
    const ok = await copyText(SHORTCUT_URL);
    if (!dead) ctx.toast(ok ? t('share.linkCopied') : t('sync.copyFail'), { ms: 7000 });
  }
  /** 一步：左边圆的数字（读屏不念：ol 自己会说第几项），右边这一步的东西 @param {number} n @param {any[]} kids */
  const step = (n, kids) => h('li.shr-step', null, h('span.shr-num', { 'aria-hidden': 'true' }, String(n)), h('div.shr-step-body', null, ...kids));
  const install = () => h('section.set-sec.shr-sec', null, h('h2.group-h', null, t('share.setupH')),
    h('div.card.shr-install-card', null,
      h('ol.shr-install', null,
        // 先加捷径、再复制设置码：设置码第一次分享时才贴（从 iCloud 链接加的捷径不带安装时的问题），复制了马上就去分享，剪贴板不会先被别的盖掉
        step(1, [
          // iCloud 的链接：「快捷指令」App 接过去显示「添加快捷指令」（新的一页：主屏幕 App 里就地打开回不来）
          h('a.btn.primary.block.shr-big', { href: SHORTCUT_URL, target: '_blank', rel: 'noopener', dataset: { fid: 'shr-install' } }, icon('plus'), h('span', null, t('share.install'))),
          h('button.link-btn.shr-fallback', { type: 'button', dataset: { fid: 'shr-copy-link' }, onclick: copyLink }, t('share.fallback'))]),
        step(2, [
          h('button.btn.primary.block.shr-big', { type: 'button', dataset: { fid: 'shr-copy-cfg' }, onclick: copyConfig }, icon('copy'), h('span', null, t('share.copyCfg'))),
          h('p.small.shr-warn', null, t('share.cfgWarn', { repo }))]),
        step(3, [
          h('p.shr-step-text', null, t('share.step3')),
          // 捷径里写的那一句，照原样（繁體字，不经过 t()）：看到的和这里的一样才认得出
          h('p.shr-quote', { lang: 'zh-Hant-TW' }, SHORTCUT_QUESTION),
          h('p.shr-step-text', null, t('share.step3b')),
          h('p.small.muted', null, t('share.firstRun'))])),
      h('p.small.shr-renew', null, t('share.renew'))));

  // append 会把 null 写成字「null」（只有 h() 跳过 null）：没开同步时下面那几块都没有
  page.append(...[
    h('p.sy-lead.shr-lead', null, t('share.lead')),
    h('p.sy-lead.shr-lead', null, t('share.how')),
    repo ? null : h('div.card.shr-nosync', null, h('p', null, t('share.needSync')),
      h('a.btn.primary', { href: '#/settings/sync', onclick: linkTo(ctx, '/settings/sync'), dataset: { fid: 'shr-sync' } }, t('share.goSync'))),
    repo ? install() : null,
    repo ? h('section.set-sec.shr-sec', null, h('h2.group-h', null, t('share.testH')),
      h('div.card.shr-check-card', null, h('p.shr-test', null, t('share.test')), checkBtn, checkOut)) : null,
    repo ? h('section.set-sec.shr-sec', null, h('h2.group-h', null, t('share.safeH')),
      h('ul.group-foot.sy-notes', null, ['share.safe1', 'share.safe2', 'share.safe3', 'share.safe4'].map(k => h('li', null, t(k))))) : null,
  ].filter(Boolean));
  drawCheck();
  if (ctx.on) ctx.on('inbox', drawCheck);
  return { onChange() {}, cleanup() { dead = true; } };
}
