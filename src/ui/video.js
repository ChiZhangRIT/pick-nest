// 视频导入（第 24 步）在页面上的部分：真的读视频。抽哪几个时刻、怎么去重、声音怎么切、怎么转文字的规矩在 core/aiVideo.js，MP4 / MOV 的盒子在 core/mp4.js，这里只管浏览器：
//   probe(file)          选好的那一段：时长（Safari 说 Infinity / NaN 的，跳到很远让它找真的结尾，再不行看 moov 的 mvhd）、画面大小、
//                        有没有音轨、声音是不是 AAC（看 moov，只读盒子头）、一张小的封面；读不出来 → AiError('videoUnread')
//   frames(file, times)  <video> 跳到每个时刻（等 seeked，有 requestVideoFrameCallback 的再等这一帧画出来）画到 canvas：当成品图的那张（长边 1600 的 JPEG）、
//                        给 AI 的那张（长边 1024）、比较用的 32×32 灰度（一步步缩，不是隔着点挑）。画出来是空的、和上一张一模一样的（WebKit 交了旧的那一帧）
//                        挪一点再跳；跳不过去的跳过，连着几次不行就不读了，一张也没读到 → videoUnread
//   audio(file)          声音：MP4 / MOV 里的 AAC 一段段只读那几帧、拼成 ADTS 交给 decodeAudioData（core/aiVideo.js 的 readAac）；不是 AAC、拆不开的，
//                        30 MB 以内的整个文件交给它（QuickTime 的 ftyp 改成 mp42），再大的只看画面 → { samples, rate, expected } 或者 { samples: null, reason }
// iOS Safari 的几件事：<video> 要 muted + playsinline 才能不全屏、不要用户点就播；不在页面里的 <video> 有时不解码画面，所以放进页面（1 px、透明、不挡点按）；
// 第一次画之前先 play() 再 pause() 一下（在 macOS 的 WebKit 里试过：不播一下，第一张画出来是空的）；每次跳都有超时（解不了的格式不会一直等）；
// 页面看不见（切到别的 App、锁屏）时不出画面，等回来再接着读（whenVisible）。用完马上放掉：object URL、<video>、canvas
// （iOS 所有 canvas 加起来的内存有上限）。视频文件只在这台设备上读，不传出去、不存；从来不 arrayBuffer() 整个大文件。
// 测试不用它：面板的 deps.videoKit 给一个一样接口的假的；截图可以在页面里 import 这个文件、换掉 videoKit 的方法（面板用的时候才从对象上拿）。
import { AiError } from '../core/aiImport.js';
import { AI_FRAME_MAX, THUMB, AUDIO_RATE, AI_AUDIO_WHOLE_MAX, lumaOf, isBlank, identicalFrames, downmix, resample, readAac, untilAbort } from '../core/aiVideo.js';
import { findMoov, parseAudioTrack, movieSeconds, asMp4 } from '../core/mp4.js';
import { fitSize, PHOTO_MAX } from '../core/photo.js';
import { shrinkCanvas, canvasJpeg } from './photo.js';

const META_TIMEOUT_MS = 15000;     // 读到时长、画面大小：本机的文件一般一瞬间；读不到多半是格式不认识
const SEEK_TIMEOUT_MS = 8000;      // 跳到一个时刻、解出那一帧
const MAX_MISSES = 3;              // 连着几次跳不过去：这个格式解不了画面，别一张张等下去
const MAX_HIDDEN_RETRIES = 3;      // 一张跳到一半页面被切走的：回来再跳这一张，最多这么多次
const POSTER_MAX = 320;            // 面板上的封面
// 画出来是空的（canvas 的白底）、或者和上一张一个字节都不差：WebKit 只在有「新的一帧」时才交出画面，刚打开就跳到同一个镜头里（第一张）
// 常常交不出来，有时 seeked 了交的还是上一个时刻的那一帧——再等也没用，往后挪一点点再跳一次（出一帧新的）重画，最多两次。
// 真的是黑场、真的一动不动的多跳两下，去重时照样去掉
const NUDGE_S = [0.05, 0.2];

