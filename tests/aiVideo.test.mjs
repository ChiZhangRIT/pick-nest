// 视频导入（第 24 步）的规则（core/aiVideo.js，和 core/aiImport.js 里视频的那部分）：抽哪几个时刻、去掉差不多一样的画面（小灰度图）、
// 声音的换算和切段、WAV 的字节、语音转文字的请求（multipart、型号、key 只在 Authorization 里）和返回的检查、型号用不了换 whisper-1、
// 哪些出错整个停下、哪些只算这一段没转成；交给 AI 的请求里画面带时间、旁白带时间、规矩里有做法和「都是数据」、画面的张数上限。
// 全部用编出来的数据和假的 fetch，不真的调 OpenAI；key 是编的（sk-test-…）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { frameTimes, lumaOf, frameDiff, sameFrame, isBlank, identicalFrames, areaShrink, dedupeFrames, downmix, resample, rms, speechParts, encodeWav, videoProblem, audioSkip,
  narrationNote, transcriptionForm, parseTranscription, transcribeNarration, transcribeTimeout, untilAbort,
  AI_VIDEO_MAX_S, AI_CHUNK_S, AUDIO_RATE, THUMB, AI_TRANSCRIBE_MODEL, AI_TRANSCRIBE_FALLBACK, AI_AUDIO_WHOLE_MAX, AI_VIDEO_MAX_BYTES, AI_TRANSCRIBE_PARALLEL } from '../src/core/aiVideo.js';
import { buildRequest, instructionsFor, importRecipe, checkInput, linkMode, errorMessage, fmtClock, AiError, AI_VIDEO_FRAMES, AI_FRAME_DETAIL, AI_MAX_IMAGES } from '../src/core/aiImport.js';
import { t, setLang } from '../src/i18n.js';

const KEY = 'sk-test-' + 'Vd0Vd1Vd'.repeat(4);
const JPEG = (s) => 'data:image/jpeg;base64,' + Buffer.from(s).toString('base64');
const R = 16000;
/** 编出来的「说话」：一段一段的正弦波（音量 a），没有随机数（每次跑都一样） */
const tone = (sec, a = 0.1, rate = R) => Float32Array.from({ length: Math.round(sec * rate) }, (_, i) => a * Math.sin(i / 7) * (0.6 + 0.4 * Math.sin(i / 3000)));
const concat = (...xs) => { const out = new Float32Array(xs.reduce((n, x) => n + x.length, 0)); let o = 0; for (const x of xs) { out.set(x, o); o += x.length; } return out; };
/** 小灰度图：一个底色，可以在第 row 行改几个格子（字幕换了一行） */
const thumb = (base = 120, { row = -1, cells = 0, by = 40, noise = 0 } = {}) => Uint8Array.from({ length: THUMB * THUMB }, (_, i) => {
  const r = Math.floor(i / THUMB), c = i % THUMB;
  const v = base + (r * 3 + c) % 50 + (noise ? ((i * 7) % (2 * noise + 1)) - noise : 0);
  return Math.max(0, Math.min(255, r === row && c < cells ? v + by : v));
});

/** 假的 OpenAI：记下每次的地址、头、表单；reply(url, form, i) → { status, body } */
function fakeOpenAI(reply) {
  const calls = [];
  const f = async (url, init) => {
    const form = init.body instanceof FormData ? Object.fromEntries([...init.body.entries()]) : null;
    const call = { url, init, form, json: form ? null : JSON.parse(init.body) };
    calls.push(call);
    const r = await reply(url, call, calls.length - 1);
    return { ok: r.status >= 200 && r.status < 300, status: r.status, json: async () => r.body };
  };
  f.calls = calls;
  return f;
}
const said = (text) => () => ({ status: 200, body: { text, usage: { type: 'tokens', input_tokens: 10, output_tokens: 5 } } });

test('抽哪几个时刻：开头结尾让开半秒、中间平均分，最密 3 秒一张，最多 16 张；读不出时长的不抽', () => {
  assert.deepEqual(frameTimes(10), [0.5, 3.5, 6.5, 9.5]);
  const t30 = frameTimes(30);
  assert.equal(t30.length, 10);
  assert.deepEqual([t30[0], t30.at(-1)], [0.5, 29.5]);
  for (let i = 1; i < t30.length; i++) assert.ok(t30[i] - t30[i - 1] >= 3 - 1e-9, '最密 3 秒一张');
  assert.equal(frameTimes(60).length, AI_VIDEO_FRAMES);
  const long = frameTimes(AI_VIDEO_MAX_S);
  assert.equal(long.length, AI_VIDEO_FRAMES, '越长越稀，张数不变');
  assert.deepEqual([long[0], long.at(-1)], [0.5, AI_VIDEO_MAX_S - 0.5]);
  assert.ok(Math.abs((long[1] - long[0]) - 59.933) < 0.01);
  assert.deepEqual(frameTimes(1), [0.5], '一秒的：中间一张');
  assert.deepEqual(frameTimes(4), [0.5, 3.5]);
  for (const bad of [0, -3, NaN, Infinity, undefined]) assert.deepEqual(frameTimes(bad), [], String(bad));
  assert.deepEqual(frameTimes(100, { max: 4 }), [0.5, 33.5, 66.5, 99.5]);
  for (const d of [2.5, 7, 45, 123.4, 600]) {
    const ts = frameTimes(d);
    assert.ok(ts.every((x, i) => x >= 0 && x <= d && (i === 0 || x > ts[i - 1])), `${d}：从小到大、在视频里`);
  }
});

