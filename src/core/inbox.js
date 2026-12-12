// @ts-check
// 收件匣（第 23 步「分享到 PickNest」）：iOS 不让主屏幕上的网页 App 出现在分享表单里，所以分享靠「捷径」——它在分享表单里，
// 把这一次分享的东西用 GitHub contents API 的 PUT 直接写进同步仓库的 inbox/：
//   inbox/<id>.txt       这一次分享的文字（UTF-8；分享的链接也在里面，一样一行；只分享了图的，可能只有图的文件名、也可能是空的）。捷径先传它
//   inbox/<id>-<n>.jpg   第 n 张图（1 起；捷径缩到长边 1600、转成 JPEG、不带元数据），文字传完再一张张传；分享里有链接时不传图
//   id：分享的时刻 + 「-」+ 一个随机数，只拿来分组、排先后、显示时间。现成的捷径写 ISO 8601（2026-12-11T093005p0800-482，带着时区），
//   以前手动做的写 yyyyMMdd-HHmmss-<随机>（本机时间），两种都认（写法在 core/sync.js 的 INBOX_ID_SRC）
// 捷径是现成的（2026-12-12 起，shortcut/存到 PickNest.shortcut，签好名的）：公开的文件里没有令牌，装的时候捷径问一句，用户贴进
// 「设置 → 分享到 PickNest」复制的设置码（shortcutConfig：仓库和同步的令牌），令牌只存进那台 iPhone 上的捷径里。
// App 按 id 把文件归成一则则分享（后到的图并进同一则），只读、只删这几种名字的文件；认不出的文件不列、不删（可能是以后的版本、用户自己放的、
// 旧的捷径写错了名字的：「检查收件匣」里说有几个）。
// 收件匣不是数据：不在 picknest.json 里（没有合并的规则）、不进备份；取下来的文字和图只放在内存里（这次打开期间），不存进本机。
// 什么也不自动识别：用户在收件匣里点「AI 导入」才用 AI（ui/inbox.js → ui/aiImport.js）；导入的食谱保存了、或者点了「删除」才删仓库里的文件。
//
// 这里是纯的规则（认文件、整理文字、挑链接、交给 AI 导入的输入、本机记着要删的那几则、捷径的设置码和网址）和 createInbox（列、取、删的节奏和缓存）；
// 发请求在 core/sync.js（inboxList / inboxBytes / inboxDelete），什么时候列由 app.js 定（一轮同步成功以后、「食谱」页开着时；打开收件匣时）。
import { isObj, str } from './util.js';
import { cleanUrl, isShareSnippet, linksIn, AI_MAX_TEXT, AI_MAX_IMAGES } from './aiImport.js';
import { INBOX_DIR, INBOX_PATH_RE, INBOX_ID_SRC, APP_ID, temporary } from './sync.js';
import { jpegSize, PHOTO_MAX_PIXELS } from './photo.js';
export { INBOX_DIR, INBOX_PATH_RE };

// 文字最多下载多大：AI 导入只收 AI_MAX_TEXT（2 万）个字，UTF-8 最多 4 字节一个；再大多半是整页网页的源码，不下载，说一句
export const INBOX_TEXT_MAX_BYTES = 256 * 1024;
// 一张图最多多大：捷径缩到 1600 的 JPEG 一般几百 KB；旧的捷径没缩（漏了一步）的原图十几 MB，下载慢又占内存，不下载，说一句
export const INBOX_IMAGE_MAX_BYTES = 8 * 1024 * 1024;
export const INBOX_GONE_MAX = 100;           // 本机记着要删的最多几则（删不掉的不能一直攒）
export const INBOX_AUTO_MS = 20000;          // 自动列（一轮同步之后）最多多久一次：改着清单时一两秒就一轮
export const INBOX_DELETE_DELAY_MS = 10000;  // 点了「删除」等多久才真的删（提示条上能「撤销」）
// 分享的时刻（id 里的）以后这么久之内算「还在传」：捷径先传文字、再一张张传图，几张截图要十几二十秒；这段时间里不让导入（图可能还不全），过了再列一次
export const INBOX_SETTLE_MS = 60000;
// 删不掉、又不是暂时的问题（令牌没权限、GitHub 说不行）：下次隔多久再试（每次加倍，最多一天）；断网、请求太多照旧下一轮就试
const RETRY_MIN_MS = 60000, RETRY_MAX_MS = 864e5;

