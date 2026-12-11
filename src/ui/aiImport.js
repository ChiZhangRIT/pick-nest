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
// 第 23 步：从收件匣（ui/inbox.js）点「AI 导入」打开的（from）：一开始就填好那一则分享的字、链接（core/inbox.js 的 importInput），图照选截图一样压一遍
// （长边 1600 的 JPEG、重新编码，EXIF 不带）；上面一条说是哪一则、截掉了什么。这些是这一则自己的，不进 kept（不冲掉之前贴了一半的）。
// 识别好了交给编辑页的 ai 多一个 share（那一则的 id，跟着草稿存）：食谱保存了编辑页才删收件匣里的文件，点「关闭」、编辑页「取消」它就还在。
// 点了「清空」就不再是那一则了（上面那一条也收起来）：清空以后贴的是别的菜，保存它不能把那一则删掉。
// 第 24 步视频导入：截图下面「选视频」（<input type=file accept=video/*>：iPhone 上是「照片」里的视频、拍一段、「文件」；抖音、小红书的视频先存到「照片」）。
// 选好了先读一下（ui/video.js 的 probe）：一张小封面、时长、大小，「换一个」「去掉」；读不出来、超过 15 分钟的当场说，不收。
// 「开始识别」时一步步来，每一步写在进度那一行（role=status），「停下」哪一步都能停：
//   1. 读画面（frameTimes 的那几个时刻，去掉差不多一样的：core/aiVideo.js）——一张也读不出来是格式不支持，说清楚（换个格式、或者截图），不发
//   2. 读声音（MP4 / MOV 里的 AAC 一段段拆出来解成 16 kHz 单声道，ui/video.js）——没有音轨、读不了的格式、解不出来：只看画面；
//      解出来比应有的短：「旁白只读出了前 x」；都写在结果的拿不准里
//   3. 旁白转文字（每 2 分钟一段，最多两段同时；转不成的也只看画面，写一句）
// 读过的画面、解好的声音、转好的旁白记在这一段视频上（videoCache）：后面哪一步出了错再点「开始识别」，不再读、不再花钱转一遍
//   4. 和贴的文字、截图、链接一起交给 importRecipe（有视频时链接只是补充）
// 抽出来的画面和截图一样能在编辑页挑一张当成品图（importShots：带着 at，视频里的第几秒）。视频文件只在这台设备上读，画面、声音、转出来的字
// 只在这一次导入期间留在内存里（选的视频本身和贴的字一样记在这次打开 App 期间的 kept 里），什么都不存进本机存储、不进数据。
// 测试用 deps.videoKit（和 ui/video.js 的 videoKit 一样的接口）。
import { h, icon } from './dom.js';
import { t } from '../i18n.js';
import { field } from './form.js';
import { aiSettings, checkInput, importRecipe, aiDraft, blobToDataUrl, errorMessage, fmtClock, AiError, AI_MAX_IMAGES, AI_MAX_TEXT } from '../core/aiImport.js';
import { frameTimes, dedupeFrames, speechParts, transcribeNarration, videoProblem, audioSkip, audioShortfall, narrationNote, untilAbort,
  AI_VIDEO_MAX_S, AI_TRANSCRIBE_MODEL } from '../core/aiVideo.js';
import { fmtBytes } from '../core/photo.js';
import { newId } from '../core/store.js';
import { encodePhoto as realEncode, blobUrls } from './photo.js';
import { videoKit } from './video.js';

/** at：视频里的第几秒（第 24 步抽出来的画面；截图没有） @typedef {{ id: number, blob: Blob, w: number, h: number, at?: number }} Shot */
/**
 * 选好的视频（只在内存里）：file 是选的那个文件，poster 是面板上的小封面，hasAudio 不知道的是 null，audio 是 moov 里看出来的声音（aac / other / none，不知道 null）
 * @typedef {{ file: Blob, name: string, size: number, duration: number, w: number, h: number, hasAudio: boolean | null, audio: 'aac' | 'other' | 'none' | null,
 *   poster: { blob: Blob, w: number, h: number } | null }} PickedVideo
 */