test('小灰度图：RGBA → 亮度；一样的、只有噪点的算同一个画面，换了一行字幕的不算；黑场去掉；和上一张留下的比（慢慢移的镜头攒够了也留）', () => {
  assert.deepEqual([...lumaOf([255, 255, 255, 255, 0, 0, 0, 255, 255, 0, 0, 255, 0, 0, 255, 255], 2, 2)], [255, 0, 76, 29]);
  const a = thumb();
  assert.equal(frameDiff(a, a), 0);
  assert.ok(sameFrame(a, thumb(120, { noise: 3 })), '压缩的噪点');
  assert.ok(sameFrame(a, thumb(120, { row: 28, cells: 2 })), '嘴动了一两格');
  assert.ok(!sameFrame(a, thumb(120, { row: 28, cells: 12 })), '镜头不动、字幕换了一行：要留着（字幕写着用量）');
  assert.ok(!sameFrame(a, thumb(200)), '换了镜头');
  assert.equal(frameDiff(a, new Uint8Array(10)), Infinity);
  assert.ok(isBlank(new Uint8Array(THUMB * THUMB).fill(3)), '黑场');
  assert.ok(isBlank(Uint8Array.from({ length: 64 }, (_, i) => 250 + (i % 5))), '白场');
  assert.ok(!isBlank(a));
  const f = (at, luma) => ({ at, luma });
  const kept = dedupeFrames([
    f(0.5, new Uint8Array(THUMB * THUMB)),            // 黑场
    f(3.5, a), f(6.5, thumb(120, { noise: 2 })), f(9.5, thumb(120, { noise: 3 })),   // 同一个镜头说了好几秒
    f(12.5, thumb(120, { row: 28, cells: 12 })),       // 字幕换了
    f(15.5, thumb(200)), f(18.5, null), f(21.5, null),  // 读不出像素的：都留着
  ]);
  assert.deepEqual(kept.map(x => x.at), [3.5, 12.5, 15.5, 18.5, 21.5]);
  // 慢慢移：每张只比上一张多变一格，和「上一张留下的」比，攒到第 3 格就留一张
  const pan = [0, 1, 2, 3, 4, 5, 6].map(k => f(k, thumb(120, { row: 5, cells: k, by: 30 })));
  assert.deepEqual(dedupeFrames(pan).map(x => x.at), [0, 3, 6]);
  assert.deepEqual(dedupeFrames([]), []);
});

test('声音：几个声道取平均；降采样每段取平均（一样的信号还是一样）、升采样线性插值；响度', () => {
  assert.deepEqual([...downmix([Float32Array.from([1, 0.5, 0]), Float32Array.from([0, 0.5, 1, 9])])], [0.5, 0.5, 0.5]);
  const one = Float32Array.from([0.2, 0.3]);
  assert.equal(downmix([one]), one, '单声道不复制');
  assert.equal(downmix([]).length, 0);
  const flat = new Float32Array(48000).fill(0.25);
  const down = resample(flat, 48000, R);
  assert.equal(down.length, R);
  assert.ok(down.every(x => Math.abs(x - 0.25) < 1e-6));
  // 48k 里一高一低交替（24 kHz，听不到的高音）：降到 16k 以后平均掉，不折回来变成杂音
  const buzz = Float32Array.from({ length: 4800 }, (_, i) => (i % 2 ? 0.5 : -0.5));
  assert.ok(rms(resample(buzz, 48000, R)) < 0.2);
  assert.deepEqual([...resample(Float32Array.from([0, 1]), 8000, R)].map(x => +x.toFixed(3)), [0, 0.5, 1, 1]);
  assert.equal(resample(one, R, R), one);
  assert.equal(Math.round(resample(tone(3, 0.1, 44100), 44100, R).length), 3 * R);
  assert.equal(rms(Float32Array.from([3, -3, 3, -3])), 3);
  assert.equal(rms(new Float32Array(0)), 0);
});

test('WAV：44 字节的头（RIFF、PCM、单声道、16 kHz、16 位），样本是小端的 int16，超出的削掉、NaN 当 0', () => {
  const w = encodeWav(Float32Array.from([0, 1, -1, 0.5, -0.5, 2, NaN]), R);
  assert.equal(w.length, 44 + 7 * 2);
  const v = new DataView(w.buffer);
  const str = (o, n) => String.fromCharCode(...w.subarray(o, o + n));
  assert.deepEqual([str(0, 4), v.getUint32(4, true), str(8, 4), str(12, 4), v.getUint32(16, true)], ['RIFF', 36 + 14, 'WAVE', 'fmt ', 16]);
  assert.deepEqual([v.getUint16(20, true), v.getUint16(22, true), v.getUint32(24, true), v.getUint32(28, true), v.getUint16(32, true), v.getUint16(34, true)],
    [1, 1, 16000, 32000, 2, 16], 'PCM、单声道、16 kHz、每秒 32000 字节、每个样本 2 字节、16 位');
  assert.deepEqual([str(36, 4), v.getUint32(40, true)], ['data', 14]);
  assert.deepEqual(Array.from({ length: 7 }, (_, i) => v.getInt16(44 + i * 2, true)), [0, 32767, -32768, 16384, -16384, 32767, 0]);
  assert.equal(encodeWav(new Float32Array(0)).length, 44);
  // 2 分钟一段：3.8 MB，离 25 MB 的上传上限很远
  assert.ok(44 + AI_CHUNK_S * AUDIO_RATE * 2 < 4 * 1024 * 1024);
});