const ID_RE = new RegExp('^' + INBOX_ID_SRC + '$');
const TEXT_RE = new RegExp('^(' + INBOX_ID_SRC + ')\\.txt$');
// 不用 i：id 里的 T、Z、p 大小写不能放宽（进地址的 INBOX_PATH_RE 也不放宽，认了下载不了）；只有扩展名不论大小写
const IMAGE_RE = new RegExp('^(' + INBOX_ID_SRC + ')-(\\d{1,4})\\.[jJ][pP][eE]?[gG]$');

/** @typedef {{ name: string, path: string, sha: string, size: number }} InboxFile */
/** @typedef {InboxFile & { n: number }} InboxImage */
/**
 * 一则分享：files 是它所有的文件（删的时候一起删，太大没下载的也删）；text、images 是能下载来用的；skipped 是太大不下载的几个
 * @typedef {{ id: string, at: number | null, text: InboxFile | null, images: InboxImage[], files: InboxFile[], skipped: number }} Share
 */

/** 是不是分享的 id（本机记着要删的只收这种） @param {unknown} s */
export const isShareId = (s) => typeof s === 'string' && ID_RE.test(s);

// 现成的捷径的 id：日期 T 时分[秒[.小数]][时区]-随机；时区 Z = UTC，p0800 = +08:00，-0500 = −05:00，没写 = 手机的本机时间
const ISO_TIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2})(\d{2})(?:(\d{2})(?:\.(\d{1,9}))?)?(Z|p\d{4}|-\d{4})?-[A-Za-z0-9]{1,32}$/;
const OLD_TIME = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})-[A-Za-z0-9]{1,32}$/;
/**
 * id 里的时刻 → 毫秒（绝对的时刻：带着时区的照时区算，没有时区的、旧的 yyyyMMdd-HHmmss 照这台设备的本机时间）。
 * 旧的捷径在手机用的不是公历时照那种历写年份：民国（0114 → +1911）、佛历（2569 → −543）换回公历（ISO 8601 一直是公历，这样换也碰不到它）；
 * 别的读不出来、日期时间不对、时区超过 ±14:00 的 → null（显示成「时间不明」）
 * @param {unknown} id
 */
export function shareTime(id) {
  const s = str(id);
  const iso = ISO_TIME.exec(s), m = iso || OLD_TIME.exec(s);
  if (!m) return null;
  let [y, mo, d, hh, mm, ss] = m.slice(1, 7).map(x => Number(x || 0));
  if (y >= 50 && y <= 200) y += 1911;
  else if (y >= 2500 && y <= 2700) y -= 543;
  if (y < 2000 || y > 2100 || mo < 1 || mo > 12 || d < 1 || d > 31 || hh > 23 || mm > 59 || ss > 59) return null;
  const ms = iso && iso[7] ? Number(iso[7].slice(0, 3).padEnd(3, '0')) : 0;
  const zone = iso ? iso[8] || '' : '';
  if (!zone) {
    const t = new Date(y, mo - 1, d, hh, mm, ss, ms);
    return t.getMonth() === mo - 1 && t.getDate() === d ? t.getTime() : null;
  }
  const utc = Date.UTC(y, mo - 1, d, hh, mm, ss, ms), day = new Date(utc);
  if (day.getUTCMonth() !== mo - 1 || day.getUTCDate() !== d) return null;
  if (zone === 'Z') return utc;
  const oh = Number(zone.slice(1, 3)), om = Number(zone.slice(3, 5));
  if (oh > 14 || om > 59) return null;
  // 当地 09:30 +08:00 是 UTC 01:30：减掉时区
  return utc - (zone[0] === 'p' ? 1 : -1) * (oh * 60 + om) * 60000;
}

