// @ts-check
// 视频导入（第 24 步）里不碰 DOM 的部分。OpenAI 的 Responses API 不收视频，所以拆开给：按时间抽几张画面（frameTimes），
// 去掉差不多一样的（dedupeFrames：比 32×32 的小灰度图），声音从 MP4 / MOV 里一段段拆出来解码（readAac：只读声音那几帧、拼成 ADTS，
// 为什么不整个交给 decodeAudioData 见 core/mp4.js），变成 16 kHz 单声道（downmix / resample），比应有的短了要说（audioShortfall），切成一段段（speechParts：每段最多 2 分钟，
// 在最安静的地方切，听不到声音的不发），编成 WAV（encodeWav），交给 OpenAI 的语音转文字（transcribeNarration：POST /v1/audio/transcriptions，
// gpt-4o-mini-transcribe，型号用不了换 whisper-1）。转好的旁白和画面再和贴的文字、截图、链接一起交给第 17 步的 importRecipe（core/aiImport.js 的 buildRequest 的 video）。
// 真的读视频（<video> 跳到每个时刻画到 canvas、decodeAudioData）在 ui/video.js；这里都是纯函数，Node 里能测。
// 什么都不存：画面、声音、转出来的字只在这一次导入期间留在内存里；视频文件本身不发（发的是抽出来的画面和声音）；key 只在 Authorization 头里（headersFor），
// OpenAI 的原话不显示（call / errorFor 管），这里也不往控制台写东西。
import { AiError, call, headersFor, clip, OPENAI_BASE, AI_VIDEO_FRAMES } from './aiImport.js';
import { isObj } from './util.js';
import { sampleGroups, readWindows, toAdts } from './mp4.js';

/** @typedef {import('./aiImport.js').FetchLike} FetchLike */
/** @typedef {import('./aiImport.js').AiCode} AiCode */
/** 读出来的一张画面：at 在视频里第几秒，luma 是 THUMB × THUMB 的灰度（比较用；读不出像素的是 null，不去重） @typedef {{ at: number, luma: Uint8Array | null }} FrameLike */
/** 一段声音（样本的下标，[start, end)） @typedef {{ start: number, end: number }} Part */