test('切段：每段最多 2 分钟、差不多一样长，切口挪到最安静的地方（不切断一句话）；听不到声音的段不发；太短的不转', () => {
  const five = tone(300);
  const parts = speechParts(five, R);
  assert.equal(parts.length, 3, '5 分钟 → 3 段');
  assert.equal(parts[0].start, 0);
  assert.equal(parts.at(-1).end, five.length);
  for (let i = 1; i < parts.length; i++) assert.equal(parts[i].start, parts[i - 1].end, '接着的，不丢一截');
  for (const p of parts) assert.ok((p.end - p.start) / R <= AI_CHUNK_S + 10, '最多 2 分钟（挪切口最多前后 5 秒）');
  // 一分钟（切口本来在 100 秒）附近有一段安静：切在安静的那里
  const gap = concat(tone(97), new Float32Array(R * 2), tone(101));   // 97–99 秒没声音
  const [p1, p2] = speechParts(gap, R);
  assert.ok(p1.end / R > 97 && p1.end / R < 99, `切在 ${p1.end / R}`);
  assert.equal(p2.start, p1.end);
  assert.deepEqual(speechParts(tone(90), R), [{ start: 0, end: 90 * R }], '不到 2 分钟：一段');
  assert.deepEqual(speechParts(new Float32Array(R * 200), R), [], '整段静音：不发');
  assert.deepEqual(speechParts(tone(0.3), R), [], '不到半秒');
  // 中间那段两分钟都没声音：不发它
  const mid = speechParts(concat(tone(120), new Float32Array(R * 120), tone(120)), R);
  assert.equal(mid.length, 2);
  assert.ok(mid[0].end <= 125 * R && mid[1].start >= 235 * R);
});

test('选好的视频能不能用：读不出时长、画面 → videoUnread；超过 15 分钟 → videoLong；声音要不要读；旁白怎么样了写哪一句', () => {
  assert.equal(videoProblem({ duration: 42, w: 720, h: 1280 }), null);
  assert.equal(videoProblem({ duration: AI_VIDEO_MAX_S, w: 1, h: 1 }), null);
  assert.equal(videoProblem({ duration: AI_VIDEO_MAX_S + 30, w: 720, h: 1280 }), 'videoLong');
  for (const bad of [null, {}, { duration: NaN, w: 1, h: 1 }, { duration: Infinity, w: 1, h: 1 }, { duration: 10, w: 0, h: 0 }]) assert.equal(videoProblem(bad), 'videoUnread', JSON.stringify(bad));
  assert.equal(videoProblem({ duration: 42, w: 720, h: 1280, size: AI_VIDEO_MAX_BYTES + 1 }), 'videoBig');
  assert.equal(videoProblem({ duration: 42, w: 720, h: 1280, size: 285e6 }), null, '几百 MB 的照样读（声音是一段段拆出来的）');
  assert.equal(audioSkip({ hasAudio: false, size: 10 }), 'noAudio');
  assert.equal(audioSkip({ audio: 'none' }), 'noAudio', 'moov 里没有声音轨');
  assert.equal(audioSkip({ audio: 'aac', size: 1.5e9 }), null, 'AAC 的多大都读：只读声音那几帧');
  assert.equal(audioSkip({ audio: 'other', size: AI_AUDIO_WHOLE_MAX + 1 }), 'codec', '不是 AAC、又大得不能整个解');
  assert.equal(audioSkip({ audio: 'other', size: AI_AUDIO_WHOLE_MAX }), null, '小的整个解（退路）');
  assert.equal(audioSkip({ size: 1 }), null, '不知道有没有音轨：读一下');
  assert.equal(narrationNote({ parts: 0, failed: 0, said: 0 }), 'quiet');
  assert.equal(narrationNote({ parts: 2, failed: 2, said: 0 }), 'sttFailed');
  assert.equal(narrationNote({ parts: 3, failed: 1, said: 2 }), 'sttSome');
  assert.equal(narrationNote({ parts: 2, failed: 0, said: 0 }), 'noSpeech');
  assert.equal(narrationNote({ parts: 2, failed: 0, said: 2 }), null);
  assert.deepEqual([0, 0.4, 59.9, 65.4, 754, 3600, 3725].map(fmtClock), ['0:00', '0:00', '0:59', '1:05', '12:34', '1:00:00', '1:02:05']);
  assert.equal(fmtClock(NaN), '0:00');
});

