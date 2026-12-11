// 视频导入在页面上（第 24 步，假 DOM + 真的 state.js；读视频用假的 videoKit（面板的 deps），OpenAI 是假的 fetch，key 是编的 sk-test-…）：
// 「选视频」→ 封面、名字、时长 · 大小、「换一个」「去掉」；读不出来、太长的当场说；「开始识别」一步步来（读画面 n/n → 读声音 → 旁白转文字 → 整理食谱），
// 进度那一行写着在哪一步、「停下」哪一步都能停；声音读不出来、没有音轨的只看画面（结果的拿不准里写一句）；画面读不出来说清楚、不发；
// 交给 AI 的请求里有转好的旁白和带时间的画面；编辑页能挑一张画面当成品图（也自动裁成 4:3）；什么都不存
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as recipesView from '../src/views/recipes.js';
import * as editView from '../src/views/recipeEdit.js';
import * as state from '../src/core/state.js';
import { live } from '../src/core/store.js';
import { aiPatch, AiError } from '../src/core/aiImport.js';
import { importShots, clearImport } from '../src/ui/aiImport.js';
import { aiPage } from '../src/views/aiSettings.js';
import { memoryStore } from '../src/core/blobStore.js';
import { setLang, t } from '../src/i18n.js';
import { Element, all, find, installDom, fakeStorage } from './helpers/dom.mjs';

const KEY = 'sk-test-' + 'Vv7Ww8Xx'.repeat(4);
const settle = async (n = 10) => { for (let i = 0; i < n; i++) await new Promise(r => setTimeout(r, 0)); };
const cls = (el, c) => (el.className || el.attrs.class || '').split(' ').includes(c);
const byCls = (root, c) => find(root, el => cls(el, c));
const allCls = (root, c) => all(root, el => cls(el, c));
const fid = (root, f) => root.querySelector(`[data-fid="${f}"]`);
const text = (el) => (el ? el.textContent : null);
const S = () => state.getState();
const NARRATION = '今天做红烧肉，五花肉五百克切块焯水，冰糖二十克炒糖色，旁白里的原话甲乙丙';

/** 编出来的「说话」：正弦波，不安静（会被切成段、发去转文字） */
const tone = (sec) => Float32Array.from({ length: Math.round(sec * 16000) }, (_, i) => 0.1 * Math.sin(i / 7));
/** 每张画面一个不一样的小灰度图；第 3 张和第 2 张一样（去重时去掉） */
const lumaFor = (i) => Uint8Array.from({ length: 32 * 32 }, (_, k) => (k * (i === 3 ? 3 : i + 1) * 7) % 251);
/**
 * 假的读视频（和 ui/video.js 的 videoKit 一样的接口）：名字开头是「坏」的读不出来、「长」的 20 分钟、「等」的读封面时一直等着（测关了面板停下）；
 * frames: 'bad' 画面解不了；audioKind：moov 里看出来的声音（aac / other / none）；audio: 'bad' 解不出来、'throw' 抛错、'short' 只解出前 20 秒；
 * hold：读到第 at 张时等着（测「停下」），seen 记下每一步时进度那一行写的什么，signals 记下 probe 收到的 signal
 */
function fakeKit({ duration = 42, hasAudio = true, audioKind = 'aac', frames = 'ok', audio = 'ok', hold = null } = {}) {
  const calls = { probe: 0, frames: 0, audio: 0, times: null, seen: [], sr: [], signals: [] };
  const kit = {
    calls, status: null,
    supported: () => true,
    probe: async (file, { signal } = {}) => {
      calls.probe++; calls.signals.push(signal);
      const name = file.name || '';
      if (name.startsWith('坏')) throw new AiError('videoUnread');
      if (name.startsWith('等')) await new Promise((res, rej) => signal.addEventListener('abort', () => rej(new AiError('cancelled'))));
      return { duration: name.startsWith('长') ? 20 * 60 : duration, w: 720, h: 1280, hasAudio, audio: audioKind, poster: { blob: new Blob(['POSTER:' + name], { type: 'image/jpeg' }), w: 180, h: 320 } };
    },
    frames: async (file, times, { signal, onFrame }) => {
      calls.frames++; calls.times = times;
      if (frames === 'bad') throw new AiError('videoUnread');
      const out = [];
      for (let i = 0; i < times.length; i++) {
        if (hold && i === hold.at) await new Promise((res, rej) => signal.addEventListener('abort', () => rej(new AiError('cancelled'))));
        out.push({ at: times[i], shot: { blob: new Blob(['FRAME@' + times[i]], { type: 'image/jpeg' }), w: 720, h: 1280 }, ai: new Blob(['AI@' + times[i]], { type: 'image/jpeg' }), luma: lumaFor(i) });
        onFrame(i + 1, times.length);
        if (kit.status) calls.seen.push(text(kit.status()));
        if (kit.sr) calls.sr.push(text(kit.sr()));
      }
      return out;
    },
    audio: async (file, { onProgress = () => {} } = {}) => {
      calls.audio++;
      if (kit.status) calls.seen.push(text(kit.status()));
      if (audio === 'throw') throw new Error('EncodingError');
      if (audio === 'bad') return { samples: null, reason: 'bad' };
      if (audio === 'codec') return { samples: null, reason: 'codec' };
      onProgress(1, 1);
      return { samples: tone(audio === 'short' ? 20 : duration), rate: 16000, expected: duration, partial: false };
    },
  };
  return kit;
}
const recipeOut = (over = {}) => ({
  isRecipe: true, name: '红烧肉', servings: null,
  ingredients: [{ name: '五花肉', qty: 500, unit: '克', note: '切块', optional: false }, { name: '冰糖', qty: 20, unit: '克', note: '', optional: false }, { name: '生抽', qty: null, unit: '', note: '', optional: false }],
  steps: ['五花肉切块焯水', '冰糖炒出糖色，下肉翻炒', '加水小火炖一小时'], tags: { cuisine: [], style: ['下饭'] }, source: '抖音号：做饭的小张',
  warnings: ['生抽没说放多少'], ...over });