export { AI_VIDEO_FRAMES };
export const AI_VIDEO_MAX_S = 15 * 60;       // 做菜视频一般几分钟；再长 16 张画面一分钟才一张，旁白也要转七八段，又慢又不准，剪一段再来
export const FRAME_GAP_S = 3;                // 画面最密 3 秒一张：再密多半是同一个镜头，白花钱
export const FRAME_EDGE_S = 0.5;             // 开头、结尾的半秒不抽：常是黑场、淡入淡出
export const AI_FRAME_MAX = 1024;            // 给 AI 的画面长边（为什么是这么大、detail 用 high，见 aiImport.js 的 AI_FRAME_DETAIL）；能当成品图的另存长边 1600 的
export const THUMB = 32;                     // 比较两张画面的小灰度图：32×32 算得快，字幕换了一行也看得出来
export const AUDIO_RATE = 16000;             // 语音转文字够用（电话才 8k）；比 44.1k 小两倍多，解码、编 WAV、上传都快
// 一段最多 2 分钟：gpt-4o-mini-transcribe 一次最多写 2000 个 token（OpenAI 写的上限），说得快的中文旁白五分钟就可能超过、后面悄悄没了；
// 2 分钟一段（WAV 3.8 MB，离 25 MB 的上传上限很远）说得再快也写得下，每段的时间还能告诉 AI 哪句话是在哪几张画面前后说的
export const AI_CHUNK_S = 120;
// 视频文件最大多大：画面是 <video> 一张张跳着读的，文件大小本身不要紧；再大的多半是没压过的 4K 原片（15 分钟 2 GB 是 18 Mbps，
// 抖音、小红书存下来的远小于这个），读起来慢，请用户剪一段或存小一点
export const AI_VIDEO_MAX_BYTES = 2 * 1024 * 1024 * 1024;
// 声音拆不出 AAC 的（ALAC、Opus、PCM，或者认不出的容器）退回整个文件交给 decodeAudioData：要整个读进内存，
// WebKit 也只解前 32 MiB 左右，所以只给 30 MB 以内的文件这么做，再大的只看画面
export const AI_AUDIO_WHOLE_MAX = 30 * 1024 * 1024;
// 解出来的声音比应有的短这么多秒以上：说一句「只读出了前 x」（解码器截短了、有一段解不出来）；短一两秒是编码器的前后补白
export const AUDIO_SHORT_S = 5;
// 语音转文字的型号（不跟着设置里的型号：那个是看图、写 JSON 的）。gpt-4o-mini-transcribe 比 whisper-1 准、便宜一半（大约每分钟 0.3 美分）；
// 有的账户、项目还用不了它（404 / 403），换 whisper-1 再试一次。OpenAI 改名字时改这里
export const AI_TRANSCRIBE_MODEL = 'gpt-4o-mini-transcribe';
export const AI_TRANSCRIBE_FALLBACK = 'whisper-1';
// 一段的超时按上传多大算：60 秒 + 每 MB 20 秒（2 分钟一段 3.8 MB 是两分多钟；手机上行慢的时候几 MB 也要传一阵）
export const transcribeTimeout = (/** @type {number} */ bytes) => 60000 + Math.ceil(bytes / 1048576) * 20000;
export const AI_TRANSCRIBE_PARALLEL = 2;     // 最多两段同时传：15 分钟的也不用一段段等；手机的上行就那么宽，再多只是一起慢、一起超时
const QUIET_RMS = 0.003;                     // 约 -50 dBFS：比这还小的一段是静音（或者只有底噪），不发（省钱，也免得语音转文字凭空写一句）
const CELL_DIFF = 12, SAME_CELLS = 2;        // 小灰度图上差 12 以上的格子不超过 2 个算同一个画面：压缩的噪点差不到这么多，说话时嘴动只占一两格
const BLANK_RANGE = 10;                      // 最亮和最暗差不到 10：黑场、白场，不是菜
const CHUNK_TEXT_MAX = 8000;                 // 一段旁白最多这么多字：2 分钟说得再快也就一千字，再多是转错了（一直重复同一句）

/**
 * 抽哪几个时刻（秒，从小到大）：开头、结尾各让开 FRAME_EDGE_S，中间平均分；大约每 max(FRAME_GAP_S, 时长 / max) 秒一张，最多 max 张。
 * 30 秒的视频 10 张（3 秒一张），一分钟以上的都是 16 张（越长越稀）；不到一秒半的只取中间一张；时长读不出来 → []
 * @param {number} duration @param {{ max?: number, gap?: number, edge?: number }} [o] @returns {number[]}
 */
export function frameTimes(duration, { max = AI_VIDEO_FRAMES, gap = FRAME_GAP_S, edge = FRAME_EDGE_S } = {}) {
  if (!(Number.isFinite(duration) && duration > 0) || !(max >= 1)) return [];
  const e = Math.min(edge, duration / 4);
  const span = duration - 2 * e;
  const step = Math.max(gap, duration / max);
  const n = Math.max(1, Math.min(Math.floor(max), Math.floor(span / step + 1e-9) + 1));
  const r = (/** @type {number} */ x) => Math.round(x * 1000) / 1000;
  if (n === 1) return [r(duration / 2)];
  return Array.from({ length: n }, (_, i) => r(e + (i * span) / (n - 1)));
}