/**
 * 目录列表（contents API 的数组）→ { shares：一则则分享，新的在前（按时刻；读不出时刻的放后面、照 id）, stray：认不出的文件名 }。
 * 只认 <id>.txt 和 <id>-<n>.jpg / .jpeg（同一个 id 的归成一则：后到的图并进来，不另成一则）；别的文件不列、不删（stray 只拿来提醒：
 * 旧的、手动做的捷径写错了名字的就在这里面；. 开头的隐藏文件、文件夹不算）；太大的不下载（skipped），删的时候照样删
 * @param {unknown} entries @returns {{ shares: Share[], stray: string[] }}
 */
export function inboxFrom(entries) {
  /** @type {Map<string, Share>} */
  const by = new Map();
  /** @type {string[]} */
  const stray = [];
  for (const e of Array.isArray(entries) ? entries : []) {
    if (!isObj(e) || (e.type != null && e.type !== 'file')) continue;
    const name = str(e.name), sha = str(e.sha), size = Number(e.size);
    if (!name || name.startsWith('.')) continue;
    const tm = TEXT_RE.exec(name), im = tm ? null : IMAGE_RE.exec(name);
    const m = tm || im;
    if (!m || !sha || !Number.isFinite(size) || size < 0) { stray.push(name); continue; }
    const id = m[1];
    const file = { name, path: `${INBOX_DIR}/${name}`, sha, size };
    const s = by.get(id) || { id, at: shareTime(id), text: null, images: [], files: [], skipped: 0 };
    s.files.push(file);
    if (tm) { if (size > INBOX_TEXT_MAX_BYTES) s.skipped++; else s.text = file; }
    else if (size === 0 || size > INBOX_IMAGE_MAX_BYTES) s.skipped++;
    else s.images.push({ ...file, n: Number(/** @type {RegExpExecArray} */ (im)[2]) });
    by.set(id, s);
  }
  for (const s of by.values()) s.images.sort((a, b) => a.n - b.n || (a.name < b.name ? -1 : 1));
  return { shares: [...by.values()].sort(newestFirst), stray: stray.sort() };
}
/** 新的在前：按时刻（不同的历法写出来的 id 按字排不对）；读不出时刻的放后面，再照 id @param {Share} a @param {Share} b */
function newestFirst(a, b) {
  if ((a.at == null) !== (b.at == null)) return a.at == null ? 1 : -1;
  if (a.at != null && b.at != null && a.at !== b.at) return b.at - a.at;
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
}
/** 只要分享（见 inboxFrom） @param {unknown} entries */
export const sharesFrom = (entries) => inboxFrom(entries).shares;

/**
 * 还在传吗：分享的时刻以后 INBOX_SETTLE_MS 之内（捷径正在一张张传图）。时刻比现在晚一分钟以上的（手机和这台的时区不一样）不算
 * @param {{ at: number | null }} share @param {number} [now]
 */
export function shareFresh(share, now = Date.now()) {
  const at = share && share.at;
  return at != null && now - at < INBOX_SETTLE_MS && at - now < 60000;
}

