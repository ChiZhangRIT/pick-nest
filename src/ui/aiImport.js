// AI 导入食谱的面板（第 17 步，「食谱」页右上角「AI 导入」）：贴文字（小红书文案、网页上复制的；贴的只是分享出来的那一句的，链接从里面取：core 的 checkInput）、选截图（几张都行，
// 相册或拍照：<input type=file accept=image/* multiple>，一张张压成长边 1600 px 的 JPEG（ui/photo.js 的 encodePhoto，重新编码，照片的 EXIF 不带过去），
// 下面一排缩略图、每张能去掉）、贴链接（让 OpenAI 用网页搜索去读）——可以一起发。「开始识别」交给 core/aiImport.js 的 importRecipe：
// 进行中写「正在识别…」，「停下」中断（AbortController；90 秒还没好自己停）；没填 key 只说一句、给「去设置」；离线先说离线，不发。
// 好了：面板关掉，结果（aiDraft：编辑页的工作副本）和 AI 说的拿不准的地方交给 onDraft（「食谱」页打开新建食谱的编辑页，什么也不自动保存）。
// 出错（key 不对、额度、型号、超时、不是食谱……）写在面板里，贴的东西都不丢。
// 贴的字、截图、链接记在这次打开 App 期间（kept，不存进本机存储：截图是图片，key 以外的东西也没必要留）：关了面板、从编辑页「取消」回来再打开都还在；
// 导入的食谱保存了（编辑页调 clearImport）才清掉。编辑页「用导入的截图当成品图」用的是导入那一次发出去的截图（importShots）。
// 每次导入好了给一个记号（id，跟着草稿的 ai 一起存）：编辑页只拿、只清这个记号的——上次没保存的草稿不会拿到这次新贴的截图，保存它也不会清掉这次贴的东西。
// 发之前先问（不白花一次钱）：导入的会换掉一份没保存的新食谱，或者要放弃正开着的编辑页（双栏右栏）的修改（pending）；问过的换页时不再问一遍。
import { h, icon } from './dom.js';
import { t } from '../i18n.js';
import { field } from './form.js';
import { aiSettings, checkInput, importRecipe, aiDraft, blobToDataUrl, errorMessage, AiError, AI_MAX_IMAGES } from '../core/aiImport.js';
import { newId } from '../core/store.js';
import { encodePhoto as realEncode, blobUrls } from './photo.js';

/** @typedef {{ id: number, blob: Blob, w: number, h: number }} Shot */
/** @type {{ text: string, url: string, shots: Shot[], from: string }} from：这些是哪一次导入发出去的（之后改过、清空过就是 ''） */
const kept = { text: '', url: '', shots: [], from: '' };
/** 上一次导入好了发出去的截图（编辑页按记号拿） */
let last = { id: '', shots: /** @type {Shot[]} */ ([]) };
let shotSeq = 0;
const edited = () => { kept.from = ''; };
/** 记号是 id 的那次导入发的截图（编辑页「用导入的截图当成品图」）；不是最近这一次的（App 关掉过、又导入了别的）→ [] @param {string} id */
export const importShots = (id) => (id && id === last.id ? last.shots.slice() : []);
/**
 * 记号是 id 的那次导入的食谱保存了：面板里贴的东西还是那一次发的（之后没改过）才清掉，那次的截图也不用再留着。
 * 不给 id = 全清掉（测试用）
 * @param {string} [id]
 */
export function clearImport(id) {
  const all = id === undefined;
  if (all || (id && kept.from === id)) Object.assign(kept, { text: '', url: '', shots: [], from: '' });
  if (all || (id && last.id === id)) last = { id: '', shots: [] };
}

/** 有链接的出错可以直接去设置改的：key、型号、权限、额度 */
const SETTINGS_ERRS = ['noKey', 'auth', 'scope', 'forbidden', 'quota', 'model'];