/** canvas 的 RGBA 像素 → 灰度（0–255，人眼看着的亮度） @param {ArrayLike<number>} rgba @param {number} w @param {number} h */
export function lumaOf(rgba, w, h) {
  const n = Math.max(0, w * h), out = new Uint8Array(n);
  for (let i = 0; i < n; i++) { const j = i * 4; out[i] = Math.round(0.299 * rgba[j] + 0.587 * rgba[j + 1] + 0.114 * rgba[j + 2]); }
  return out;
}
/** 两张小灰度图有几个格子差得多（> CELL_DIFF）；大小不一样的当全不一样 @param {Uint8Array} a @param {Uint8Array} b */
export function frameDiff(a, b) {
  if (!a || !b || a.length !== b.length) return Infinity;
  let n = 0;
  for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > CELL_DIFF) n++;
  return n;
}
/**
 * 差不多是同一个画面：差得多的格子不超过 SAME_CELLS 个。只比格子、不比平均：镜头不动、只换了一行字幕时，平均几乎不变，
 * 字幕那一行的几个格子却差很多——字幕写着用量，这张要留着
 * @param {Uint8Array} a @param {Uint8Array} b
 */
export const sameFrame = (a, b) => frameDiff(a, b) <= SAME_CELLS;
/**
 * 两张小灰度图一个字节都不差：跳到新的时刻画出来的还是上一张（WebKit 偶尔 seeked 了还交旧的那一帧）。真的不动的镜头隔几秒也会有压缩的噪点，
 * 不会一模一样；一模一样的要挪一点再跳一次（ui/video.js）
 * @param {Uint8Array | null} a @param {Uint8Array | null} b
 */
export function identicalFrames(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
/**
 * 灰度图按面积平均缩小（每个小格是它盖住的那一块的平均）：页面上是 canvas 一步步缩（shrinkCanvas），效果和这个差不多；
 * 测试用它从编出来的大图做出真实的小灰度图（不是只挑几个点）
 * @param {ArrayLike<number>} g @param {number} w @param {number} h @param {number} tw @param {number} th
 */
export function areaShrink(g, w, h, tw, th) {
  const out = new Uint8Array(tw * th);
  for (let y = 0; y < th; y++) {
    const y0 = Math.floor((y * h) / th), y1 = Math.max(y0 + 1, Math.floor(((y + 1) * h) / th));
    for (let x = 0; x < tw; x++) {
      const x0 = Math.floor((x * w) / tw), x1 = Math.max(x0 + 1, Math.floor(((x + 1) * w) / tw));
      let sum = 0;
      for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) sum += g[yy * w + xx];
      out[y * tw + x] = Math.round(sum / ((y1 - y0) * (x1 - x0)));
    }
  }
  return out;
}
/** 黑场、白场（整张差不多一个亮度） @param {Uint8Array} luma */
export function isBlank(luma) {
  if (!luma || !luma.length) return false;
  let lo = 255, hi = 0;
  for (const v of luma) { if (v < lo) lo = v; if (v > hi) hi = v; }
  return hi - lo < BLANK_RANGE;
}
/**
 * 去掉黑场、和上一张留下的差不多一样的画面（一个镜头说了半分钟，不用发五张一样的）。和「上一张留下的」比：镜头慢慢移，
 * 每次只差一点也会攒够、留下一张。没有灰度的（canvas 读不出像素）都留着
 * @template {FrameLike} F @param {F[]} frames @returns {F[]}
 */
export function dedupeFrames(frames) {
  /** @type {F[]} */
  const out = [];
  for (const f of frames || []) {
    if (!f) continue;
    const l = f.luma;
    if (l && isBlank(l)) continue;
    const prev = out[out.length - 1];
    if (l && prev && prev.luma && sameFrame(prev.luma, l)) continue;
    out.push(f);
  }
  return out;
}