/** 等一个事件：ok 来了就好；error、超时、停下都算没等到 */
function waitFor(/** @type {HTMLVideoElement} */ v, /** @type {string} */ ok, /** @type {number} */ ms, /** @type {AbortSignal | null | undefined} */ signal) {
  return new Promise((resolve, reject) => {
    const done = (/** @type {any} */ err) => { clearTimeout(timer); v.removeEventListener(ok, onOk); v.removeEventListener('error', onErr); if (signal) signal.removeEventListener('abort', onStop); if (err) reject(err); else resolve(undefined); };
    const onOk = () => done(null), onErr = () => done(new AiError('videoUnread')), onStop = () => done(new AiError('cancelled'));
    const timer = setTimeout(() => done(new AiError('videoUnread')), ms);
    v.addEventListener(ok, onOk);
    v.addEventListener('error', onErr);
    if (signal) { if (signal.aborted) { onStop(); return; } signal.addEventListener('abort', onStop, { once: true }); }
  });
}
const sleep = (/** @type {number} */ ms) => new Promise(r => setTimeout(r, ms));
const cancelled = (/** @type {unknown} */ e) => e instanceof AiError && e.code === 'cancelled';
const hidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden';
/**
 * 页面看不见的时候（切到别的 App、锁屏）<video> 不出画面、跳不过去：等看得见了再接着读（不然切出去一会儿回来，就成了「格式不支持」）
 * @param {AbortSignal | null | undefined} signal
 */
function whenVisible(signal) {
  if (!hidden()) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const done = () => { document.removeEventListener('visibilitychange', on); if (signal) signal.removeEventListener('abort', stop); };
    const on = () => { if (!hidden()) { done(); resolve(undefined); } };
    const stop = () => { done(); reject(new AiError('cancelled')); };
    document.addEventListener('visibilitychange', on);
    if (signal) { if (signal.aborted) { stop(); return; } signal.addEventListener('abort', stop, { once: true }); }
  });
}

/** 打开一个视频 → { v, close }；close 一定要调（放掉 object URL、<video>）。停下了马上放掉 */
async function open(/** @type {Blob} */ file, /** @type {AbortSignal | null | undefined} */ signal) {
  const url = URL.createObjectURL(file);
  const v = document.createElement('video');
  v.muted = true; v.defaultMuted = true; v.playsInline = true; v.preload = 'auto';
  v.setAttribute('muted', ''); v.setAttribute('playsinline', ''); v.setAttribute('aria-hidden', 'true'); v.tabIndex = -1;
  Object.assign(v.style, { position: 'fixed', left: '0', top: '0', width: '1px', height: '1px', opacity: '0', pointerEvents: 'none' });
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    try { v.pause(); v.removeAttribute('src'); v.load(); } catch (e) { /* 已经放掉了 */ }
    v.remove();
    URL.revokeObjectURL(url);
  };
  try {
    const meta = waitFor(v, 'loadedmetadata', META_TIMEOUT_MS, signal);
    v.src = url;
    document.body.append(v);
    v.load();
    await meta;
    if (!v.videoWidth || !v.videoHeight) throw new AiError('videoUnread');
    // 先播一下再停：没播过的 <video> 跳过去以后 drawImage 有时是空的（静音 + playsinline 不用用户点也能播）
    try { await Promise.race([v.play(), sleep(1500)]); } catch (e) { /* 不让播也照样试着跳 */ }
    v.pause();
    if (signal && signal.aborted) throw new AiError('cancelled');
    return { v, close };
  } catch (e) {
    close();
    throw e;
  }
}
/**
 * 真的时长：Safari 有时（有的录屏、分段的 MP4、webm）说时长是 Infinity / NaN，跳到很远的地方它才去找真的结尾（durationchange），再跳回开头；
 * 还是不知道 → NaN（probe 再看 moov 的 mvhd）
 * @param {HTMLVideoElement} v @param {AbortSignal | null | undefined} signal
 */
