// 收件匣（第 23 步：iOS 捷径把分享的链接、文字、截图写进同步仓库的 inbox/）：认文件（现成的捷径的 ISO 8601 id、以前手动做的 yyyyMMdd-HHmmss id）、
// 分组、新的在前、太大的不下载、认不出的不碰；现成的捷径的设置码和网址；
// 整理文字（去掉 BOM、控制字符、只有文件名的行、重复的链接行）；挑链接照第 17 步的规矩（分享出来的那一句 → 链接）；交给 AI 导入的输入（字、图的上限）；
// 本机记着要删的（inboxGone）；core/sync.js 的 inboxList / inboxBytes / inboxDelete 和 core/inbox.js 的 createInbox（缓存、ETag、限次、删除的提示条、
// 404 / 409 / 请求太多 / 断网）。只用编出来的数据和假的 GitHub（不联网，令牌是编的 github_pat_test）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mockGitHub, enc } from './helpers/github.mjs';
import { createSync, SyncError } from '../src/core/sync.js';
import { blankState, ensureSeeds } from '../src/core/store.js';
import { AI_MAX_TEXT, AI_MAX_IMAGES, checkInput, linkMode } from '../src/core/aiImport.js';
import {
  sharesFrom, inboxFrom, shareTime, shareFresh, isShareId, cleanShareText, photoNamesIn, importInput, hostOf, goneIds, gonePatch, createInbox,
  shortcutConfig, shortcutFileUrl, shortcutInstallUrl, SHORTCUT_FILE, SHORTCUT_NAME, APP_HOME,
  INBOX_TEXT_MAX_BYTES, INBOX_IMAGE_MAX_BYTES, INBOX_AUTO_MS, INBOX_GONE_MAX, INBOX_SETTLE_MS, INBOX_PATH_RE,
} from '../src/core/inbox.js';
import { jpegSize, PHOTO_MAX_PIXELS } from '../src/core/photo.js';

const jpeg = (s) => new Uint8Array([0xff, 0xd8, 0xff, 0xe0, ...enc(s)]);
/** 带 SOF0 段的 JPEG 开头（只有宽高，后面是编的字节）：查像素数用 */
const sized = (w, h, tail = 'x') => new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 11, 8, h >> 8, h & 255, w >> 8, w & 255, 3, 0, 0, 0, ...enc(tail)]);
const ids = (l) => (l && l.inboxGone ? l.inboxGone.ids : []);
const goneOf = (...list) => ({ inboxGone: { repo: 'me/data', ids: list } });
const XHS = '家常红烧肉，肥而不腻 😋 http://xhslink.com/a/AbCdEf，复制本条信息，打开【小红书】App查看精彩内容！';
const entry = (name, size = 10, sha = 's-' + name) => ({ type: 'file', name, path: 'inbox/' + name, sha, size });

test('现成的捷径的 id：ISO 8601 去掉「:」、「+」换成 p，再 - 随机数；时刻是绝对的（带着时区：p / Z / -；没有时区 = 本机时间），小数秒、没有秒的也认', () => {
  const at = Date.UTC(2026, 11, 11, 1, 30, 5);
  for (const id of ['2026-12-11T093005p0800-482', '2026-12-11T013005Z-482', '2026-12-10T203005-0500-482', '2026-12-11T070005p0530-1']) {
    assert.equal(isShareId(id), true, id);
  }
  assert.equal(shareTime('2026-12-11T093005p0800-482'), at, 'UTC+8 的 9:30 是 UTC 的 1:30');
  assert.equal(shareTime('2026-12-11T013005Z-482'), at, 'Z 就是 UTC');
  assert.equal(shareTime('2026-12-10T203005-0500-482'), at, '负的时区：UTC−5 的前一天 20:30');
  assert.equal(shareTime('2026-12-11T093005-0500-482'), Date.UTC(2026, 11, 11, 14, 30, 5));
  assert.equal(shareTime('2026-12-11T070005p0530-1'), at, '半小时的时区（印度）');
  assert.equal(shareTime('2026-12-11T093005.123p0800-482'), at + 123, '带小数秒');
  assert.equal(shareTime('2026-12-11T093005.5p0800-482'), at + 500);
  assert.equal(shareTime('2026-12-11T093005.123456Z-9'), Date.UTC(2026, 11, 11, 9, 30, 5, 123), '多的位数不要');
  assert.equal(shareTime('2026-12-11T0930p0800-482'), Date.UTC(2026, 11, 11, 1, 30), '没有秒');
  assert.equal(shareTime('2026-12-11T093005-482'), new Date(2026, 11, 11, 9, 30, 5).getTime(), '没有时区：本机时间');
  assert.equal(shareTime('2026-12-11T093005-4821'), new Date(2026, 11, 11, 9, 30, 5).getTime(), '随机数是四位数：后面没有「-<随机>」就不是时区');
  assert.equal(shareTime('2026-12-11T093005-0500'), new Date(2026, 11, 11, 9, 30, 5).getTime(), '同上：0500 是随机数');
  // 同一个时刻在不同时区分享的：排出来的先后照真的时刻
  const order = sharesFrom([entry('2026-12-11T093005p0800-1.txt'), entry('2026-12-10T210000-0500-2.txt'), entry('2026-12-11T010000Z-3.txt')]).map(s => s.id);
  assert.deepEqual(order, ['2026-12-10T210000-0500-2', '2026-12-11T093005p0800-1', '2026-12-11T010000Z-3'], '前一天 21:00 −05:00 是 02:00Z：最新的（照字排是最旧的）');
  for (const bad of ['2026-12-11T093005p0800', '2026-12-11 093005p0800-1', '2026-12-11T09:30:05+08:00-1', '2026-12-11T093005+0800-1', '2026-12-11t093005p0800-1',
    '2026-12-11T093005P0800-1', '2026-12-11T093005z-1', '2026-12-11T093005p08-1', '2026-12-11T093005.p0800-1', '2026-12-11T93005p0800-1', '2026-12-11T093005p0800-1-',
    '2026-12-11T093005p0800--1', '2026-12-11T093005p0800-48 2', '2026-12-11T093005p0800-../x', '2026-1-11T093005Z-1', '']) assert.equal(isShareId(bad), false, bad);
  // 格式对、时刻不对的：当不知道（排在最后、写「时间不明」）
  for (const odd of ['2026-02-30T093005Z-1', '2026-12-11T253005Z-1', '2026-12-11T096005Z-1', '2026-12-11T093075Z-1', '2026-12-11T093005p1500-1', '2026-12-11T093005-0075-1', '2201-12-11T093005Z-1']) {
    assert.equal(isShareId(odd), true, odd);
    assert.equal(shareTime(odd), null, odd);
  }
});