// ---------- 声音 ----------
/** 几个声道 → 一个（平均）：立体声的旁白两边一样，平均了不丢东西 @param {Float32Array[]} channels @returns {Float32Array} */
export function downmix(channels) {
  const chs = (channels || []).filter(Boolean);
  if (!chs.length) return new Float32Array(0);
  if (chs.length === 1) return chs[0];
  const n = Math.min(...chs.map(c => c.length)), out = new Float32Array(n);
  for (const c of chs) for (let i = 0; i < n; i++) out[i] += c[i];
  for (let i = 0; i < n; i++) out[i] /= chs.length;
  return out;
}
/**
 * 换采样率：降的时候每个点取它那一小段的平均（最简单的低通：8 kHz 以上的声音不折回来变成杂音），升的时候线性插值（很少见：8k 的录音）。
 * 解码时浏览器一般已经按 16k 解好（OfflineAudioContext 的采样率），这里只是它不肯给 16k 时的退路
 * @param {Float32Array} x @param {number} from @param {number} to @returns {Float32Array}
 */
export function resample(x, from, to) {
  if (!(from > 0 && to > 0) || from === to || !x || !x.length) return x;
  const n = Math.max(1, Math.round((x.length * to) / from)), out = new Float32Array(n), ratio = from / to;
  if (ratio > 1) {
    for (let i = 0; i < n; i++) {
      const a = Math.min(x.length - 1, Math.floor(i * ratio)), b = Math.min(x.length, Math.max(a + 1, Math.floor((i + 1) * ratio)));
      let s = 0;
      for (let j = a; j < b; j++) s += x[j];
      out[i] = s / (b - a);
    }
  } else {
    for (let i = 0; i < n; i++) {
      const p = i * ratio, a = Math.min(x.length - 1, Math.floor(p)), b = Math.min(x.length - 1, a + 1), t = p - a;
      out[i] = x[a] * (1 - t) + x[b] * t;
    }
  }
  return out;
}
/** 一段的均方根（响度） @param {Float32Array} x @param {number} [start] @param {number} [end] */
export function rms(x, start = 0, end = x.length) {
  const a = Math.max(0, start), b = Math.min(x.length, end);
  if (b <= a) return 0;
  let s = 0;
  for (let i = a; i < b; i++) s += x[i] * x[i];
  return Math.sqrt(s / (b - a));
}
/** at 前后 search 秒里最安静的 0.1 秒的中间（一样安静的取离 at 近的），不早于 min 之后一秒：在这里切不会切断一个字 */
function quietPoint(/** @type {Float32Array} */ x, /** @type {number} */ rate, /** @type {number} */ at, /** @type {number} */ search, /** @type {number} */ min) {
  const win = Math.max(1, Math.round(rate * 0.1)), step = Math.max(1, Math.floor(win / 2));
  const lo = Math.max(min + rate, at - Math.round(search * rate)), hi = Math.min(x.length - rate - win, at + Math.round(search * rate));
  let best = at, bestE = Infinity, bestD = Infinity;
  for (let s = lo; s <= hi; s += step) {
    const e = rms(x, s, s + win), mid = s + Math.floor(win / 2), d = Math.abs(mid - at);
    if (e < bestE - 1e-9 || (Math.abs(e - bestE) <= 1e-9 && d < bestD)) { best = mid; bestE = e; bestD = d; }
  }
  return best;
}
/**
 * 声音切成要转文字的几段（样本下标）：一共分成 ceil(时长 / maxS) 段、差不多一样长，每个切口挪到前后 search 秒里最安静的地方（不切断一句话）；
 * 太短（不到半秒）、听不到声音的段不要（rms < QUIET_RMS）。整段都不到半秒 → []
 * @param {Float32Array} samples @param {number} rate @param {{ maxS?: number, search?: number }} [o] @returns {Part[]}
 */