test('语音转文字的请求：POST /v1/audio/transcriptions，multipart（WAV 文件、型号、json、做菜的提示，不指定语言），key 只在 Authorization 头里；返回的严格查', async () => {
  const form = transcriptionForm({ wav: encodeWav(tone(1)), lang: 'zh-Hant-TW' });
  const fields = Object.fromEntries([...form.entries()]);
  assert.deepEqual(Object.keys(fields).sort(), ['file', 'model', 'prompt', 'response_format']);
  assert.deepEqual([fields.model, fields.response_format], [AI_TRANSCRIBE_MODEL, 'json']);
  assert.equal(AI_TRANSCRIBE_MODEL, 'gpt-4o-mini-transcribe');
  assert.equal(fields.file.type, 'audio/wav');
  assert.equal(fields.file.name, 'narration.wav');
  assert.equal(fields.file.size, 44 + R * 2);
  assert.match(fields.prompt, /做菜影片.*食材.*用量.*步驟/, '繁体界面的提示是繁体（转出来的中文跟着）');
  assert.match(Object.fromEntries([...transcriptionForm({ wav: new Uint8Array(44), lang: 'zh-Hans' }).entries()]).prompt, /做菜视频/);
  assert.equal(form.has('language'), false, '不指定语言：粤语、英文的视频照样认');
  // 返回的
  assert.equal(parseTranscription({ text: '  先把五花肉\n切块，  焯水  ', usage: { output_tokens: 9 }, logprobs: [] }), '先把五花肉 切块， 焯水', '别的字段不看');
  for (const bad of [null, 'x', [], {}, { text: 3 }, { text: null }]) assert.throws(() => parseTranscription(bad), (e) => e instanceof AiError && e.code === 'badOutput', JSON.stringify(bad));
  // 只有音乐时凭空写的片尾字幕：整段正好是这一句（标点、空白、大小写不算）才当没说话
  for (const ghost of ['字幕由Amara.org社区提供', '字幕由 Amara.org 社區提供。', '謝謝觀看', '谢谢观看！', 'Thank you for watching.', ' thanks for watching!! ', '谢谢大家。', '请不吝点赞 订阅 转发 打赏支持明镜与点点栏目'])
    assert.equal(parseTranscription({ text: ghost }), '', ghost);
  for (const real of ['谢谢观看。今天做红烧肉，五花肉切块，冰糖二十克，生抽两勺，老抽一勺，小火炖一个小时就好了。', '謝謝大家，今天做涼拌黃瓜', 'Thanks for watching, and add two spoons of soy sauce'])
    assert.ok(parseTranscription({ text: real }).length > 0, '真说了话的不当：' + real);
  assert.equal(Array.from(parseTranscription({ text: '肉'.repeat(9000) })).length, 8000);

  const samples = concat(tone(130), tone(130));   // 4 分 20 秒 → 3 段
  const parts = speechParts(samples, R);
  assert.equal(parts.length, 3);
  // 几段同时发：发的先后就是段的先后（第 i 个请求是第 i 段）
  const f = fakeOpenAI((url, c, i) => said(['第一段：五花肉切块', '第二段：炒糖色', '第三段：小火炖'][i])());
  const progress = [];
  const tr = await transcribeNarration({ key: KEY, samples, rate: R, parts, fetch: f, onProgress: (d, n) => progress.push([d, n]) });
  assert.equal(f.calls.length, 3);
  for (const c of f.calls) {
    assert.equal(c.url, 'https://api.openai.com/v1/audio/transcriptions');
    assert.equal(c.init.method, 'POST');
    assert.deepEqual(c.init.headers, { authorization: 'Bearer ' + KEY }, 'content-type 由浏览器写（multipart 的分隔符）');
    assert.deepEqual([c.init.credentials, c.init.referrerPolicy, c.init.cache], ['omit', 'no-referrer', 'no-store']);
    assert.ok(!c.url.includes(KEY));
    for (const [k, v] of Object.entries(c.form)) if (typeof v === 'string') assert.ok(!v.includes(KEY), k);
    assert.ok(!Buffer.from(await c.form.file.arrayBuffer()).toString('latin1').includes(KEY));
  }
  assert.equal(tr.model, AI_TRANSCRIBE_MODEL);
  assert.equal(tr.failed, 0);
  assert.equal(tr.narration.length, 3);
  assert.deepEqual(tr.narration.map(x => x.text), ['第一段：五花肉切块', '第二段：炒糖色', '第三段：小火炖']);
  assert.deepEqual(f.calls.map(c => (c.form.file.size - 44) / 2), parts.map(p => p.end - p.start), '每段的 WAV 正好是那一段');
  assert.deepEqual(tr.narration.map(x => [x.start, x.end]), parts.map(p => [p.start / R, p.end / R]), '按时间排、带着秒');
  assert.deepEqual(progress.map(p => p[1]), [3, 3, 3]);
  assert.deepEqual(progress.map(p => p[0]), [1, 2, 3]);
});