/**
 * 一段视频读过的（readVideo）：画面（给 AI 的 data URL 和能当成品图的）、声音（notes 是结果里要写的几句的键和变量；samples 解好的声音，
 * 旁白都转好了就放掉；parts 切好的段，known 每段转好的字，null 是还没转成）。跟着那一段视频（PickedVideo）：换了、去掉了就没了（WeakMap）
 * @typedef {{ frames: { images: Array<{ at: number, image: string }>, shots: Shot[] } | null,
 *   sound: { notes: Array<[string, Record<string, any>?]>, samples: Float32Array | null, rate: number, parts: Array<{ start: number, end: number }>, known: Array<string | null>, decoded: boolean } | null }} VideoCache
 */
/** @type {WeakMap<PickedVideo, VideoCache>} */
const videoCache = new WeakMap();
/**
 * 收件匣里的一则分享（第 23 步）：share 是它的 id，when 是显示的时间；text / url / images 是 core/inbox.js 的 importInput 给的，notes 是截掉了什么
 * @typedef {{ share: string, when: string, text: string, url: string, images: Blob[], notes?: { cut?: boolean, moreImages?: number, skipped?: number, failed?: number } }} FromShare
 */
/** @type {{ text: string, url: string, shots: Shot[], video: PickedVideo | null, from: string }} from：这些是哪一次导入发出去的（之后改过、清空过就是 ''） */
const kept = { text: '', url: '', shots: [], video: null, from: '' };
/** 上一次导入好了发出去的截图、视频里抽出来的画面（编辑页按记号拿） */
let last = { id: '', shots: /** @type {Shot[]} */ ([]) };
let shotSeq = 0;
/** 记号是 id 的那次导入发的截图、视频的画面（编辑页「用导入的截图当成品图」）；不是最近这一次的（App 关掉过、又导入了别的）→ [] @param {string} id */
export const importShots = (id) => (id && id === last.id ? last.shots.slice() : []);
/**
 * 记号是 id 的那次导入的食谱保存了：面板里贴的东西还是那一次发的（之后没改过）才清掉，那次的截图也不用再留着。
 * 不给 id = 全清掉（测试用）
 * @param {string} [id]
 */
export function clearImport(id) {
  const all = id === undefined;
  if (all || (id && kept.from === id)) Object.assign(kept, { text: '', url: '', shots: [], video: null, from: '' });
  if (all || (id && last.id === id)) last = { id: '', shots: [] };
}

/** 有链接的出错可以直接去设置改的：key、型号、权限、额度 */
const SETTINGS_ERRS = ['noKey', 'auth', 'scope', 'sttScope', 'forbidden', 'quota', 'model'];

/**
 * aiImportSheet(ctx, { onDraft, pending, deps })：onDraft(w, { warnings, more, id }, agreed)，agreed：发之前问过、用户说了换掉 / 放弃；
 * pending()：导入的结果会换掉什么，先问——'draft' 一份没保存的新食谱、'edits' 正开着的编辑页没保存的修改、null 不用问。
 * deps 测试用：fetch（假的 OpenAI）、encodePhoto（不用浏览器解码）、online()、timeoutMs（导入食谱和每段语音转文字都用它）、
 * videoKit（假的读视频：和 ui/video.js 的 videoKit 一样的接口）；from：收件匣里的一则分享（第 23 步，见上面的 FromShare）
 * @param {any} ctx
 * @param {{ onDraft: (w: any, ai: { warnings: string[], more: number, id: string, share?: string }, agreed: boolean) => void, pending?: () => 'draft' | 'edits' | null,
 *   deps?: { fetch?: any, encodePhoto?: (f: Blob) => Promise<{ blob: Blob, w: number, h: number }>, online?: () => boolean, timeoutMs?: number, videoKit?: typeof videoKit },
 *   from?: FromShare | null }} o
 */
