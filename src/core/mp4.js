// @ts-check
// MP4 / MOV 里的声音（第 24 步视频导入）：不碰 DOM、不解码，只看盒子（box / atom）。为什么要自己拆：
//   - iPhone「照片」给的多半是 .MOV（ftyp 是 `qt  `），WebKit 的 decodeAudioData 整个文件交给它时不认，直接 reject（同样的字节把 ftyp 改成 mp42 就解得出来）；
//   - decodeAudioData 交给它一个大文件时只解前 32 MiB 左右、不报错，15 分钟的视频只回来一两分钟的声音；
//   - 整个文件 arrayBuffer() 进内存，几百 MB 的在 iPhone 上会把页面挤崩。
// 所以：只读盒子的头（Blob.slice），找到 moov（在开头、在最后都行），从声音那一轨的样本表算出每一帧 AAC 在文件里的位置和大小，
// 一段段（约 2 分钟）只读那几帧，每帧前面加 7 字节的 ADTS 头，交给 decodeAudioData（ADTS 是一串独立的 AAC 帧，WebKit 认，解得完）。
// 读文件的方法由调用的地方给（read(offset, length) → Uint8Array：页面是 Blob.slice，测试是内存里编出来的盒子）。
// 只认 AAC（mp4a + esds，AAC-LC / HE-AAC 的核心）；ALAC、Opus、PCM 这些交给页面的退路（小文件整个解，见 ui/video.js）。

/** @typedef {(offset: number, length: number) => Promise<Uint8Array>} ReadFn */
/**
 * 声音那一轨（parseAudioTrack 的结果）：
 *   none：找到了 moov，里面没有声音轨；other：有声音，不是能拆成 ADTS 的 AAC（format 是样本描述的四个字，比如 alac、Opus、sowt）；
 *   aac：profile 是 ADTS 头里的（AAC 的 object type − 1），sfi 是采样率的编号，rate 是它的采样率，channels 是声道配置；
 *   offsets / sizes 每一帧在文件里的位置、大小，durs 每一帧多少秒（stts 换算的），seconds 一共多少秒
 * @typedef {{ kind: 'none' } | { kind: 'other', format: string }
 *   | { kind: 'aac', profile: number, sfi: number, rate: number, channels: number, offsets: Float64Array, sizes: Uint32Array, durs: Float64Array, seconds: number }} AudioTrack
 */

export const MOOV_MAX = 64 * 1024 * 1024;   // moov 再大就不对了：15 分钟的视频样本表也就一两 MB
const ADTS_MAX_FRAME = 8191 - 7;            // ADTS 的帧长只有 13 位
export const AAC_RATES = Object.freeze([96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350]);
const CONTAINERS = new Set(['moov', 'trak', 'mdia', 'minf', 'stbl', 'wave']);

const fourcc = (/** @type {Uint8Array} */ b, /** @type {number} */ i) => String.fromCharCode(b[i], b[i + 1], b[i + 2], b[i + 3]);
const u32 = (/** @type {Uint8Array} */ b, /** @type {number} */ i) => ((b[i] << 24) >>> 0) + (b[i + 1] << 16) + (b[i + 2] << 8) + b[i + 3];
const u64 = (/** @type {Uint8Array} */ b, /** @type {number} */ i) => u32(b, i) * 4294967296 + u32(b, i + 4);
const u16 = (/** @type {Uint8Array} */ b, /** @type {number} */ i) => (b[i] << 8) + b[i + 1];

/**
 * 一层的盒子：[{ type, start, body, end }]（body 是头后面；size 是 1 的看 64 位的大小，0 的到 end 为止）；坏了的（大小不对、超出）停在那里
 * @param {Uint8Array} b @param {number} start @param {number} end
 */
export function boxesIn(b, start, end) {
  /** @type {Array<{ type: string, start: number, body: number, end: number }>} */
  const out = [];
  let p = start;
  while (p + 8 <= end) {
    let size = u32(b, p), body = p + 8;
    const type = fourcc(b, p + 4);
    if (size === 1) { if (p + 16 > end) break; size = u64(b, p + 8); body = p + 16; }
    else if (size === 0) size = end - p;
    if (size < body - p || p + size > end) break;
    out.push({ type, start: p, body, end: p + size });
    p += size;
  }
  return out;
}
const child = (/** @type {Uint8Array} */ b, /** @type {{ body: number, end: number }} */ box, /** @type {string} */ type) => boxesIn(b, box.body, box.end).find(x => x.type === type) || null;