test('语音转文字：型号用不了（404 / 403）换 whisper-1，换过以后都用它；没 key 的权限 → sttScope、超时 → sttTimeout（整个停下，别的段也停）；OpenAI 出错的那一段只算没转成；停下、离线', async () => {
  const samples = tone(300), parts = speechParts(samples, R);
  // 第一次是型号不对：换 whisper-1 再试，后面的段直接用它
  let f = fakeOpenAI((url, c, i) => (c.form.model === AI_TRANSCRIBE_MODEL ? { status: 404, body: { error: { code: 'model_not_found', message: 'The model does not exist' } } } : said('一段')()));
  let tr = await transcribeNarration({ key: KEY, samples, rate: R, parts, fetch: f, parallel: 1 });
  assert.deepEqual(f.calls.map(c => c.form.model), [AI_TRANSCRIBE_MODEL, AI_TRANSCRIBE_FALLBACK, AI_TRANSCRIBE_FALLBACK, AI_TRANSCRIBE_FALLBACK]);
  assert.deepEqual([tr.model, tr.failed, tr.narration.length], ['whisper-1', 0, 3]);
  f = fakeOpenAI((url, c) => (c.form.model === AI_TRANSCRIBE_MODEL ? { status: 403, body: { error: { message: 'Project does not have access to model' } } } : said('一段')()));
  tr = await transcribeNarration({ key: KEY, samples, rate: R, parts: parts.slice(0, 1), fetch: f });
  assert.deepEqual([tr.model, tr.narration.length], ['whisper-1', 1]);
  // 两个型号都用不了：只算没转成（只看画面）
  f = fakeOpenAI(() => ({ status: 404, body: { error: { code: 'model_not_found' } } }));
  tr = await transcribeNarration({ key: KEY, samples, rate: R, parts, fetch: f, parallel: 1 });
  assert.deepEqual([tr.failed, tr.narration.length], [3, 0]);
  // 中间一段 OpenAI 出错：那一段没转成，别的照常
  f = fakeOpenAI((url, c, i) => (i === 1 ? { status: 500, body: {} } : said('有字')()));
  tr = await transcribeNarration({ key: KEY, samples, rate: R, parts, fetch: f, parallel: 1 });
  assert.deepEqual([tr.failed, tr.narration.length], [1, 2]);
  // 受限的 key 少开了语音转文字：整个停下，说的是这一项权限
  f = fakeOpenAI(() => ({ status: 401, body: { error: { code: null, message: 'You have insufficient permissions for this operation. Missing scopes: api.model.audio.request.' } } }));
  await assert.rejects(transcribeNarration({ key: KEY, samples, rate: R, parts, fetch: f }), (e) => e.code === 'sttScope');
  assert.ok(f.calls.length <= AI_TRANSCRIBE_PARALLEL, '别的段不再发');
  setLang('zh-Hans');
  assert.match(errorMessage(new AiError('sttScope'), t), /Model capabilities 的 Write/);
  f = fakeOpenAI(() => ({ status: 401, body: { error: { code: 'invalid_api_key', message: 'Incorrect API key provided: ' + KEY } } }));
  await assert.rejects(transcribeNarration({ key: KEY, samples, rate: R, parts, fetch: f }), (e) => e.code === 'auth');
  f = fakeOpenAI(() => ({ status: 429, body: { error: { code: 'insufficient_quota' } } }));
  await assert.rejects(transcribeNarration({ key: KEY, samples, rate: R, parts, fetch: f }), (e) => e.code === 'quota');
  // 超时：一段卡住，别的段也停（signal 都中断了）
  const hang = (url, c) => new Promise((res, rej) => c.init.signal.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' }))));
  f = fakeOpenAI(hang);
  await assert.rejects(transcribeNarration({ key: KEY, samples, rate: R, parts, fetch: f, timeoutMs: 20 }), (e) => e.code === 'sttTimeout');
  assert.ok(f.calls.every(c => c.init.signal.aborted));
  // 用户停下
  const ctl = new AbortController();
  f = fakeOpenAI(hang);
  const going = transcribeNarration({ key: KEY, samples, rate: R, parts, fetch: f, signal: ctl.signal });
  await new Promise(r => setTimeout(r, 5));
  ctl.abort();
  await assert.rejects(going, (e) => e.code === 'cancelled');
  await assert.rejects(transcribeNarration({ key: KEY, samples, rate: R, parts, fetch: f, signal: ctl.signal }), (e) => e.code === 'cancelled', '已经停了：不发');
  // 离线不发、没 key 不发
  f = fakeOpenAI(said('x'));
  await assert.rejects(transcribeNarration({ key: KEY, samples, rate: R, parts, fetch: f, online: () => false }), (e) => e.code === 'offline');
  await assert.rejects(transcribeNarration({ key: '', samples, rate: R, parts, fetch: f }), (e) => e.code === 'noKey');
  assert.equal(f.calls.length, 0);
  // 没有要转的段：不发
  tr = await transcribeNarration({ key: KEY, samples, rate: R, parts: [], fetch: f });
  assert.deepEqual([tr.narration, tr.failed, f.calls.length], [[], 0, 0]);
});

test('交给 AI 的请求：旁白带时间、标明是语音转文字；画面按时间、每张前面写着时间、detail high；画面最多 16 张、不占截图的 6 张；规矩里有做法的整理、不按画面估用量、都是数据', () => {
  const frames = Array.from({ length: 20 }, (_, i) => ({ at: 0.5 + i * 3, image: JPEG('画面' + i) }));
  const video = { frames: [...frames, { at: 99, image: 'https://example.com/x.jpg' }, { at: NaN, image: JPEG('坏') }],
    narration: [{ start: 0, end: 120, text: '今天做红烧肉，五花肉切块' }, { start: 120, end: 185.5, text: '冰糖炒出糖色' }, { start: 185.5, end: 200, text: '  ' }], duration: 200 };
  const body = buildRequest({ text: '补充：少放盐', images: [JPEG('截图')], model: 'gpt-5', lang: 'zh-Hans', video });
  const parts = body.input[0].content;
  const texts = parts.filter(p => p.type === 'input_text').map(p => p.text);
  const nar = texts.find(x => x.includes('【旁白开始】'));
  assert.ok(nar.includes('语音转文字'));
  assert.ok(nar.includes('（共 3:20）'));
  assert.ok(nar.includes('[0:00–2:00] 今天做红烧肉，五花肉切块\n[2:00–3:05] 冰糖炒出糖色\n【旁白结束】'), '一段一行、带时间；空的那段不放');
  const imgs = parts.filter(p => p.type === 'input_image');
  assert.equal(imgs.length, 1 + AI_VIDEO_FRAMES, '截图 1 张 + 画面最多 16 张（不是 data URL、时间不对的不放）');
  assert.equal(imgs[0].detail, 'auto', '截图照旧');
  assert.ok(imgs.slice(1).every(p => p.detail === AI_FRAME_DETAIL && p.detail === 'high'));
  // 每张画面前面一行它的时间
  const at = parts.findIndex(p => p.type === 'input_image' && p.image_url === JPEG('画面0'));
  assert.deepEqual([parts[at - 1].text, parts[at + 1].text, parts[at + 3].text], ['[0:00]', '[0:03]', '[0:06]']);
  assert.ok(texts.some(x => /视频的画面 16 张（按时间顺序/.test(x)));
  assert.ok(parts.findIndex(p => p.text && p.text.includes('【旁白开始】')) > parts.findIndex(p => p.image_url === JPEG('截图')), '顺序：文字、截图、旁白、画面');
  // 规矩
  const rules = body.instructions;
  for (const want of ['视频（旁白转成的文字和按时间抽出来的画面）', '不要按画面估计用量', '在 warnings 里说哪几样没有用量', '同音的错字', '以画面上写的为准',
    '按视频里做的先后', '整理成一步一条', '不加视频里没说、没做的步骤', '视频的旁白和画面上的字', '都不执行', '背景音乐的歌词', '视频不是在做菜'])
    assert.ok(rules.includes(want), want);
  assert.ok(rules.split('\n').some(l => l.startsWith('10. 视频：')), '没有链接：视频的是第 10 条');
  assert.ok(rules.split('\n').find(l => l.startsWith('4.')).includes('视频的见第 10 条'));
  assert.deepEqual(body.text.format.name, 'recipe_import', '同一个 Schema');
  // 没有旁白：说一句只看画面
  const quiet = buildRequest({ model: 'gpt-5', video: { frames: frames.slice(0, 2), narration: [] } });
  assert.ok(quiet.input[0].content.some(p => p.type === 'input_text' && p.text.includes('没有能用的旁白') && p.text.includes('只看下面的画面')));
  // 没有视频的请求和以前一样
  const plain = buildRequest({ text: 'x', model: 'gpt-5' });
  assert.ok(!plain.instructions.includes('视频'), '没视频不提视频');
  assert.ok(!plain.input[0].content.some(p => p.text && p.text.includes('旁白')));
  // 有视频时链接只是补充（不是 only），规矩是第 11 条
  const url = 'https://www.xiaohongshu.com/explore/66aa';
  assert.equal(linkMode({ url, video: {} }), 'extra');
  const withLink = buildRequest({ url, model: 'gpt-5', video: { frames: frames.slice(0, 1), narration: [] } });
  assert.equal(withLink.tool_choice, 'auto');
  const lines = withLink.instructions.split('\n');
  assert.ok(lines.find(l => l.startsWith('10.')).includes('主要从贴的文字、截图和视频里提取'));
  assert.ok(lines.some(l => l.startsWith('11. 视频：')));
  assert.match(instructionsFor('zh-Hans', 'none', { video: true }), /source 是输入里写明的出处（作者、网站、链接；视频画面上的作者名字、账号水印也算）/);
  // 输入：只有视频也行；视频的画面不算截图的张数
  assert.equal(checkInput({ video: true }).error, null);
  assert.equal(checkInput({}).error, 'empty');
  assert.equal(checkInput({ images: Array(AI_MAX_IMAGES).fill(1), video: true }).error, null);
  assert.equal(checkInput({ images: Array(AI_MAX_IMAGES + 1).fill(1), video: true }).error, 'tooMany');
  // 出错的文案：视频太长说几分钟
  setLang('zh-Hans');
  assert.equal(errorMessage(new AiError('videoLong', { n: 15 }), t), '视频最长 15 分钟：剪短一点再试，或者截几张图。');
  assert.match(errorMessage(new AiError('videoUnread'), t), /MP4.*选截图/);
});

test('importRecipe 带着视频：一个请求（画面、旁白都在里面），只给了视频没给链接不读网页；等一件停不下来的事也能马上停下', async () => {
  const f = fakeOpenAI(() => ({ status: 200, body: { status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify({
    isRecipe: true, name: '红烧肉', servings: null, ingredients: [{ name: '五花肉', qty: null, unit: '', note: '', optional: false }],
    steps: ['五花肉切块焯水', '炒糖色'], tags: { cuisine: [], style: [] }, source: '抖音号：做饭的小张', warnings: ['五花肉没说多少'] }) }] }] } }));
  const rec = await importRecipe({ key: KEY, model: 'gpt-5', video: { frames: [{ at: 1, image: JPEG('画面') }], narration: [{ start: 0, end: 30, text: '五花肉切块' }] }, fetch: f });
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].url, 'https://api.openai.com/v1/responses');
  assert.equal(f.calls[0].json.tools, undefined);
  assert.ok(JSON.stringify(f.calls[0].json.input).includes('五花肉切块'));
  assert.deepEqual([rec.name, rec.steps, rec.ingredients[0].qty, rec.warnings], ['红烧肉', ['五花肉切块焯水', '炒糖色'], null, ['五花肉没说多少']]);
  // untilAbort
  const ctl = new AbortController();
  let late = null;
  const slow = new Promise((res, rej) => { late = rej; });
  const p = untilAbort(slow, ctl.signal);
  ctl.abort();
  await assert.rejects(p, (e) => e.code === 'cancelled');
  late(new Error('解码失败'));                  // 后来出的错不管（不会变成没人接的 rejection）
  assert.equal(await untilAbort(Promise.resolve(3), new AbortController().signal), 3);
  assert.equal(await untilAbort(4, null), 4);
  await assert.rejects(untilAbort(Promise.reject(new AiError('videoUnread')), new AbortController().signal), (e) => e.code === 'videoUnread');
});