export function aiImportSheet(ctx, { onDraft, pending = () => null, deps = {}, from = null }) {
  const fetchFn = deps.fetch || ((/** @type {any[]} */ ...a) => globalThis.fetch(...a));
  const encode = deps.encodePhoto || realEncode;
  // 读视频的方法在用的时候才从这个对象上拿（不先拆出来）：截图时在页面里把它换成假的也管用
  const kit = deps.videoKit || videoKit;
  const canVideo = kit.supported();
  const online = deps.online || (() => !globalThis.navigator || globalThis.navigator.onLine !== false);
  const cfg = aiSettings(ctx.local);
  const urls = blobUrls();
  // 面板里贴的东西：平常是这次打开 App 期间记着的（kept）；收件匣来的是这一则自己的（关了就没了，下次从收件匣再打开又是这一则）
  const box = from ? { text: String(from.text || ''), url: String(from.url || ''), shots: /** @type {Shot[]} */ ([]), video: /** @type {PickedVideo | null} */ (null), from: '' } : kept;
  const edited = () => { box.from = ''; };
  let share = from ? String(from.share || '') : '';   // 「清空」以后就不是那一则了
  let closed = false, running = false, busy = 0, videoBusy = false;
  /** @type {AbortController | null} 正在读封面的那一次（关了面板就停） */
  let probeCtl = null;
  /** 进行中的那一步（进度那一行）：null 是还没开始 / 没有视频时的「正在识别…」 @type {{ key: string, vars?: Record<string, any> } | null} */
  let stage = null;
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

  const ta = h('textarea.f-in.ai-text', { rows: 6, value: box.text, placeholder: t('ai.textPh'), maxlength: 40000, dataset: { fid: 'ai-text' },
    oninput: () => { box.text = ta.value; edited(); clearErr(); } });
  const fileIn = h('input', { type: 'file', accept: 'image/*', multiple: true, hidden: true, dataset: { fid: 'ai-file' },
    onchange: (e) => { const files = [...(e.target.files || [])]; e.target.value = ''; if (files.length) addFiles(files); } });
  const shotList = h('ul.ai-shots');
  const addBtn = h('button.btn.ai-add', { type: 'button', dataset: { fid: 'ai-add' }, onclick: () => fileIn.click() }, icon('photo'), t('ai.shotsAdd'));
  const shotMsg = h('p.small.muted.ai-shot-msg', { role: 'status' });
  const shotsBox = h('div.ai-shot-box', { role: 'group' }, shotList, addBtn, shotMsg, fileIn);
  // 视频（第 24 步）：读视频要 <video> 和 canvas，不支持的浏览器（别的 App 里的、测试的假 DOM）不显示这一栏
  const videoIn = h('input', { type: 'file', accept: 'video/*', hidden: true, dataset: { fid: 'ai-video-file' },
    onchange: (e) => { const f = e.target.files && e.target.files[0]; e.target.value = ''; if (f) pickVideo(f); } });
  const videoBox = h('div.ai-video-box', { role: 'group' });
  const videoMsg = h('p.small.muted.ai-video-msg', { role: 'status' });
  const urlIn = h('input.f-in.ai-url', { type: 'url', value: box.url, placeholder: t('ai.urlPh'), inputmode: 'url', autocomplete: 'off', autocapitalize: 'off', autocorrect: 'off',
    spellcheck: 'false', enterkeyhint: 'go', dataset: { fid: 'ai-url' }, oninput: () => { box.url = urlIn.value; edited(); clearErr(); },
    onkeydown: (e) => { if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); urlIn.blur(); } } });
  // 进度：看得见的那一行（每张、每段都跟着数）不念；读屏念旁边那一行，只在换了一步时改（不然读画面时一张念一次）
  const status = h('p.ai-status', { 'aria-hidden': 'true' });
  const statusSr = h('p.sr-only.ai-status-sr', { role: 'status' });
  let srKey = '';
  const err = h('div.ai-err', { role: 'alert', hidden: true });
  const clearBtn = h('button.link-btn.ai-clear', { type: 'button', dataset: { fid: 'ai-clear' }, onclick: () => clearAll() }, t('ai.clear'));
  const sendNote = h('p.f-help.ai-send', null, t('ai.sendNote', { name: cfg.model }));
  const left = h('button.btn', { type: 'button', dataset: { fid: 'ai-cancel' }, onclick: () => (running ? stop() : s.tryClose()) }, t('common.close'));
  const go = h('button.btn.primary', { type: 'button', dataset: { fid: 'ai-go' }, onclick: () => run() }, t('ai.go'));
  // 收件匣来的：上面一条说是哪一则、截掉了什么（字太长、图太多、文件太大），保存了才从收件匣里删
  const notes = from && from.notes ? from.notes : {};
  const fromBox = from ? h('div.card.ai-from', { role: 'note' },
    h('b', null, t('inbox.from', { when: from.when })),
    h('p', null, t('inbox.fromHelp')),
    ...[notes.cut ? t('inbox.cut', { n: AI_MAX_TEXT }) : '', notes.moreImages ? t('inbox.moreShots', { n: notes.moreImages, max: AI_MAX_IMAGES }) : '',
      notes.skipped ? t('inbox.skipped', { n: notes.skipped }) : '', notes.failed ? t('inbox.imgFailed', { n: notes.failed }) : ''].filter(Boolean).map(x => h('p.ai-from-note', null, x))) : null;
  const s = ctx.sheet(h('div.form.ai-form', null,
    fromBox,
    field(t('ai.text'), ta),
    field(t('ai.shots'), shotsBox, { help: t('ai.shotsHelp', { n: AI_MAX_IMAGES }) }),
    // 提醒（videoMsg，读屏会念的那一行）放在 videoBox 外面：videoBox 每次重画都整个换掉，放在里面的话每次都被重新插进去、又念一遍
    canVideo ? field(t('ai.videoH'), videoBox, { wrap: h('div.ai-video-wrap', null, videoBox, videoMsg, videoIn), help: t('ai.videoHelp', { n: AI_VIDEO_MAX_S / 60 }) }) : null,
    field(t('ai.url'), urlIn, { help: t('ai.urlHelp') }),
    h('div.ai-foot-line', null, sendNote, clearBtn),
    status, statusSr, err), {
    title: t('ai.importTitle'), cls: 'ai-sheet',
    foot: [left, go],
    // 识别中关掉面板（✕、Esc、点外面）= 停下；贴的东西留着，下次打开还在
    beforeClose: () => { if (running) stop(); return true; },
    onClose: () => { closed = true; if (ctl) ctl.abort(); if (probeCtl) probeCtl.abort(); urls.revoke(); },
  });

  function drawShots() {
    const n = box.shots.length;
    shotList.hidden = !n;
    shotList.replaceChildren(...box.shots.map((sh, i) => h('li.ai-shot', null,
      h('img', { src: urls.url(sh.blob), alt: t('ai.shotAlt', { n: i + 1 }), width: sh.w, height: sh.h, decoding: 'async' }),
      h('button.icon-btn.ai-shot-x', { type: 'button', disabled: running, 'aria-label': t('ai.shotRemove', { n: i + 1 }), dataset: { fid: 'ai-x-' + sh.id },
        onclick: () => removeShot(sh) }, icon('x')))));
    addBtn.disabled = running || busy > 0 || n >= AI_MAX_IMAGES;
    paint();
  }
  /** 一张张压缩（一起压 iPhone 的内存吃不消），压好一张显示一张；打不开的数一下、最后说一句。focus：压完把焦点给「选截图」（收件匣带来的图不动焦点） */
  async function addFiles(files, { focus = true } = {}) {
    const room = AI_MAX_IMAGES - box.shots.length;
    const take = files.slice(0, Math.max(0, room));
    let bad = 0;
    busy++;
    shotMsg.textContent = t('ai.shotsBusy');
    drawShots();
    for (const f of take) {
      try {
        const out = await encode(f);
        if (closed) break;
        box.shots.push({ id: ++shotSeq, blob: out.blob, w: out.w, h: out.h });
        edited();
      } catch (e) { bad++; }
      if (!closed) drawShots();
    }
    busy--;
    if (closed) return;
    shotMsg.textContent = [bad ? t('ai.shotsBad', { n: bad }) : '', files.length > take.length ? t('ai.shotsFull', { n: AI_MAX_IMAGES }) : ''].filter(Boolean).join(' ');
    drawShots();
    clearErr();
    if (focus) addBtn.focus({ preventScroll: true });
  }
  function removeShot(sh) {
    const i = box.shots.indexOf(sh);
    if (i < 0 || running) return;
    box.shots.splice(i, 1);
    edited();
    shotMsg.textContent = '';
    drawShots();
    // 焦点给顶上来的那一张的 ×（没有了给「选截图」）
    const next = box.shots[Math.min(i, box.shots.length - 1)];
    const el = next ? shotList.querySelector(`[data-fid="ai-x-${next.id}"]`) : addBtn;
    if (el) el.focus({ preventScroll: true });
  }
  // ---------- 视频（第 24 步） ----------
  /** 选好的视频那一块：没选是「选视频」；选了是封面、名字、时长 · 大小（没有音轨、太大只看画面的说一句）、「换一个」「去掉」 */
  function drawVideo() {
    const v = box.video;
    const off = running || videoBusy;
    if (!v) {
      videoBox.replaceChildren(h('button.btn.ai-add.ai-video-add', { type: 'button', disabled: off, dataset: { fid: 'ai-video-add' }, onclick: () => videoIn.click() },
        icon('video'), t('ai.videoAdd')));
      return;
    }
    const skip = audioSkip(v);
    const name = v.name || t('ai.videoUntitled');
    videoBox.replaceChildren(h('div.ai-video', null,
      v.poster ? h('img.ai-video-poster', { src: urls.url(v.poster.blob), alt: '', width: v.poster.w, height: v.poster.h, decoding: 'async' })
        : h('div.ai-video-poster', { 'aria-hidden': 'true' }, icon('video')),
      h('div.ai-video-info', null,
        h('p.ai-video-name', null, name),
        h('p.small.muted.ai-video-meta', null, `${fmtClock(v.duration)} · ${fmtBytes(v.size)}`),
        skip ? h('p.small.ai-video-note', null, t('ai.videoNote.' + skip)) : null),
      h('div.ai-video-acts', null,
        h('button.btn.small', { type: 'button', disabled: off, 'aria-label': t('ai.videoReplaceLabel', { name }), dataset: { fid: 'ai-video-replace' }, onclick: () => videoIn.click() }, t('ai.videoReplace')),
        h('button.btn.small', { type: 'button', disabled: off, 'aria-label': t('ai.videoRemoveLabel', { name }), dataset: { fid: 'ai-video-remove' }, onclick: () => removeVideo() }, t('ai.videoRemove')))));
  }
  /**
   * 选了一段：先读一下（封面、时长、有没有音轨）。读不出来、太长的当场说、不收（已经选着的那一段不动）；
   * 读的时候「开始识别」等着。焦点放回「换一个」（没收的回「选视频」）：按钮重画过了
   * @param {Blob & { name?: string }} file
   */
  async function pickVideo(file) {
    if (running || videoBusy) return;
    videoBusy = true;
    videoMsg.textContent = t('ai.videoReading');
    drawVideo(); paint();
    /** @type {any} */
    let meta = null;
    /** @type {import('../core/aiImport.js').AiCode | null} */
    let problem = null;
    // 关了面板就停下（马上放掉读封面的那个 <video>）
    probeCtl = new AbortController();
    try { meta = await kit.probe(file, { signal: probeCtl.signal }); problem = videoProblem({ ...meta, size: file.size }); } catch (e) { problem = 'videoUnread'; }
    probeCtl = null;
    videoBusy = false;
    if (closed) return;
    if (problem) videoMsg.textContent = problem === 'videoLong' ? t('ai.videoLong', { time: fmtClock(meta.duration), n: AI_VIDEO_MAX_S / 60 })
      : problem === 'videoBig' ? t('ai.videoBig', { size: fmtBytes(file.size) }) : t('ai.err.videoUnread');
    else {
      box.video = { file, name: String(file.name || ''), size: Number(file.size) || 0, duration: meta.duration, w: meta.w, h: meta.h,
        hasAudio: typeof meta.hasAudio === 'boolean' ? meta.hasAudio : null, audio: ['aac', 'other', 'none'].includes(meta.audio) ? meta.audio : null, poster: meta.poster || null };
      edited();
      videoMsg.textContent = '';
    }
    clearErr();
    drawVideo(); paint();
    const el = videoBox.querySelector(`[data-fid="${box.video ? 'ai-video-replace' : 'ai-video-add'}"]`);
    if (el) el.focus({ preventScroll: true });
  }
  function removeVideo() {
    if (running || videoBusy) return;
    box.video = null;
    edited();
    videoMsg.textContent = '';
    drawVideo(); paint();
    const el = videoBox.querySelector('[data-fid="ai-video-add"]');
    if (el) el.focus({ preventScroll: true });
  }

  /** 「清空」：只清面板里贴的（上一次导入的截图编辑页可能还要用，保存那道菜时才清） */
  function clearAll() {
    Object.assign(box, { text: '', url: '', shots: [], video: null, from: '' });
    share = '';
    if (fromBox) fromBox.hidden = true;
    ta.value = ''; urlIn.value = ''; shotMsg.textContent = ''; videoMsg.textContent = '';
    clearErr();
    drawShots();
    if (canVideo) drawVideo();
    ta.focus();
  }
  /** 进行中：输入框、截图、视频都不能动，「开始识别」变灰，左边的按钮是「停下」；进度那一行写着在哪一步（没有视频的照旧「正在识别…」） */
  function paint() {
    ta.disabled = running; urlIn.disabled = running;
    go.setAttribute('aria-disabled', String(running || busy > 0 || videoBusy));
    left.textContent = running ? t('ai.stop') : t('common.close');
    clearBtn.hidden = running || !(box.text.trim() || box.url.trim() || box.shots.length || box.video);
    // 选了视频的：旁白交给另一个型号转文字，也写出来（花的也是这个 key 的钱）；没有声音、声音读不了的不转，照旧只说那一个型号
    sendNote.textContent = box.video && !audioSkip(box.video) ? t('ai.sendNoteVideo', { name: cfg.model, stt: AI_TRANSCRIBE_MODEL }) : t('ai.sendNote', { name: cfg.model });
    for (const b of videoBox.querySelectorAll('button')) b.disabled = running || videoBusy;
    const key = running ? (stage ? stage.key : 'ai.running') : '';
    const line = key ? t(key, stage ? stage.vars : undefined) : '';
    if (status.textContent !== line) status.textContent = line;
    if (key !== srKey) { srKey = key; statusSr.textContent = line; }
    status.classList.toggle('on', running);
  }
  /** 换到下一步（或者这一步的第几张、第几段）：只改进度那一行 @param {string} key @param {Record<string, any>} [vars] */
  function setStage(key, vars) {
    if (closed || !running) return;
    stage = { key, vars };
    paint();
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

  /**
   * 读视频、转旁白（「开始识别」的前三步，每一步之间都能停）→ { video（交给 importRecipe 的）, notes（结果的拿不准里先写的几句）, shots（能当成品图的画面） }。
   * 画面一张也读不出来 → videoUnread；声音读不了、旁白没转成只是 notes 里一句（照样用画面）；key、额度、网络这类出错照常抛出来。
   * 读过的记在 videoCache（这一段视频的）：画面、解好的声音、转好的那几段——后面哪一步出了错（超时、OpenAI 出错、断网）再点「开始识别」，
   * 读过、转过的不再读、不再花钱，只转还没转成的那几段
   * @param {PickedVideo} v @param {AbortSignal} signal
   */
  async function readVideo(v, signal) {
    // 选的时候查过了；再查一次是保险（kept 里的是这次打开 App 期间留着的）
    const problem = videoProblem(v);
    if (problem) throw new AiError(problem, { n: AI_VIDEO_MAX_S / 60 });
    let cache = videoCache.get(v);
    if (!cache) { cache = { frames: null, sound: null }; videoCache.set(v, cache); }
    // 1. 画面
    if (!cache.frames) {
      const times = frameTimes(v.duration);
      if (!times.length) throw new AiError('videoUnread');
      setStage('ai.stage.frames', { i: 0, n: times.length });
      let raw;
      try { raw = await untilAbort(kit.frames(v.file, times, { signal, onFrame: (i, n) => setStage('ai.stage.frames', { i, n }) }), signal); }
      catch (e) { if (e instanceof AiError && e.code === 'cancelled') throw e; throw new AiError('videoUnread'); }
      const frames = dedupeFrames(raw || []);
      if (!frames.length) throw new AiError('videoUnread');
      /** @type {Array<{ at: number, image: string }>} */
      const images = [];
      for (const f of frames) images.push({ at: f.at, image: await untilAbort(blobToDataUrl(f.ai), signal) });
      cache.frames = { images, shots: frames.map(f => /** @type {Shot} */ ({ id: ++shotSeq, blob: f.shot.blob, w: f.shot.w, h: f.shot.h, at: f.at })) };
    }
    // 2. 声音：没有音轨、读不了的格式不读；解不出来的只看画面；解出来比应有的短的说一句
    if (!cache.sound) {
      const skip = audioSkip(v);
      if (skip) cache.sound = { notes: [[skip === 'codec' ? 'audioCodec' : 'noAudio']], samples: null, rate: 0, parts: [], known: [], decoded: false };
      else {
        setStage('ai.stage.audio');
        let a;
        try { a = await untilAbort(kit.audio(v.file, { signal, onProgress: (i, n) => setStage(n > 1 ? 'ai.stage.audioN' : 'ai.stage.audio', { i, n }) }), signal); }
        catch (e) { if (e instanceof AiError && e.code === 'cancelled') throw e; a = null; }
        if (!a || !a.samples) {
          const why = a && a.reason === 'noAudio' ? 'noAudio' : a && a.reason === 'codec' ? 'audioCodec' : 'audioBad';
          cache.sound = { notes: [[why]], samples: null, rate: 0, parts: [], known: [], decoded: false };
        } else {
          /** @type {Array<[string, Record<string, any>?]>} */
          const notes = [];
          const short = audioShortfall({ decoded: a.samples.length / a.rate, expected: a.expected, video: v.duration });
          if (short) notes.push(['partial', { time: fmtClock(short.got), total: fmtClock(short.want) }]);
          const parts = speechParts(a.samples, a.rate);
          cache.sound = { notes, samples: a.samples, rate: a.rate, parts, known: parts.map(() => null), decoded: true };
        }
      }
    }
    // 3. 旁白转文字：只转还没转成的（上一次转好的在 known 里）；都转好了放掉声音（不再要了，十几分钟的有几十 MB）
    const snd = cache.sound;
    if (snd.samples && snd.known.some(x => x === null)) {
      const n = snd.parts.length, speech = (/** @type {number} */ i) => setStage(n > 1 ? 'ai.stage.speechN' : 'ai.stage.speech', { i, n });
      speech(snd.known.filter(x => x !== null).length);
      await transcribeNarration({ key: cfg.key, samples: snd.samples, rate: snd.rate, parts: snd.parts, known: snd.known, lang: ctx.lang(), fetch: fetchFn, signal, online,
        onProgress: (i) => speech(i), ...(deps.timeoutMs ? { timeoutMs: deps.timeoutMs } : {}) });
    }
    if (snd.samples && snd.known.every(x => x !== null)) snd.samples = null;
    const narration = snd.parts.map((p, i) => ({ start: p.start / snd.rate, end: p.end / snd.rate, text: snd.known[i] || '' })).filter(x => x.text);
    /** @type {Array<[string, Record<string, any>?]>} */
    const notes = snd.notes.slice();
    if (snd.decoded) {
      const failed = snd.known.filter(x => x === null).length;
      const note = narrationNote({ parts: snd.parts.length, failed, said: narration.length });
      if (note) notes.push([note, { n: failed }]);
    }
    return { video: { frames: cache.frames.images, narration, duration: v.duration }, notes: notes.map(([k, vars]) => t('ai.video.' + k, vars)), shots: cache.frames.shots };
  }

  async function run() {
    if (running || busy > 0 || videoBusy) return;
    clearErr();
    const c = checkInput({ text: ta.value, images: box.shots, url: urlIn.value, video: !!box.video });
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
    stage = null;
    ctl = new AbortController();
    const signal = ctl.signal;
    drawShots();
    reveal(status);
    try {
      const picked = box.video;
      const got = picked ? await readVideo(picked, signal) : null;
      if (picked) setStage('ai.stage.recipe');
      const images = [];
      for (const sh of box.shots) images.push(await blobToDataUrl(sh.blob));
      const rec = await importRecipe({ key: cfg.key, model: cfg.model, text: c.text, images, url: c.url, lang: ctx.lang(), video: got ? got.video : null,
        fetch: fetchFn, signal, online, ...(deps.timeoutMs ? { timeoutMs: deps.timeoutMs } : {}) });
      running = false; ctl = null; stage = null;
      if (closed) return;
      const w = aiDraft(ctx.state, rec, { url: c.url });
      // 这次发出去的就是现在面板里的（进行中不能改）：记下是哪一次，编辑页按这个记号拿截图（和视频的画面）、保存了按它清
      const id = newId('ai');
      box.from = id;
      last = { id, shots: [...box.shots, ...(got ? got.shots : [])] };
      // 视频读出来的情况（只看了画面、有几段旁白没转成）先写，AI 说的拿不准的在后面；一共最多 10 条（编辑页也只留 10 条）
      const warnings = [...(got ? got.notes : []), ...rec.warnings].slice(0, 10);
      s.close();
      onDraft(w, { warnings, more: rec.more, id, ...(share ? { share } : {}) }, !!what);
    } catch (e) {
      running = false; ctl = null; stage = null;
      if (closed) return;
      drawShots();
      showErr(e);                        // 滚到出错那一块（reveal），焦点给「开始识别」时不再滚
      go.focus({ preventScroll: true });
    }
  }

  drawShots();
  if (canVideo) drawVideo();
  if (from) {
    // 收件匣来的：字、链接已经填好，焦点给「开始识别」（不弹键盘）；图照选截图那样压好再放进来
    if (from.images && from.images.length) addFiles(from.images, { focus: false });
    go.focus();
  } else ta.focus();
  return s;
}