async function realDuration(v, signal) {
  const ok = () => Number.isFinite(v.duration) && v.duration > 0;
  if (ok()) return v.duration;
  let on = () => {};
  const changed = new Promise(res => { on = () => { if (ok()) res(undefined); }; v.addEventListener('durationchange', on); });
  try { v.currentTime = 1e101; } catch (e) { /* 不让跳 */ }
  await Promise.race([changed, waitFor(v, 'seeked', 5000, signal).catch(e => { if (cancelled(e)) throw e; }), sleep(5000)]);
  v.removeEventListener('durationchange', on);
  const d = ok() ? v.duration : NaN;
  try { const back = waitFor(v, 'seeked', SEEK_TIMEOUT_MS, signal); v.currentTime = 0; await back; } catch (e) { if (cancelled(e)) throw e; }
  return d;
}
/** 跳到 t 秒，等这一帧解出来 */
async function seek(/** @type {HTMLVideoElement} */ v, /** @type {number} */ t, /** @type {AbortSignal | null | undefined} */ signal) {
  const to = Math.max(0, Math.min(t, (v.duration || t) - 0.05));
  if (Math.abs(v.currentTime - to) > 0.01 || v.readyState < 2) {
    const p = waitFor(v, 'seeked', SEEK_TIMEOUT_MS, signal);
    v.currentTime = to;
    await p;
  }
  // seeked 以后马上画，有时画出来的还是上一帧：有 requestVideoFrameCallback 的等这一帧画好（Chrome 停着跳也会叫；WebKit 停着跳不叫，
  // 所以最多等 150 ms，再不行靠下面 grab 的挪一点再跳）
  const rvfc = /** @type {any} */ (v).requestVideoFrameCallback;
  if (typeof rvfc === 'function') await Promise.race([new Promise(r => rvfc.call(v, () => r(undefined))), sleep(150)]);
  if (v.readyState < 2) throw new AiError('videoUnread');
}
/** canvas → JPEG；编不出 → 抛错（这一张算没读到） */
async function jpeg(/** @type {HTMLCanvasElement} */ c) {
  const b = await canvasJpeg(c);
  if (!b || !b.size) throw new Error('encode');
  return b;
}
const release = (/** @type {HTMLCanvasElement | null} */ c) => { if (c) { c.width = 0; c.height = 0; } };
/**
 * 比较用的 THUMB × THUMB 灰度：一步步缩下来（shrinkCanvas，高质量的平滑）——1600 一下画成 32，Safari 只挑几个点，字幕换了看不出来；
 * canvas 读不出像素（被浏览器当成别处的图）→ null（不去重）
 */
function thumbOf(/** @type {HTMLCanvasElement} */ c) {
  /** @type {HTMLCanvasElement | null} */
  let tc = null;
  try {
    tc = shrinkCanvas(c, c.width, c.height, { w: THUMB, h: THUMB });
    const g = tc.getContext('2d');
    if (!g) return null;
    return lumaOf(g.getImageData(0, 0, THUMB, THUMB).data, THUMB, THUMB);
  } catch (e) { return null; } finally { release(tc); }
}
/**
 * 跳到 at 秒、画到 size 大的 canvas 上 → { c, luma }；画出来一样一个颜色的、和上一张（prev，隔了一秒以上）一模一样的，往后挪一点再跳、重画（NUDGE_S）
 * @param {HTMLVideoElement} v @param {number} at @param {{ w: number, h: number }} size @param {AbortSignal | null | undefined} signal
 * @param {{ at: number, luma: Uint8Array | null } | null} [prev]
 */
async function grab(v, at, size, signal, prev = null) {
  await seek(v, at, signal);
  for (let i = 0; ; i++) {
    const c = shrinkCanvas(v, v.videoWidth, v.videoHeight, size);
    const luma = thumbOf(c);
    const stale = !!prev && at - prev.at > 1 && identicalFrames(prev.luma, luma);
    if (!luma || !(isBlank(luma) || stale) || i >= NUDGE_S.length) return { c, luma };
    release(c);
    await seek(v, at + NUDGE_S[i], signal);
  }
}
/** decodeAudioData 两种写法都给（老的 Safari 只有回调）：哪个先来用哪个；WebKit 失败时给的错是 null */
function decodeWith(/** @type {any} */ ac, /** @type {ArrayBuffer} */ buf) {
  return /** @type {Promise<AudioBuffer>} */ (new Promise((resolve, reject) => {
    try { const p = ac.decodeAudioData(buf, resolve, (/** @type {any} */ e) => reject(e || new Error('decode'))); if (p && typeof p.then === 'function') p.then(resolve, (/** @type {any} */ e) => reject(e || new Error('decode'))); }
    catch (e) { reject(e); }
  }));
}
/** 一个解码用的 OfflineAudioContext：按 16 kHz 建（解出来就是 16k），不肯的按 44.1k；浏览器没有 → null */
function audioContext() {
  const AC = globalThis.OfflineAudioContext || /** @type {any} */ (globalThis).webkitOfflineAudioContext;
  if (!AC) return null;
  try { return new AC(1, 1, AUDIO_RATE); } catch (e) { return new AC(1, 1, 44100); }
}
// 一次只解一个视频的声音：上一次导入停下了、它那一段还在解（停不下来），这一次等它解完再开始，内存不会叠两份
let audioQueue = Promise.resolve();

