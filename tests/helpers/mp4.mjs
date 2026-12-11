// 编出来的 MP4 / MOV 盒子（第 24 步的测试用：core/mp4.js 的拆声音、ui/video.js 的假浏览器）。只用编的字节，不读真的视频文件。
import assert from 'node:assert/strict';

export const cat = (...xs) => { const out = new Uint8Array(xs.reduce((n, x) => n + x.length, 0)); let o = 0; for (const x of xs) { out.set(x, o); o += x.length; } return out; };
export const be = (n, bytes) => { const out = new Uint8Array(bytes); for (let i = bytes - 1; i >= 0; i--) { out[i] = n % 256; n = Math.floor(n / 256); } return out; };
export const u8 = (...xs) => Uint8Array.from(xs);
export const str = (s) => Uint8Array.from(s, c => c.charCodeAt(0));
export const box = (type, ...body) => { const b = cat(...body); return cat(be(8 + b.length, 4), str(type), b); };
export const full = (type, v, ...body) => box(type, u8(v, 0, 0, 0), ...body);
/** ASC：object type、采样率编号、声道（LC 两个字节） */
export const ascOf = (aot, sfi, ch) => u8((aot << 3) | (sfi >> 1), ((sfi & 1) << 7) | (ch << 3));
/** esds：ES_Descriptor(3) > DecoderConfig(4, oti) > DecSpecificInfo(5) */
export const esds = (asc, oti = 0x40) => full('esds', 0, u8(0x03, 0x80, 0x80, 0x80, 29 + asc.length, 0, 1, 0, 0x04, 0x80, 0x80, 0x80, 18 + asc.length, oti, 0x15, 0, 0, 0, 0, 1, 0xf4, 0, 0, 1, 0xf4, 0, 0x05, 0x80, 0x80, 0x80, asc.length), asc, u8(0x06, 1, 2));
/** 声音的样本描述：ISO 的 v0（esds 直接在里面）或者 MOV 的 v1（多 16 字节，esds 在 wave 里） */
export function mp4a(asc, { mov = false, format = 'mp4a' } = {}) {
  const common = cat(new Uint8Array(6), be(1, 2), be(mov ? 1 : 0, 2), new Uint8Array(6), be(2, 2), be(16, 2), be(mov ? 0xfffe : 0, 2), be(0, 2), be(44100 * 65536, 4));
  if (format !== 'mp4a') return box(format, common, box('alac', new Uint8Array(24)));
  return mov ? box('mp4a', common, be(1024, 4), be(0, 4), be(0, 4), be(2, 4), box('wave', box('frma', str('mp4a')), box('mp4a', be(0, 4)), esds(asc), be(0, 8)))
    : box('mp4a', common, esds(asc));
}
/**
 * 一个文件：ftyp、moov（声音轨 + 一条视频轨）、mdat（声音帧的字节是 0xA0 + 第几帧，夹着视频的字节）。
 * frames：每帧多大；perChunk：stsc 的几段 [first_chunk, samples_per_chunk]；moovAtEnd；co64；stz2；mov（qt 品牌 + v1 描述 + minf 里多一个 dhlr）；
 * bigMdat：mdat 用 64 位的大小
 */