test('以前手动做的捷径的 id：时刻 + 随机数；时刻按手机本机时间，年份、日期不对的当不知道（照 id 排先后）', () => {
  assert.equal(isShareId('20261211-093005-4821'), true);
  for (const bad of ['20261211-093005', '20261211-0930-4821', '20261211-093005-48 21', '2026121-093005-1', '20261211-093005-1-2', '../x', '']) assert.equal(isShareId(bad), false, bad);
  assert.equal(shareTime('20261211-093005-4821'), new Date(2026, 11, 11, 9, 30, 5).getTime());
  // 手机用的不是公历：捷径照那种历写年份——民国 0114 年、佛历 2569 年都是 2025 / 2026 年
  assert.equal(shareTime('01141211-093005-4821'), new Date(2025, 11, 11, 9, 30, 5).getTime(), '民国 114 年');
  assert.equal(shareTime('25691211-093005-4821'), new Date(2026, 11, 11, 9, 30, 5).getTime(), '佛历 2569 年');
  assert.equal(shareTime('03001211-093005-1'), null, '读不出来的年份');
  assert.equal(shareTime('20260231-093005-1'), null, '没有 2 月 31 日');
  assert.equal(shareTime('20261211-253005-1'), null);
});

test('列表 → 一则则分享：按 id 分组、新的在前；图按第几样排；认不出的文件、文件夹不列；太大的不下载但删的时候一起删', () => {
  const list = [
    entry('20261210-200000-1111.txt'),
    entry('20261211-093005-4821-3.jpg'), entry('20261211-093005-4821-2.JPEG'), entry('20261211-093005-4821.txt'), entry('20261211-093005-4821-10.jpg'),
    entry('20261211-100000-9-1.jpg', INBOX_IMAGE_MAX_BYTES + 1), entry('20261211-100000-9.txt', INBOX_TEXT_MAX_BYTES + 1),
    entry('README.md'), entry('20261211-093005-4821.png'), entry('20261211-093005-4821-2.heic'), entry('notes.txt'), entry('x-1.jpg'),
    { type: 'dir', name: '20261211-120000-1', path: 'inbox/20261211-120000-1', sha: 'd', size: 0 },
    { type: 'file', name: '20261211-130000-1.txt', path: 'inbox/20261211-130000-1.txt', size: 3 },     // 没有 sha：不认
    null, 'x', entry('.DS_Store'),
  ];
  const { shares, stray } = inboxFrom(list);
  assert.deepEqual(stray, ['20261211-093005-4821-2.heic', '20261211-093005-4821.png', '20261211-130000-1.txt', 'README.md', 'notes.txt', 'x-1.jpg'],
    '认不出的文件名（捷径写错了的就在这里）：拿来提醒，不列、不删；隐藏文件、文件夹不算');
  assert.deepEqual(sharesFrom(list).map(s => s.id), shares.map(s => s.id));
  assert.deepEqual(shares.map(s => s.id), ['20261211-100000-9', '20261211-093005-4821', '20261210-200000-1111']);
  const [big, mid, old] = shares;
  assert.deepEqual(mid.images.map(f => f.n), [2, 3, 10]);
  assert.equal(mid.text.path, 'inbox/20261211-093005-4821.txt');
  assert.equal(mid.files.length, 4, '认不出的 .png、.heic 不算这一则（不会被删）');
  assert.deepEqual([big.text, big.images, big.skipped, big.files.length], [null, [], 2, 2], '太大的不下载，删的时候照样删');
  assert.equal(old.images.length, 0);
  assert.equal(mid.at, new Date(2026, 11, 11, 9, 30, 5).getTime());
  assert.deepEqual(sharesFrom(null), []);
  assert.deepEqual(sharesFrom({ type: 'file' }), [], 'inbox 是个文件，不是文件夹');
  // 按时刻排：民国年份写的 id 照字排会在最后，按时刻是最新的；读不出时刻的放最后
  assert.deepEqual(sharesFrom([entry('20261211-093005-1.txt'), entry('01141212-000000-2.txt'), entry('03001211-000000-3.txt'), entry('20261212-080000-4.txt')]).map(s => s.id),
    ['20261212-080000-4', '20261211-093005-1', '01141212-000000-2', '03001211-000000-3']);
  // 后到的图（文字先传、图后传）并进同一则
  const late = sharesFrom([entry('20261211-093005-1.txt'), entry('20261211-093005-1-1.jpg'), entry('20261211-093005-1-2.jpg')]);
  assert.deepEqual([late.length, late[0].images.length, late[0].text.name], [1, 2, '20261211-093005-1.txt']);
});

