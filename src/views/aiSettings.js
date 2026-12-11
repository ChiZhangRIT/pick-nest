// 设置 → AI 导入（#/settings/ai，第 17 步）。推入的页面（ui/dom.js 的 pushFrame）。从上到下：
//   一句说明；OpenAI API key（密码框，「显示」/「隐藏」，写完（离开输入框、回车）就存，存上了说「已保存在这台设备上」；「删除 key」先问）；
//   型号（「准」「便宜」「自己写」分段；下面一句说用的是哪个 id；「自己写」时一个输入框，写完就存；「从账户里挑」列出这个 key 能用的型号（GET /v1/models），
//   点一个就是「自己写」的那个；「试一下」问一下 key 和型号能不能用（GET /v1/models/<id>，不花钱），结果写在下面）；会发什么（发给谁、花谁的钱、设花费上限、要核对；
//   第 19 步：记饮食的 AI 估算用的也是这个 key 和型号，什么时候发、发什么、照片不存；第 24 步：视频导入发的是抽出来的画面和声音、大概花多少、最长 15 分钟）。
// key 只进本机设置 picknest.local.ai（ctx.setLocal(aiPatch(…))）：不进数据、不同步、不进备份、不进同步码；页面上只在密码框里，不在别处写出来（截图里也不会有）。
// 本机存储是这个网址（chizhangrit.github.io，下面还有别的网页 App）共用的：别的网页读得到 key，所以 key 下面建议受限的 key、设花费上限（ai.keySafe），
// 不说「别人拿不到」。这一页上的出错（「试一下」「从账户里挑」）用 errorMessage 的 onSettings：说「在上面改」，不叫人「去设置」。
// 本机设置改了不通知页面：这一页自己改了就自己更新。返回 onChange（什么也不做）：别的设备同步来的数据不重画这一页，打了一半的 key 不被冲掉。
import { h, pushFrame } from '../ui/dom.js';
import { t } from '../i18n.js';
import { field, showErr, onEnter } from '../ui/form.js';
import { aiSettings, aiPatch, keyProblem, modelProblem, listModels, checkModel, errorMessage, AI_PRESETS, AI_PRESET_KEYS } from '../core/aiImport.js';

/**
 * @param {any} main @param {any} params @param {any} ctx
 * @param {{ fetch?: any, online?: () => boolean }} [deps]  测试用：假的 OpenAI
 */