/**
 * 找 moov：从头一个个读顶层盒子的头（16 字节），mdat 这些大的跳过不读；moov 在开头（faststart）、在最后（iPhone、ffmpeg 默认）都找得到。
 * 不是 MP4 / MOV（第一个盒子不像样）、没有 moov、太大 → null。只读盒子头和 moov 本身，不读整个文件
 * @param {ReadFn} read @param {number} size 文件多大
 * @returns {Promise<Uint8Array | null>}
 */
export async function findMoov(read, size) {
  let p = 0, first = true;
  while (p + 8 <= size) {
    const h = await read(p, Math.min(16, size - p));
    if (h.length < 8) return null;
    let len = u32(h, 0);
    const type = fourcc(h, 4);
    if (first && !/^[a-z0-9 ]{4}$/i.test(type)) return null;     // 第一个盒子的名字都不像：不是 MP4
    first = false;
    let head = 8;
    if (len === 1) { if (h.length < 16) return null; len = u64(h, 8); head = 16; }
    else if (len === 0) len = size - p;
    if (len < head) return null;
    if (type === 'moov') {
      if (len > MOOV_MAX || p + len > size) return null;
      return read(p, len);
    }
    p += len;
  }
  return null;
}

/** 整部视频多长（mvhd，秒）；读不出 → null。Safari 有时说时长是 Infinity，用它补 @param {Uint8Array} moov */
export function movieSeconds(moov) {
  const top = boxesIn(moov, 0, moov.length)[0];
  if (!top || top.type !== 'moov') return null;
  const h = child(moov, top, 'mvhd');
  if (!h) return null;
  const v = moov[h.body];
  const scale = v === 1 ? u32(moov, h.body + 20) : u32(moov, h.body + 12);
  const dur = v === 1 ? u64(moov, h.body + 24) : u32(moov, h.body + 16);
  return scale > 0 && dur > 0 && dur !== 0xffffffff ? dur / scale : null;
}

// ---------- esds / AudioSpecificConfig ----------
/** 描述符的长度：每个字节 7 位，最高位是「还有」 */
function descr(/** @type {Uint8Array} */ b, /** @type {number} */ p, /** @type {number} */ end) {
  if (p >= end) return null;
  const tag = b[p++];
  let len = 0;
  for (let i = 0; i < 4 && p < end; i++) { const x = b[p++]; len = (len << 7) | (x & 0x7f); if (!(x & 0x80)) break; }
  return { tag, body: p, end: Math.min(end, p + len) };
}
/**
 * esds 盒子的身体 → AudioSpecificConfig 的字节；不是 MPEG-4 / MPEG-2 的 AAC（objectTypeIndication 不是 0x40、0x66–0x68）→ null
 * @param {Uint8Array} b @param {number} body @param {number} end
 */
export function ascFromEsds(b, body, end) {
  const es = descr(b, body + 4, end);                     // 前 4 个字节是 version / flags
  if (!es || es.tag !== 0x03) return null;
  let p = es.body + 2;                                    // ES_ID
  const flags = b[p++];
  if (flags & 0x80) p += 2;                               // streamDependenceFlag
  if (flags & 0x40) p += 1 + b[p];                        // URL_Flag
  if (flags & 0x20) p += 2;                               // OCRstreamFlag
  while (p < es.end) {
    const d = descr(b, p, es.end);
    if (!d) return null;
    if (d.tag === 0x04) {
      const oti = b[d.body];
      if (oti !== 0x40 && oti !== 0x66 && oti !== 0x67 && oti !== 0x68) return null;
      const dsi = descr(b, d.body + 13, d.end);
      return dsi && dsi.tag === 0x05 && dsi.end > dsi.body ? b.slice(dsi.body, dsi.end) : null;
    }
    p = d.end;
  }
  return null;
}
/**
 * AudioSpecificConfig → ADTS 头要的（profile = object type − 1、采样率编号、声道配置）；ADTS 写不出来的（object type 不是 1–4、
 * 采样率不在表里、声道要看 PCE）→ null。HE-AAC（5 / 29）用里面的核心（一般是 AAC-LC、一半的采样率）：WebKit 只解核心也够语音转文字用（反正要降到 16 kHz）
 * @param {Uint8Array} asc @returns {{ profile: number, sfi: number, rate: number, channels: number } | null}
 */