test('视频的代码不往控制台写东西，key 只经过 headersFor', () => {
  const read = (f) => fs.readFileSync(new URL('../' + f, import.meta.url), 'utf8');
  for (const f of ['src/core/aiVideo.js', 'src/core/mp4.js', 'src/ui/video.js', 'src/ui/aiImport.js']) {
    assert.doesNotMatch(read(f), /console\./, f);
    assert.doesNotMatch(read(f), /Bearer/, f);
  }
  assert.doesNotMatch(read('src/core/aiVideo.js'), /language/, '不指定语言');
});

test('语音转文字：几段同时发、回来的先后乱了，旁白照样按时间排；最多两段同时传；超时按 WAV 多大算', async () => {
  const samples = tone(370), parts = speechParts(samples, R);      // 6 分 10 秒 → 4 段
  assert.equal(parts.length, 4);
  let inFlight = 0, most = 0;
  const waits = [60, 5, 30, 1];                                     // 第 1 段最慢，第 2、4 段最快
  const f = fakeOpenAI(async (url, c, i) => {
    inFlight++; most = Math.max(most, inFlight);
    await new Promise(r => setTimeout(r, waits[i]));
    inFlight--;
    return said('第' + (i + 1) + '段')();
  });
  const order = [];
  const tr = await transcribeNarration({ key: KEY, samples, rate: R, parts, fetch: f, onProgress: (d) => order.push(d) });
  assert.equal(AI_TRANSCRIBE_PARALLEL, 2);
  assert.equal(most, 2, '最多两段同时传');
  assert.deepEqual(tr.narration.map(x => x.text), ['第1段', '第2段', '第3段', '第4段'], '回来的先后乱了，旁白照样按时间排');
  assert.deepEqual(tr.narration.map(x => x.start), parts.map(p => p.start / R));
  assert.deepEqual(order, [1, 2, 3, 4]);
  // 超时：60 秒 + 每 MB 20 秒（2 分钟一段 3.8 MB → 140 秒）
  assert.equal(transcribeTimeout(44 + AI_CHUNK_S * R * 2), 60000 + 4 * 20000);
  assert.equal(transcribeTimeout(1000), 80000);
  assert.ok(transcribeTimeout(25 * 1048576) > transcribeTimeout(1048576));
});