test('现成的捷径的文件归成一则：id 里有「-」（负的时区、随机数前面）也只有一种拆法，图按 n（1 起）排；新旧两种 id 混着也行', () => {
  const NEG = '2026-12-11T093005-0500-482', POS = '2026-12-11T093005.123p0800-77', LOCAL = '2026-12-11T0930-9', OLD = '20261211-080000-482';
  const list = [
    entry(NEG + '.txt'), entry(NEG + '-2.jpg'), entry(NEG + '-1.jpg'), entry(NEG + '-10.JPG'),
    entry(POS + '-1.jpeg'), entry(POS + '.txt'),
    entry(LOCAL + '-1.jpg'), entry(LOCAL + '-2.jpg'),
    entry(OLD + '.txt'), entry(OLD + '-1.jpg'),
    entry('2026-12-11T093005-0500-482-1.png'), entry('2026-12-11T093005-0500-482-x.jpg'), entry('2026-12-11T093005p0800-1-1-1.jpg'), entry('2026-12-11t093005p0800-1.txt'),
  ];
  const { shares, stray } = inboxFrom(list);
  assert.deepEqual(shares.map(s => s.id), [NEG, LOCAL, POS, OLD].sort((a, b) => shareTime(b) - shareTime(a)), '按真的时刻排');
  const by = Object.fromEntries(shares.map(s => [s.id, s]));
  assert.deepEqual(by[NEG].images.map(f => f.n), [1, 2, 10], '-0500 是时区、482 是随机数、最后的是第几张：不会拆成「-0500 是随机数」');
  assert.deepEqual([by[NEG].text.name, by[NEG].files.length], [NEG + '.txt', 4]);
  assert.deepEqual([by[POS].text.name, by[POS].images.map(f => f.name)], [POS + '.txt', [POS + '-1.jpeg']]);
  assert.deepEqual([by[LOCAL].text, by[LOCAL].images.length], [null, 2], '只分享了图：没有 .txt 也是一则');
  assert.deepEqual([by[OLD].text.name, by[OLD].images.length], [OLD + '.txt', 1], '旧的照样认');
  assert.deepEqual(stray, ['2026-12-11T093005-0500-482-1.png', '2026-12-11T093005-0500-482-x.jpg', '2026-12-11T093005p0800-1-1-1.jpg', '2026-12-11t093005p0800-1.txt']);
  for (const s of shares) for (const f of s.files) assert.ok(INBOX_PATH_RE.test(f.path), '归进来的都下载得了、删得了：' + f.path);
});

test('整理分享来的字：只去掉不是字的（BOM、控制字符、只有图片文件名的行、前面已经有的链接单独一行），别的照原样', () => {
  assert.equal(cleanShareText('﻿' + XHS + '\r\nhttp://xhslink.com/a/AbCdEf\r\n'), XHS, '小红书：一段字 + 又单独一个链接');
  assert.equal(cleanShareText('IMG_1234.HEIC\n红烧肉\nScreenshot_2026.png'), '红烧肉');
  assert.equal(cleanShareText('a\u0007b\n\n\n\nc  '), 'ab\n\nc');
  assert.equal(cleanShareText('看这个 https://x.com/r/1\nhttps://x.com/r/2'), '看这个 https://x.com/r/1\nhttps://x.com/r/2', '不是同一个链接的留着');
  assert.equal(cleanShareText('  五花肉 500 g\n生抽 2 勺'), '五花肉 500 g\n生抽 2 勺', '用户的字（前面的空白也是）不改');
  assert.equal(cleanShareText(null), '');
  assert.deepEqual([photoNamesIn('IMG_1234.HEIC\r\nIMG_1235.JPG\n红烧肉'), photoNamesIn(XHS)], [2, 0], '照片被当成文字（只到了文件名）：数一下，卡片上提醒');
});

test('还在传：分享的时刻以后 INBOX_SETTLE_MS 之内（捷径先传字、再一张张传图）；时刻比现在晚一分钟以上（时区不一样）不算', () => {
  const at = new Date(2026, 11, 11, 9, 30, 5).getTime();
  assert.equal(shareFresh({ at }, at + 5000), true);
  assert.equal(shareFresh({ at }, at + INBOX_SETTLE_MS + 1), false);
  assert.equal(shareFresh({ at }, at - 30000), true, '两台的钟差一点');
  assert.equal(shareFresh({ at }, at - 3600000), false, '时区不一样');
  assert.equal(shareFresh({ at: null }, at), false);
});

test('JPEG 的宽高从 SOF 段读（不解码）；不是 JPEG、没有 SOF 的不知道；仓库里的路径只收分享的那两种名字', () => {
  assert.deepEqual(jpegSize(sized(4032, 3024)), { w: 4032, h: 3024 });
  assert.equal(jpegSize(jpeg('没有 SOF')), null);
  assert.equal(jpegSize(enc('不是 JPEG')), null);
  assert.equal(jpegSize(new Uint8Array([0xff, 0xd8, 0xff, 0xda, 0, 2])), null, '图像数据开始了还没有 SOF');
  for (const ok of ['inbox/20261211-093005-482.txt', 'inbox/20261211-093005-482-1.jpg', 'inbox/20261211-093005-482-12.JPEG',
    'inbox/2026-12-11T093005p0800-482.txt', 'inbox/2026-12-11T013005Z-482-1.jpg', 'inbox/2026-12-11T093005-0500-482-3.jpeg', 'inbox/2026-12-11T093005.123p0800-482.txt',
    'inbox/2026-12-11T0930p0800-482-1.jpg', 'inbox/2026-12-11T093005-482.txt']) assert.ok(INBOX_PATH_RE.test(ok), ok);
  for (const bad of ['inbox/.', 'inbox/..', 'inbox/../picknest.json', 'inbox/.hidden', 'inbox/README.md', 'picknest.json', 'inbox/20261211-093005-482.png', 'inbox/a/b.txt',
    'inbox/./2026-12-11T093005p0800-482.txt', 'inbox/2026-12-11T093005p0800-482.txt/..', 'inbox/2026-12-11T093005p0800-482/../../picknest.json', 'inbox//2026-12-11T093005Z-1.txt',
    'inbox/2026-12-11T093005+0800-482.txt', 'inbox/2026-12-11T09:30:05Z-482.txt', 'inbox/2026-12-11T093005Z-482.txt.jpg', 'inbox/2026-12-11T093005Z-482-1.jpg.txt',
    'inbox/2026-12-11T093005Z-482%2F..%2Fx.txt', 'inbox/2026-12-11T093005Z-482\n.txt', 'images/2026-12-11T093005Z-482.txt', ' inbox/2026-12-11T093005Z-482.txt']) assert.equal(INBOX_PATH_RE.test(bad), false, bad);
});