export function parseAsc(asc) {
  let bit = 0;
  const bits = (/** @type {number} */ n) => { let v = 0; for (let i = 0; i < n; i++, bit++) v = (v << 1) | ((asc[bit >> 3] >> (7 - (bit & 7))) & 1); return v; };
  if (!asc || asc.length < 2) return null;
  const aot = () => { const a = bits(5); return a === 31 ? 32 + bits(6) : a; };
  let type = aot();
  let sfi = bits(4);
  if (sfi === 15) return null;
  const channels = bits(4);
  if (type === 5 || type === 29) {
    const ext = bits(4);
    if (ext === 15) bits(24);
    type = aot();
  }
  if (type < 1 || type > 4 || sfi >= AAC_RATES.length || channels < 1 || channels > 7) return null;
  return { profile: type - 1, sfi, rate: AAC_RATES[sfi], channels };
}
/**
 * 一帧 AAC 前面的 7 字节 ADTS 头（MPEG-4、不带 CRC、缓冲区写 0x7FF「不定」、一个块）
 * @param {{ profile: number, sfi: number, channels: number }} c @param {number} payload 这一帧多少字节（不算头）
 */
export function adtsHeader({ profile, sfi, channels }, payload) {
  const len = payload + 7;
  return Uint8Array.of(0xff, 0xf1,
    ((profile & 3) << 6) | ((sfi & 15) << 2) | ((channels >> 2) & 1),
    ((channels & 3) << 6) | ((len >> 11) & 3),
    (len >> 3) & 0xff,
    ((len & 7) << 5) | 0x1f,
    0xfc);
}

// ---------- 样本表 ----------
/** 样本描述（stsd 的第一项）→ { format, asc }；MOV 的声音描述 v1 / v2 多 16 / 36 字节，esds 可能在 wave 里面 */
function sampleEntry(/** @type {Uint8Array} */ b, /** @type {{ body: number, end: number }} */ stsd) {
  const entries = boxesIn(b, stsd.body + 8, stsd.end);
  const e = entries[0];
  if (!e) return null;
  const format = e.type;
  if (format !== 'mp4a') return { format, asc: null };
  const ver = u16(b, e.body + 8);
  const kids = e.body + 28 + (ver === 1 ? 16 : ver === 2 ? 36 : 0);
  /** @type {(s: number, t: number, depth: number) => Uint8Array | null} */
  const find = (s, t, depth) => {
    for (const x of boxesIn(b, s, t)) {
      if (x.type === 'esds') return ascFromEsds(b, x.body, x.end);
      if (x.type === 'wave' && depth < 3) { const r = find(x.body, x.end, depth + 1); if (r) return r; }
    }
    return null;
  };
  let asc = kids < e.end ? find(kids, e.end, 0) : null;
  // 版本写得不对的（偶尔有）：在这一项里找 esds 这四个字
  for (let p = e.body; !asc && p + 8 < e.end; p++) if (fourcc(b, p + 4) === 'esds' && p + u32(b, p) <= e.end && u32(b, p) > 12) asc = ascFromEsds(b, p + 8, p + u32(b, p));
  return { format, asc };
}
/**
 * moov → 声音那一轨（第一条 handler 是 soun 的）。只看 mdia/hdlr（minf 里 MOV 还有一个 dhlr 的 hdlr，不是它）、mdhd 的时间刻度、
 * stbl 的 stsd / stts / stsc / stsz（或 stz2）/ stco（或 co64）。样本表对不上（帧数、块数、越出文件）→ other（交给退路），不猜
 * @param {Uint8Array} moov @param {number} [fileSize] 给了就查每一帧没有越出文件
 * @returns {AudioTrack | null} moov 坏了 → null
 */
