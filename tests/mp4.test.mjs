// MP4 / MOV 里的声音（第 24 步，core/mp4.js 和 core/aiVideo.js 的 readAac）：用编出来的盒子（不是真的视频文件）查——
// moov 在开头、在最后，64 位的 mdat、co64、stsc 好几段、stz2、MOV 的 v1 声音描述（esds 在 wave 里）、不是 AAC 的、没有声音轨的、
// AudioSpecificConfig（LC、HE-AAC 的核心、ADTS 写不出来的）、ADTS 头的字节、读的时候合成几块、拼出来的 ADTS、一段段解、停下了不再读、解到一半解不了
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boxesIn, findMoov, movieSeconds, parseAudioTrack, ascFromEsds, parseAsc, adtsHeader, sampleGroups, readWindows, toAdts, isQuickTime, asMp4, MOOV_MAX } from '../src/core/mp4.js';
import { readAac, audioShortfall, AUDIO_RATE } from '../src/core/aiVideo.js';
import { AiError } from '../src/core/aiImport.js';

import { cat, be, u8, str, box, full, ascOf, esds, makeFile, memRead, splitAdts } from './helpers/mp4.mjs';

test('ADTS 头：已知的几种配置逐字节对得上（AAC-LC 44.1 kHz 立体声、48 kHz 单声道），帧长 13 位', () => {
  assert.deepEqual([...adtsHeader({ profile: 1, sfi: 4, channels: 2 }, 371)], [0xff, 0xf1, 0x50, 0x80, 0x2f, 0x5f, 0xfc]);
  assert.deepEqual([...adtsHeader({ profile: 1, sfi: 3, channels: 1 }, 200)], [0xff, 0xf1, 0x4c, 0x40, 0x19, 0xff, 0xfc]);
  const big = adtsHeader({ profile: 1, sfi: 4, channels: 2 }, 5000);
  assert.equal(((big[3] & 3) << 11) | (big[4] << 3) | (big[5] >> 5), 5007);
  assert.equal(big[2] >> 6, 1, 'profile 写在最高两位');
});

test('AudioSpecificConfig：LC、HE-AAC（用里面的核心）、ADTS 写不出来的（object type 31 以后、声道 0、采样率要另写）', () => {
  assert.deepEqual(parseAsc(ascOf(2, 4, 2)), { profile: 1, sfi: 4, rate: 44100, channels: 2 });
  assert.deepEqual(parseAsc(ascOf(2, 3, 1)), { profile: 1, sfi: 3, rate: 48000, channels: 1 });
  // HE-AAC：aot 5、sfi 6（24 kHz 的核心）、立体声、扩展采样率 3（48 kHz）、核心 aot 2
  const he = u8((5 << 3) | (6 >> 1), ((6 & 1) << 7) | (2 << 3) | (3 >> 1), ((3 & 1) << 7) | (2 << 2));
  assert.deepEqual(parseAsc(he), { profile: 1, sfi: 6, rate: 24000, channels: 2 });
  assert.equal(parseAsc(ascOf(2, 4, 0)), null, '声道要看 PCE');
  assert.equal(parseAsc(u8(0xf8, 0x00, 0x00)), null, 'object type 31 以后（扩展的）');
  assert.equal(parseAsc(u8((2 << 3) | 7, 0x80 | (2 << 3))), null, '采样率编号 15：要另写 24 位');
  assert.equal(parseAsc(u8()), null);
  // esds：不是 MPEG-4 音频的（0x6B 是 MP3）不收
  const e = esds(ascOf(2, 4, 2));
  assert.deepEqual([...ascFromEsds(e, 8, e.length)], [...ascOf(2, 4, 2)]);
  const mp3 = esds(ascOf(2, 4, 2), 0x6b);
  assert.equal(ascFromEsds(mp3, 8, mp3.length), null);
});

test('moov 在开头、在最后（mdat 用 64 位的大小也行）都找得到，只读盒子头和 moov 本身；不是 MP4、moov 太大 → null', async () => {
  for (const o of [{}, { moovAtEnd: true }, { moovAtEnd: true, bigMdat: true }]) {
    const { file, read } = makeFile(o);
    const moov = await findMoov(read, file.length);
    assert.ok(moov && String.fromCharCode(...moov.subarray(4, 8)) === 'moov', JSON.stringify(o));
    assert.equal(movieSeconds(moov), 12, 'mvhd：12000 / 1000');
    const readBytes = read.calls.reduce((n, [, len]) => n + len, 0);
    assert.ok(readBytes <= 16 * 3 + moov.length, `只读了盒子头和 moov（${readBytes} 字节）`);
  }
  const junk = new Uint8Array(1000).fill(0xff);
  assert.equal(await findMoov(memRead(junk), junk.length), null, '第一个盒子都不像');
  const noMoov = cat(box('ftyp', str('isom')), box('mdat', new Uint8Array(100)));
  assert.equal(await findMoov(memRead(noMoov), noMoov.length), null);
  const huge = cat(box('ftyp', str('isom')), be(MOOV_MAX + 9, 4), str('moov'));
  assert.equal(await findMoov(memRead(huge), MOOV_MAX + 100), null, 'moov 大得不对');
  assert.equal(boxesIn(u8(0, 0, 0, 4, 1, 2), 0, 6).length, 0, '大小不对的停下');
});