test('交给 AI 导入的输入：只有链接 → 链接框；分享出来的那一句 → 字照放、链接放进链接框（只读那个网页）；贴了一段 → 只放字；字、图的上限', () => {
  assert.deepEqual(importInput({ text: 'https://www.xiachufang.com/recipe/1/\n' }), { text: '', url: 'https://www.xiachufang.com/recipe/1/', images: [], notes: { cut: false, moreImages: 0, skipped: 0, failed: 0 } });
  const xhs = importInput({ text: XHS + '\nhttp://xhslink.com/a/AbCdEf' });
  assert.deepEqual([xhs.text, xhs.url], [XHS, 'http://xhslink.com/a/AbCdEf']);
  // 和第 17 步一样：只给了分享的那一句的，只读那个网页；带着截图的，网页只是补充
  assert.equal(linkMode({ text: xhs.text, images: [], url: xhs.url }), 'only');
  assert.equal(linkMode({ text: xhs.text, images: ['x'], url: xhs.url }), 'extra');
  assert.equal(checkInput({ text: xhs.text, url: xhs.url }).url, 'http://xhslink.com/a/AbCdEf');
  const body = '红烧肉\n五花肉 500 g\n冰糖 20 g\n1. 焯水\n2. 炖一小时\n来源 https://example.com/r/9';
  assert.deepEqual([importInput({ text: body }).text, importInput({ text: body }).url], [body, ''], '贴了一段：链接框空着（和自己贴进文字框一样）');
  const long = importInput({ text: '字'.repeat(AI_MAX_TEXT + 5) });
  assert.deepEqual([Array.from(long.text).length, long.notes.cut], [AI_MAX_TEXT, true]);
  assert.equal(checkInput({ text: long.text }).error, null, '截过的字发得出去');
  const imgs = importInput({ images: [1, 2, 3, 4, 5, 6, 7, 8], skipped: 1, failed: 2 });
  assert.deepEqual([imgs.images, imgs.notes.moreImages, imgs.notes.skipped, imgs.notes.failed], [[1, 2, 3, 4, 5, 6], 8 - AI_MAX_IMAGES, 1, 2]);
  assert.equal(hostOf('https://www.xiachufang.com/recipe/1/'), 'xiachufang.com');
  assert.equal(hostOf('not a url'), '');
});

test('本机记着要删的：记着是哪个仓库的（换了仓库就不要了），只收分享的 id、不重复、最多 INBOX_GONE_MAX 个（新的留着）', () => {
  assert.deepEqual(goneIds({}, 'me/data'), []);
  assert.deepEqual(goneIds(goneOf('20261211-093005-1', 'x', '20261211-093005-1', 3), 'me/data'), ['20261211-093005-1']);
  assert.deepEqual(goneIds(goneOf('20261211-093005-1'), 'me/other'), [], '别的仓库的');
  assert.deepEqual(goneIds({ inboxGone: ['20261211-093005-1'] }, 'me/data'), [], '认不出的形状');
  const p = gonePatch(goneOf('20261211-093005-1'), 'me/data', { add: ['20261211-093005-2', 'bad'], remove: ['20261211-093005-1'] });
  assert.deepEqual(p, { inboxGone: { repo: 'me/data', ids: ['20261211-093005-2'] } });
  assert.deepEqual(gonePatch(goneOf('20261211-093005-1'), 'me/other', { add: ['20261211-093005-2'] }), { inboxGone: { repo: 'me/other', ids: ['20261211-093005-2'] } }, '换了仓库：上一个的不要了');
  const many = goneOf(...Array.from({ length: INBOX_GONE_MAX + 5 }, (_, i) => `20261211-093005-${i}`));
  assert.deepEqual(gonePatch(many, 'me/data', { add: ['20261212-000000-x'] }).inboxGone.ids.slice(-1), ['20261212-000000-x']);
  assert.equal(gonePatch(many, 'me/data', {}).inboxGone.ids.length, INBOX_GONE_MAX);
});

/** 一台设备：假的 GitHub + createSync（只用收件匣那几个）+ createInbox；本机设置、时钟、计时器都是假的 */
function setup({ token = 'github_pat_test' } = {}) {
  const gh = mockGitHub();
  const env = { gh, cfg: { repo: 'me/data', token }, local: {}, clock: Date.UTC(2026, 11, 11, 2), timers: [], changes: 0, sleeps: [] };
  env.sync = createSync({ getState: () => ensureSeeds(blankState()), applyRemote() {}, getConfig: () => env.cfg, saveConfig() {}, editVersion: () => 0,
    device: '测试 iPhone', fetch: (...a) => gh.fetch(...a), sleep: async (ms) => { env.sleeps.push(ms); } });
  env.inbox = createInbox({
    remote: env.sync, repo: () => (env.cfg ? env.cfg.repo : null), getLocal: () => env.local, setLocal: (p) => { env.local = { ...env.local, ...p }; },
    now: () => env.clock, onChange: () => { env.changes++; },
    setTimer: (fn, ms) => { const t = { fn, ms }; env.timers.push(t); return t; }, clearTimer: (t) => { t.fn = null; },
  });
  env.fire = async () => { for (const t of env.timers.splice(0)) if (t.fn) t.fn(); await env.inbox.idle(); };
  return env;
}