export function parseAudioTrack(moov, fileSize = Infinity) {
  const top = boxesIn(moov, 0, moov.length)[0];
  if (!top || top.type !== 'moov') return null;
  for (const trak of boxesIn(moov, top.body, top.end).filter(x => x.type === 'trak')) {
    const mdia = child(moov, trak, 'mdia');
    const hdlr = mdia && child(moov, mdia, 'hdlr');
    if (!mdia || !hdlr || fourcc(moov, hdlr.body + 8) !== 'soun') continue;
    const mdhd = child(moov, mdia, 'mdhd');
    const minf = child(moov, mdia, 'minf');
    const stbl = minf && child(moov, minf, 'stbl');
    const stsd = stbl && child(moov, stbl, 'stsd');
    if (!mdhd || !stbl || !stsd) return { kind: 'other', format: '?' };
    const scale = moov[mdhd.body] === 1 ? u32(moov, mdhd.body + 20) : u32(moov, mdhd.body + 12);
    const entry = sampleEntry(moov, stsd);
    if (!entry) return { kind: 'other', format: '?' };
    const cfg = entry.asc ? parseAsc(entry.asc) : null;
    if (!cfg) return { kind: 'other', format: entry.format };
    const table = sampleTable(moov, stbl, scale, fileSize);
    return table ? { kind: 'aac', ...cfg, ...table } : { kind: 'other', format: entry.format };
  }
  return { kind: 'none' };
}
/** stsz / stz2 → 每一帧多大；stsc + stco / co64 → 每一帧在哪；stts → 每一帧多少秒 */
function sampleTable(/** @type {Uint8Array} */ b, /** @type {{ body: number, end: number }} */ stbl, /** @type {number} */ scale, /** @type {number} */ fileSize) {
  const get = (/** @type {string} */ t) => child(b, stbl, t);
  const stsz = get('stsz'), stz2 = get('stz2'), stsc = get('stsc'), stco = get('stco'), co64 = get('co64'), stts = get('stts');
  if (!(stsz || stz2) || !stsc || !(stco || co64) || !(scale > 0)) return null;
  // 帧的大小
  let count, sizes;
  if (stsz) {
    const fixed = u32(b, stsz.body + 4);
    count = u32(b, stsz.body + 8);
    if (!fixed && stsz.body + 12 + count * 4 > stsz.end) return null;
    sizes = new Uint32Array(count);
    for (let i = 0; i < count; i++) sizes[i] = fixed || u32(b, stsz.body + 12 + i * 4);
  } else {
    const box = /** @type {{ body: number, end: number }} */ (stz2);
    const field = b[box.body + 7];
    count = u32(b, box.body + 8);
    if (![4, 8, 16].includes(field) || box.body + 12 + Math.ceil((count * field) / 8) > box.end) return null;
    sizes = new Uint32Array(count);
    for (let i = 0; i < count; i++) {
      const at = box.body + 12;
      sizes[i] = field === 16 ? u16(b, at + i * 2) : field === 8 ? b[at + i] : (b[at + (i >> 1)] >> (i & 1 ? 0 : 4)) & 15;
    }
  }
  if (!count) return null;                                // 分段的 MP4（moof）：样本不在 moov 里
  // 块的位置
  const cbox = /** @type {{ body: number, end: number }} */ (co64 || stco);
  const chunks = u32(b, cbox.body + 4), wide = !!co64;
  if (cbox.body + 8 + chunks * (wide ? 8 : 4) > cbox.end) return null;
  const chunkAt = (/** @type {number} */ c) => (wide ? u64(b, cbox.body + 8 + c * 8) : u32(b, cbox.body + 8 + c * 4));
  // 每个块几帧（一段一段的：从 first_chunk 起到下一段的前一个块）
  const runs = u32(b, stsc.body + 4);
  if (!runs || stsc.body + 8 + runs * 12 > stsc.end) return null;
  const offsets = new Float64Array(count);
  let s = 0;
  for (let r = 0; r < runs && s < count; r++) {
    const first = u32(b, stsc.body + 8 + r * 12) - 1, per = u32(b, stsc.body + 12 + r * 12);
    const next = r + 1 < runs ? u32(b, stsc.body + 8 + (r + 1) * 12) - 1 : chunks;
    if (first < 0 || next <= first || next > chunks || !per) return null;
    for (let c = first; c < next && s < count; c++) {
      let at = chunkAt(c);
      for (let k = 0; k < per && s < count; k++, s++) { offsets[s] = at; at += sizes[s]; }
    }
  }
  if (s !== count) return null;
  for (let i = 0; i < count; i++) if (offsets[i] + sizes[i] > fileSize || sizes[i] > ADTS_MAX_FRAME || !sizes[i]) return null;
  // 每帧多少秒（stts 没写全的照最后一个）
  const durs = new Float64Array(count);
  let i = 0, last = 1024;
  if (stts) {
    const n = u32(b, stts.body + 4);
    for (let e = 0; e < n && i < count && stts.body + 16 + e * 8 <= stts.end; e++) {
      const k = u32(b, stts.body + 8 + e * 8), d = u32(b, stts.body + 12 + e * 8);
      last = d;
      for (let j = 0; j < k && i < count; j++) durs[i++] = d / scale;
    }
  }
  for (; i < count; i++) durs[i] = last / scale;
  let seconds = 0;
  for (let j = 0; j < count; j++) seconds += durs[j];
  return { offsets, sizes, durs, seconds };
}