test('声音轨：每帧的位置、大小（stsc 好几段、co64、stz2）、多少秒；MOV（qt 品牌、v1 描述、esds 在 wave 里、minf 里的 dhlr）；没有声音轨 none；不是 AAC other', async () => {
  for (const o of [{}, { moovAtEnd: true }, { co64: true }, { stz2: true }, { mov: true, moovAtEnd: true }, { runs: [[1, 3], [2, 1], [4, 2]] }]) {
    const { file, frames, read } = makeFile(o);
    const track = parseAudioTrack(await findMoov(read, file.length), file.length);
    assert.equal(track.kind, 'aac', JSON.stringify(o));
    assert.deepEqual([track.profile, track.sfi, track.rate, track.channels], [1, 4, 44100, 2]);
    assert.deepEqual([...track.sizes], frames);
    // 每帧的字节真的在那个位置（0xA0 + 第几帧）
    for (let i = 0; i < frames.length; i++) {
      const at = track.offsets[i];
      assert.ok(file.subarray(at, at + track.sizes[i]).every(x => x === 0xa0 + i), `${JSON.stringify(o)} 第 ${i} 帧`);
    }
    assert.ok(Math.abs(track.seconds - (frames.length * 1024) / 44100) < 1e-9);
    assert.ok(track.durs.every(d => Math.abs(d - 1024 / 44100) < 1e-12));
  }
  const mov = makeFile({ mov: true, moovAtEnd: true });
  assert.ok(isQuickTime(mov.file.subarray(0, 32)));
  assert.ok(!isQuickTime(makeFile().file.subarray(0, 32)));
  const patched = asMp4(mov.file);
  assert.equal(String.fromCharCode(...patched.subarray(8, 12)), 'mp42', '退路：QuickTime 的 ftyp 改成 mp42（WebKit 才肯整个解）');
  assert.equal(String.fromCharCode(...mov.file.subarray(8, 12)), 'qt  ', '改的是拷贝');
  assert.equal(asMp4(makeFile().file).length, makeFile().file.length);
  // 没有声音轨、不是 AAC、样本表对不上
  const none = makeFile({ noSound: true });
  assert.deepEqual(parseAudioTrack(await findMoov(none.read, none.file.length)), { kind: 'none' });
  const alac = makeFile({ format: 'alac' });
  assert.deepEqual(parseAudioTrack(await findMoov(alac.read, alac.file.length)), { kind: 'other', format: 'alac' });
  const pce = makeFile({ asc: ascOf(2, 4, 0) });
  assert.equal(parseAudioTrack(await findMoov(pce.read, pce.file.length)).kind, 'other', 'ADTS 写不出来的 AAC：交给退路');
  const cut = makeFile();
  assert.equal(parseAudioTrack(await findMoov(cut.read, cut.file.length), cut.file.length - 10).kind, 'other', '帧越出了文件（文件不完整）');
  assert.equal(parseAudioTrack(u8(0, 0, 0, 8, 0x66, 0x72, 0x65, 0x65)), null, '不是 moov');
});

test('一段段读：按秒分段；挨着的、隔得不远的合成一次读（隔得远的、太长的分开）；拼出来的 ADTS 每帧一个头、身体就是那一帧', async () => {
  const { file, frames, read } = makeFile({ frames: Array.from({ length: 50 }, (_, i) => 200 + (i % 7)), runs: [[1, 3], [5, 2]] });
  const track = parseAudioTrack(await findMoov(read, file.length), file.length);
  const groups = sampleGroups(track, (10 * 1024) / 44100 - 1e-9);
  assert.deepEqual(groups.map(g => [g.start, g.end]), [[0, 10], [10, 20], [20, 30], [30, 40], [40, 50]]);
  const wins = readWindows(track, 0, 50);
  assert.equal(wins.length, 1, '中间只夹着 50 字节的视频：一次读完');
  const apart = readWindows(track, 0, 50, { maxGap: 10 });
  assert.equal(apart.length, Math.ceil(3 / 3) + Math.ceil((50 - 3 * 4) / 2) + 3, '隔得远：一块一读');
  assert.ok(readWindows(track, 0, 50, { maxSpan: 1000 }).every(w => w.length <= 1000));
  const bytes = await Promise.all(apart.map(w => read(w.offset, w.length)));
  const adts = toAdts(track, apart, bytes);
  const fr = splitAdts(adts);
  assert.equal(fr.length, 50);
  fr.forEach(([head, body], i) => {
    assert.deepEqual([...head], [...adtsHeader(track, frames[i])]);
    assert.ok(body.length === frames[i] && body.every(x => x === 0xa0 + i));
  });
  assert.throws(() => toAdts(track, apart, bytes.map(b => b.subarray(0, 3))), /short-read/);
});

