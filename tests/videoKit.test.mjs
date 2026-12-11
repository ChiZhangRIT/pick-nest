// ui/video.js（第 24 步真的读视频的那一层）在假的浏览器里：<video>、canvas、OfflineAudioContext 都是编出来的（不解码真的视频），
// 查那几条只在浏览器里才有的路：Safari 说时长是 Infinity 时跳到很远找真的结尾、再不行看 mvhd；关了面板马上放掉 <video>；
// 跳过去交了上一帧（一模一样）、交了空的，挪一点再跳；声音只 slice 声音那几帧、拼成 ADTS 一段段解，不整个读进内存；
// 不是 AAC 的小文件整个解（QuickTime 的 ftyp 改成 mp42）、大的不读；没有声音轨；两次导入的声音排着队解；停下了不再解下一段
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { videoKit } from '../src/ui/video.js';
import { AUDIO_RATE } from '../src/core/aiVideo.js';
import { cat, box, full, be, str, makeFile, splitAdts } from './helpers/mp4.mjs';

class Target {
  constructor() { this.ls = {}; }
  addEventListener(k, f) { (this.ls[k] ||= new Set()).add(f); }
  removeEventListener(k, f) { if (this.ls[k]) this.ls[k].delete(f); }
  emit(k) { for (const f of [...(this.ls[k] || [])]) f({ type: k }); }
}
/** 假的浏览器：env.meta 是视频的样子（w、h、duration、realDuration：跳到很远以后才知道的、hang：一直读不到），env.stale：第一次跳到这几个时刻交上一帧 */
function install(meta = {}) {
  const env = { meta: { w: 720, h: 1280, duration: 9, ...meta }, stale: new Set(), staleUsed: new Set(), videos: [], revoked: [], decodes: [], acRates: [], seeks: [], decode: null };
  class FakeVideo extends Target {
    constructor() { super(); this.style = {}; this.attrs = {}; this.videoWidth = 0; this.videoHeight = 0; this.readyState = 0; this._t = 0; this._dur = NaN; this.shown = null; this.removed = false; this.audioTracks = { length: 1 }; env.videos.push(this); }
    setAttribute(k, v) { this.attrs[k] = v; }
    removeAttribute(k) { delete this.attrs[k]; if (k === 'src') this._src = ''; }
    set src(u) { this._src = u; }
    get src() { return this._src; }
    load() {
      if (!this._src || env.meta.hang) return;
      setTimeout(() => { this.videoWidth = env.meta.w; this.videoHeight = env.meta.h; this._dur = env.meta.duration; this.readyState = 4; this.emit('loadedmetadata'); }, 0);
    }
    get duration() { return this._dur; }
    play() { this.shown = this.frameAt(this._t); return Promise.resolve(); }
    pause() {}
    get currentTime() { return this._t; }
    set currentTime(t) {
      if (t > 1e9) {                              // 跳到很远：Safari 去找真的结尾
        env.seeks.push('far');
        if (env.meta.realDuration) { this._dur = env.meta.realDuration; setTimeout(() => this.emit('durationchange'), 0); }
        this._t = Number.isFinite(this._dur) ? this._dur : 0;
        setTimeout(() => this.emit('seeked'), 0);
        return;
      }
      env.seeks.push(t);
      const prev = this.shown, key = Math.round(t * 100) / 100;
      this._t = t;
      const stale = env.stale.has(key) && !env.staleUsed.has(key);
      if (stale) env.staleUsed.add(key);
      this.shown = stale ? prev : this.frameAt(t);
      setTimeout(() => this.emit('seeked'), 0);
    }
    frameAt(t) { return 'scene' + Math.floor(t / 3); }       // 3 秒一个镜头
    remove() { this.removed = true; }
  }
  /** 画出来的「像素」：白的（只铺了底）是一样一个颜色；别的按画的是哪个镜头编一个不一样的花样 */
  const pattern = (content, w, h) => {
    const d = new Uint8ClampedArray(w * h * 4);
    let hash = 0;
    for (const ch of String(content)) hash = (hash * 31 + ch.charCodeAt(0)) % 997;
    for (let k = 0; k < w * h; k++) { const v = content === 'white' || content == null ? 255 : 40 + ((k * 37 + hash * 11) % 180); d[k * 4] = d[k * 4 + 1] = d[k * 4 + 2] = v; d[k * 4 + 3] = 255; }
    return d;
  };
  class FakeCanvas {
    constructor() { this.width = 0; this.height = 0; this.content = null; }
    getContext() {
      const c = this;
      return { fillStyle: '', imageSmoothingEnabled: true, imageSmoothingQuality: 'high', fillRect() { c.content = 'white'; },
        drawImage(src) { const got = src instanceof FakeVideo ? src.shown : src.content; if (got != null) c.content = got; },
        getImageData(x, y, w, h) { return { data: pattern(c.content, w, h) }; } };
    }
    toBlob(cb) { setTimeout(() => cb(new Blob(['IMG:' + this.content], { type: 'image/jpeg' })), 0); }
  }
  class FakeAC {
    constructor(ch, len, rate) { this.sampleRate = rate; env.acRates.push(rate); }
    decodeAudioData(buf, ok, bad) { const p = env.decode(new Uint8Array(buf)); p.then(ok, bad); return p; }
  }
  const doc = new Target();
  Object.assign(doc, { visibilityState: 'visible', body: { append() {} }, createElement: (t) => (t === 'video' ? new FakeVideo() : new FakeCanvas()) });
  const saved = { document: globalThis.document, AC: globalThis.OfflineAudioContext, create: URL.createObjectURL, revoke: URL.revokeObjectURL };
  globalThis.document = doc;
  globalThis.OfflineAudioContext = FakeAC;
  URL.createObjectURL = () => 'blob:fake/' + env.videos.length;
  URL.revokeObjectURL = (u) => env.revoked.push(u);
  env.restore = () => { globalThis.document = saved.document; globalThis.OfflineAudioContext = saved.AC; URL.createObjectURL = saved.create; URL.revokeObjectURL = saved.revoke; };
  /** 假的解码：ADTS 的数帧（每帧 1024 个样本，44.1 kHz 两个声道）；别的照 env.whole */
  env.decode = async (bytes) => {
    env.decodes.push(bytes);
    if (bytes[0] === 0xff && (bytes[1] & 0xf6) === 0xf0) {
      if (env.holdDecode) await env.holdDecode();
      const n = splitAdts(bytes).length;
      return audioBuffer(n * 1024, 44100);
    }
    return env.whole(bytes);
  };
  return env;
}
const audioBuffer = (length, sampleRate) => ({ numberOfChannels: 2, sampleRate, length, duration: length / sampleRate, getChannelData: () => new Float32Array(length).fill(0.25) });
/** 一个 Blob，记下每次 slice 的大小（查没有整个读进内存） */
function sliced(bytes, type = 'video/mp4') {
  const b = new Blob([bytes], { type });
  const slices = [];
  return { size: b.size, type, name: 'x.mp4', slices, slice: (a, z) => { slices.push(z - a); return b.slice(a, z); } };
}
const moovOnly = (seconds) => cat(box('ftyp', str('isom')), box('moov', full('mvhd', 0, be(0, 4), be(0, 4), be(1000, 4), be(seconds * 1000, 4), new Uint8Array(80))), box('mdat', new Uint8Array(64)));