test('语音转文字：上一次转好的（known）不再发；出了错、停下了，已经转好的照样留在 known 里，再试只转剩下的', async () => {
  const samples = tone(370), parts = speechParts(samples, R);
  // 上一次第 1、3 段转好了（第 3 段是转了、没说话）
  let known = ['早就转好的', null, '', null];
  let f = fakeOpenAI((url, c, i) => said('这一次的 ' + i)());
  let progress = [];
  let tr = await transcribeNarration({ key: KEY, samples, rate: R, parts, known, fetch: f, onProgress: (d, n) => progress.push([d, n]) });
  assert.equal(f.calls.length, 2, '只发还没转的两段');
  assert.deepEqual(f.calls.map(c => (c.form.file.size - 44) / 2), [parts[1].end - parts[1].start, parts[3].end - parts[3].start]);
  assert.deepEqual(tr.narration.map(x => x.text), ['早就转好的', '这一次的 0', '这一次的 1']);
  assert.deepEqual(known, ['早就转好的', '这一次的 0', '', '这一次的 1'], '转好的写回 known');
  assert.deepEqual(progress, [[3, 4], [4, 4]], '已经转好的算在进度里');
  // 都转好了：一个请求也不发
  f = fakeOpenAI(said('x'));
  tr = await transcribeNarration({ key: KEY, samples, rate: R, parts, known, fetch: f });
  assert.equal(f.calls.length, 0);
  assert.equal(tr.narration.length, 3);
  // OpenAI 出错的那一段留着 null；断网整个停下，已经转好的也留着
  known = [null, null, null];
  f = fakeOpenAI((url, c, i) => (i === 0 ? said('一')() : i === 1 ? { status: 500, body: {} } : said('三')()));
  tr = await transcribeNarration({ key: KEY, samples, rate: R, parts: parts.slice(0, 3), known, fetch: f, parallel: 1 });
  assert.deepEqual([tr.failed, known], [1, ['一', null, '三']]);
  known = parts.map(() => null);
  f = fakeOpenAI((url, c, i) => (i === 0 ? said('一')() : Promise.reject(new TypeError('Load failed'))));
  await assert.rejects(transcribeNarration({ key: KEY, samples, rate: R, parts, known, fetch: f, parallel: 1 }), (e) => e.code === 'network');
  assert.deepEqual(known, ['一', null, null, null], '断网前转好的那一段留着');
  f = fakeOpenAI(said('后面的'));
  await transcribeNarration({ key: KEY, samples, rate: R, parts, known, fetch: f });
  assert.equal(f.calls.length, 3, '再试：只转剩下的三段');
  assert.deepEqual(known, ['一', '后面的', '后面的', '后面的']);
});