test('readAac：一段段读、解、接成 16 kHz 单声道；停下了不再读、不再解；解到一半解不了交回前面的（partial），第一段就解不了抛出来；解得短了要说', async () => {
  const { file, read } = makeFile({ frames: Array.from({ length: 431 }, () => 100), runs: [[1, 4]], gap: 2000 });   // 431 帧 ≈ 10 秒
  const track = parseAudioTrack(await findMoov(read, file.length), file.length);
  /** 假的解码：数 ADTS 里几帧，每帧 1024 个样本、两个声道、44.1 kHz */
  const decodes = [];
  const decode = async (adts) => { const n = splitAdts(adts).length; decodes.push(n); return { channels: [new Float32Array(n * 1024).fill(0.2), new Float32Array(n * 1024).fill(0.4)], rate: 44100 }; };
  const progress = [];
  const out = await readAac({ read, track, decode, maxS: 3, onGroup: (d, n) => progress.push([d, n]) });
  assert.equal(decodes.reduce((a, b) => a + b, 0), 431, '每一帧都解了');
  assert.equal(decodes.length, 4, '10 秒、每段 3 秒');
  assert.deepEqual(progress.map(p => p[1]), [4, 4, 4, 4]);
  assert.equal(out.rate, AUDIO_RATE);
  assert.ok(Math.abs(out.samples.length / AUDIO_RATE - out.expected) < 0.05, '解出来的和应有的一样长');
  assert.ok(Math.abs(out.samples[100] - 0.3) < 1e-6, '两个声道平均');
  assert.equal(out.partial, false);
  assert.equal(audioShortfall({ decoded: out.samples.length / AUDIO_RATE, expected: out.expected, video: 10 }), null);
  // 停下：解完第一段就停，后面的不再读、不再解
  const ctl = new AbortController();
  read.calls.length = 0;
  let n = 0;
  await assert.rejects(readAac({ read, track, maxS: 3, signal: ctl.signal, decode: async (a) => { n++; ctl.abort(); return decode(a); } }), (e) => e instanceof AiError && e.code === 'cancelled');
  assert.equal(n, 1);
  const readsAfter = read.calls.length;
  await new Promise(r => setTimeout(r, 5));
  assert.equal(read.calls.length, readsAfter, '停下以后不再读');
  // 第二段解不了：交回第一段，partial；第一段就解不了：抛出来
  let k = 0;
  const half = await readAac({ read, track, maxS: 3, decode: async (a) => { if (k++ === 1) throw null; return decode(a); } });
  assert.equal(half.partial, true);
  const short = audioShortfall({ decoded: half.samples.length / half.rate, expected: half.expected, video: 10 });
  assert.ok(short && Math.abs(short.got - 3) < 0.1 && Math.abs(short.want - half.expected) < 1e-9, '「旁白只读出了前 0:03」');
  await assert.rejects(readAac({ read, track, maxS: 3, decode: async () => { throw new Error('decode'); } }), /decode/);
});

test('解得够不够长：比声音轨（不知道的用视频）短 5 秒以上才说；一两秒是编码器的补白', () => {
  assert.equal(audioShortfall({ decoded: 899, expected: 900 }), null);
  assert.deepEqual(audioShortfall({ decoded: 103.6, expected: 900, video: 900 }), { got: 103.6, want: 900 });
  assert.deepEqual(audioShortfall({ decoded: 401, expected: null, video: 900 }), { got: 401, want: 900 }, '整个文件解的：和视频比');
  assert.equal(audioShortfall({ decoded: 50, expected: 52, video: 300 }), null, '声音轨本来就比视频短：和声音轨比');
  assert.deepEqual(audioShortfall({ decoded: 0, expected: 30 }), { got: 0, want: 30 });
  assert.equal(audioShortfall({ decoded: 10, expected: null, video: null }), null, '不知道应有多长：不说');
});