export function speechParts(samples, rate, { maxS = AI_CHUNK_S, search = 5 } = {}) {
  const n = samples ? samples.length : 0;
  if (!(rate > 0) || n < rate * 0.5) return [];
  const count = Math.max(1, Math.ceil(n / (maxS * rate)));
  const cuts = [0];
  for (let k = 1; k < count; k++) cuts.push(quietPoint(samples, rate, Math.round((k * n) / count), search, cuts[cuts.length - 1]));
  cuts.push(n);
  /** @type {Part[]} */
  const parts = [];
  for (let i = 0; i + 1 < cuts.length; i++) {
    const start = cuts[i], end = cuts[i + 1];
    if (end - start >= rate * 0.5 && rms(samples, start, end) >= QUIET_RMS) parts.push({ start, end });
  }
  return parts;
}
/**
 * 16 位单声道 PCM 的 WAV（44 字节的头 + 小端的样本）：语音转文字收 WAV，不用在浏览器里编 MP3 / AAC。超出 ±1 的削掉，NaN 当 0
 * @param {Float32Array} samples @param {number} [rate] @returns {Uint8Array}
 */
export function encodeWav(samples, rate = AUDIO_RATE) {
  const n = samples.length, buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
  const str = (/** @type {number} */ o, /** @type {string} */ s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); str(8, 'WAVE');
  str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  str(36, 'data'); v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) {
    const x = Math.max(-1, Math.min(1, samples[i] || 0));
    v.setInt16(44 + i * 2, x < 0 ? Math.round(x * 0x8000) : Math.round(x * 0x7fff), true);
  }
  return new Uint8Array(buf);
}

/** 几段接成一段 @param {Float32Array[]} parts */
export function concatSamples(parts) {
  const out = new Float32Array(parts.reduce((n, x) => n + x.length, 0));
  let o = 0;
  for (const x of parts) { out.set(x, o); o += x.length; }
  return out;
}
/**
 * AAC 的声音一段段解：每段（约 maxS 秒的帧，sampleGroups）只读那几帧（readWindows：挨着的合成一次读），拼成 ADTS（toAdts），
 * 交给 decode（页面是 decodeAudioData）→ 单声道 16 kHz，接起来。每读一块、每解一段之前都看一下 signal：停下了就不再读、不再解。
 * 有一段解不出来：停在那里，交回前面解好的（partial: true；后面的由 audioShortfall 说「只读出了前 x」）；第一段就解不出来 → 抛出来
 * @param {{ read: import('./mp4.js').ReadFn, track: Extract<import('./mp4.js').AudioTrack, { kind: 'aac' }>,
 *   decode: (adts: Uint8Array) => Promise<{ channels: Float32Array[], rate: number }>, signal?: AbortSignal | null, maxS?: number,
 *   onGroup?: (done: number, total: number) => void }} o
 * @returns {Promise<{ samples: Float32Array, rate: number, expected: number, partial: boolean }>}
 */
export async function readAac({ read, track, decode, signal = null, maxS = AI_CHUNK_S, onGroup = () => {} }) {
  const stopped = () => { if (signal && signal.aborted) throw new AiError('cancelled'); };
  const groups = sampleGroups(track, maxS);
  /** @type {Float32Array[]} */
  const out = [];
  let partial = false;
  for (let g = 0; g < groups.length; g++) {
    stopped();
    const wins = readWindows(track, groups[g].start, groups[g].end);
    /** @type {Uint8Array[]} */
    const bytes = [];
    for (const w of wins) { stopped(); bytes.push(await untilAbort(read(w.offset, w.length), signal)); }
    stopped();
    let pcm;
    try { pcm = await untilAbort(decode(toAdts(track, wins, bytes)), signal); } catch (e) {
      if (e instanceof AiError && e.code === 'cancelled') throw e;
      if (!out.length) throw e;
      partial = true;
      break;
    }
    out.push(resample(downmix(pcm.channels), pcm.rate, AUDIO_RATE));
    onGroup(g + 1, groups.length);
  }
  return { samples: concatSamples(out), rate: AUDIO_RATE, expected: track.seconds, partial };
}
/**
 * 解出来的声音够不够长：比应有的（声音那一轨的长度；不知道的用视频的长度）短 AUDIO_SHORT_S 秒以上 → { got, want }（秒），够 → null。
 * 页面拿它写「旁白只读出了前 1:43（视频有 15:00）」：WebKit 有时不报错、只解前一截
 * @param {{ decoded: number, expected?: number | null, video?: number | null }} o
 */