test('probe：Safari 说时长是 Infinity——跳到很远让它找真的结尾（再跳回开头）；还是不知道就看 moov 的 mvhd；声音从 moov 里看；封面', async () => {
  let env = install({ duration: Infinity, realDuration: 42 });
  try {
    const { file } = makeFile();
    const p = await videoKit.probe(new Blob([file]));
    assert.equal(p.duration, 42);
    assert.deepEqual([p.w, p.h, p.hasAudio, p.audio], [720, 1280, true, 'aac']);
    assert.ok(p.poster && (await p.poster.blob.text()).startsWith('IMG:scene'));
    assert.deepEqual(env.seeks, ['far', 0, 1], '跳到很远、跳回开头，再去拿封面（1 秒那一帧）');
    assert.equal(env.videos[0].removed, true, '用完放掉 <video>');
    assert.equal(env.revoked.length, 1, '放掉 object URL');
  } finally { env.restore(); }
  env = install({ duration: NaN });
  try {
    const p = await videoKit.probe(new Blob([moovOnly(12)]));
    assert.equal(p.duration, 12, '跳了也不知道：用 mvhd 的');
    assert.equal(p.audio, 'none', 'moov 里没有声音轨');
    assert.equal(p.hasAudio, true, 'audioTracks 说有的先信它');
  } finally { env.restore(); }
  env = install({ duration: NaN });
  try {
    const p = await videoKit.probe(new Blob([new Uint8Array(100).fill(0xff)]));
    assert.ok(Number.isNaN(p.duration), '不是 MP4、也跳不出来：交给 videoProblem 说读不出来');
    assert.equal(p.audio, null);
  } finally { env.restore(); }
});