/** 假的 OpenAI：转文字的（FormData）答 NARRATION，导入食谱的答 recipeOut；记下每次请求时进度那一行写的什么 */
function fakeOpenAI({ stt = () => ({ status: 200, body: { text: NARRATION } }), recipe = () => ({ status: 200, body: { status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(recipeOut()) }] }] } }), status = () => null } = {}) {
  const calls = [];
  const f = async (url, init) => {
    const form = init.body instanceof FormData ? Object.fromEntries([...init.body.entries()]) : null;
    const c = { url, init, form, json: form ? null : JSON.parse(init.body), status: text(status()) };
    calls.push(c);
    const r = await (form ? stt(c) : recipe(c));
    return { ok: r.status >= 200 && r.status < 300, status: r.status, json: async () => r.body };
  };
  f.calls = calls;
  return f;
}
const hang = (c) => new Promise((res, rej) => c.init.signal.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' }))));
const cropKit = { supported: () => true, open: async () => ({ source: 'shot', w: 720, h: 1280, close() {} }), shrink: (img) => img,
  pixels: () => ({ data: new Uint8ClampedArray(63 * 112 * 4).fill(200), w: 63, h: 112 }), draw() {},
  bake: async (img, edit) => ({ blob: new Blob(['BAKED:' + JSON.stringify(edit.crop)], { type: 'image/jpeg' }), w: Math.round(edit.crop.w), h: Math.round(edit.crop.h) }) };

/** 假 ctx（照 tests/aiView.test.mjs） */
function setup({ lang = 'zh-Hans', key = KEY } = {}) {
  const dom = installDom();
  setLang(lang);
  const storage = fakeStorage();
  state.load({ storage });
  clearImport();
  if (key) state.setLocal(aiPatch(state.getLocal(), { key }));
  const blobs = memoryStore();
  const realCreate = URL.createObjectURL, realRevoke = URL.revokeObjectURL;
  const urls = { made: 0, revoked: new Set() };
  URL.createObjectURL = () => 'blob:test/' + (++urls.made);
  URL.revokeObjectURL = (u) => { urls.revoked.add(u); };
  const env = { ...dom, storage, blobs, urls, navs: [], confirms: [], sheets: [], handle: null, hashes: [] };
  const ctx = env.ctx = {
    t, lang: () => lang, layout: () => 'phone',
    get state() { return S(); }, get local() { return state.getLocal(); }, setLocal: (p) => state.setLocal(p),
    mutate: (fn, o) => state.mutate(fn, o), toast: () => {},
    confirm: async (o) => { env.confirms.push(o); return true; },
    navigate: (p, o) => env.navs.push(o && o.replace ? 'replace:' + p : p), back: (p) => env.navs.push('back:' + p), backLabel: (f) => f,
    replaceHash: (p) => env.hashes.push(p), guard: () => {}, on: () => () => {},
    sheet(content, opts = {}) {
      const el = new Element('dialog');
      const api = { el, body: el, opts, open: true, title: opts.title,
        close() { if (!api.open) return; api.open = false; env.sheets = env.sheets.filter(x => x !== api); if (opts.onClose) opts.onClose(); },
        tryClose() { if (!opts.beforeClose || opts.beforeClose() !== false) api.close(); }, setTitle(x) { api.title = x; } };
      const node = typeof content === 'function' ? content(api) : content;
      if (node) el.append(node);
      if (opts.foot) el.append(...opts.foot);
      env.sheets.push(api);
      return api;
    },
    photos: {
      put: (b) => blobs.putBlob(b), local: async (sha) => { const r = await blobs.getBlob(sha); return r ? r.blob : null; },
      canFetch: () => false, fetch: async () => null, discard: async (sha) => blobs.deleteBlob(sha), usage: () => blobs.usage(),
    },
  };
  const off = state.subscribe(() => queueMicrotask(() => { if (env.handle && env.handle.onChange) env.handle.onChange(); }));
  env.mount = (view, params, deps) => {
    if (env.handle && env.handle.cleanup) env.handle.cleanup();
    env.main = new Element('section');
    const ret = view.render(env.main, params, ctx, deps);
    env.handle = ret && typeof ret === 'object' ? ret : null;
    return env.main;
  };
  env.sheet = () => env.sheets.at(-1);
  /** 「食谱」页打开 AI 导入的面板 */
  env.open = async (deps) => {
    const main = env.mount(recipesView, { name: 'recipes' }, { storage, ai: deps });
    await fid(main, 'rcp-ai').click();
    return env.sheet();
  };
  env.done = () => { const h = env.handle; env.handle = null; if (h && h.cleanup) h.cleanup(); off(); clearImport(); URL.createObjectURL = realCreate; URL.revokeObjectURL = realRevoke; setLang('zh-Hans'); dom.restore(); };
  return env;
}
/** 选视频：系统的选图给一个文件 */
async function pickVideo(sheetEl, name, size = 1500) {
  const input = fid(sheetEl, 'ai-video-file');
  // 大的不真的建那么大的文件：假的读视频只看名字和大小
  input.files = [size > 50e6 ? { name, size, type: 'video/mp4' } : new File([new Uint8Array(size)], name, { type: 'video/mp4' })];
  await input.fire('change');
  await settle();
}
const statusOf = (sh) => () => byCls(sh.el, 'ai-status');
const errText = (sh) => text(byCls(sh.el, 'ai-err').querySelector('.f-err'));

test('选视频：封面、名字、时长 · 大小、「换一个」「去掉」；读不出来、太长的当场说、不收；关了面板再打开还在；「清空」也清掉它', async () => {
  const env = setup();
  try {
    const kit = fakeKit();
    const deps = { fetch: fakeOpenAI(), online: () => true, videoKit: kit };
    let sh = await env.open(deps);
    const add = fid(sh.el, 'ai-video-add');
    assert.equal(text(add), '选视频');
    assert.equal(fid(sh.el, 'ai-video-file').attrs.accept, 'video/*');
    const help = text(byCls(find(sh.el, el => cls(el, 'f-row') && el.contains(add)), 'f-help'));
    assert.ok(help.includes('最多 15 分钟') && help.includes('视频文件本身不发、不存'), help);
    assert.ok(all(sh.el, el => el.tag === 'label' || cls(el, 'f-label')).map(text).join('|').match(/截图\|视频\|链接/), '截图和链接中间');
    // 读不出来的：当场说，不收
    await pickVideo(sh.el, '坏的.mov');
    assert.equal(text(byCls(sh.el, 'ai-video-msg')), '这段视频读不出来（可能是这台设备不支持的格式）：换成 MP4 这类常见的格式再试，或者截几张图用「选截图」。');
    assert.ok(!byCls(sh.el, 'ai-video'));
    await pickVideo(sh.el, '长视频.mp4');
    assert.equal(text(byCls(sh.el, 'ai-video-msg')), '这段视频有 20:00，超过 15 分钟了：剪短一点再选，或者截几张图。');
    assert.ok(!byCls(sh.el, 'ai-video'));
    // 好的
    await pickVideo(sh.el, 'hongshaorou.mp4', 2.5 * 1048576);
    const card = byCls(sh.el, 'ai-video');
    assert.ok(card);
    assert.equal(text(byCls(card, 'ai-video-name')), 'hongshaorou.mp4');
    assert.equal(text(byCls(card, 'ai-video-meta')), '0:42 · 2.5 MB');
    assert.match(card.querySelector('img').attrs.src, /^blob:test\//, '封面是 object URL');
    assert.equal(card.querySelector('img').attrs.alt, '', '封面是装饰（名字写在旁边）');
    assert.equal(text(byCls(sh.el, 'ai-video-msg')), '', '刚才的提醒收起来');
    const rep = fid(sh.el, 'ai-video-replace'), rm = fid(sh.el, 'ai-video-remove');
    assert.deepEqual([text(rep), rep.attrs['aria-label'], text(rm), rm.attrs['aria-label']], ['换一个', '换一个视频（现在是「hongshaorou.mp4」）', '去掉', '去掉视频「hongshaorou.mp4」']);
    assert.equal(env.doc.activeElement, rep, '焦点放回「换一个」（按钮重画过）');
    assert.ok(!byCls(card, 'ai-video-note'), '有声音、不大：不另说');
    assert.equal(text(byCls(sh.el, 'ai-send')), '会发给 OpenAI（gpt-5；旁白用 gpt-4o-mini-transcribe 转成文字），用你的 key。', '旁白交给另一个型号：也写出来');
    // 换一个读不出来的：原来那段不动
    await pickVideo(sh.el, '坏的.mov');
    assert.equal(text(byCls(sh.el, 'ai-video-name')), 'hongshaorou.mp4');
    assert.match(text(byCls(sh.el, 'ai-video-msg')), /读不出来/);
    // 关了再打开：还在（这次打开 App 期间）
    sh.close();
    sh = await env.open(deps);
    assert.equal(text(byCls(sh.el, 'ai-video-name')), 'hongshaorou.mp4');
    assert.equal(fid(sh.el, 'ai-clear').hidden, false, '只选了视频也能「清空」');
    // 去掉
    await fid(sh.el, 'ai-video-remove').click();
    assert.ok(!byCls(sh.el, 'ai-video'));
    assert.equal(env.doc.activeElement, fid(sh.el, 'ai-video-add'));
    // 清空也清掉视频
    await pickVideo(sh.el, 'b.mp4');
    await fid(sh.el, 'ai-clear').click();
    assert.ok(!byCls(sh.el, 'ai-video'));
    assert.equal(kit.calls.frames, 0, '选视频只读一下封面，不抽画面');
    // 没有音轨、声音读不了的格式：卡片上说只看画面，发送说明不提语音转文字
    const kit2 = fakeKit({ hasAudio: false });
    sh.close();
    sh = await env.open({ ...deps, videoKit: kit2 });
    await pickVideo(sh.el, 'mute.mp4');
    assert.equal(text(byCls(sh.el, 'ai-video-note')), '这段视频没有声音：只看画面。');
    assert.equal(text(byCls(sh.el, 'ai-send')), '会发给 OpenAI（gpt-5），用你的 key。', '没有声音：不转旁白，不提那个型号');
    sh.close();
    sh = await env.open({ ...deps, videoKit: fakeKit({ audioKind: 'other' }) });
    await pickVideo(sh.el, 'alac.mov', 301 * 1048576);
    assert.equal(text(byCls(sh.el, 'ai-video-note')), '这段视频的声音是网页里读不了的格式：只看画面。', '不是 AAC、又大得不能整个解');
    assert.equal(text(byCls(sh.el, 'ai-send')), '会发给 OpenAI（gpt-5），用你的 key。');
    await pickVideo(sh.el, 'alac-small.mov', 2 * 1048576);
    assert.ok(!byCls(sh.el, 'ai-video-note'), '小的整个解（退路），不先说');
    sh.close();
    sh = await env.open({ ...deps, videoKit: fakeKit() });
    await pickVideo(sh.el, 'big.mp4', 285 * 1048576);
    assert.ok(!byCls(sh.el, 'ai-video-note'), 'AAC 的多大都读得了声音（只读声音那几帧）');
    assert.equal(text(byCls(sh.el, 'ai-video-meta')), '0:42 · 285 MB');
    await pickVideo(sh.el, 'raw4k.mov', 3 * 1024 * 1048576);
    assert.equal(text(byCls(sh.el, 'ai-video-msg')), '这段视频的文件有 3072 MB，最多 2 GB：剪短一点，或者存成小一点的再选。');
    assert.equal(text(byCls(sh.el, 'ai-video-name')), 'big.mp4', '太大的不收，原来那段不动');
    // 提醒那一行（读屏会念的）不在每次重画的那一块里
    const msg = byCls(sh.el, 'ai-video-msg');
    assert.ok(!byCls(sh.el, 'ai-video-box').contains(msg));
    assert.equal(msg.attrs.role, 'status');
    // 读封面时关了面板：交给 probe 的 signal 停下（马上放掉那个 <video>）
    const kit4 = fakeKit();
    sh.close();
    sh = await env.open({ ...deps, videoKit: kit4 });
    const input = fid(sh.el, 'ai-video-file');
    input.files = [new File([new Uint8Array(10)], '等着.mp4', { type: 'video/mp4' })];
    const going = input.fire('change');
    await settle(2);
    const sig = kit4.calls.signals.at(-1);
    assert.equal(sig.aborted, false);
    sh.close();
    await going;
    assert.equal(sig.aborted, true);
  } finally { env.done(); }
});

test('开始识别：读画面 n/n → 读声音 → 旁白转文字 → 整理食谱；请求里有旁白和带时间的画面；结果进编辑页（什么也没存），画面能挑一张当成品图', async () => {
  const env = setup();
  try {
    const kit = fakeKit();
    let sh = null;
    const f = fakeOpenAI({ status: () => byCls(sh.el, 'ai-status') });
    kit.status = () => byCls(sh.el, 'ai-status');
    sh = await env.open({ fetch: f, online: () => true, videoKit: kit, encodePhoto: async (b) => ({ blob: new Blob(['JPEG:' + await b.text()], { type: 'image/jpeg' }), w: 1200, h: 1600 }) });
    await fid(sh.el, 'ai-text').fire('input');
    await pickVideo(sh.el, 'hongshaorou.mp4');
    await fid(sh.el, 'ai-go').click();
    await settle(30);
    // 每一步写在进度那一行
    const n = kit.calls.times.length;
    assert.equal(n, 14, '42 秒：3 秒一张');
    assert.deepEqual(kit.calls.seen.slice(0, 3), ['正在读视频画面 1/14', '正在读视频画面 2/14', '正在读视频画面 3/14']);
    assert.equal(kit.calls.seen[n - 1], '正在读视频画面 14/14');
    assert.equal(kit.calls.seen[n], '正在读视频的声音…');
    assert.equal(f.calls.length, 2, '42 秒的旁白一段 + 整理食谱一次');
    assert.equal(f.calls[0].status, '正在把旁白转成文字…');
    assert.equal(f.calls[1].status, '正在整理食谱…一般要半分钟到一分钟。');
    // 语音转文字：WAV、型号、key 只在头里
    const stt = f.calls[0];
    assert.equal(stt.url, 'https://api.openai.com/v1/audio/transcriptions');
    assert.deepEqual(stt.init.headers, { authorization: 'Bearer ' + KEY });
    assert.deepEqual([stt.form.model, stt.form.response_format, stt.form.file.type, stt.form.file.size], ['gpt-4o-mini-transcribe', 'json', 'audio/wav', 44 + 42 * 16000 * 2]);
    // 整理食谱：旁白、画面（去掉了一样的那张）、规矩
    const req = f.calls[1].json;
    const parts = req.input[0].content;
    assert.ok(parts.some(p => p.type === 'input_text' && p.text.includes(`[0:00–0:42] ${NARRATION}`)), '旁白带时间');
    const imgs = parts.filter(p => p.type === 'input_image');
    assert.equal(imgs.length, n - 1, '第 3、4 张一样：只发一张');
    assert.ok(imgs.every(p => p.detail === 'high' && p.image_url.startsWith('data:image/jpeg;base64,')));
    assert.equal(Buffer.from(imgs[0].image_url.split(',')[1], 'base64').toString(), 'AI@0.5', '发的是给 AI 的那张（长边 1024），不是当成品图的大图');
    const labels = parts.filter(p => p.type === 'input_text' && /^\[\d+:\d\d\]$/.test(p.text)).map(p => p.text);
    assert.equal(labels.length, n - 1);
    assert.deepEqual(labels.slice(0, 3), ['[0:00]', '[0:03]', '[0:06]']);
    assert.match(req.instructions, /按视频里做的先后/);
    assert.ok(!JSON.stringify(req).includes(KEY) && !JSON.stringify(stt.form).includes(KEY));
    // 进编辑页：什么也没存；拿不准的照 AI 说的；画面能当成品图
    assert.equal(sh.open, false);
    const nav = env.navs.at(-1);
    assert.match(nav, /^\/r\/new\?ai=/);
    assert.equal(live(S(), 'recipes').length, 0, '没有自动保存');
    const ed = env.mount(editView, { name: 'recipeEdit', sub: 'new', query: { ai: nav.split('=')[1] } }, { storage: env.storage, photoKit: cropKit });
    assert.deepEqual(all(byCls(byCls(ed, 're-ai'), 're-ai-warn'), el => el.tag === 'li').map(text), ['生抽没说放多少']);
    assert.equal(fid(ed, 're-steps').value, '1. 五花肉切块焯水\n2. 冰糖炒出糖色，下肉翻炒\n3. 加水小火炖一小时', '做法一步一行');
    assert.equal(fid(ed, 're-source').value, '抖音号：做饭的小张');
    const lead = byCls(ed, 're-ai-shots');
    assert.equal(text(lead.querySelector('.small')), '或者用视频里的画面：');
    const btns = allCls(ed, 're-ai-shot');
    assert.equal(btns.length, n - 1);
    assert.deepEqual(btns.slice(0, 2).map(b => b.attrs['aria-label']), ['用视频 0:00 的画面当成品图', '用视频 0:03 的画面当成品图']);
    const id = JSON.parse(env.storage.getItem('picknest.draft.recipe.new')).ai.id;
    assert.ok(importShots(id).every(sh => typeof sh.at === 'number'), '画面带着在视频里的时间');
    await btns.at(-1).click();
    await settle();
    env.handle.flush();
    const photo = JSON.parse(env.storage.getItem('picknest.draft.recipe.new')).w.photo;
    assert.deepEqual([photo.orig.w, photo.orig.h, photo.w, photo.h, photo.edit.aspect, photo.edit.auto], [720, 1280, 720, 540, 'r4x3', true], '竖的画面也自动裁成横的 4:3');
    assert.equal(await (await env.blobs.getBlob(photo.orig.sha256)).blob.text(), 'FRAME@41.5', '原图是长边 1600 的那张（不是给 AI 的）');
    // 什么都不存：旁白的原话、视频不在本机存储、不在数据里
    for (const [k, v] of env.storage.m) assert.ok(!v.includes('旁白里的原话甲乙丙') && !v.includes('hongshaorou.mp4'), k);
    assert.ok(!JSON.stringify(S()).includes('旁白里的原话甲乙丙'));
    // 保存了：清掉面板里的视频
    await fid(ed, 're-save').click(); await settle();
    assert.equal(live(S(), 'recipes').length, 1);
    sh = await env.open({ fetch: f, online: () => true, videoKit: kit });
    assert.ok(!byCls(sh.el, 'ai-video'), '存好了：选的视频也清掉');
  } finally { env.done(); }
});

test('停下：读画面、转旁白的时候都能停，选的视频和贴的字都还在；离线不开始；画面读不出来说清楚、不发；key 没有语音转文字的权限说是哪一项', async () => {
  const env = setup();
  try {
    // 读画面时停下
    let kit = fakeKit({ hold: { at: 5 } });
    const f = fakeOpenAI({ stt: hang });
    let sh = await env.open({ fetch: f, online: () => true, videoKit: kit });
    await pickVideo(sh.el, 'a.mp4');
    const going = fid(sh.el, 'ai-go').click();
    await settle();
    assert.equal(text(byCls(sh.el, 'ai-status')), '正在读视频画面 5/14');
    assert.deepEqual([text(fid(sh.el, 'ai-cancel')), fid(sh.el, 'ai-video-replace').disabled, fid(sh.el, 'ai-video-remove').disabled], ['停下', true, true], '进行中视频不能换');
    await fid(sh.el, 'ai-cancel').click();
    await going; await settle();
    assert.equal(errText(sh), '已停下。贴的东西都还在。');
    assert.equal(text(byCls(sh.el, 'ai-video-name')), 'a.mp4');
    assert.equal(fid(sh.el, 'ai-video-replace').disabled, false);
    assert.equal(f.calls.length, 0, '还没到发的那一步');
    // 转旁白时停下
    kit = fakeKit();
    sh.close();
    sh = await env.open({ fetch: f, online: () => true, videoKit: kit });
    const going2 = fid(sh.el, 'ai-go').click();
    await settle(20);
    assert.equal(text(byCls(sh.el, 'ai-status')), '正在把旁白转成文字…');
    assert.equal(f.calls.length, 1);
    await fid(sh.el, 'ai-cancel').click();
    await going2; await settle();
    assert.equal(f.calls[0].init.signal.aborted, true);
    assert.equal(errText(sh), '已停下。贴的东西都还在。');
    assert.equal(f.calls.length, 1, '停下了：不再发整理食谱的');
    // 离线：不开始（不读画面）
    const frames = kit.calls.frames;
    sh.close();
    sh = await env.open({ fetch: f, online: () => false, videoKit: kit });
    await fid(sh.el, 'ai-go').click(); await settle();
    assert.equal(errText(sh), '现在没有网络：连上网再试。贴的东西都还在。');
    assert.equal(kit.calls.frames, frames);
    // 画面读不出来（格式不支持）：说清楚，什么也不发
    const bad = fakeKit({ frames: 'bad' });
    const f2 = fakeOpenAI();
    sh.close();
    sh = await env.open({ fetch: f2, online: () => true, videoKit: bad });
    await pickVideo(sh.el, 'vp9.webm');           // 换了一段视频：上一段读过的不算
    await fid(sh.el, 'ai-go').click(); await settle();
    assert.equal(errText(sh), '这段视频读不出来（可能是这台设备不支持的格式）：换成 MP4 这类常见的格式再试，或者截几张图用「选截图」。');
    assert.equal(f2.calls.length, 0);
    assert.equal(bad.calls.audio, 0, '画面都读不出来就不读声音了');
    // 受限的 key 少开了语音转文字：说是哪一项，给「去设置」，不再发整理食谱的
    const f3 = fakeOpenAI({ stt: () => ({ status: 401, body: { error: { code: null, message: 'Missing scopes: api.model.audio.request.' } } }) });
    sh.close();
    sh = await env.open({ fetch: f3, online: () => true, videoKit: fakeKit() });
    await fid(sh.el, 'ai-go').click(); await settle(20);
    assert.match(errText(sh), /没有语音转文字的权限（401）.*Model capabilities 的 Write/);
    assert.ok(fid(sh.el, 'ai-go-set'));
    assert.equal(f3.calls.length, 1);
  } finally { env.done(); }
});

test('声音读不出来、没有音轨：只看画面，结果的拿不准里先写一句；转文字的型号用不了换 whisper-1；旁白没转成也照样整理食谱', async () => {
  const env = setup();
  try {
    const run = async (kit, f, name = 'a.mp4') => {
      const sh = await env.open({ fetch: f, online: () => true, videoKit: kit });
      if (!byCls(sh.el, 'ai-video')) await pickVideo(sh.el, name);
      await fid(sh.el, 'ai-go').click(); await settle(30);
      const nav = env.navs.at(-1);
      const ed = env.mount(editView, { name: 'recipeEdit', sub: 'new', query: { ai: nav.split('=')[1] } }, { storage: env.storage });
      const warns = all(byCls(byCls(ed, 're-ai'), 're-ai-warn'), el => el.tag === 'li').map(text);
      clearImport();
      env.storage.removeItem('picknest.draft.recipe.new');
      return warns;
    };
    // 声音解不出来
    let f = fakeOpenAI();
    let kit = fakeKit({ audio: 'bad' });
    assert.deepEqual(await run(kit, f), ['视频的声音读不出来，只看了画面。', '生抽没说放多少'], '先说只看了画面，再是 AI 说的');
    assert.equal(f.calls.length, 1, '不发语音转文字');
    assert.ok(f.calls[0].json.input[0].content.some(p => p.type === 'input_text' && p.text.includes('没有能用的旁白')));
    assert.ok(f.calls[0].json.input[0].content.filter(p => p.type === 'input_image').length > 0, '画面照发');
    // 没有音轨（知道的）：不读声音
    f = fakeOpenAI();
    kit = fakeKit({ hasAudio: false });
    assert.deepEqual(await run(kit, f), ['视频没有声音，只看了画面。', '生抽没说放多少']);
    assert.equal(kit.calls.audio, 0);
    // 转文字的型号用不了：换 whisper-1
    f = fakeOpenAI({ stt: (c) => (c.form.model === 'gpt-4o-mini-transcribe' ? { status: 404, body: { error: { code: 'model_not_found' } } } : { status: 200, body: { text: NARRATION } }) });
    assert.deepEqual(await run(fakeKit(), f), ['生抽没说放多少']);
    assert.deepEqual(f.calls.map(c => (c.form ? c.form.model : 'recipe')), ['gpt-4o-mini-transcribe', 'whisper-1', 'recipe']);
    // OpenAI 的语音转文字出错（500）：照样整理食谱，说一句
    f = fakeOpenAI({ stt: () => ({ status: 500, body: {} }) });
    assert.deepEqual(await run(fakeKit(), f), ['旁白没转成文字（OpenAI 的语音转文字没成功），只看了画面。', '生抽没说放多少']);
    // 转出来一个字也没有（只有音乐）
    f = fakeOpenAI({ stt: () => ({ status: 200, body: { text: '字幕由Amara.org社区提供' } }) });
    assert.deepEqual(await run(fakeKit(), f), ['视频里没听到说话（可能只有音乐），只看了画面和上面的字。', '生抽没说放多少']);
    // 文字、截图、链接和视频一起：链接只是补充
    f = fakeOpenAI();
    const sh = await env.open({ fetch: f, online: () => true, videoKit: fakeKit(), encodePhoto: async (b) => ({ blob: new Blob(['JPEG'], { type: 'image/jpeg' }), w: 10, h: 10 }) });
    await pickVideo(sh.el, 'a.mp4');
    const ta = fid(sh.el, 'ai-text'); ta.value = '五花肉 500g'; await ta.fire('input');
    const url = fid(sh.el, 'ai-url'); url.value = 'https://www.xiaohongshu.com/explore/66aa'; await url.fire('input');
    await fid(sh.el, 'ai-go').click(); await settle(30);
    const req = f.calls.at(-1).json;
    assert.equal(req.tool_choice, 'auto', '有视频：链接只是补充');
    assert.ok(req.input[0].content.some(p => p.text && p.text.includes('五花肉 500g')));
    assert.ok(req.input[0].content.some(p => p.text && p.text.includes('【旁白开始】')));
  } finally { env.done(); }
});

test('视频导入：三种语言（台湾用语：影片、選擇影片、畫面）；没填 key 的面板没有选视频', async () => {
  for (const [lang, want] of [
    ['zh-Hant-TW', { add: '選擇影片', h: '影片', stage: '正在讀影片畫面 14/14', speech: '正在把旁白轉成文字…', recipe: '正在整理食譜…通常要半分鐘到一分鐘。', lead: '或者用影片裡的畫面：', btn: '用影片 0:00 的畫面當成品圖', remove: '移除' }],
    ['en', { add: 'Choose a video', h: 'Video', stage: 'Reading video frames 14/14', speech: 'Transcribing the narration…', recipe: 'Putting the recipe together… this usually takes 30 seconds to a minute.', lead: 'Or use a frame from the video:', btn: 'Use the video frame at 0:00 as the photo', remove: 'Remove' }]]) {
    const env = setup({ lang });
    try {
      const kit = fakeKit();
      let sh = null;
      const f = fakeOpenAI({ status: () => byCls(sh.el, 'ai-status') });
      kit.status = () => byCls(sh.el, 'ai-status');
      sh = await env.open({ fetch: f, online: () => true, videoKit: kit });
      assert.equal(text(fid(sh.el, 'ai-video-add')), want.add, lang);
      assert.ok(all(sh.el, el => cls(el, 'f-label')).map(text).includes(want.h), lang);
      await pickVideo(sh.el, 'a.mp4');
      assert.equal(text(fid(sh.el, 'ai-video-remove')), want.remove);
      await fid(sh.el, 'ai-go').click(); await settle(30);
      assert.equal(kit.calls.seen[13], want.stage);
      assert.deepEqual(f.calls.map(c => c.status), [want.speech, want.recipe]);
      const ed = env.mount(editView, { name: 'recipeEdit', sub: 'new', query: { ai: env.navs.at(-1).split('=')[1] } }, { storage: env.storage });
      assert.equal(text(byCls(ed, 're-ai-shots').querySelector('.small')), want.lead);
      assert.equal(allCls(ed, 're-ai-shot')[0].attrs['aria-label'], want.btn);
    } finally { env.done(); }
  }
  const env = setup({ key: '' });
  try {
    const sh = await env.open({ fetch: fakeOpenAI(), videoKit: fakeKit() });
    assert.equal(fid(sh.el, 'ai-video-add'), null, '没填 key：只说一句、给「去设置」');
    // 设置 → AI 导入的「会发什么」：视频发的是什么、大概多少钱、最长多久；受限的 key 还要开哪一项
    const main = new Element('section');
    aiPage(main, { name: 'settings', sub: 'ai' }, env.ctx, { fetch: fakeOpenAI(), online: () => true });
    const privacy = text(byCls(main, 'ai-privacy'));
    for (const want of ['最多 16 个画面', '长边 1024 像素', '16 kHz 单声道', 'gpt-4o-mini-transcribe', 'whisper-1', '视频文件本身不发', '只在这次导入期间留在内存里，不存', '最长 15 分钟', '每分钟大约 0.3 美分', '15 分钟的大约 10 美分'])
      assert.ok(privacy.includes(want), want);
    assert.ok(text(byCls(main, 'ai-key-safe')).includes('Model capabilities 的 Write'));
  } finally { env.done(); }
  // 浏览器不能读视频：不显示这一栏
  const env2 = setup();
  try {
    const sh = await env2.open({ fetch: fakeOpenAI(), videoKit: { ...fakeKit(), supported: () => false } });
    assert.equal(fid(sh.el, 'ai-video-add'), null);
    assert.ok(fid(sh.el, 'ai-add'), '截图照旧');
  } finally { env2.done(); }
});

test('读屏：进度那一行看得见的每张都跟着数，念的那一行只在换了一步时改；编辑页的画面左下角写着时间', async () => {
  const env = setup();
  try {
    const kit = fakeKit();
    let sh = null;
    const f = fakeOpenAI({ status: () => byCls(sh.el, 'ai-status-sr') });
    kit.status = () => byCls(sh.el, 'ai-status');
    kit.sr = () => byCls(sh.el, 'ai-status-sr');
    sh = await env.open({ fetch: f, online: () => true, videoKit: kit });
    assert.equal(byCls(sh.el, 'ai-status').attrs['aria-hidden'], 'true', '看得见的那一行不念');
    assert.equal(byCls(sh.el, 'ai-status-sr').attrs.role, 'status');
    await pickVideo(sh.el, 'a.mp4');
    await fid(sh.el, 'ai-go').click(); await settle(30);
    assert.deepEqual(kit.calls.seen.slice(0, 3), ['正在读视频画面 1/14', '正在读视频画面 2/14', '正在读视频画面 3/14']);
    assert.ok(kit.calls.sr.every(x => x === '正在读视频画面 0/14'), '读画面的时候念一次：不是一张念一次');
    assert.deepEqual(f.calls.map(c => c.status), ['正在把旁白转成文字…', '正在整理食谱…一般要半分钟到一分钟。'], '换了一步：念新的那一步');
    const ed = env.mount(editView, { name: 'recipeEdit', sub: 'new', query: { ai: env.navs.at(-1).split('=')[1] } }, { storage: env.storage });
    const btns = allCls(ed, 're-ai-shot');
    const badge = byCls(btns[1], 're-ai-shot-time');
    assert.deepEqual([text(badge), badge.attrs['aria-hidden']], ['0:03', 'true'], '时间写在画面上，读屏念按钮的名字');
    assert.equal(btns[1].attrs['aria-label'], '用视频 0:03 的画面当成品图');
  } finally { env.done(); }
});

test('解出来的声音比应有的短、声音是读不了的格式：结果最上面说清楚；后面哪一步出了错再点「开始识别」，读过的画面、转好的旁白不再读、不再花钱', async () => {
  const env = setup();
  try {
    const warnsOf = async (kit, f) => {
      const sh = await env.open({ fetch: f, online: () => true, videoKit: kit });
      await pickVideo(sh.el, 'a.mp4');
      await fid(sh.el, 'ai-go').click(); await settle(30);
      const ed = env.mount(editView, { name: 'recipeEdit', sub: 'new', query: { ai: env.navs.at(-1).split('=')[1] } }, { storage: env.storage });
      const w = all(byCls(byCls(ed, 're-ai'), 're-ai-warn'), el => el.tag === 'li').map(text);
      clearImport(); env.storage.removeItem('picknest.draft.recipe.new');
      return w;
    };
    assert.deepEqual(await warnsOf(fakeKit({ audio: 'short' }), fakeOpenAI()), ['旁白只读出了前 0:20（视频有 0:42），后面的只看了画面。', '生抽没说放多少']);
    assert.deepEqual(await warnsOf(fakeKit({ audio: 'codec' }), fakeOpenAI()), ['视频的声音是网页里读不了的格式（不是 AAC），只看了画面。', '生抽没说放多少']);
    // 整理食谱那一步 OpenAI 出错：再点一次，画面、声音、旁白都不再读、不再转
    const kit = fakeKit();
    let recipeFails = 1;
    const f = fakeOpenAI({ recipe: () => (recipeFails-- > 0 ? { status: 500, body: {} } : { status: 200, body: { status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(recipeOut()) }] }] } }) });
    let sh = await env.open({ fetch: f, online: () => true, videoKit: kit });
    await pickVideo(sh.el, 'a.mp4');
    await fid(sh.el, 'ai-go').click(); await settle(30);
    assert.match(errText(sh), /OpenAI 那边出错了（500）/);
    assert.deepEqual([kit.calls.frames, kit.calls.audio, f.calls.filter(c => c.form).length, f.calls.filter(c => !c.form).length], [1, 1, 1, 1]);
    await fid(sh.el, 'ai-go').click(); await settle(30);
    assert.deepEqual([kit.calls.frames, kit.calls.audio, f.calls.filter(c => c.form).length, f.calls.filter(c => !c.form).length], [1, 1, 1, 2], '只再发整理食谱的那一次');
    assert.equal(sh.open, false);
    assert.ok(f.calls[2].json.input[0].content.some(p => p.text && p.text.includes(NARRATION)), '用的还是上次转好的旁白');
    clearImport(); env.storage.removeItem('picknest.draft.recipe.new');
    // 旁白有一段没转成（OpenAI 出错）、整理食谱又出错：再点一次，只转没转成的那一段
    const kit5 = fakeKit({ duration: 300 });            // 5 分钟：3 段
    let sttCall = 0, recipeFails2 = 1;
    const f5 = fakeOpenAI({
      stt: () => (++sttCall === 2 ? { status: 500, body: {} } : { status: 200, body: { text: '第' + sttCall + '次转的' } }),
      recipe: () => (recipeFails2-- > 0 ? { status: 503, body: {} } : { status: 200, body: { status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(recipeOut({ warnings: [] })) }] }] } }) });
    sh = await env.open({ fetch: f5, online: () => true, videoKit: kit5 });
    await pickVideo(sh.el, 'long.mp4');
    await fid(sh.el, 'ai-go').click(); await settle(40);
    assert.equal(f5.calls.filter(c => c.form).length, 3);
    assert.match(errText(sh), /503/);
    await fid(sh.el, 'ai-go').click(); await settle(40);
    assert.equal(f5.calls.filter(c => c.form).length, 4, '只再转没转成的那一段');
    assert.equal(kit5.calls.audio, 1, '声音不再解一遍');
    const narr = f5.calls.at(-1).json.input[0].content.find(p => p.text && p.text.includes('【旁白开始】')).text;
    assert.ok(narr.includes('第1次转的') && narr.includes('第3次转的') && narr.includes('第4次转的'), narr);
    const ed = env.mount(editView, { name: 'recipeEdit', sub: 'new', query: { ai: env.navs.at(-1).split('=')[1] } }, { storage: env.storage });
    assert.ok(!byCls(ed, 're-ai-warn'), '都转好了：不再说有几段没转成');
    // 换了一段视频：重新读
    clearImport();
    sh = await env.open({ fetch: f5, online: () => true, videoKit: kit5 });
    await pickVideo(sh.el, 'other.mp4');
    await fid(sh.el, 'ai-go').click(); await settle(40);
    assert.deepEqual([kit5.calls.frames, kit5.calls.audio], [2, 2]);
  } finally { env.done(); }
});