export const videoKit = {
  /** 这个浏览器能不能读视频（别的 App 里的浏览器、测试的假 DOM 没有就不显示「选视频」） */
  supported() {
    try {
      const v = document.createElement('video'), c = document.createElement('canvas');
      return typeof v.canPlayType === 'function' && typeof c.getContext === 'function' && typeof c.toBlob === 'function' && typeof URL.createObjectURL === 'function';
    } catch (e) { return false; }
  },
  /**
   * 选好的视频：时长、画面大小、有没有音轨（Safari 的 audioTracks，或者 moov 里有没有声音轨；不知道的是 null）、
   * 声音是什么（moov 里看的：aac / other / none，不是 MP4 / MOV 的 null）、一张小封面（取不到是 null）。停下（关了面板）马上放掉 <video>
   * @param {Blob} file @param {{ signal?: AbortSignal | null }} [o]
   * @returns {Promise<{ duration: number, w: number, h: number, hasAudio: boolean | null, audio: 'aac' | 'other' | 'none' | null, poster: { blob: Blob, w: number, h: number } | null }>}
   */
  async probe(file, { signal = null } = {}) {
    /** @type {Uint8Array | null} */
    let moov = null;
    try { moov = await untilAbort(findMoov((o, n) => file.slice(o, o + n).arrayBuffer().then(b => new Uint8Array(b)), file.size), signal); } catch (e) { if (cancelled(e)) throw e; }
    const track = moov ? parseAudioTrack(moov, file.size) : null;
    const { v, close } = await open(file, signal);
    try {
      let duration = await realDuration(v, signal);
      if (!Number.isFinite(duration)) duration = (moov && movieSeconds(moov)) || NaN;
      const tracks = /** @type {any} */ (v).audioTracks;
      const audio = track ? track.kind : null;
      const hasAudio = tracks && typeof tracks.length === 'number' && tracks.length > 0 ? true
        : audio ? audio !== 'none' : tracks && typeof tracks.length === 'number' ? false : null;
      const out = { duration, w: v.videoWidth, h: v.videoHeight, hasAudio, audio, poster: /** @type {{ blob: Blob, w: number, h: number } | null} */ (null) };
      try {
        const size = /** @type {{ w: number, h: number }} */ (fitSize(v.videoWidth, v.videoHeight, POSTER_MAX));
        const { c } = await grab(v, Math.min(1, (Number.isFinite(duration) ? duration : 0) / 2), size, signal);
        try { out.poster = { blob: await jpeg(c), w: size.w, h: size.h }; } finally { release(c); }
      } catch (e) { if (cancelled(e)) throw e; /* 没有封面也能用 */ }
      return out;
    } finally { close(); }
  },
  /**
   * 按 times 抽画面：每张 { at, shot: { blob, w, h }（长边 ≤ 1600，能当成品图）, ai: Blob（长边 ≤ AI_FRAME_MAX）, luma }；onFrame(第几张, 一共几张)
   * @param {Blob} file @param {number[]} times @param {{ signal?: AbortSignal | null, onFrame?: (i: number, n: number) => void }} [o]
   */
  async frames(file, times, { signal = null, onFrame = () => {} } = {}) {
    await whenVisible(signal);
    const { v, close } = await open(file, signal);
    /** @type {Array<{ at: number, shot: { blob: Blob, w: number, h: number }, ai: Blob, luma: Uint8Array | null }>} */
    const out = [];
    // 读的时候页面被切走过几次（跳不过去的那一张要是赶上了，不算格式的问题）
    let hides = 0;
    const onVis = () => { if (hidden()) hides++; };
    document.addEventListener('visibilitychange', onVis);
    try {
      let misses = 0, again = 0;
      for (let i = 0; i < times.length; i++) {
        if (signal && signal.aborted) throw new AiError('cancelled');
        await whenVisible(signal);
        const before = hides;
        /** @type {HTMLCanvasElement | null} */
        let big = null, small = null;
        try {
          const size = /** @type {{ w: number, h: number }} */ (fitSize(v.videoWidth, v.videoHeight, PHOTO_MAX));
          const got = await grab(v, times[i], size, signal, out.length ? out[out.length - 1] : null);
          big = got.c;
          const shot = await jpeg(big);
          const aiSize = /** @type {{ w: number, h: number }} */ (fitSize(size.w, size.h, AI_FRAME_MAX));
          let ai = shot;
          if (aiSize.w !== size.w) { small = shrinkCanvas(big, size.w, size.h, aiSize); ai = await jpeg(small); }
          out.push({ at: times[i], shot: { blob: shot, w: size.w, h: size.h }, ai, luma: got.luma });
          misses = 0; again = 0;
        } catch (e) {
          if (cancelled(e)) throw e;
          if ((hides !== before || hidden()) && again < MAX_HIDDEN_RETRIES) { again++; i--; continue; }   // 回来再跳这一张
          if (++misses >= MAX_MISSES) break;
        } finally { release(big); release(small); }
        onFrame(i + 1, times.length);
      }
    } finally { document.removeEventListener('visibilitychange', onVis); close(); }
    if (!out.length) throw new AiError('videoUnread');
    return out;
  },
  /**
   * 声音 → { samples（一个声道，AUDIO_RATE）, rate, expected（应有多少秒：声音那一轨的长度，不知道 null）, partial（后面有一段解不出来） }，
   * 读不了 → { samples: null, reason }：noAudio 没有声音轨、codec 不是能读的格式（不是 AAC、又大得不能整个解）、bad 解不出来。
   * 停下了不再读下一块、不再解下一段（core 的 readAac 每一步都看 signal）；等着的、停不下来的那一段不等它（untilAbort）。
   * onProgress(解好几段, 一共几段)：只给 AAC 一段段解的
   * @param {Blob} file @param {{ signal?: AbortSignal | null, onProgress?: (done: number, total: number) => void }} [o]
   * @returns {Promise<{ samples: Float32Array, rate: number, expected: number | null, partial: boolean } | { samples: null, reason: 'noAudio' | 'codec' | 'bad' }>}
   */
  async audio(file, { signal = null, onProgress = () => {} } = {}) {
    const before = audioQueue;
    /** @type {() => void} */
    let finish = () => {};
    const mine = new Promise(r => { finish = () => r(undefined); });
    audioQueue = Promise.all([before, mine]).then(() => {});
    // 停下了马上回来（untilAbort），可正在解的那一段还在解：排队的下一个要等的是它，不是这个函数回来
    const busy = { last: Promise.resolve() };
    try {
      await untilAbort(before, signal);
      return await decodeFile(file, signal, onProgress, busy);
    } finally { busy.last.then(finish, finish); }
  },
};