test('probe：关了面板（signal）马上停下、放掉 <video> 和 object URL', async () => {
  const env = install({ hang: true });
  try {
    const ctl = new AbortController();
    const going = videoKit.probe(new Blob([makeFile().file]), { signal: ctl.signal });
    await new Promise(r => setTimeout(r, 5));
    assert.equal(env.videos.length, 1);
    ctl.abort();
    await assert.rejects(going, (e) => e.code === 'cancelled');
    assert.equal(env.videos[0].removed, true);
    assert.equal(env.revoked.length, 1);
  } finally { env.restore(); }
});

test('frames：跳过去交的是上一帧（一模一样）、交的是空的，挪一点再跳——不然换了字幕的那张被当成同一张扔掉', async () => {
  const env = install({ duration: 9 });
  try {
    env.stale = new Set([3.5, 0.5]);              // 3.5 秒第一次交的还是 0.5 秒那一帧；0.5 秒第一次交上一帧（还没有）= 空的
    const fr = await videoKit.frames(new Blob([makeFile().file]), [0.5, 3.5, 6.5]);
    assert.deepEqual(await Promise.all(fr.map(f => f.shot.blob.text())), ['IMG:scene0', 'IMG:scene1', 'IMG:scene2']);
    assert.ok(fr.every(f => f.luma && f.luma.length === 32 * 32), '比较用的小灰度图');
    assert.equal(fr[0].shot.w, 720);
    assert.equal(env.videos[0].removed, true);
  } finally { env.restore(); }
});