// 照片被当成文字交给捷径时只剩一个文件名（IMG_1234.HEIC；现成的捷径只分享了图时 .txt 里也可能只有这几行）：不是用户分享的字
const FILE_LINE = /^[^\s:/\\]{1,100}\.(?:jpe?g|png|heic|heif|gif|webp|tiff?)$/i;
const BARE_URL = /^https?:\/\/\S+$/i;
/** 分享来的字里有几行只是图片的文件名（又没有图、也没有链接时：旧的捷径把照片当成了文字，收件匣的卡片上提醒重新加入捷径） @param {unknown} raw */
export function photoNamesIn(raw) {
  return str(raw).split(/\r\n?|\n/).filter(l => FILE_LINE.test(l.trim())).length;
}
/**
 * 分享来的文字整理一下（只去掉不是字的东西，用户的字一个不改）：去掉 BOM、控制字符；换行统一成 \n；行尾的空白去掉；
 * 只有一个图片文件名的行去掉；单独一行的链接，前面的字里已经有同一个链接的去掉（小红书分享出来是一段字、又单独给一个链接）；
 * 连着的空行留一个
 * @param {unknown} raw
 */
export function cleanShareText(raw) {
  const s = str(raw).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
  /** @type {string[]} */
  const out = [];
  const seen = new Set();
  for (const raw0 of s.split('\n')) {
    const line = raw0.replace(/[\s\u3000]+$/u, '');
    const bare = line.trim();
    if (FILE_LINE.test(bare)) continue;
    const links = linksIn(bare);
    if (BARE_URL.test(bare) && links.length === 1 && seen.has(links[0])) continue;
    for (const u of links) seen.add(u);
    out.push(line);
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** 链接显示成哪个网站（「xiaohongshu.com」）：去掉 www.；不是链接 → '' @param {unknown} url */
export function hostOf(url) {
  try { return new URL(str(url)).hostname.replace(/^www\./i, ''); } catch (e) { return ''; }
}

/**
 * 交给 AI 导入面板的输入（第 17 步的规矩：链接框空着时贴的字只是分享的那一句 isShareSnippet 的，链接从里面取）：
 *   只有一个链接 → { text: '', url }；分享出来的那一句（一行字 + 链接）→ 字照样放、链接放进链接框（linkMode 是 only：只读那个网页）；
 *   真的贴了一段（多行、长的）→ 只放字，链接框空着（和用户自己贴进文字框一样）。
 * 字多于 AI_MAX_TEXT 的截掉（notes.cut）；图最多 AI_MAX_IMAGES 张（notes.moreImages 是没放进去的几张）；太大没下载的 notes.skipped；
 * 下载不下来、太大不能显示的 notes.failed（这几张没交给 AI，别的照常）
 * @param {{ text?: unknown, images?: any[], skipped?: number, failed?: number }} o
 * @returns {{ text: string, url: string, images: any[], notes: { cut: boolean, moreImages: number, skipped: number, failed: number } }}
 */
export function importInput({ text = '', images = [], skipped = 0, failed = 0 } = {}) {
  let tx = cleanShareText(text);
  const lone = BARE_URL.test(tx);
  const url = lone || isShareSnippet(tx) ? cleanUrl(tx) : '';
  if (lone && url) tx = '';
  const cps = Array.from(tx);
  const cut = cps.length > AI_MAX_TEXT;
  if (cut) tx = cps.slice(0, AI_MAX_TEXT).join('');
  const list = Array.isArray(images) ? images : [];
  const n = (/** @type {unknown} */ x) => Math.max(0, Number(x) || 0);
  return { text: tx, url, images: list.slice(0, AI_MAX_IMAGES), notes: { cut, moreImages: Math.max(0, list.length - AI_MAX_IMAGES), skipped: n(skipped), failed: n(failed) } };
}

// ---------- 现成的捷径（2026-12-12 起：设置 → 分享到 PickNest 三步加入） ----------
// 仓库里签好名的 shortcut/存到 PickNest.shortcut（公开的：里面没有令牌）。装的时候捷径问一句，用户贴进 shortcutConfig 的那一段 JSON
// （捷径用「从输入中获取字典」取 repo、token），令牌只存进那台 iPhone 上的捷径。
export const SHORTCUT_FILE = 'shortcut/存到 PickNest.shortcut';
export const SHORTCUT_NAME = '存到 PickNest';
// 装的时候捷径问的那一句（写在捷径里的繁體字，三种语言的页面都照原样引用，好让人认出来；捷径里改了这里跟着改）
export const SHORTCUT_QUESTION = '貼上 PickNest「設定 → 分享到 PickNest」裡複製的設定碼';
// App 放在哪（GitHub Pages）：只在算不出自己的网址（file:// 打开的截图、测试）时用；平常照 App 自己的网址算，换了地方部署也对
export const APP_HOME = 'https://chizhangrit.github.io/pick-nest/';

/**
 * 捷径文件的完整网址（「快捷指令」App 只收 https 的完整网址）：照 App 自己的网址（location.href）算，路径用 encodeURI 编（中文和空格）；
 * 给的不是 http(s) 的网址 → 照 APP_HOME 算
 * @param {unknown} [base]
 */
export function shortcutFileUrl(base) {
  let from = APP_HOME;
  try { const b = new URL(str(base)); if (b.protocol === 'https:' || b.protocol === 'http:') from = b.href; } catch (e) { /* 照 APP_HOME */ }
  const u = new URL(encodeURI(SHORTCUT_FILE), from);
  u.search = ''; u.hash = '';
  return u.href;
}
/** 「加入捷径」：打开「快捷指令」App 的导入（网址、名字各编一次：网址里本来的 %xx 变成 %25xx，App 解一次正好是原来的网址） @param {string} fileUrl */
export const shortcutInstallUrl = (fileUrl) => `shortcuts://import-shortcut?url=${encodeURIComponent(fileUrl)}&name=${encodeURIComponent(SHORTCUT_NAME)}`;
/**
 * 设置码：装捷径时贴进去的那一段，正好是 {"app":"picknest","repo":"<owner/repo>","token":"<同步的令牌>"}（键的先后、没有空格都照捷径认的写）。
 * 没开同步、缺仓库或令牌 → null。只拿来复制，不显示（这一页常被截图）
 * @param {{ repo?: unknown, token?: unknown } | null | undefined} cfg
 */
export function shortcutConfig(cfg) {
  const c = /** @type {Record<string, unknown>} */ (isObj(cfg) ? cfg : {});
  const repo = str(c.repo).trim(), token = str(c.token).trim();
  return repo && token ? JSON.stringify({ app: APP_ID, repo, token }) : null;
}

// ---------- 本机记着要删的（picknest.local 的 inboxGone = { repo, ids }，不同步、不进备份） ----------
// 点了「删除」、导入的食谱保存了：先记在这里，收件匣马上不再列它；真的删（DELETE）在提示条过了以后、或者下一轮同步以后。
// 记下来而不是只放在内存里：删除的提示条还没过就关掉了 App、保存的时候没网，下次打开照样删、照样不列。
// 记着是哪个仓库的：换了同步仓库，上一个仓库没删成的就不要了（那边的文件留着，不会删错仓库）
/** @param {any} local @param {string | null} repo @returns {string[]} */
export function goneIds(local, repo) {
  const g = isObj(local) && isObj(local.inboxGone) ? local.inboxGone : null;
  if (!g || !repo || g.repo !== repo || !Array.isArray(g.ids)) return [];
  return [...new Set(g.ids.filter(isShareId))].slice(-INBOX_GONE_MAX);
}
/** 给 setLocal 的改动 @param {any} local @param {string} repo @param {{ add?: string[], remove?: string[] }} o */
export function gonePatch(local, repo, { add = [], remove = [] } = {}) {
  const drop = new Set(remove);
  const next = [...goneIds(local, repo).filter(x => !drop.has(x)), ...add.filter(x => isShareId(x) && !drop.has(x))];
  return { inboxGone: { repo, ids: [...new Set(next)].slice(-INBOX_GONE_MAX) } };
}

// ---------- 列、取、删 ----------
/**
 * @typedef {{ code: string, vars?: Record<string, any> }} InboxErr
 * @typedef {{ on: boolean, repo: string | null, shares: Share[], stray: string[], at: number | null, loading: boolean, err: InboxErr | null }} InboxStatus
 * @typedef {{
 *   inboxList: () => Promise<any[]>,
 *   inboxBytes: (file: InboxFile, o: { max: number, jpeg?: boolean }) => Promise<Uint8Array>,
 *   inboxDelete: (files: InboxFile[], label?: string) => Promise<void>,
 * }} InboxRemote
 */
/**
 * 收件匣的状态和缓存（app.js 一个；ctx.inbox 就是它）。
 * - status()：开着同步时这个仓库的分享（不含本机记着要删的）、认不出的文件名、上次列的时刻、正在列、上次出错
 * - refresh({ force })：列一次（不 force 的 INBOX_AUTO_MS 内列过就不再列）；请求太多（rate）在 GitHub 说的时刻之前不列。
 *   有还在传的（shareFresh），等它传完再自己列一次（后到的图并进来）
 * - text(share) / image(file)：取原文（放在内存里，同一个文件只下载一次；出错了下次再试；删掉、导入了的放掉）。
 *   图太大（宽 × 高超过 PHOTO_MAX_PIXELS：捷径漏了缩小那一步）不交出来（inboxHuge）：iPhone 上解码会把页面弄崩
 * - drop(id, { delay }) / undrop(id)：要删（马上不列；delay 以后真的删）/ 撤销
 * - afterSync({ watched })：一轮同步成功以后——记着要删的删掉；有页面在看收件匣（watched）就列一次
 * @param {{ remote: InboxRemote, repo: () => string | null, getLocal: () => any, setLocal: (patch: Record<string, any>) => void,
 *   rateUntil?: () => number, onChange?: (st: InboxStatus) => void, now?: () => number,
 *   setTimer?: (fn: () => void, ms: number) => any, clearTimer?: (t: any) => void }} o
 */
export function createInbox(o) {
  const now = o.now || Date.now;
  const setTimer = o.setTimer || ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = o.clearTimer || ((t) => clearTimeout(t));
  let repo = /** @type {string | null} */ (null);
  /** @type {Share[]} */
  let shares = [];
  /** @type {string[]} */
  let stray = [];
  let listedAt = 0, rateAt = 0;
  /** @type {Promise<void> | null} */
  let loading = null;
  /** @type {InboxErr | null} */
  let err = null;
  /** @type {Map<string, Promise<string>>} */
  const texts = new Map();
  /** @type {Map<string, Promise<Blob>>} */
  const images = new Map();
  /** @type {Map<string, any>} 点了「删除」、还在等提示条的（这几则不在这一趟删） */
  const waiting = new Map();
  /** @type {Set<string>} 这次打开期间删好了的：删之前开始列、删好以后才回来的列表里还有它，不能让它又冒出来 */
  const deleted = new Set();
  /** @type {Map<string, { n: number, until: number }>} 删不掉（不是暂时的问题）的：下次什么时候再试 */
  const backoff = new Map();
  /** @type {any} 还在传的分享传完以后再列一次 */
  let settleTimer = null;
  let deleting = Promise.resolve();

  /** 换了仓库、停止同步了：上一个仓库的东西都不要了 */
  function current() {
    const r = o.repo();
    if (r !== repo) {
      repo = r; shares = []; stray = []; listedAt = 0; rateAt = 0; err = null;
      texts.clear(); images.clear(); deleted.clear(); backoff.clear();
      if (settleTimer) { clearTimer(settleTimer); settleTimer = null; }
    }
    return r;
  }
  const gone = () => goneIds(o.getLocal(), repo);
  /** @returns {InboxStatus} */
  function status() {
    const r = current(), g = new Set(gone());
    return { on: !!r, repo: r, shares: r ? shares.filter(s => !g.has(s.id)) : [], stray: r ? stray.slice() : [], at: listedAt || null, loading: !!loading, err };
  }
  const notify = () => { if (o.onChange) { try { o.onChange(status()); } catch (e) { /* 界面出错不影响收件匣 */ } } };
  /** @param {any} e @returns {InboxErr} */
  const errOf = (e) => ({ code: isObj(e) && typeof e.code === 'string' ? e.code : 'unknown', vars: (isObj(e) && isObj(e.vars) && e.vars) || {} });
  /** 请求太多：GitHub 说的时刻之前不再问（同步的和收件匣自己碰到的） */
  const rateLimited = () => Math.max(rateAt, Number(o.rateUntil ? o.rateUntil() : 0) || 0) > now();
  /** @param {InboxErr} e */
  function noteErr(e) {
    err = e;
    if (e.code === 'rate') rateAt = Number(e.vars && e.vars.until) || now() + 60000;
  }
  /** @param {Record<string, any>} patch */
  const setGone = (patch) => { if (repo) o.setLocal(gonePatch(o.getLocal(), repo, patch)); };
  /** 删掉、导入了的分享：取下来的字和图不用再留着 @param {string} id */
  function evict(id) {
    const s = shares.find(x => x.id === id);
    if (s) for (const f of s.files) { texts.delete(f.sha); images.delete(f.sha); }
  }
  /** 还在传的：传完（分享的时刻 + INBOX_SETTLE_MS）再列一次，后到的图并进同一则、「AI 导入」也能点了 */
  function armSettle() {
    if (settleTimer) { clearTimer(settleTimer); settleTimer = null; }
    const t = now();
    const waits = shares.filter(s => shareFresh(s, t)).map(s => /** @type {number} */ (s.at) + INBOX_SETTLE_MS - t);
    if (!waits.length) return;
    settleTimer = setTimer(() => { settleTimer = null; refresh({ force: true }); }, Math.max(1000, Math.min(...waits) + 1000));
  }

  /** @param {{ force?: boolean }} [opts] */
  function refresh({ force = false } = {}) {
    if (!current()) { notify(); return Promise.resolve(); }
    if (loading) return loading;
    if (!force && listedAt && now() - listedAt < INBOX_AUTO_MS) return Promise.resolve();
    if (rateLimited()) {
      if (!err || err.code !== 'rate') err = { code: 'rate', vars: { until: Math.max(rateAt, Number(o.rateUntil ? o.rateUntil() : 0) || 0) } };
      notify();
      return Promise.resolve();
    }
    const from = repo;
    loading = (async () => {
      try {
        const list = await o.remote.inboxList();
        if (current() !== from) return;
        const got = inboxFrom(list);
        shares = got.shares.filter(s => !deleted.has(s.id));
        stray = got.stray;
        listedAt = now();
        err = null;
        // 记着要删的，仓库里已经没有了（删好了、别的设备删的）：不用再记
        const here = new Set(shares.map(s => s.id)), g = gone();
        if (g.some(id => !here.has(id))) setGone({ remove: g.filter(id => !here.has(id)) });
        armSettle();
      } catch (e) {
        if (current() === from) noteErr(errOf(e));
      } finally {
        loading = null;
      }
    })();
    notify();
    return loading.then(() => { notify(); if (dueIds().length) flush(); });
  }

  /** 这则分享的文字（原文，没整理；没有文字 → ''） @param {Share} share @returns {Promise<string>} */
  function text(share) {
    const f = share && share.text;
    if (!f || !f.size) return Promise.resolve('');
    current();
    let p = texts.get(f.sha);
    if (!p) {
      p = o.remote.inboxBytes(f, { max: INBOX_TEXT_MAX_BYTES }).then(b => new TextDecoder('utf-8').decode(b));
      texts.set(f.sha, p);
      p.catch(() => { if (texts.get(f.sha) === p) texts.delete(f.sha); });
    }
    return p;
  }
  /** 一张图（JPEG Blob）；像素太多的 → inboxHuge @param {InboxFile} file @returns {Promise<Blob>} */
  function image(file) {
    current();
    let p = images.get(file.sha);
    if (!p) {
      p = o.remote.inboxBytes(file, { max: INBOX_IMAGE_MAX_BYTES, jpeg: true }).then((b) => {
        const size = jpegSize(b);
        if (size && size.w * size.h > PHOTO_MAX_PIXELS) throw Object.assign(new Error('inboxHuge'), { code: 'inboxHuge', vars: {} });
        return new Blob([/** @type {any} */ (b)], { type: 'image/jpeg' });
      });
      images.set(file.sha, p);
      p.catch(() => { if (images.get(file.sha) === p) images.delete(file.sha); });
    }
    return p;
  }

  /** 记着要删、又不在等提示条、也没在隔一阵再试的 */
  const dueIds = () => { const t = now(); return gone().filter(id => !waiting.has(id) && !((backoff.get(id) || { until: 0 }).until > t)); };
  /** 要删：马上不列；delay 毫秒以后（提示条过了）真的删 @param {string} id @param {{ delay?: number }} [opts] */
  function drop(id, { delay = 0 } = {}) {
    if (!isShareId(id) || !current()) return;
    setGone({ add: [id] });
    evict(id);
    backoff.delete(id);
    if (waiting.has(id)) clearTimer(waiting.get(id));
    if (delay > 0) waiting.set(id, setTimer(() => { waiting.delete(id); flush(); }, delay));
    else { waiting.delete(id); flush(); }
    notify();
  }
  /** 撤销删除（提示条上的「撤销」） @param {string} id */
  function undrop(id) {
    if (waiting.has(id)) { clearTimer(waiting.get(id)); waiting.delete(id); }
    setGone({ remove: [id] });
    notify();
  }
  /**
   * 把记着要删的删掉（一则一则来；请求排在同步的队列里，见 core/sync.js 的 inboxDelete）。
   * 还没列过的先列（要知道文件和 sha）；删好了、仓库里本来就没有的不再记；断网、请求太多、被切到后台打断的下一轮再来；
   * 别的（令牌没权限、GitHub 说不行）隔一阵再试，每次隔得更久（不在每一轮都白发一遍）
   */
  function flush() {
    deleting = deleting.then(async () => {
      if (!current() || !dueIds().length || rateLimited()) return;
      if (!listedAt) { await refresh({ force: true }); if (!listedAt) return; }
      for (const id of dueIds()) {
        if (!current() || waiting.has(id)) continue;
        const s = shares.find(x => x.id === id);
        try {
          if (s) await o.remote.inboxDelete(s.files, id);
          deleted.add(id);
          backoff.delete(id);
          setGone({ remove: [id] });
          shares = shares.filter(x => x.id !== id);
        } catch (e) {
          const er = errOf(e);
          if (er.code === 'aborted') break;                // 切到后台的上传先跑：不算出错，下次再删
          noteErr(er);
          if (!temporary(er)) {
            const n = ((backoff.get(id) || { n: 0 }).n) + 1;
            backoff.set(id, { n, until: now() + Math.min(RETRY_MAX_MS, RETRY_MIN_MS * 2 ** (n - 1)) });
          }
          break;                                           // 断网、请求太多、令牌不行：别的多半也删不掉，下次再来
        }
      }
      notify();
    }).catch(() => {});
    return deleting;
  }
  /** 一轮同步成功以后（app.js）：记着要删的删掉；有页面在看收件匣就列一次（INBOX_AUTO_MS 内列过的不列） @param {{ watched?: boolean }} [opts] */
  async function afterSync({ watched = false } = {}) {
    if (!current()) return;
    // 先删再列：一起跑的话，删之前发出去的列表回来得晚，刚删掉的又会列出来一下
    if (dueIds().length) await flush();
    if (watched) await refresh();
  }
  /** 等正在删的删完（测试用） */
  const idle = async () => { await deleting; if (loading) await loading; await deleting; };

  return { status, refresh, text, image, drop, undrop, flush, afterSync, idle };
}