test('sync 的收件匣：没有文件夹是空的（404，不算出错）；列出来带 ETag，没变的是 304；没开同步、经典令牌一个请求也不发', async () => {
  const env = setup();
  assert.deepEqual(await env.sync.inboxList(), []);
  env.gh.share('20261211-093005-4821', { text: XHS, images: [jpeg('a')] });
  const first = await env.sync.inboxList();
  assert.deepEqual(first.map(e => e.name), ['20261211-093005-4821-1.jpg', '20261211-093005-4821.txt']);
  assert.deepEqual(Object.keys(first[0]).sort(), ['name', 'path', 'sha', 'size', 'type'], '只留要用的字段');
  await env.sync.inboxList();
  assert.equal(env.gh.n304, 1, '没变：304（不算进请求次数）');
  const bytes = await env.sync.inboxBytes(first[1], { max: 1000 });
  assert.equal(new TextDecoder().decode(bytes), XHS);
  await assert.rejects(env.sync.inboxBytes(first[1], { max: 10 }), e => e.code === 'inboxBig', '比上限大的不下载');
  await assert.rejects(env.sync.inboxBytes({ ...first[1], sha: 'x'.repeat(40) }, { max: 1000 }), e => e.code === 'shaMismatch', '列了以后被换过');
  for (const path of ['picknest.json', 'inbox/../picknest.json', 'inbox/.', 'inbox/README.md']) {
    await assert.rejects(env.sync.inboxBytes({ ...first[1], path }, { max: 1e6 }), e => e.code === 'inboxBad', '只取 inbox/ 下面分享的文件：' + path);
  }
  env.gh.putFile('inbox/20261211-093005-4821-2.jpg', enc('不是 JPEG'));
  const png = (await env.sync.inboxList()).find(e => e.name.endsWith('-2.jpg'));
  await assert.rejects(env.sync.inboxBytes(png, { max: 1e6, jpeg: true }), e => e.code === 'inboxBad', '不是 JPEG 的不交给页面');
  env.gh.files.delete('inbox/20261211-093005-4821.txt');
  await assert.rejects(env.sync.inboxBytes(first[1], { max: 1e6 }), e => e.code === 'inboxGone', '列了以后被删了');

  env.gh.log.length = 0;
  env.cfg = null;
  await assert.rejects(env.sync.inboxList(), e => e instanceof SyncError && e.code === 'off');
  env.cfg = { repo: 'me/data', token: 'ghp_classic' };
  await assert.rejects(env.sync.inboxList(), e => e.code === 'classic');
  await assert.rejects(env.sync.inboxDelete([{ path: 'inbox/a.txt', sha: 'x' }]), e => e.code === 'classic');
  assert.deepEqual(env.gh.log, [], '一个请求也没发');
});

test('sync 删一则：带 sha 一个一个删；已经没了（404）算删好；409（分支刚被别的提交改了）重新问 sha 再删；别的错照报', async () => {
  const env = setup();
  env.gh.share('20261211-093005-4821', { text: XHS, images: [jpeg('a'), jpeg('b')] });
  env.gh.putFile('inbox/README.md', enc('自己放的'));
  const [share] = sharesFrom(await env.sync.inboxList());
  // 第一张在删之前被别的设备删了；第二张那一下撞上别的提交（409）
  env.gh.files.delete('inbox/20261211-093005-4821-1.jpg');
  env.gh.faults.push({ method: 'DELETE', path: '-2.jpg', status: 409 });
  env.gh.log.length = 0;
  await env.sync.inboxDelete(share.files, share.id);
  assert.deepEqual(env.gh.inbox(), ['inbox/README.md'], '认不出的文件不碰');
  assert.deepEqual(env.gh.log.filter(l => l.includes('-2.jpg')), ['DELETE /repos/me/data/contents/inbox/20261211-093005-4821-2.jpg', 'GET /repos/me/data/contents/inbox/20261211-093005-4821-2.jpg', 'DELETE /repos/me/data/contents/inbox/20261211-093005-4821-2.jpg']);
  const del = env.gh.opts.find(x => x.method === 'DELETE');
  assert.match(JSON.parse(del.body).message, /20261211-093005-4821.*测试 iPhone/);
  assert.equal(env.sleeps.length, 1, '409 以后等一下再删');
  env.gh.share('20261212-080000-1', { text: 'x' });
  const [s2] = sharesFrom(await env.sync.inboxList());
  env.gh.faults.push({ method: 'DELETE', status: 403 });
  await assert.rejects(env.sync.inboxDelete(s2.files), e => e.code === 'perm');
  env.gh.faults.push({ method: 'DELETE', status: 429, headers: { 'Retry-After': '30' } });
  await assert.rejects(env.sync.inboxDelete(s2.files), e => e.code === 'rate' && e.vars.until > Date.now());
});