/**
 * aiImportSheet(ctx, { onDraft, pending, deps })：onDraft(w, { warnings, more, id }, agreed)，agreed：发之前问过、用户说了换掉 / 放弃；
 * pending()：导入的结果会换掉什么，先问——'draft' 一份没保存的新食谱、'edits' 正开着的编辑页没保存的修改、null 不用问。
 * deps 测试用：fetch（假的 OpenAI）、encodePhoto（不用浏览器解码）、online()、timeoutMs
 * @param {any} ctx
 * @param {{ onDraft: (w: any, ai: { warnings: string[], more: number, id: string }, agreed: boolean) => void, pending?: () => 'draft' | 'edits' | null,
 *   deps?: { fetch?: any, encodePhoto?: (f: Blob) => Promise<{ blob: Blob, w: number, h: number }>, online?: () => boolean, timeoutMs?: number } }} o
 */
export function aiImportSheet(ctx, { onDraft, pending = () => null, deps = {} }) {
  const fetchFn = deps.fetch || ((/** @type {any[]} */ ...a) => globalThis.fetch(...a));
  const encode = deps.encodePhoto || realEncode;
  const online = deps.online || (() => !globalThis.navigator || globalThis.navigator.onLine !== false);
  const cfg = aiSettings(ctx.local);
  const urls = blobUrls();
  let closed = false, running = false, busy = 0;
  /** @type {AbortController | null} */
  let ctl = null;

  if (!cfg.key) {
    // 没填 key：只说一句、给「去设置」（贴了也发不出去，免得贴完了才知道）
    const s = ctx.sheet(h('div.form.ai-nokey', null,
      h('p.ai-nokey-msg', null, t('ai.noKey')),
      h('p.f-help', null, t('ai.privacy2'))), {
      title: t('ai.importTitle'), cls: 'ai-sheet',
      foot: [h('button.btn', { type: 'button', dataset: { fid: 'ai-close' }, onclick: () => s.close() }, t('common.close')),
        h('button.btn.primary', { type: 'button', dataset: { fid: 'ai-settings' }, onclick: () => { s.close(); ctx.navigate('/settings/ai'); } }, t('ai.goSettings'))],
      onClose: () => urls.revoke(),
    });
    return s;
  }

  const ta = h('textarea.f-in.ai-text', { rows: 6, value: kept.text, placeholder: t('ai.textPh'), maxlength: 40000, dataset: { fid: 'ai-text' },
    oninput: () => { kept.text = ta.value; edited(); clearErr(); } });
  const fileIn = h('input', { type: 'file', accept: 'image/*', multiple: true, hidden: true, dataset: { fid: 'ai-file' },
    onchange: (e) => { const files = [...(e.target.files || [])]; e.target.value = ''; if (files.length) addFiles(files); } });
  const shotList = h('ul.ai-shots');
  const addBtn = h('button.btn.ai-add', { type: 'button', dataset: { fid: 'ai-add' }, onclick: () => fileIn.click() }, icon('photo'), t('ai.shotsAdd'));
  const shotMsg = h('p.small.muted.ai-shot-msg', { role: 'status' });
  const shotsBox = h('div.ai-shot-box', { role: 'group' }, shotList, addBtn, shotMsg, fileIn);
  const urlIn = h('input.f-in.ai-url', { type: 'url', value: kept.url, placeholder: t('ai.urlPh'), inputmode: 'url', autocomplete: 'off', autocapitalize: 'off', autocorrect: 'off',
    spellcheck: 'false', enterkeyhint: 'go', dataset: { fid: 'ai-url' }, oninput: () => { kept.url = urlIn.value; edited(); clearErr(); },
    onkeydown: (e) => { if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); urlIn.blur(); } } });
  const status = h('p.ai-status', { role: 'status' });
  const err = h('div.ai-err', { role: 'alert', hidden: true });
  const clearBtn = h('button.link-btn.ai-clear', { type: 'button', dataset: { fid: 'ai-clear' }, onclick: () => clearAll() }, t('ai.clear'));
  const sendNote = h('p.f-help.ai-send', null, t('ai.sendNote', { name: cfg.model }));
  const left = h('button.btn', { type: 'button', dataset: { fid: 'ai-cancel' }, onclick: () => (running ? stop() : s.tryClose()) }, t('common.close'));
  const go = h('button.btn.primary', { type: 'button', dataset: { fid: 'ai-go' }, onclick: () => run() }, t('ai.go'));
  const s = ctx.sheet(h('div.form.ai-form', null,
    field(t('ai.text'), ta),
    field(t('ai.shots'), shotsBox, { help: t('ai.shotsHelp', { n: AI_MAX_IMAGES }) }),
    field(t('ai.url'), urlIn, { help: t('ai.urlHelp') }),
    h('div.ai-foot-line', null, sendNote, clearBtn),
    status, err), {
    title: t('ai.importTitle'), cls: 'ai-sheet',
    foot: [left, go],
    // 识别中关掉面板（✕、Esc、点外面）= 停下；贴的东西留着，下次打开还在
    beforeClose: () => { if (running) stop(); return true; },
    onClose: () => { closed = true; if (ctl) ctl.abort(); urls.revoke(); },
  });

  function drawShots() {
    const n = kept.shots.length;
    shotList.hidden = !n;
    shotList.replaceChildren(...kept.shots.map((sh, i) => h('li.ai-shot', null,
      h('img', { src: urls.url(sh.blob), alt: t('ai.shotAlt', { n: i + 1 }), width: sh.w, height: sh.h, decoding: 'async' }),
      h('button.icon-btn.ai-shot-x', { type: 'button', disabled: running, 'aria-label': t('ai.shotRemove', { n: i + 1 }), dataset: { fid: 'ai-x-' + sh.id },
        onclick: () => removeShot(sh) }, icon('x')))));
    addBtn.disabled = running || busy > 0 || n >= AI_MAX_IMAGES;
    paint();
  }
  /** 一张张压缩（一起压 iPhone 的内存吃不消），压好一张显示一张；打不开的数一下、最后说一句 */
  async function addFiles(files) {
    const room = AI_MAX_IMAGES - kept.shots.length;
    const take = files.slice(0, Math.max(0, room));
    let bad = 0;
    busy++;
    shotMsg.textContent = t('ai.shotsBusy');
    drawShots();
    for (const f of take) {
      try {
        const out = await encode(f);
        if (closed) break;
        kept.shots.push({ id: ++shotSeq, blob: out.blob, w: out.w, h: out.h });
        edited();
      } catch (e) { bad++; }
      if (!closed) drawShots();
    }
    busy--;
    if (closed) return;
    shotMsg.textContent = [bad ? t('ai.shotsBad', { n: bad }) : '', files.length > take.length ? t('ai.shotsFull', { n: AI_MAX_IMAGES }) : ''].filter(Boolean).join(' ');
    drawShots();
    clearErr();
    addBtn.focus({ preventScroll: true });
  }
  function removeShot(sh) {
    const i = kept.shots.indexOf(sh);
    if (i < 0 || running) return;
    kept.shots.splice(i, 1);
    edited();
    shotMsg.textContent = '';
    drawShots();
    // 焦点给顶上来的那一张的 ×（没有了给「选截图」）
    const next = kept.shots[Math.min(i, kept.shots.length - 1)];
    const el = next ? shotList.querySelector(`[data-fid="ai-x-${next.id}"]`) : addBtn;
    if (el) el.focus({ preventScroll: true });
  }
  /** 「清空」：只清面板里贴的（上一次导入的截图编辑页可能还要用，保存那道菜时才清） */
  function clearAll() {
    Object.assign(kept, { text: '', url: '', shots: [], from: '' });
    ta.value = ''; urlIn.value = ''; shotMsg.textContent = '';
    clearErr();
    drawShots();
    ta.focus();
  }
  /** 进行中：输入框、截图都不能动，「开始识别」变灰，左边的按钮是「停下」 */
  function paint() {
    ta.disabled = running; urlIn.disabled = running;
    go.setAttribute('aria-disabled', String(running || busy > 0));
    left.textContent = running ? t('ai.stop') : t('common.close');
    clearBtn.hidden = running || !(kept.text.trim() || kept.url.trim() || kept.shots.length);
    status.textContent = running ? t('ai.running') : '';
    status.classList.toggle('on', running);
  }
  function clearErr() { err.hidden = true; err.replaceChildren(); }
  // 出错、「正在识别…」写在面板最下面：手机上截图一多就在屏幕外面（还被底下的按钮挡着），滚到看得见（焦点照样给按钮，见 run）
  const reveal = (/** @type {any} */ el) => { if (typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'nearest' }); };
  /** 出错写在面板里：一句人话；不是食谱的写上 AI 说的为什么；key、型号这类给「去设置」 */
  function showErr(e) {
    const code = e instanceof AiError ? e.code : 'unknown';
    const why = e instanceof AiError && Array.isArray(e.vars.warnings) ? e.vars.warnings : [];
    err.replaceChildren(...[
      h('p.f-err', null, errorMessage(e, t, cfg.model)),
      why.length ? h('ul.ai-why', null, why.map(x => h('li', null, x))) : null,
      SETTINGS_ERRS.includes(code) ? h('button.link-btn.ai-go-set', { type: 'button', dataset: { fid: 'ai-go-set' }, onclick: () => { s.close(); ctx.navigate('/settings/ai'); } }, t('ai.goSettings')) : null,
    ].filter(Boolean));
    err.hidden = false;
    reveal(err);
  }
  function stop() { if (ctl) ctl.abort(); }

  async function run() {
    if (running || busy > 0) return;
    clearErr();
    const c = checkInput({ text: ta.value, images: kept.shots, url: urlIn.value });
    if (c.error) {
      showErr(new AiError(c.error));
      (c.error === 'badUrl' ? urlIn : ta).focus();
      return;
    }
    if (!online()) { showErr(new AiError('offline')); return; }
    // 已经有一份没保存的新食谱（编辑页随手另存的草稿）：导入的会换掉它，先问（发之前问：不白花一次钱）
    // 或者要放弃正开着的编辑页（双栏右栏）没保存的修改：导入好了再问的话，点「继续编辑」结果就没了
    const what = pending();
    if (what &&!(await ctx.confirm(what === 'edits' ? { message: t('ai.discardEditsQ'), confirmLabel: t('ai.discardEdits'), danger: true }
      : { message: t('ai.replaceDraftQ'), confirmLabel: t('ai.replaceDraft'), danger: true }))) return;
    if (closed) return;
    running = true;
    ctl = new AbortController();
    drawShots();
    reveal(status);
    try {
      const images = [];
      for (const sh of kept.shots) images.push(await blobToDataUrl(sh.blob));
      const rec = await importRecipe({ key: cfg.key, model: cfg.model, text: c.text, images, url: c.url, lang: ctx.lang(),
        fetch: fetchFn, signal: ctl.signal, online, ...(deps.timeoutMs ? { timeoutMs: deps.timeoutMs } : {}) });
      running = false; ctl = null;
      if (closed) return;
      const w = aiDraft(ctx.state, rec, { url: c.url });
      // 这次发出去的就是现在面板里的（进行中不能改）：记下是哪一次，编辑页按这个记号拿截图、保存了按它清
      const id = newId('ai');
      kept.from = id;
      last = { id, shots: kept.shots.slice() };
      s.close();
      onDraft(w, { warnings: rec.warnings, more: rec.more, id }, !!what);
    } catch (e) {
      running = false; ctl = null;
      if (closed) return;
      drawShots();
      showErr(e);                        // 滚到出错那一块（reveal），焦点给「开始识别」时不再滚
      go.focus({ preventScroll: true });
    }
  }

  drawShots();
  ta.focus();
  return s;
}