export function aiPage(main, params, ctx, deps = {}) {
  const fetchFn = deps.fetch || ((/** @type {any[]} */ ...a) => globalThis.fetch(...a));
  const online = deps.online || (() => !globalThis.navigator || globalThis.navigator.onLine !== false);
  const page = pushFrame(main, ctx, t('ai.title'), { cls: 'aiset' });
  let cfg = aiSettings(ctx.local);
  let dead = false;
  /** @type {AbortController | null} 正在「试一下」/ 列型号的那个请求（离开这一页时停掉） */
  let ctl = null;
  const save = (patch) => { ctx.setLocal(aiPatch(ctx.local, patch)); cfg = aiSettings(ctx.local); };

  // ---------- key ----------
  const keyIn = h('input.f-in.ai-key', { type: 'password', value: cfg.key, placeholder: t('ai.keyPh'), autocomplete: 'off', autocapitalize: 'off', autocorrect: 'off',
    spellcheck: 'false', enterkeyhint: 'done', dataset: { fid: 'ai-key' },
    onkeydown: onEnter(() => keyIn.blur()), onchange: () => commitKey(), oninput: () => { showErr(keyRow, null); keyStatus.textContent = ''; } });
  // 「显示」：看一眼贴得对不对（密码框里看不出多贴了一个空格、少了一截）
  const eye = h('button.btn.small.ai-eye', { type: 'button', 'aria-pressed': 'false', 'aria-label': t('ai.keyShowLabel'), dataset: { fid: 'ai-eye' }, onclick: () => {
    const show = keyIn.getAttribute('type') === 'password';
    keyIn.setAttribute('type', show ? 'text' : 'password');
    eye.setAttribute('aria-pressed', String(show));
    eye.textContent = t(show ? 'ai.keyHide' : 'ai.keyShow');
  } }, t('ai.keyShow'));
  const keyRow = field(t('ai.key'), keyIn, { wrap: h('div.ai-key-wrap', null, keyIn, eye), help: t('ai.keyHelp') });
  const keyStatus = h('p.small.muted.ai-key-status', { role: 'status' });
  const delBtn = h('button.btn.danger.ai-del', { type: 'button', dataset: { fid: 'ai-del' }, onclick: () => deleteKey() }, t('ai.keyDelete'));
  function paintKey(said = '') {
    keyStatus.textContent = said || (cfg.key ? t('ai.keySaved') : t('ai.keyNone'));
    delBtn.hidden = !cfg.key;
  }
  /** 写完了（change）：空着 = 删掉；像不像 OpenAI 的 key 先查一下，不像的不存（标在下面） */
  function commitKey() {
    const v = keyIn.value.trim();
    if (v === cfg.key) { keyIn.value = v; return; }
    if (v) { const p = keyProblem(v); if (p) { showErr(keyRow, p); return; } }
    showErr(keyRow, null);
    save({ key: v });
    keyIn.value = v;
    testOut.textContent = '';
    paintKey(v ? t('ai.keySaved') : t('ai.keyDeleted'));
  }
  async function deleteKey() {
    if (!(await ctx.confirm({ message: t('ai.keyDeleteQ'), confirmLabel: t('common.delete'), danger: true })) || dead) return;
    save({ key: '' });
    keyIn.value = '';
    showErr(keyRow, null);
    testOut.textContent = '';
    paintKey(t('ai.keyDeleted'));
    keyIn.focus();
  }

  // ---------- 型号 ----------
  const segBtns = AI_PRESET_KEYS.map(p => h('button', { type: 'button', dataset: { fid: 'ai-preset-' + p }, onclick: () => choose(p) }, t('ai.preset.' + p)));
  const seg = h('div.seg.ai-seg', { role: 'group', 'aria-label': t('ai.modelH') }, segBtns);
  const about = h('p.f-help.ai-about');
  const modelIn = h('input.f-in.ai-model', { type: 'text', value: cfg.model, placeholder: AI_PRESETS.accurate, autocomplete: 'off', autocapitalize: 'off', autocorrect: 'off',
    spellcheck: 'false', enterkeyhint: 'done', maxlength: 100, dataset: { fid: 'ai-model' },
    onkeydown: onEnter(() => modelIn.blur()), onchange: () => commitModel(), oninput: () => { showErr(modelRow, null); testOut.textContent = ''; } });
  const modelRow = field(t('ai.model'), modelIn, { help: t('ai.modelHelp') });
  const pickBtn = h('button.link-btn.ai-pick', { type: 'button', dataset: { fid: 'ai-pick' }, onclick: () => pickSheet() }, t('ai.pick'));
  function paintModel() {
    segBtns.forEach((b, i) => { const on = AI_PRESET_KEYS[i] === cfg.preset; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); });
    about.textContent = t('ai.presetAbout.' + cfg.preset, { name: cfg.model });
    modelRow.hidden = cfg.preset !== 'custom';
    if (document.activeElement !== modelIn) modelIn.value = cfg.model;
  }
  /** 换预设：「自己写」接着上次写的（没写过的从现在用的那个开始改） */
  function choose(p) {
    if (p === cfg.preset) return;
    save(p === 'custom' ? { preset: 'custom', model: cfg.model } : { preset: p });
    testOut.textContent = '';
    paintModel();
    if (p === 'custom') modelIn.focus();
  }
  function commitModel() {
    const v = modelIn.value.trim();
    const p = modelProblem(v);
    if (p) { showErr(modelRow, p); return; }
    showErr(modelRow, null);
    save({ preset: 'custom', model: v });
    paintModel();
  }

  /** 「从账户里挑」：列出这个 key 能用的（只列能导入食谱的），点一个就用它 */
  function pickSheet() {
    if (!cfg.key) { testOut.textContent = t('ai.errSet.noKey'); testOut.classList.add('f-err'); return; }
    const c = new AbortController();
    const body = h('div.ai-pick-body', null, h('p.small.muted', { role: 'status' }, t('ai.pickLoading')));
    const sh = ctx.sheet(body, { title: t('ai.pickTitle'), cls: 'ai-pick-sheet', onClose: () => c.abort() });
    listModels({ key: cfg.key, fetch: fetchFn, signal: c.signal, online }).then((ids) => {
      if (c.signal.aborted) return;
      if (!ids.length) { body.replaceChildren(h('p.small.muted', { role: 'status' }, t('ai.pickNone'))); return; }
      body.replaceChildren(h('p.f-help.ai-pick-help', null, t('ai.pickHelp')),
        h('div.group.ai-pick-list', { role: 'list' }, ids.map(id => h('button.group-row.ai-pick-row', { type: 'button', role: 'listitem', 'aria-current': id === cfg.model ? 'true' : null, dataset: { fid: 'ai-pick-' + id },
          onclick: () => { save({ preset: 'custom', model: id }); sh.close(); testOut.textContent = ''; paintModel(); modelIn.focus(); } },
          h('span.ai-pick-id', null, id), id === cfg.model ? h('span.tag', null, t('ai.pickCurrent')) : null))));
      const first = body.querySelector('.ai-pick-row');
      if (first) first.focus({ preventScroll: true });
    }).catch((e) => {
      if (c.signal.aborted) return;          // 面板关了
      body.replaceChildren(h('p.f-err', { role: 'alert' }, errorMessage(e, t, cfg.model, { onSettings: true })));
    });
  }

  // ---------- 试一下 ----------
  const testBtn = h('button.btn.ai-test', { type: 'button', dataset: { fid: 'ai-test' }, onclick: () => test() }, t('ai.test'));
  const testOut = h('p.small.ai-test-out', { role: 'status' });
  async function test() {
    if (ctl) return;
    if (!cfg.key) { testOut.textContent = t('ai.errSet.noKey'); testOut.classList.add('f-err'); return; }
    testOut.classList.remove('f-err', 'ai-ok');
    testOut.textContent = t('ai.testing');
    testBtn.disabled = true;
    ctl = new AbortController();
    const model = cfg.model;
    let msg, ok = false;
    try { await checkModel({ key: cfg.key, model, fetch: fetchFn, signal: ctl.signal, online }); msg = t('ai.testOk', { name: model }); ok = true; }
    catch (e) { msg = errorMessage(e, t, model, { onSettings: true }); }
    ctl = null;
    if (dead) return;
    testBtn.disabled = false;
    testOut.textContent = msg;
    testOut.classList.toggle('ai-ok', ok);
    testOut.classList.toggle('f-err', !ok);
  }

  page.append(
    h('p.sy-lead.ai-lead', null, t('ai.lead')),
    h('section.set-sec.ai-sec', null, h('h2.group-h', null, t('ai.keyH')),
      h('div.form.ai-key-form', null, keyRow, keyStatus, delBtn, h('p.f-help.ai-key-safe', null, t('ai.keySafe')))),
    h('section.set-sec.ai-sec', null, h('h2.group-h', null, t('ai.modelH')),
      h('div.form.ai-model-form', null, seg, about, modelRow, pickBtn,
        h('div.ai-test-row', null, testBtn, h('p.f-help', null, t('ai.testHelp'))), testOut)),
    h('section.set-sec.ai-sec', null, h('h2.group-h', null, t('ai.privacyH')),
      h('div.card.ai-privacy', null, ['ai.privacy1', 'ai.privacyVideo', 'ai.privacy2', 'ai.privacy3', 'ai.privacy4', 'ai.privacyFood'].map(k => h('p.small', null, t(k))))));
  paintKey();
  paintModel();
  return {
    onChange() {},
    cleanup() { dead = true; if (ctl) ctl.abort(); },
  };
}