test('createInbox：列、取（同一个文件只下载一次）、不列本机记着要删的；自动列 INBOX_AUTO_MS 内只一次，点开的（force）照列；换了仓库清掉', async () => {
  const env = setup();
  env.gh.share('20261211-093005-4821', { text: XHS, images: [jpeg('a')] });
  env.gh.share('20261210-200000-2', { text: '昨天的' });
  assert.deepEqual(env.inbox.status().shares, []);
  await env.inbox.refresh();
  const st = env.inbox.status();
  assert.deepEqual([st.on, st.repo, st.shares.map(s => s.id), st.loading, st.err], [true, 'me/data', ['20261211-093005-4821', '20261210-200000-2'], false, null]);
  assert.ok(env.changes >= 2, '开始、结束都通知');
  env.gh.log.length = 0;
  const [s1] = st.shares;
  assert.equal(await env.inbox.text(s1), XHS);
  assert.equal(await env.inbox.text(s1), XHS);
  const blob = await env.inbox.image(s1.images[0]);
  assert.equal(blob.type, 'image/jpeg');
  await env.inbox.image(s1.images[0]);
  assert.deepEqual(env.gh.log, ['GET /repos/me/data/contents/inbox/20261211-093005-4821.txt', 'GET /repos/me/data/contents/inbox/20261211-093005-4821-1.jpg'], '各下载一次');
  assert.equal(await env.inbox.text({ id: 'x', text: null }), '', '没有文字');

  // 自动列（一轮同步以后、「食谱」页开着）：20 秒内列过的不列；点开收件匣（force）照列
  env.gh.log.length = 0;
  await env.inbox.afterSync({ watched: true });
  assert.deepEqual(env.gh.log, []);
  env.clock += INBOX_AUTO_MS + 1;
  await env.inbox.afterSync({ watched: false });
  assert.deepEqual(env.gh.log, [], '没有页面在看：不列');
  await env.inbox.afterSync({ watched: true });
  await env.inbox.refresh({ force: true });
  assert.equal(env.gh.log.filter(l => l === 'GET /repos/me/data/contents/inbox').length, 2);

  // 换了仓库：上一个仓库的不要了
  env.cfg = { repo: 'me/other', token: 'github_pat_test' };
  assert.deepEqual(env.inbox.status().shares, []);
  env.cfg = null;
  assert.deepEqual([env.inbox.status().on, env.inbox.status().shares], [false, []]);
  await env.inbox.refresh({ force: true });
  assert.equal(env.inbox.status().err, null, '没开同步：不列，也不算出错');
});

test('createInbox 删除：点了马上不列、本机记着；提示条过了才真的删，「撤销」就不删；保存了马上删；关掉 App 再打开照样删', async () => {
  const env = setup();
  env.gh.share('20261211-093005-4821', { text: XHS, images: [jpeg('a')] });
  env.gh.share('20261210-200000-2', { text: '昨天的' });
  await env.inbox.refresh();
  env.inbox.drop('20261211-093005-4821', { delay: 10000 });
  assert.deepEqual(env.inbox.status().shares.map(s => s.id), ['20261210-200000-2'], '马上不列');
  assert.deepEqual(ids(env.local), ['20261211-093005-4821'], '记在本机设置里');
  assert.equal(env.timers[0].ms, 10000);
  await env.inbox.idle();
  assert.equal(env.gh.deletes, 0, '提示条还在：先不删');
  env.inbox.undrop('20261211-093005-4821');
  await env.fire();
  assert.deepEqual([env.gh.deletes, ids(env.local), env.inbox.status().shares.length], [0, [], 2], '撤销了：不删、又列出来');

  env.inbox.drop('20261211-093005-4821', { delay: 10000 });
  await env.fire();
  assert.deepEqual(env.gh.inbox(), ['inbox/20261210-200000-2.txt']);
  assert.deepEqual(ids(env.local), [], '删好了不再记');

  // 导入的食谱保存了：马上删（没有提示条）
  env.inbox.drop('20261210-200000-2');
  await env.inbox.idle();
  assert.deepEqual(env.gh.inbox(), []);

  // 删的时候断网：留着、下次（一轮同步以后）再删；关掉 App 再打开（新的 createInbox，本机设置还在）照样删、照样不列
  env.gh.share('20261212-080000-3', { text: '明天删' });
  await env.inbox.refresh({ force: true });
  env.gh.faults.push({ method: 'DELETE', throws: true });
  env.inbox.drop('20261212-080000-3');
  await env.inbox.idle();
  assert.deepEqual([ids(env.local), env.inbox.status().err.code], [['20261212-080000-3'], 'net']);
  const again = createInbox({ remote: env.sync, repo: () => 'me/data', getLocal: () => env.local, setLocal: (p) => { env.local = { ...env.local, ...p }; }, now: () => env.clock });
  await again.afterSync({ watched: false });
  await again.idle();
  assert.deepEqual([env.gh.inbox(), ids(env.local)], [[], []], '没列过的先列、再删');
  // 记着要删的，仓库里已经没有了（别的设备删的）：列的时候顺手不再记
  env.local = goneOf('20261201-000000-9');
  await again.refresh({ force: true });
  await again.idle();
  assert.deepEqual(ids(env.local), []);
});

test('createInbox 出错：请求太多（rate）到 GitHub 说的时刻之前不再问（同步碰到的也算）；断网照上次的列表显示、写着出错', async () => {
  const env = setup();
  env.gh.share('20261211-093005-4821', { text: XHS });
  await env.inbox.refresh();
  env.gh.faults.push({ path: '/contents/inbox', status: 429, headers: { 'Retry-After': '120' } });
  await env.inbox.refresh({ force: true });
  const st = env.inbox.status();
  assert.deepEqual([st.err.code, st.shares.length], ['rate', 1], '出错了照上次的显示');
  env.gh.log.length = 0;
  await env.inbox.refresh({ force: true });
  env.inbox.drop('20261211-093005-4821');
  await env.inbox.idle();
  assert.deepEqual(env.gh.log, [], '到时刻之前一个请求也不发');
  env.clock = Date.now() + 121000;
  env.inbox.undrop('20261211-093005-4821');
  await env.inbox.refresh({ force: true });
  assert.equal(env.inbox.status().err, null);

  // 同步那边碰到的请求太多也算
  const env2 = setup();
  let until = env2.clock + 60000;
  const box = createInbox({ remote: env2.sync, repo: () => 'me/data', getLocal: () => ({}), setLocal() {}, now: () => env2.clock, rateUntil: () => until });
  await box.refresh({ force: true });
  assert.deepEqual([env2.gh.log, box.status().err.code], [[], 'rate']);
  until = 0;
  await box.refresh({ force: true });
  assert.equal(box.status().err, null);

  env.gh.faults.push({ path: '/contents/inbox', throws: true });
  await env.inbox.refresh({ force: true });
  assert.deepEqual([env.inbox.status().err.code, env.inbox.status().shares.length], ['net', 1]);
  // 取文字出错了：下次再点照样去取（不把出错的记在缓存里）
  const [s] = env.inbox.status().shares;
  env.gh.faults.push({ path: '.txt', throws: true });
  await assert.rejects(env.inbox.text(s), e => e.code === 'net');
  assert.equal(await env.inbox.text(s), XHS);
});