test('audio：MP4 / MOV 里的 AAC 只 slice 声音那几帧、拼成 ADTS 一段段解（不整个读），接成 16 kHz；QuickTime 的也一样', async () => {
  for (const o of [{}, { mov: true, moovAtEnd: true }]) {
    const env = install();
    try {
      // 6000 帧 ≈ 139 秒；每 200 帧一块，块之间夹着 300 KB 的「视频」（比 readWindows 合着读的 256 KB 远：一块一块读）
      const { file } = makeFile({ frames: Array.from({ length: 6000 }, () => 20), runs: [[1, 200]], gap: 300 * 1024, ...o });
      const f = sliced(file);
      const progress = [];
      const a = await videoKit.audio(f, { onProgress: (d, n) => progress.push([d, n]) });
      assert.equal(a.rate, AUDIO_RATE);
      assert.ok(Math.abs(a.expected - (6000 * 1024) / 44100) < 1e-6);
      assert.ok(Math.abs(a.samples.length / AUDIO_RATE - a.expected) < 0.05, `解出来 ${a.samples.length / AUDIO_RATE} 秒`);
      assert.equal(a.partial, false);
      assert.equal(env.decodes.length, 2, '两分钟一段：两段');
      assert.ok(env.decodes.every(b => b[0] === 0xff && b[1] === 0xf1), '交给解码的是 ADTS');
      assert.deepEqual(progress, [[1, 2], [2, 2]]);
      const moovLen = Math.max(...f.slices);
      const reads = f.slices.filter(n => n !== moovLen && n > 16);
      assert.ok(reads.length >= 30 && reads.every(n => n <= 200 * 20), '一块一读：只读声音那几帧（moov 以外；分段的地方一块分两次）');
      assert.ok(f.slices.reduce((a, b) => a + b, 0) < file.length / 20, `一共读了 ${f.slices.reduce((a, b) => a + b, 0)} / ${file.length} 字节`);
      assert.deepEqual(env.acRates, [16000], '按 16 kHz 建的解码器');
    } finally { env.restore(); }
  }
});

test('audio：不是 AAC 的小文件整个解（QuickTime 的 ftyp 改成 mp42 才肯），大的不读；没有声音轨；解不出来', async () => {
  let env = install();
  try {
    env.whole = async (bytes) => { if (String.fromCharCode(...bytes.subarray(8, 12)) === 'qt  ') throw null; return audioBuffer(44100, 44100); };
    const small = sliced(makeFile({ format: 'alac', mov: true }).file);
    const a = await videoKit.audio(small);
    assert.ok(a.samples && Math.abs(a.samples.length - AUDIO_RATE) < 2, '改成 mp42 以后解出来了');
    assert.equal(a.expected, null, '不知道应有多长：和视频的长度比');
    const big = makeFile({ format: 'alac' }).file;
    const huge = sliced(cat(big, new Uint8Array(31 * 1024 * 1024)));
    const n = env.decodes.length;
    assert.deepEqual(await videoKit.audio(huge), { samples: null, reason: 'codec' });
    assert.equal(env.decodes.length, n, '大的不整个读、不解');
    assert.ok(Math.max(...huge.slices) < 1024 * 1024);
    assert.deepEqual(await videoKit.audio(sliced(makeFile({ noSound: true }).file)), { samples: null, reason: 'noAudio' });
    env.whole = async () => { throw null; };
    assert.deepEqual(await videoKit.audio(sliced(new Uint8Array(5000).fill(7))), { samples: null, reason: 'bad' }, '认不出的小文件：整个试了也解不出来');
  } finally { env.restore(); }
});

test('audio：两次导入排着队解（上一次停下了、它那一段还在解，这一次等它，不叠两份内存）；停下了不再解下一段', async () => {
  const env = install();
  try {
    const { file } = makeFile({ frames: Array.from({ length: 6000 }, () => 20), runs: [[1, 8]] });
    let release = () => {};
    const order = [];
    env.holdDecode = () => new Promise(r => { order.push('start'); release = () => { order.push('end'); r(); }; });
    const ctl = new AbortController();
    const first = videoKit.audio(sliced(file), { signal: ctl.signal });
    await new Promise(r => setTimeout(r, 10));
    assert.equal(env.decodes.length, 1, '第一次在解第一段');
    ctl.abort();
    await assert.rejects(first, (e) => e.code === 'cancelled', '停下：马上回来');
    const second = videoKit.audio(sliced(file));
    await new Promise(r => setTimeout(r, 10));
    assert.equal(env.decodes.length, 1, '第二次等着：第一次那一段还没解完');
    env.holdDecode = null;
    release();
    const a = await second;
    assert.ok(a.samples.length > 0);
    assert.equal(env.decodes.length, 3, '第一次停下以后不再解它的第二段；第二次解了两段');
    assert.deepEqual(order, ['start', 'end']);
  } finally { env.restore(); }
});