/** audio 的身体（排着队的那一个） */
async function decodeFile(/** @type {Blob} */ file, /** @type {AbortSignal | null} */ signal, /** @type {(d: number, n: number) => void} */ onProgress,
  /** @type {{ last: Promise<void> }} */ busy) {
  const read = (/** @type {number} */ o, /** @type {number} */ n) => file.slice(o, o + n).arrayBuffer().then(b => new Uint8Array(b));
  /** @type {import('../core/mp4.js').AudioTrack | null} */
  let track = null;
  try {
    const moov = await untilAbort(findMoov(read, file.size), signal);
    track = moov ? parseAudioTrack(moov, file.size) : null;
  } catch (e) { if (cancelled(e)) throw e; track = null; }
  if (track && track.kind === 'none') return { samples: null, reason: /** @type {const} */ ('noAudio') };
  const ac = audioContext();
  if (!ac) return { samples: null, reason: /** @type {const} */ ('bad') };
  const decode = async (/** @type {Uint8Array} */ bytes) => {
    const job = decodeWith(ac, /** @type {ArrayBuffer} */ (bytes.buffer.byteLength === bytes.length ? bytes.buffer : bytes.slice().buffer));
    busy.last = job.then(() => {}, () => {});
    const buf = await job;
    return { channels: Array.from({ length: buf.numberOfChannels }, (_, i) => buf.getChannelData(i)), rate: buf.sampleRate };
  };
  if (track && track.kind === 'aac') {
    try { return await readAac({ read, track, decode, signal, onGroup: onProgress }); } catch (e) { if (cancelled(e)) throw e; /* 拆出来的解不了：试退路 */ }
  }
  // 退路：不是 AAC、拆不开的，小文件整个交给 decodeAudioData（WebKit 不认 QuickTime 的 ftyp，改成 mp42）；大的不读（会挤崩页面，也只解前 32 MiB）
  const other = !!track && track.kind === 'other';
  if (file.size > AI_AUDIO_WHOLE_MAX) return { samples: null, reason: /** @type {const} */ (other ? 'codec' : 'bad') };
  try {
    if (signal && signal.aborted) throw new AiError('cancelled');
    const bytes = asMp4(await untilAbort(read(0, file.size), signal));
    const pcm = await untilAbort(decode(bytes), signal);
    return { samples: resample(downmix(pcm.channels), pcm.rate, AUDIO_RATE), rate: AUDIO_RATE, expected: null, partial: false };
  } catch (e) {
    if (cancelled(e)) throw e;
    return { samples: null, reason: /** @type {const} */ (other ? 'codec' : 'bad') };
  }
}