test('createInbox：删之前就开始列、删好了才回来的列表里还有它——刚删掉的不再冒出来；记着要删的、列表里本来就没有的不发 DELETE', async () => {
  const id = '20261211-093005-1';
  let release = null;
  const calls = [];
  const remote = {
    inboxList: () => { calls.push('list'); return new Promise(r => { release = () => r([entry(id + '.txt')]); }); },
    inboxBytes: async () => new Uint8Array(),
    inboxDelete: async () => { calls.push('delete'); },
  };
  let local = {};
  const box = createInbox({ remote, repo: () => 'me/data', getLocal: () => local, setLocal: (p) => { local = { ...local, ...p }; } });
  const first = box.refresh({ force: true }); release(); await first;
  const slow = box.refresh({ force: true });           // 这一次列表还没回来
  box.drop(id);
  for (let i = 0; i < 5; i++) await new Promise(r => setTimeout(r, 0));
  assert.deepEqual(calls, ['list', 'list', 'delete']);
  release(); await slow;
  assert.deepEqual(box.status().shares, [], '晚回来的列表里还有，也不列');
  // 记着要删的、刚列过的列表里没有（别的设备删了）：不发 DELETE，不再记；20 秒内列过：一轮同步以后也不再列
  calls.length = 0;
  local = goneOf('20261211-100000-2');
  await box.afterSync({ watched: true });
  assert.deepEqual([calls, ids(local)], [[], []]);
});

test('createInbox：像素太多的图（捷径漏了缩小那一步）不交出来；删掉、导入了的放掉缓存；认不出的文件名在 status 里', async () => {
  const env = setup();
  env.gh.share('20261211-093005-1', { text: '两张图', images: [sized(1600, 1200), sized(20000, 20000)] });
  env.gh.putFile('inbox/20261211 - 093005 - 1.txt', enc('减号前后多了空格'));
  await env.inbox.refresh();
  const st = env.inbox.status();
  assert.deepEqual(st.stray, ['20261211 - 093005 - 1.txt']);
  const [s] = st.shares;
  assert.equal((await env.inbox.image(s.images[0])).type, 'image/jpeg');
  assert.ok(20000 * 20000 > PHOTO_MAX_PIXELS);
  await assert.rejects(env.inbox.image(s.images[1]), e => e.code === 'inboxHuge');
  // 删掉（撤销以前）：取下来的放掉，撤销了再看要重新下载
  env.gh.log.length = 0;
  env.inbox.drop(s.id, { delay: 60000 });
  env.inbox.undrop(s.id);
  await env.inbox.image(s.images[0]);
  assert.deepEqual(env.gh.log, ['GET /repos/me/data/contents/inbox/20261211-093005-1-1.jpg']);
});

test('createInbox：还在传的（刚分享的）传完以后自己再列一次，后到的图并进同一则', async () => {
  const env = setup();
  const now = new Date(2026, 11, 11, 9, 30, 20).getTime();
  env.clock = now;
  env.gh.share('20261211-093005-1', { text: '先到的字' });
  await env.inbox.refresh();
  const t = env.timers.at(-1);
  assert.equal(t.ms, new Date(2026, 11, 11, 9, 30, 5).getTime() + INBOX_SETTLE_MS - now + 1000, '传完（分享的时刻 + 1 分钟）再列');
  env.gh.share('20261211-093005-1', { images: [jpeg('后到的图')] });
  env.clock = now + INBOX_SETTLE_MS;
  await env.fire();
  const [s] = env.inbox.status().shares;
  assert.deepEqual([env.inbox.status().shares.length, s.images.length, !!s.text], [1, 1, true]);
});

test('createInbox：删不掉、又不是暂时的问题（令牌没权限）隔一阵再试，每次隔得更久；断网的下一轮照样再试', async () => {
  const env = setup();
  env.gh.share('20261211-093005-1', { text: 'x' });
  await env.inbox.refresh();
  env.gh.faults.push({ method: 'DELETE', status: 403 });
  env.inbox.drop('20261211-093005-1');
  await env.inbox.idle();
  assert.equal(env.inbox.status().err.code, 'perm');
  env.gh.log.length = 0;
  await env.inbox.afterSync();
  assert.deepEqual(env.gh.log, [], '一分钟以内不再试');
  env.clock += 61000;
  env.gh.faults.push({ method: 'DELETE', status: 403 });
  await env.inbox.afterSync();
  assert.deepEqual(env.gh.log.filter(l => l.startsWith('DELETE')).length, 1, '过了一分钟再试一次');
  env.clock += 61000;
  env.gh.log.length = 0;
  await env.inbox.afterSync();
  assert.deepEqual(env.gh.log, [], '第二次没成：隔两分钟');
  env.clock += 61000;
  await env.inbox.afterSync();
  assert.deepEqual(env.gh.inbox(), [], '到了时间：删好了');
  assert.deepEqual(ids(env.local), []);
  // 断网：不隔，下一轮就再试
  env.gh.share('20261212-080000-2', { text: 'y' });
  await env.inbox.refresh({ force: true });
  env.gh.faults.push({ method: 'DELETE', throws: true });
  env.inbox.drop('20261212-080000-2');
  await env.inbox.idle();
  await env.inbox.afterSync();
  assert.deepEqual(env.gh.inbox(), []);
});