export function audioShortfall({ decoded, expected = null, video = null }) {
  const ok = (/** @type {any} */ x) => typeof x === 'number' && Number.isFinite(x) && x > 0;
  const want = ok(expected) ? /** @type {number} */ (expected) : ok(video) ? /** @type {number} */ (video) : 0;
  const got = ok(decoded) ? decoded : 0;
  return want && want - got > AUDIO_SHORT_S ? { got, want } : null;
}

// ---------- 选好的视频能不能用 ----------
/**
 * 读出来的视频信息（ui/video.js 的 probe）→ 出错的代码：时长、画面大小读不出来 videoUnread，超过 AI_VIDEO_MAX_S videoLong（多半秒不算），
 * 文件大于 AI_VIDEO_MAX_BYTES videoBig，能用 null
 * @param {{ duration?: number, w?: number, h?: number, size?: number } | null | undefined} meta @returns {AiCode | null}
 */
export function videoProblem(meta) {
  const d = meta ? Number(meta.duration) : NaN;
  if (!(Number.isFinite(d) && d > 0) || !(Number(meta && meta.w) > 0 && Number(meta && meta.h) > 0)) return 'videoUnread';
  if (d > AI_VIDEO_MAX_S + 0.5) return 'videoLong';
  return Number(meta && meta.size) > AI_VIDEO_MAX_BYTES ? 'videoBig' : null;
}
/**
 * 声音要不要读、读得了吗（选的时候就知道的）：没有音轨 noAudio；声音不是 AAC、文件又大于 AI_AUDIO_WHOLE_MAX（拆不了、也不能整个解）codec
 * → 只看画面，卡片上、结果的拿不准里各写一句；要读 → null。audio 是 probe 看 moov 认出来的（aac / other / none，不知道是 null）
 * @param {{ hasAudio?: boolean | null, audio?: 'aac' | 'other' | 'none' | null, size?: number }} v @returns {'noAudio' | 'codec' | null}
 */
export function audioSkip({ hasAudio = null, audio = null, size = 0 }) {
  if (hasAudio === false || audio === 'none') return 'noAudio';
  return audio === 'other' && size > AI_AUDIO_WHOLE_MAX ? 'codec' : null;
}
/**
 * 旁白怎么样了 → 结果的拿不准里写哪一句（ai.video.*）：一段能转的也没有 quiet（静音、太小声）、都没转成 sttFailed、有几段没转成 sttSome、
 * 转了可一个字也没有 noSpeech（只有音乐）；都好 → null
 * @param {{ parts: number, failed: number, said: number }} o @returns {'quiet' | 'sttFailed' | 'sttSome' | 'noSpeech' | null}
 */
export function narrationNote({ parts, failed, said }) {
  if (!parts) return 'quiet';
  if (failed >= parts) return 'sttFailed';
  if (failed) return 'sttSome';
  return said ? null : 'noSpeech';
}

// ---------- 语音转文字 ----------
// 提示里写着是做菜的：食材、调料的名字、「克」「勺」转得更准；用界面的语言写，简体界面转出来的中文是简体、繁体界面是繁体。不指定语言（自动认）
const PROMPTS = Object.freeze({
  'zh-Hans': '做菜视频的旁白：食材、用量（克、勺、毫升）、步骤。',
  'zh-Hant-TW': '做菜影片的旁白：食材、用量（克、匙、毫升）、步驟。',
  en: 'Narration from a cooking video: ingredients, amounts, steps.',
});
/**
 * 一段的请求体（multipart：file 是 WAV，model，response_format json，prompt）。key 不在这里（只在 Authorization 头里）；
 * content-type 不自己写（浏览器给 multipart 加上分隔符）
 * @param {{ wav: Uint8Array | Blob, model?: string, lang?: string }} o @returns {FormData}
 */