export function makeFile({ frames = [300, 280, 310, 290, 305, 295, 300], runs = [[1, 2], [3, 1]], moovAtEnd = false, co64 = false, stz2 = false, mov = false, bigMdat = false,
  asc = ascOf(2, 4, 2), format = 'mp4a', timescale = 44100, noSound = false, gap = 50 } = {}) {
  // 按 stsc 分块
  const chunkSizes = [];
  let s = 0;
  for (let c = 1; s < frames.length; c++) {
    const run = [...runs].reverse().find(r => r[0] <= c);
    const n = Math.min(run[1], frames.length - s);
    chunkSizes.push(frames.slice(s, s + n)); s += n;
  }
  const build = (offsets) => {
    const stco = co64 ? full('co64', 0, be(offsets.length, 4), ...offsets.map(o => be(o, 8))) : full('stco', 0, be(offsets.length, 4), ...offsets.map(o => be(o, 4)));
    const stsz = stz2 ? full('stz2', 0, u8(0, 0, 0, 16), be(frames.length, 4), ...frames.map(f => be(f, 2))) : full('stsz', 0, be(0, 4), be(frames.length, 4), ...frames.map(f => be(f, 4)));
    const stbl = box('stbl', full('stsd', 0, be(1, 4), mp4a(asc, { mov, format })), full('stts', 0, be(1, 4), be(frames.length, 4), be(1024, 4)),
      full('stsc', 0, be(runs.length, 4), ...runs.map(([f, n]) => cat(be(f, 4), be(n, 4), be(1, 4)))), stsz, stco);
    const hd = (t) => full('hdlr', 0, be(0, 4), str(t), new Uint8Array(13));
    const soun = box('trak', full('tkhd', 0, new Uint8Array(80)), box('mdia', full('mdhd', 0, be(0, 4), be(0, 4), be(timescale, 4), be(frames.length * 1024, 4), be(0, 4)),
      hd(noSound ? 'text' : 'soun'), box('minf', full('smhd', 0, be(0, 4)), ...(mov ? [full('hdlr', 0, str('dhlr'), str('alis'), new Uint8Array(13))] : []), stbl)));
    const vide = box('trak', box('mdia', full('mdhd', 0, be(0, 4), be(0, 4), be(600, 4), be(6000, 4), be(0, 4)), hd('vide'), box('minf', box('stbl', full('stsd', 0, be(0, 4))))));
    return box('moov', full('mvhd', 0, be(0, 4), be(0, 4), be(1000, 4), be(12000, 4), new Uint8Array(80)), vide, soun);
  };
  const ftyp = box('ftyp', str(mov ? 'qt  ' : 'isom'), be(0x200, 4), str(mov ? 'qt  ' : 'isommp42'));
  // mdat 的身体：每块前面夹 gap 字节的「视频」
  let body = [], frameNo = 0;
  const rel = [];
  let pos = 0;
  for (const ch of chunkSizes) {
    body.push(new Uint8Array(gap).fill(0x11)); pos += gap;
    rel.push(pos);
    for (const size of ch) { body.push(new Uint8Array(size).fill(0xa0 + frameNo)); pos += size; frameNo++; }
  }
  const mdatBody = cat(...body);
  const mdatHead = bigMdat ? cat(be(1, 4), str('mdat'), be(16 + mdatBody.length, 8)) : cat(be(8 + mdatBody.length, 4), str('mdat'));
  const probe = build(rel.map(() => 0));          // 先量 moov 多大（偏移是定长的，大小不变）
  const mdatStart = moovAtEnd ? ftyp.length : ftyp.length + probe.length;
  const moov = build(rel.map(r => mdatStart + mdatHead.length + r));
  const file = moovAtEnd ? cat(ftyp, mdatHead, mdatBody, moov) : cat(ftyp, moov, mdatHead, mdatBody);
  return { file, frames, read: memRead(file) };
}
export function memRead(file) {
  const calls = [];
  const read = async (o, n) => { calls.push([o, n]); return file.slice(o, o + n); };
  read.calls = calls;
  return read;
}
/** 一串 ADTS → 每帧的 [头, 身体]（查 toAdts 拼得对不对） */
export function splitAdts(b) {
  const out = [];
  for (let p = 0; p < b.length;) {
    assert.equal(b[p], 0xff); assert.equal(b[p + 1] & 0xf6, 0xf0);
    const len = ((b[p + 3] & 3) << 11) | (b[p + 4] << 3) | (b[p + 5] >> 5);
    out.push([b.subarray(p, p + 7), b.subarray(p + 7, p + len)]);
    p += len;
  }
  return out;
}