test('sync：收件匣的删除排在同步的队列里，不和一轮同步同时提交（同一个分支上两个提交撞在一起会 409，白白用掉 picknest.json 的重试）', async () => {
  const env = setup();
  env.gh.share('20261211-093005-1', { text: 'x', images: [jpeg('a')] });
  const [s] = sharesFrom(await env.sync.inboxList());
  env.gh.branchLock = 15;
  env.cfg.dirty = true;                                   // 本机有没传的：这一轮要 PUT picknest.json
  const round = env.sync.syncNow();
  const del = env.sync.inboxDelete(s.files, s.id);
  const [r] = await Promise.all([round, del]);
  assert.equal(r.ok, true);
  assert.equal(env.gh.n409, 0, '一个接一个提交：没有撞上');
  assert.deepEqual(env.gh.inbox(), []);
  assert.ok(env.gh.files.has('picknest.json'));
  // 对照：不排队、两个写同时发出去就会 409（假 GitHub 的分支锁是真的在起作用）
  env.gh.share('20261212-080000-2', { text: 'y' });
  await Promise.all(['inbox/20261212-080000-2.txt', 'picknest.json'].map(path => env.gh.fetch('https://api.github.com/repos/me/data/contents/' + path,
    { method: 'PUT', headers: { Authorization: 'Bearer github_pat_test', 'X-GitHub-Api-Version': '2022-11-28' }, body: JSON.stringify({ content: 'eA==', sha: env.gh.files.get(path).sha }) })));
  assert.equal(env.gh.n409, 1);
});

test('sync 的收件匣：现成的捷径的文件（负的时区、小数秒）照样列、取、删，地址里的路径一段一段编码过（这些名字编了也一样）', async () => {
  const env = setup();
  const ID = '2026-12-11T093005.123-0500-482';
  env.gh.share(ID, { text: XHS, images: [jpeg('a'), jpeg('b')] });
  const [share] = sharesFrom(await env.sync.inboxList());
  assert.deepEqual([share.id, share.images.map(f => f.n), share.at], [ID, [1, 2], Date.UTC(2026, 11, 11, 14, 30, 5, 123)]);
  env.gh.log.length = 0;
  assert.equal(new TextDecoder().decode(await env.sync.inboxBytes(share.text, { max: 1e6 })), XHS);
  await env.sync.inboxBytes(share.images[1], { max: 1e6, jpeg: true });
  await env.sync.inboxDelete(share.files, share.id);
  assert.deepEqual(env.gh.log, [`GET /repos/me/data/contents/inbox/${ID}.txt`, `GET /repos/me/data/contents/inbox/${ID}-2.jpg`,
    `DELETE /repos/me/data/contents/inbox/${ID}-1.jpg`, `DELETE /repos/me/data/contents/inbox/${ID}-2.jpg`, `DELETE /repos/me/data/contents/inbox/${ID}.txt`]);
  assert.deepEqual(env.gh.inbox(), []);
  assert.equal(encodeURIComponent(`${ID}-2.jpg`), `${ID}-2.jpg`, '名字里没有要编码的字（没有 +）');
});

test('现成的捷径：设置码正好是 {"app","repo","token"} 那一段 JSON；捷径文件的网址照 App 自己的网址算（中文、空格编码），「加入捷径」的链接网址和名字各编一次', () => {
  assert.equal(shortcutConfig({ repo: 'someone/pick-nest-data', token: 'github_pat_test', sha: 'x', dirty: true, tokenExp: 1 }),
    '{"app":"picknest","repo":"someone/pick-nest-data","token":"github_pat_test"}', '只有这三样，别的同步设置不带');
  assert.equal(shortcutConfig({ repo: ' someone/pick-nest-data ', token: ' github_pat_test\n' }), '{"app":"picknest","repo":"someone/pick-nest-data","token":"github_pat_test"}');
  for (const off of [null, undefined, {}, { repo: 'someone/pick-nest-data' }, { token: 'github_pat_test' }, { repo: '', token: '' }]) assert.equal(shortcutConfig(off), null);
  assert.deepEqual([SHORTCUT_FILE, SHORTCUT_NAME], ['shortcut/存到 PickNest.shortcut', '存到 PickNest']);
  const FILE = 'https://chizhangrit.github.io/pick-nest/shortcut/%E5%AD%98%E5%88%B0%20PickNest.shortcut';
  assert.equal(shortcutFileUrl('https://chizhangrit.github.io/pick-nest/#/settings/share'), FILE);
  assert.equal(shortcutFileUrl('https://chizhangrit.github.io/pick-nest/index.html?x=1#/settings/share'), FILE, '不带 query、hash');
  assert.equal(shortcutFileUrl('https://someone.example/apps/picknest/#/settings/share'), 'https://someone.example/apps/picknest/shortcut/%E5%AD%98%E5%88%B0%20PickNest.shortcut', '换了地方部署也对');
  for (const odd of ['file:///Users/x/pick-nest/index.html#/settings/share', '', null, 'not a url', 'blob:https://x/y']) assert.equal(shortcutFileUrl(odd), FILE, '算不出来：照部署的地址');
  assert.equal(APP_HOME + encodeURI(SHORTCUT_FILE), FILE);
  const link = shortcutInstallUrl(FILE);
  assert.equal(link, 'shortcuts://import-shortcut?url=https%3A%2F%2Fchizhangrit.github.io%2Fpick-nest%2Fshortcut%2F%25E5%25AD%2598%25E5%2588%25B0%2520PickNest.shortcut&name=%E5%AD%98%E5%88%B0%20PickNest');
  const q = new URL(link).searchParams;
  assert.deepEqual([q.get('url'), q.get('name')], [FILE, '存到 PickNest'], '「快捷指令」App 解一次：正好是文件的网址和名字');
});