export function transcriptionForm({ wav, model = AI_TRANSCRIBE_MODEL, lang = 'zh-Hans' }) {
  const form = new FormData();
  form.append('file', wav instanceof Blob ? wav : new Blob([/** @type {any} */ (wav)], { type: 'audio/wav' }), 'narration.wav');
  form.append('model', model);
  form.append('response_format', 'json');
  form.append('prompt', /** @type {Record<string, string>} */ (PROMPTS)[lang] || PROMPTS['zh-Hans']);
  return form;
}
// 没人说话、只有音乐时，语音转文字（尤其 whisper-1）常凭空写一句片尾字幕：整段（去掉标点、空白，不分大小写）正好是这几句之一的才当没说话——
// 「谢谢大家，今天做凉拌黄瓜…」开头一样，也是真的旁白，要留着
const PHANTOMS = new Set(['字幕由amara.org社区提供', '字幕由amara.org社區提供', 'subtitlesbytheamara.orgcommunity', '请不吝点赞订阅转发打赏支持明镜与点点栏目',
  '請不吝點贊訂閱轉發打賞支持明鏡與點點欄目', '优优独播剧场yoyotelevisionseriesexclusive', '優優獨播劇場yoyotelevisionseriesexclusive',
  '谢谢观看', '謝謝觀看', '谢谢收看', '謝謝收看', '谢谢大家', '謝謝大家', '谢谢', '謝謝', 'thankyouforwatching', 'thanksforwatching', 'thankyou']);
/** 比的时候去掉标点、符号、空白（网址里的点留着），小写 @param {string} s */
const phantomKey = (s) => s.toLowerCase().replace(/(?!\.)[\p{P}\p{S}\s]/gu, '').replace(/^\.+|\.+$/g, '');
/**
 * 返回的（response_format json：{ text, usage… }）→ 一段字：text 一定要是字符串（不是的 badOutput），控制字符、连着的空白变成一个空格，
 * 最多 CHUNK_TEXT_MAX 个字；别的字段（usage、logprobs）不看
 * @param {any} payload @returns {string}
 */
export function parseTranscription(payload) {
  if (!isObj(payload) || typeof payload.text !== 'string') throw new AiError('badOutput');
  const text = clip(payload.text, CHUNK_TEXT_MAX);
  return PHANTOMS.has(phantomKey(text)) ? '' : text;
}
// 这几种出错再转别的段也一样（或者是用户要停下）：整个导入停下、说出来；别的（这一段的文件、OpenAI 那边出错）只是这一段没转成，只看画面
const STOP = ['noKey', 'cancelled', 'offline', 'network', 'timeout', 'auth', 'scope', 'quota', 'rate'];
/**
 * 把旁白转成文字：每段编成 WAV、POST /v1/audio/transcriptions（几段同时，最多 parallel 段），onProgress(转好几段, 一共几段)。
 * known：已经转好的（上一次「开始识别」转好的，后来哪一步出了错又点了一次）——字符串是转好了的（'' 是转了、没说话），null 是还要转的；
 * 这一次转好一段就写回去（中途停下、出错也留着已经转好的，再试只转剩下的，不重复花钱）。
 * 型号用不了（model / forbidden）先换 AI_TRANSCRIBE_FALLBACK 再试，换过以后的段都用它。每段的超时按 WAV 多大算（transcribeTimeout；测试给 timeoutMs）。
 * 一段出了 STOP 里的错：别的段也停下，抛出来（scope → sttScope：受限的 key 少开了语音转文字的权限，和导入食谱的不是一项；timeout → sttTimeout）；
 * 用户停下（signal）→ cancelled。别的错只算这一段没转成（failed，known 里还是 null）。返回转出字的那几段（秒，按时间排）、用的型号、几段没转成
 * @param {{ key: string, samples: Float32Array, rate: number, parts: Part[], known?: Array<string | null>, lang?: string, fetch?: FetchLike, signal?: AbortSignal | null,
 *   online?: boolean | (() => boolean), timeoutMs?: number, parallel?: number, onProgress?: (done: number, total: number) => void }} o
 * @returns {Promise<{ narration: Array<{ start: number, end: number, text: string }>, model: string, failed: number }>}
 */