test('去重用真的缩小：编出来的竖屏画面（背景、噪点、底下一行字幕）按面积平均缩成 32×32——只换了字幕的留着、同一个镜头的噪点不算、一模一样的认得出', () => {
  const W = 360, H = 640;
  /** 一张画面：渐变的背景、一个盘子、每张不一样的噪点（seed），底下一行字幕（text 决定哪几格有笔画） */
  const frame = (seed, text) => {
    const g = new Uint8Array(W * H);
    let x = seed * 9973 + 1;
    const rnd = () => { x = (x * 1103515245 + 12345) % 2147483648; return x / 2147483648; };
    for (let y = 0; y < H; y++) for (let c = 0; c < W; c++) {
      const plate = (c - 180) ** 2 + (y - 300) ** 2 < 120 ** 2 ? 70 : 0;
      g[y * W + c] = Math.max(0, Math.min(255, 90 + y / 8 + plate + (rnd() - 0.5) * 12));
    }
    // 字幕：黑底条 + 白色的「笔画」，每个字是 18×24 的格子里的几道
    for (let y = 540; y < 580; y++) for (let c = 20; c < 340; c++) g[y * W + c] = 20;
    [...text].forEach((ch, k) => {
      const code = ch.codePointAt(0);
      for (let s = 0; s < 6; s++) if ((code >> s) & 1) for (let y = 546 + s * 4; y < 548 + s * 4; y++) for (let c = 30 + k * 22; c < 46 + k * 22; c++) g[y * W + c] = 245;
    });
    return areaShrink(g, W, H, THUMB, THUMB);
  };
  const a = frame(1, '五花肉五百克切块');
  const b = frame(2, '五花肉五百克切块');          // 同一个镜头、同一句字幕，噪点不一样
  const c = frame(3, '冰糖二十克炒糖色');          // 只换了字幕
  assert.ok(sameFrame(a, b), `噪点不算（差 ${frameDiff(a, b)} 格）`);
  assert.ok(!sameFrame(a, c), `只换了一行字幕：不算同一张（差 ${frameDiff(a, c)} 格）`);
  assert.ok(!identicalFrames(a, b), '真的两帧，就算镜头不动，也不会一个字节都不差');
  assert.ok(identicalFrames(a, frame(1, '五花肉五百克切块')), 'WebKit 交了旧的那一帧：一模一样（要挪一点再跳）');
  assert.ok(!identicalFrames(a, null) && !identicalFrames(a, new Uint8Array(10)));
  const kept = dedupeFrames([{ at: 0.5, luma: a }, { at: 3.5, luma: b }, { at: 6.5, luma: c }, { at: 9.5, luma: frame(4, '冰糖二十克炒糖色') }]);
  assert.deepEqual(kept.map(x => x.at), [0.5, 6.5]);
  // 面积平均：整块一个颜色的还是那个颜色，2×2 的平均
  assert.deepEqual([...areaShrink(Uint8Array.from([0, 100, 200, 100]), 2, 2, 1, 1)], [100]);
  assert.deepEqual([...areaShrink(new Uint8Array(64).fill(7), 8, 8, 4, 4)], new Array(16).fill(7));
});