/**
 * 帧分成一段段（每段大约 maxS 秒，按 stts 的时长加）：[{ start, end, seconds }]（帧的下标，[start, end)）
 * @param {{ durs: Float64Array }} track @param {number} maxS
 */
export function sampleGroups(track, maxS) {
  /** @type {Array<{ start: number, end: number, seconds: number }>} */
  const out = [];
  let start = 0, sec = 0;
  for (let i = 0; i < track.durs.length; i++) {
    sec += track.durs[i];
    if (sec >= maxS) { out.push({ start, end: i + 1, seconds: sec }); start = i + 1; sec = 0; }
  }
  if (start < track.durs.length) out.push({ start, end: track.durs.length, seconds: sec });
  return out;
}
/**
 * 一段帧要从文件里读哪几块：挨着的、隔得不远的（中间夹着一点视频，maxGap 以内）合成一次读（最多 maxSpan）——
 * 交错存的视频一秒一两个声音块，一块块 slice 要几万次；夹着的视频读进来马上扔掉。→ [{ offset, length, first, last }]（这一块里是第 first 到 last − 1 帧）
 * @param {{ offsets: Float64Array, sizes: Uint32Array }} track @param {number} start @param {number} end
 * @param {{ maxGap?: number, maxSpan?: number }} [o]
 */
export function readWindows(track, start, end, { maxGap = 256 * 1024, maxSpan = 4 * 1024 * 1024 } = {}) {
  /** @type {Array<{ offset: number, length: number, first: number, last: number }>} */
  const out = [];
  let cur = null;
  for (let i = start; i < end; i++) {
    const a = track.offsets[i], z = a + track.sizes[i];
    if (cur && a >= cur.offset + cur.length && a - (cur.offset + cur.length) <= maxGap && z - cur.offset <= maxSpan) { cur.length = z - cur.offset; cur.last = i + 1; continue; }
    cur = { offset: a, length: z - a, first: i, last: i + 1 };
    out.push(cur);
  }
  return out;
}
/**
 * 读好的几块 → 一串 ADTS（每帧前面一个头）
 * @param {{ profile: number, sfi: number, channels: number, offsets: Float64Array, sizes: Uint32Array }} track
 * @param {Array<{ offset: number, first: number, last: number }>} windows @param {Uint8Array[]} bytes 每一块读出来的
 */
export function toAdts(track, windows, bytes) {
  let total = 0;
  for (const w of windows) for (let i = w.first; i < w.last; i++) total += track.sizes[i] + 7;
  const out = new Uint8Array(total);
  let p = 0;
  windows.forEach((w, k) => {
    const buf = bytes[k];
    for (let i = w.first; i < w.last; i++) {
      const at = track.offsets[i] - w.offset, n = track.sizes[i];
      if (at < 0 || at + n > buf.length) throw new Error('short-read');
      out.set(adtsHeader(track, n), p); p += 7;
      out.set(buf.subarray(at, at + n), p); p += n;
    }
  });
  return out;
}

/** 是不是 QuickTime（ftyp 的主品牌是 `qt  `） @param {Uint8Array} head 文件开头几十个字节 */
export const isQuickTime = (head) => !!head && head.length >= 12 && fourcc(head, 4) === 'ftyp' && fourcc(head, 8) === 'qt  ';
/**
 * 退路（小文件整个交给 decodeAudioData）用：QuickTime 的 ftyp 改成 mp42（WebKit 不认 `qt  `，同样的盒子改个名字就认）。
 * 改的是拷贝，原来的不动；不是 QuickTime 的原样返回
 * @param {Uint8Array} bytes
 */
export function asMp4(bytes) {
  if (!isQuickTime(bytes)) return bytes;
  const out = bytes.slice();
  out.set([0x6d, 0x70, 0x34, 0x32], 8);                 // 'mp42'
  return out;
}