export async function transcribeNarration({ key, samples, rate, parts, known = parts.map(() => null), lang = 'zh-Hans', fetch: f, signal = null, online = true,
  timeoutMs = 0, parallel = AI_TRANSCRIBE_PARALLEL, onProgress = () => {} }) {
  if (!key) throw new AiError('noKey');
  if (signal && signal.aborted) throw new AiError('cancelled');
  const ctl = new AbortController();
  const onAbort = () => ctl.abort();
  if (signal) signal.addEventListener('abort', onAbort, { once: true });
  const todo = parts.map((_, i) => i).filter(i => typeof known[i] !== 'string');
  let model = AI_TRANSCRIBE_MODEL, failed = 0, done = parts.length - todo.length, next = 0;
  /** @type {AiError | null} 第一个要整个停下的错 */
  let stopErr = null;
  const one = async (/** @type {number} */ i) => {
    const p = parts[i];
    const wav = encodeWav(samples.subarray(p.start, p.end), rate);
    let use = model;
    for (;;) {
      try {
        const body = await call(f, OPENAI_BASE + '/audio/transcriptions', { method: 'POST', headers: headersFor(key), body: transcriptionForm({ wav, model: use, lang }) },
          { signal: ctl.signal, timeoutMs: timeoutMs || transcribeTimeout(wav.length), online });
        known[i] = parseTranscription(body);
        return;
      } catch (e) {
        const code = e instanceof AiError ? e.code : 'unknown';
        if ((code === 'model' || code === 'forbidden') && use !== AI_TRANSCRIBE_FALLBACK) { model = use = AI_TRANSCRIBE_FALLBACK; continue; }
        if (STOP.includes(code)) {
          // cancelled 只会是停下了（用户停的、或者别的段出了错停的）：说的是第一个真正的原因
          if (!stopErr && code !== 'cancelled')
            stopErr = code === 'scope' ? new AiError('sttScope') : code === 'timeout' ? new AiError('sttTimeout') : /** @type {AiError} */ (e);
          ctl.abort();
          return;
        }
        failed++;
        return;
      }
    }
  };
  const worker = async () => {
    while (next < todo.length && !ctl.signal.aborted) {
      const i = todo[next++];
      await one(i);
      if (!ctl.signal.aborted) onProgress(++done, parts.length);
    }
  };
  try {
    if (todo.length) await Promise.all(Array.from({ length: Math.max(1, Math.min(parallel, todo.length)) }, worker));
  } finally {
    if (signal) signal.removeEventListener('abort', onAbort);
  }
  if (signal && signal.aborted) throw new AiError('cancelled');
  if (stopErr) throw stopErr;
  const narration = parts.map((p, i) => ({ start: p.start / rate, end: p.end / rate, text: known[i] || '' })).filter(x => x.text);
  return { narration, model, failed };
}

/**
 * 等一件停不下来的事（解码声音、读文件）时也能马上「停下」：signal 一停就以 cancelled 结束，那件事自己做完的结果不要了（它后来出的错也不管）
 * @template T @param {Promise<T> | T} p @param {AbortSignal | null | undefined} signal @returns {Promise<T>}
 */
export function untilAbort(p, signal) {
  const work = Promise.resolve(p);
  if (!signal) return work;
  if (signal.aborted) { work.catch(() => {}); return Promise.reject(new AiError('cancelled')); }
  return new Promise((resolve, reject) => {
    const onAbort = () => { work.catch(() => {}); reject(new AiError('cancelled')); };
    signal.addEventListener('abort', onAbort, { once: true });
    work.then(v => { signal.removeEventListener('abort', onAbort); resolve(v); }, e => { signal.removeEventListener('abort', onAbort); reject(e); });
  });
}
