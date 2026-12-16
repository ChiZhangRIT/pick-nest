// 编辑食谱（#/r/new 新建，#/r/<id>/edit 改）：名字、几人份（−/+，可以不写）、食材一行一样（名字、数量、单位、备注、「可选」；↑↓ 排顺序、删掉一行）、
// 「加一样」「粘贴食材」（面板在 ui/pasteIngredients.js：先看拆成什么样、能改，再加进来）、做法、来源、备注。
// 顶栏和 Babble 的编辑页一样：「取消」· 标题 ·「保存」（双栏右栏里「取消」照样显示：上一页是这道食谱，不是左栏）。
// 「保存」才存（core/recipes.js 的 saveRecipe：检查名字、几人份、每行的数量，有错标在那一项下面，焦点给第一个错的）；
// 新建的存好以后换成那道食谱的页面（替换掉 #/r/new 这一条历史），改的回到上一页。
// 改了没保存：「取消」、Esc、换页（底栏、侧栏、双栏左栏、浏览器后退）、关标签页都先问「放弃没保存的修改？」（ctx.guard，照 babble）。
// 没保存的修改随手另存在本机（picknest.draft.recipe.<id|new>，只在这台设备上，不同步）：iOS 在后台把 App 关掉（去小红书复制食材时常见）也不丢，
// 下次打开同一个编辑页时接着改（上面说一句，可以「放弃修改」）；保存、放弃时删掉。打字时 0.4 秒后存，切到后台（app 调 flush）、页面被收起（pagehide）
// 马上存：iOS 页面一隐藏就停掉计时器，最后 0.4 秒里打的、贴的字等不到。
// 自己管更新（返回 onChange）：别的设备同步来的改动不重画这一页（正在打的字不能被冲掉）；这道食谱在别的设备上删掉了，保存时问要不要存成新的。
// 第 11 步：
//   - 标签：「菜系」「风格」两组开关（预设按界面语言写出来、别的食谱用过的、自己加的：core/recipes.js 的 tagChoices；删掉的预设不列），
//     「自己加」开一个名字面板（写的是某个预设的字就是那个预设：存键）
//   - 食材的默认顺序：粘贴进来的马上按类别放好（placeIngredients），「加一样」写的保存时再放（写着名字的时候行不能跳走：iPhone 上点同一行的数量框
//     名字框就失去焦点，这时挪走就点空了）；↑↓ 排过（ordered）的，新加的只放进它那一组的最后（原来的几行是用户自己的顺序）；
//     「按类别重新排」整张排一次、去掉 ordered
//   - 第 20 步：没手动排过的（ordered 不是 true，第 11 步以前存的也是）一打开就按现在的分类排好（core/recipes.js 的 orderedIngredients，和食谱页一样；
//     接着改的草稿也排），粘贴进来的整张排，保存时整张排好再存（saveRecipe）；打字的时候行不自己跳，别处改了分类等保存时再排
//   - 重复的食材：名字写好（change）时这道菜里已经有同一样（duplicateOf）→ 这一行下面提醒「这道菜里已经有「生抽」了」[合并] [仍然加一行]；
//     提醒是就地插进这一行的，不重画（不然刚点的下一个输入框就没了）
// 第 12 步：成品图（几人份下面）：「添加成品图」打开系统的选图（<input type=file accept=image/*>：iPhone 上能拍照、从相册选）→
//   压缩成长边 1600 px 的 JPEG（ui/photo.js 的 encodePhoto）→ 存进本机的图片库（ctx.photos.put，按 sha256）→ 工作副本的 photo 换成它；
//   有图时「换一张」「删除图片」（删了 10 秒内能撤销）。和别的修改一样点「保存」才算。这次加的图保存、取消、放弃时还没有食谱用着
//  （也不在别的草稿里）的从本机删掉（只删从来没上传过的）：不然换几次图本机就多几张没用的
// 第 22 步：成品图编辑。新选的照片（AI 导入的截图也是）压好以后自动裁成 4:3（ui/photoEditor.js 的 autoCropPhoto：在设备上找菜在哪；2026-12-11 以前是正方形），
//   压好的那张留着当原图（photo.orig），下面一行「已自动裁成 4:3 · 调整裁剪 · 用原图」（以前裁成正方形的照旧写「已自动裁成正方形」）；有图时多一个「编辑」，打开全屏的编辑照片（裁剪、滤镜、调整），
//   完成了换上做好的那张，「用原图」「还原原图」一下换回原图（10 秒内能撤销）。都和换图一样点「保存」才算；这次做出来的图没用上的保存、取消时照样删掉（原图也算）
// 第 13 步：食材下面「每人份营养」（热量千卡、蛋白质 / 碳水 / 脂肪克，手动填的，都能不填）：日历里「吃了」这道菜时用它；
//   写错的（读不出来、负数、太大）保存时标在那一格下面（core/foods.js 的 readNutrition，validateRecipe 的 errors.nutrition）
// 第 15 步：下面一块「按食材估算」：按这一页现在写的食材（还没保存的也算）估算的每人份（core/estimate.js），「明细」打开估算的明细
//   （ui/estimateSheet.js，能指定、自己填食材的营养，存进 foods 马上生效，不算这一页的修改），「填进去」把估算的数填进上面四格（再改、保存才算；没写几人份的一整道、usableEstimate 不过的不给填，说一句为什么）。
//   上面四格没填时食谱用估算的，填了以手动的为准。打字、改食材时跟着重算；别处改了 foods（撤销、同步）也重算（onChange）
// 第 17 步 AI 导入：「食谱」页的 AI 导入面板（ui/aiImport.js）识别好了，把结果交给这里（handOff，地址 #/r/new?ai=<一次性的记号>）：
//   打开的是新建食谱、还没保存，马上另存成草稿（和平时的草稿一样，多记着 ai：AI 说的拿不准的地方），地址换回 #/r/new；
//   上面一条「AI 导入的，请核对」和拿不准的地方（App 被关掉、下次接着改时照样有）；食材已经按类别排好，重复的照样在那一行下面提醒（repeatedRows）；
//   这次选的截图能挑一张当成品图（成品图那一栏「或者用导入的截图」，默认不选）。点「保存」才存，存好了贴的东西（面板里的）才清掉；
//   「取消」照常先问，回到「食谱」页再打开面板，贴的东西都还在。记号对不上（点了「继续编辑」没换过来、旧的地址）就照平常打开
//   第 24 步：视频导入抽出来的画面和截图在同一排，一样能挑一张当成品图（一样自动裁成 4:3）
// 第 23 步：从收件匣导入的，草稿的 ai 里还记着那一则分享的 id（share）：点「保存」存好了才让收件匣删掉它（ctx.inbox.drop；没网的话记在本机，下次同步再删），
//   「取消」、放弃了它就还在收件匣里。记在草稿里：App 在后台被关掉、下次接着改再保存，照样删
// 2026-12-15：在这里直接改了一样食材的名字（同一行，「火龙果」改成「红龙果」），存好以后别的食谱里也没有旧名字、旧名字又记着东西的，
//   问「把「火龙果」的设置带到「红龙果」，并设成别名？」（core/ingredients.js 的 renamedInSave 挑、ui/ingredientSheet.js 的 askAlias 问）：
//   和「设置 → 食材」的「在食谱里改名」一样，设置跟到新名字上、以后清单上写旧名字也算成新的；「不用」什么也不改（也可能是换了一样食材）
import { h, icon, keepUnderFinger } from '../ui/dom.js';
import { t } from '../i18n.js';
import { field, showErr, onEnter } from '../ui/form.js';
import { liveRecipe, validateRecipe, saveRecipe, sortIngredients, placeIngredients, orderedIngredients, duplicateOf, mergeIngredient, tagChoices, addTag, removeTag, hasTag,
  tagLabel, tagId, repeatedRows } from '../core/recipes.js';
import { formatQty, readQty, stepQty } from '../core/parse.js';
import { canon, newId, normName, hash64, normalizeTags, normalizePhoto, plainPhoto, TAG_GROUPS, NUTRIENTS } from '../core/store.js';
import { photoInUse, photoShas } from '../core/photo.js';
import { photoPool, encodePhoto, PhotoError, blobUrls } from '../ui/photo.js';
import { photoEditor, autoCropPhoto, canvasKit } from '../ui/photoEditor.js';
import { importShots, clearImport } from '../ui/aiImport.js';
import { fmtClock } from '../core/aiImport.js';
import { collatorFor } from '../core/group.js';
import { isObj } from '../core/util.js';
import { isShareId } from '../core/inbox.js';
import { pasteSheet } from '../ui/pasteIngredients.js';
import { nameSheet } from '../ui/nameSheet.js';
import { estimateRecipe, usableEstimate } from '../core/estimate.js';
import { estimateSheet, estimateText } from '../ui/estimateSheet.js';
import { askAlias } from '../ui/ingredientSheet.js';
import { renamedInSave } from '../core/ingredients.js';
import { nowrapParts } from '../ui/logSheet.js';

export const DRAFT_PREFIX = 'picknest.draft.recipe.';
const defaultStorage = () => { try { return globalThis.localStorage || null; } catch (e) { return null; } };

/**
 * 食谱 → 编辑页的工作副本（数量、几人份是输入框里的写法）。给了 state：食材的先后照 orderedIngredients（没手动排过的按现在的分类，和食谱页一样；
 * 没改过的工作副本和它比，打开时排了也不算修改）
 */
export function workingCopy(r, state = null) {
  const ings = r ? (state ? orderedIngredients(state, r) : r.ings) : [];
  return {
    name: r ? r.name : '', servings: r && r.servings ? formatQty(r.servings) : '', steps: r ? r.steps : '', source: r ? r.source : '', note: r ? r.note : '',
    ings: ings.map(g => ({ key: g.key, name: g.name, qty: formatQty(g.qty), unit: g.unit, note: g.note, optional: g.optional })),
    tags: normalizeTags(r && r.tags), ordered: !!(r && r.ordered), photo: normalizePhoto(r && r.photo),
    nutrition: nutStrings(r && r.nutrition),
  };
}
/** 每人份营养 → 四个输入框里的字（没填的是空的；旧版的草稿、坏了的整理一下） @param {any} n */
function nutStrings(n) {
  return Object.fromEntries(NUTRIENTS.map(k => [k, isObj(n) && n[k] != null ? String(typeof n[k] === 'number' ? formatQty(n[k]) : n[k]) : '']));
}

// ---------- AI 导入交过来的（第 17 步） ----------
/** @type {{ token: string, w: any, ai: { warnings: string[], more: number } } | null} 等着新建食谱的编辑页来拿的那一份（只拿一次） */
let handoff = null;
/**
 * AI 导入好了：先放在这里，返回地址上带的记号（#/r/new?ai=<记号>）。不直接写进另存的草稿：双栏时右栏可能正开着新建食谱，
 * 换页时问了「放弃」，那一页会删掉 picknest.draft.recipe.new——写早了就被它删了；由新打开的编辑页自己拿、自己存
 * @param {any} w 编辑页的工作副本（core/aiImport.js 的 aiDraft） @param {{ warnings: string[], more: number }} ai
 */
export function handOff(w, ai) {
  const token = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  handoff = { token, w, ai };
  return token;
}
/** 本机有没有一份没保存的新食谱（AI 导入会换掉它，先问） @param {any} [storage] */
export function hasNewDraft(storage = defaultStorage()) {
  try { const d = storage && JSON.parse(storage.getItem(DRAFT_PREFIX + 'new') || 'null'); return isObj(d) && isObj(d.w) && Array.isArray(d.w.ings); } catch (e) { return false; }
}
/**
 * 草稿里记着的 AI 导入的说明：拿不准的地方（最多 10 条字）、没放进来的食材有几样、是哪一次导入的（id：截图按它拿、保存了按它清）、
 * 从收件匣的哪一则来的（share，第 23 步：保存了删它；不是收件匣来的没有这个字段）；不是 AI 导入的 → null @param {any} a
 */
function aiInfoOf(a) {
  if (!isObj(a)) return null;
  return { warnings: Array.isArray(a.warnings) ? a.warnings.filter(x => typeof x === 'string' && x.trim()).slice(0, 10) : [], more: Number.isInteger(a.more) && a.more > 0 ? a.more : 0,
    id: typeof a.id === 'string' && /^[A-Za-z0-9_]{1,40}$/.test(a.id) ? a.id : '', ...(isShareId(a.share) ? { share: a.share } : {}) };
}

/** 本机另存的编辑食谱草稿里用着的图（sha）：放弃这一页时不能删掉别的草稿里刚加的那张 @param {any} storage */
function draftPhotos(storage) {
  const out = new Set();
  try {
    for (let i = 0; storage && i < storage.length; i++) {
      const k = storage.key(i);
      if (!k || !k.startsWith(DRAFT_PREFIX)) continue;
      const d = JSON.parse(storage.getItem(k) || 'null');
      // 编辑过的图（第 22 步）还有原图：两张都是这份草稿用着的
      for (const sha of photoShas(d && d.w && normalizePhoto(d.w.photo))) out.add(sha);
    }
  } catch (e) { /* 读不出来的草稿不算 */ }
  return out;
}

/** 后退换页最多等多久（没有上一页时 ctx.back 马上就换了，没有 popstate） */
const LAND_MS = 300;
/** 等后退换好页：popstate（app 先收到、先画好），最多 LAND_MS */
const landed = () => new Promise(resolve => {
  const done = () => { clearTimeout(timer); window.removeEventListener('popstate', done); resolve(undefined); };
  const timer = setTimeout(done, LAND_MS);
  window.addEventListener('popstate', done);
});

/** @param {{ storage?: any, encodePhoto?: typeof encodePhoto, photoKit?: typeof canvasKit }} [deps]  测试用：假的 localStorage、假的图片压缩（不用浏览器解码）、假的 canvas（编辑成品图、自动裁成 4:3） */
export function render(main, params, ctx, deps = {}) {
  const isNew = params.sub === 'new';
  const id = isNew ? null : params.id;
  const storage = deps.storage !== undefined ? deps.storage : defaultStorage();
  const draftKey = DRAFT_PREFIX + (isNew ? 'new' : id);
  const src = id ? liveRecipe(ctx.state, id) : null;
  if (!isNew && !src) {
    queueMicrotask(() => { ctx.navigate('/recipes', { replace: true }); ctx.toast(t('rcp.gone')); });
    return undefined;
  }
  const backTo = isNew ? '/recipes' : '/r/' + encodeURIComponent(id);
  let base = canon(workingCopy(src, ctx.state));

  // ---------- 另存的草稿 ----------
  function readDraft() {
    try { const d = storage && JSON.parse(storage.getItem(draftKey) || 'null'); return isObj(d) && isObj(d.w) && Array.isArray(d.w.ings) ? d : null; } catch (e) { return null; }
  }
  let persistTimer = null;
  function persist() {
    clearTimeout(persistTimer); persistTimer = null;
    try { if (!storage) return; if (dirty()) storage.setItem(draftKey, JSON.stringify({ w, place: [...fresh], at: Date.now(), ...(aiInfo ? { ai: aiInfo } : {}) })); else storage.removeItem(draftKey); } catch (e) { /* 存不下就算了：只是保险 */ }
  }
  const persistSoon = () => { clearTimeout(persistTimer); persistTimer = setTimeout(persist, 400); };
  function dropDraft() { clearTimeout(persistTimer); persistTimer = null; try { if (storage) storage.removeItem(draftKey); } catch (e) { /* 同上 */ } }

  // AI 导入交过来的（记号对得上才拿）：换掉原来那份新建食谱的草稿（它刚加的图下面没人用了就删掉）
  const ho = isNew && handoff && params.query && params.query.ai === handoff.token ? handoff : null;
  if (ho) handoff = null;
  const before = ho ? readDraft() : null;
  const saved = ho ? { w: ho.w, place: [], ai: ho.ai } : readDraft(), draft = saved && saved.w;
  const aiInfo = isNew ? aiInfoOf(saved && saved.ai) : null;
  const w = draft ? { ...workingCopy(src, ctx.state), ...draft, ings: draft.ings.map(g => ({ key: String(g.key || newId('g_')), name: String(g.name ?? ''), qty: String(g.qty ?? ''), unit: String(g.unit ?? ''), note: String(g.note ?? ''), optional: g.optional === true })) } : workingCopy(src, ctx.state);
  // 旧版存的草稿没有标签、ordered：用这道食谱现在的；坏了的整理一下
  w.tags = normalizeTags(draft && draft.tags !== undefined ? draft.tags : w.tags);
  w.ordered = w.ordered === true;
  // 接着改的草稿也按现在的分类排（没手动排过的；第 20 步）：和食谱页、保存以后的一样，打开时排，打字时不跳
  if (draft && !w.ordered) w.ings = sortIngredients(ctx.state, w.ings);
  w.photo = normalizePhoto(w.photo);       // 旧版存的草稿没有 photo：上面已经是这道食谱现在的
  w.nutrition = nutStrings(w.nutrition);   // 旧版存的草稿没有 nutrition：上面已经是这道食谱现在的
  // 「加一样」写的、还没按类别放好的那几行（保存时放：saveRecipe 的 place）；草稿里也记着，接着改时照样放
  const fresh = new Set(saved && Array.isArray(saved.place) ? saved.place.filter(k => typeof k === 'string') : []);
  if (draft && canon(w) === base) dropDraft();
  const dirty = () => canon(w) !== base;
  let done = false;                   // 存好了 / 放弃了：离开时不再问、不再另存
  // 在别处换页、点了「放弃」：删掉另存的草稿（不然下次打开又回来了）
  ctx.guard(() => !done && dirty(), () => { done = true; dropDraft(); sweep(); });

  // ---------- 顶栏 ----------
  const navbar = h('header.navbar.lp-nav.push-nav', null,
    h('button.back.text', { type: 'button', dataset: { fid: 're-cancel' }, onclick: () => cancel() }, t('common.cancel')),
    h('h1.nb-title', { tabindex: -1, dataset: { fid: 'lp-title' } }, t(isNew ? 'rcp.newTitle' : 'rcp.editTitle')),
    h('button.tb-btn.re-save', { type: 'button', dataset: { fid: 're-save' }, onclick: () => save() }, t('common.save')));

  // 回车（iPhone 键盘上的「下一项」「完成」）不保存：新建时名字一打完点「完成」收键盘，就成了只有名字的食谱、跳到食谱页。
  // 名字 → 几人份，几人份、来源 → 收起键盘；保存是顶栏的「保存」或 ⌘S / ⌘回车（照 babble 的编辑页）
  /** @type {any} 按食材估算那一块（第 15 步，下面「每人份营养」里建好；建好以前改了东西不用算） */
  let estLine = null, estBox = null, fillBtn = null, estWhy = null, estSheet = null, lastEst = null;
  const touched = () => { persistSoon(); drawEst(); };
  const nameIn = h('input.f-in', { type: 'text', value: w.name, maxlength: 200, placeholder: t('rcp.namePh'), autocomplete: 'off', enterkeyhint: 'next', dataset: { fid: 're-name' },
    onkeydown: onEnter(() => svIn.focus()), oninput: () => { w.name = nameIn.value; touched(); } });
  const nameRow = field(t('rcp.name'), nameIn);

  // 几人份：−/+ 每次 1，减到 0 就是不写
  const svIn = h('input.f-in.qty-in', { type: 'text', inputmode: 'decimal', value: w.servings, placeholder: t('rcp.servingsPh'), autocomplete: 'off', enterkeyhint: 'done',
    dataset: { fid: 're-sv' }, onkeydown: onEnter(() => svIn.blur()), oninput: () => { w.servings = svIn.value; touched(); } });
  const svStep = (dir) => { const q = readQty(svIn.value); svIn.value = formatQty(stepQty(Number.isFinite(q) ? q : null, dir)); w.servings = svIn.value; touched(); };
  const svRow = field(t('rcp.servings'), svIn, { wrap: h('div.stepper', null,
    h('button.icon-btn.step-btn', { type: 'button', 'aria-label': t('rcp.servingsDec'), onclick: () => svStep(-1) }, icon('minus')),
    svIn,
    h('button.icon-btn.step-btn', { type: 'button', 'aria-label': t('rcp.servingsInc'), onclick: () => svStep(1) }, icon('plus'))), help: t('rcp.servingsHelp') });

  // ---------- 成品图 ----------
  const encode = deps.encodePhoto || encodePhoto;
  const photos = photoPool(ctx, main);
  const added = new Set();            // 这次编辑里加进本机的图（sha）：保存、放弃时没有食谱用着的删掉
  // 接着上次的草稿：草稿里换上的那张（编辑过的还有原图）也是这个编辑页加的（放弃草稿时一样要删，不然一直留在本机）
  if (draft && w.photo) { const had = photoShas(src && src.photo); for (const sha of photoShas(w.photo)) if (!had.includes(sha)) added.add(sha); }
  // 第 22 步：编辑成品图、新照片自动裁成 4:3 要 canvas（别的 App 里的浏览器、测试的假 DOM 没有就不给「编辑」，新照片照原图用）
  const kit = deps.photoKit || canvasKit;
  const canEdit = kit.supported();
  /** @type {{ close: () => void } | null} 开着的「编辑照片」 */
  let editor = null;
  let photoBusy = false, photoErr = '';
  // AI 导入的截图（这次打开 App 期间、就是做出这份草稿的那一次导入发的；App 被关掉过、后来又导入了别的就没有）：能挑一张当成品图，默认不选
  const shots = aiInfo ? importShots(aiInfo.id) : [];
  const shotUrls = blobUrls();
  // 第 24 步：视频里抽出来的画面也在这一排（带着 at：视频里的第几秒）。读屏念「用视频 0:12 的画面」，截图照旧按第几张数（只数截图）
  const frameN = shots.filter(sh => sh.at != null).length;
  const shotsLead = () => (!frameN ? 'ai.useShot' : frameN === shots.length ? 'ai.useFrame' : 'ai.useShotAny');
  const shotNo = new Map(shots.filter(sh => sh.at == null).map((sh, i) => [sh, i + 1]));
  const shotLabel = (sh) => (sh.at != null ? t('ai.useFrameN', { time: fmtClock(sh.at) }) : t('ai.useShotN', { n: shotNo.get(sh) }));
  /** @type {Promise<boolean> | null} */
  let photoJob = null;                // 正在处理的那张（保存时先等它：不然存下的是没有这张图的食谱，处理好的图也被当成没用的删掉）
  const photoIn = h('input', { type: 'file', accept: 'image/*', hidden: true, dataset: { fid: 're-photo-file' },
    onchange: (e) => { const f = e.target.files && e.target.files[0]; e.target.value = ''; if (f) addPhoto(f); } });
  // 一组按钮（「换一张」「删除图片」）：role=group 读屏才把「成品图」这个标题和按钮一起念
  const photoBox = h('div.re-photo', { role: 'group' });
  const photoRow = field(t('rcp.photo'), photoBox, { help: t('rcp.photo.help') });
  function drawPhoto() {
    const p = w.photo;
    const status = photoBusy ? h('p.small.muted.re-photo-busy', { role: 'status' }, t('rcp.photo.busy')) : null;
    const err = photoErr ? h('p.f-err', { role: 'alert' }, t(photoErr)) : null;
    if (!p) {
      photoBox.replaceChildren(...[
        h('button.btn.re-photo-add', { type: 'button', disabled: photoBusy, dataset: { fid: 're-photo-add' }, onclick: () => photoIn.click() }, icon('photo'), t('rcp.photo.add')),
        shots.length ? h('div.re-ai-shots', null, h('p.small.muted', null, t(shotsLead())),
          h('div.re-ai-shot-row', null, shots.map((sh) => h('button.re-ai-shot', { type: 'button', disabled: photoBusy, 'aria-label': shotLabel(sh), dataset: { fid: 're-ai-shot-' + sh.id },
            onclick: () => { if (!photoBusy) { photoJob = processPhoto(null, sh); } } }, h('img', { src: shotUrls.url(sh.blob), alt: '', width: sh.w, height: sh.h, decoding: 'async' }),
            // 视频的画面左下角写着它在视频里的时间（和截图分得开；读屏念按钮的名字，里面有时间）
            sh.at != null ? h('span.re-ai-shot-time', { 'aria-hidden': 'true' }, fmtClock(sh.at)) : null)))) : null,
        status, err, photoIn].filter(Boolean));
      return;
    }
    // 第 22 步：编辑过的（有原图）下面一行：自动裁的「已自动裁成 4:3 · 调整裁剪 · 用原图」（2026-12-11 以前裁成正方形的照旧写「已自动裁成正方形」），
    // 自己编辑过的「编辑过，原图还留着 · 还原原图」
    const auto = !!(p.orig && p.edit && p.edit.auto);
    const autoText = p.edit && p.edit.aspect === 'square' ? 'pe.autoDoneSquare' : 'pe.autoDone';
    photoBox.replaceChildren(...[
      h('div.re-photo-has', null,
        // 预览照着照片的比例（自动裁好的 4:3 就是 4:3 的，不再被方框裁掉两边）
        photos.view(p, { cls: '.re-photo-thumb', ratio: true, alt: t('rcp.photo.alt', { name: w.name.trim() || t('rcp.untitled') }) }),
        h('div.re-photo-acts', null,
          canEdit ? h('button.btn.re-photo-edit', { type: 'button', disabled: photoBusy, 'aria-haspopup': 'dialog', dataset: { fid: 're-photo-edit' }, onclick: () => openEditor() }, t('pe.edit')) : null,
          h('button.btn', { type: 'button', disabled: photoBusy, dataset: { fid: 're-photo-replace' }, onclick: () => photoIn.click() }, t('rcp.photo.replace')),
          h('button.btn.danger', { type: 'button', disabled: photoBusy, dataset: { fid: 're-photo-remove' }, onclick: () => removePhoto() }, t('rcp.photo.remove')))),
      p.orig ? h('div.re-photo-orig', null,
        h('span.re-photo-orig-text', null, t(auto ? autoText : 'pe.edited')),
        h('span.re-photo-orig-acts', null,
          auto && canEdit ? h('button.link-btn', { type: 'button', disabled: photoBusy, 'aria-label': t('pe.adjustLabel'), 'aria-haspopup': 'dialog', dataset: { fid: 're-photo-adjust' }, onclick: () => openEditor() }, t('pe.adjust')) : null,
          h('button.link-btn', { type: 'button', disabled: photoBusy, dataset: { fid: 're-photo-orig' }, onclick: () => useOriginal() }, t(auto ? 'pe.useOrig' : 'pe.restore')))) : null,
      status, err, photoIn].filter(Boolean));
  }
  /** 选好了一张：压缩、存进本机、换上（还没保存）；压缩不了、存不了 → 这一栏下面说一句，原来的图不动。→ 换上了没有 */
  function addPhoto(file) {
    if (photoBusy) return photoJob;
    photoJob = processPhoto(file);
    return photoJob;
  }
  /** ready：已经压好的（AI 导入的截图：本来就是长边 1600 px 的 JPEG，不再压一次） */
  async function processPhoto(file, ready = null) {
    photoBusy = true; photoErr = '';
    drawPhoto();
    /** @type {import('../core/store.js').Photo | null} */
    let next = null;
    let put = null;
    try {
      if (!ctx.photos) throw new Error('no-store');
      const out = ready ? { blob: ready.blob, w: ready.w, h: ready.h } : await encode(file);
      try { put = await ctx.photos.put(out.blob); } catch (e) { throw new Error('store'); }
      next = normalizePhoto({ sha256: put.sha256, mime: put.mime, w: out.w, h: out.h, bytes: put.bytes });
      // 第 22 步（用户定的）：新照片选好就自动裁成 4:3（2026-12-11 以前是正方形），压好的这张留着当原图（能调整、能用回原图）。
      // 裁不了（没有 canvas、内存不够）就照原图用、什么也不说：原图本身是好的，「编辑」里照样能裁
      if (next && canEdit) {
        try { next = (await autoCropPhoto(ctx, next, out.blob, kit)) || next; } catch (e) { /* 照原图用 */ }
      }
    } catch (e) {
      photoErr = e instanceof PhotoError ? 'rcp.photo.err.' + e.code : 'rcp.photo.err.store';
    }
    photoBusy = false;
    const shas = next ? photoShas(next) : put ? [put.sha256] : [];
    if (unmounted || done) { if (shas.length) sweep(shas); return false; }
    if (next) {
      for (const sha of shas) added.add(sha);
      w.photo = next;
      touched();
    }
    drawPhoto();
    // 点了保存在等它的话焦点不动（马上就离开这一页了；没处理成的话 save 自己把焦点给这一栏）
    if (!saving) focusFid(w.photo ? 're-photo-replace' : 're-photo-add');
    return !!next;
  }
  /**
   * 「编辑」「调整」：全屏的编辑照片（ui/photoEditor.js）。完成了换上做好的那张（还没保存，和换图一样点「保存」才算）；
   * 关上以后焦点回到「编辑」（编辑页重画过，按 data-fid 找新的那个按钮）
   */
  function openEditor() {
    const from = w.photo;
    if (!from || photoBusy || editor || !canEdit) return;
    editor = photoEditor(ctx, { photo: from, deps: { kit },
      onDone: (next, how) => {
        const had = photoShas(from), fresh = photoShas(next).filter(sha => !had.includes(sha));
        if (unmounted || done) { sweep(fresh); return; }
        for (const sha of fresh) added.add(sha);
        w.photo = next; photoErr = '';
        touched();
        drawPhoto();
        if (how === 'restore') restoredToast(from);
      },
      onClose: () => { editor = null; if (!unmounted) focusFid(w.photo ? 're-photo-edit' : 're-photo-add'); } });
  }
  /** 「用原图」「还原原图」：一下就换回原图（编辑过的那张不要了，保存时没用就删掉），10 秒内能撤销 */
  function useOriginal() {
    const prev = w.photo;
    if (!prev || !prev.orig || photoBusy) return;
    w.photo = plainPhoto(prev.orig); photoErr = '';
    touched();
    drawPhoto();
    focusFid(canEdit ? 're-photo-edit' : 're-photo-replace');
    restoredToast(prev);
  }
  /** @param {import('../core/store.js').Photo} prev 换回原图以前的那张 */
  function restoredToast(prev) {
    ctx.toast(t('pe.restored'), { ms: 10000, action: { label: t('common.undo'), run: () => {
      if (done || unmounted || !w.photo || !prev.orig || w.photo.sha256 !== prev.orig.sha256 || w.photo.orig) return;
      w.photo = prev;
      touched();
      drawPhoto();
      focusFid(canEdit ? 're-photo-edit' : 're-photo-replace');
    } } });
  }
  function removePhoto() {
    const prev = w.photo;
    if (!prev) return;
    w.photo = null; photoErr = '';
    touched();
    drawPhoto();
    focusFid('re-photo-add');
    ctx.toast(t('rcp.photo.removed'), { ms: 10000, action: { label: t('common.undo'), run: () => {
      if (done || unmounted || w.photo) return;
      w.photo = prev;
      touched();
      drawPhoto();
      focusFid('re-photo-replace');
    } } });
  }
  /** 这次加的图里，没有食谱用着、也不在哪份草稿里的，从本机删掉（ctx.photos.discard 只删从来没上传过的） */
  function sweep(list = [...added]) {
    if (!ctx.photos) return;
    const inDrafts = draftPhotos(storage);
    for (const sha of list) {
      if ((w.photo && photoShas(w.photo).includes(sha) && !done) || photoInUse(ctx.state, sha) || inDrafts.has(sha)) continue;
      added.delete(sha);
      Promise.resolve(ctx.photos.discard(sha)).catch(() => {});
    }
  }

  // ---------- 食材 ----------
  const rowsEl = h('ul.re-rows');
  const rowErr = new Map();           // key → 文案的键（保存时标的错）
  const prompts = new Map();          // key → 和它重复的那一行的 key（名字写好时提醒「这道菜里已经有…」）
  const dismissed = new Map();        // key → 点了「仍然加一行」时的名字（normName）：同一个名字不再提醒
  const dupSlots = new Map();         // key → 这一行里放提醒的地方（就地改，不重画）
  const emptyNote = h('p.group-foot.re-empty', null, t('rcp.rowsEmpty'));
  // AI 导入的一整张一次进来：和上面某一行重复的那几行一打开就提醒（平时是写好名字时才查）
  if (aiInfo) for (const [k, of] of repeatedRows(w.ings)) prompts.set(k, of);
  const nameOf = (g, i) => g.name.trim() || t('rcp.rowN', { n: i + 1 });
  const focusFid = (fid) => { const el = fid ? main.querySelector(`[data-fid="${fid}"]`) : null; if (el) el.focus({ preventScroll: true }); return el; };
  function drawRows() {
    drawEst();
    emptyNote.hidden = w.ings.length > 0;
    rowsEl.hidden = !w.ings.length;
    sortBtn.hidden = w.ings.length < 2;
    dupSlots.clear();
    rowsEl.replaceChildren(...w.ings.map((g, i) => {
      const inp = (cls, key, label, extra = {}) => h('input.f-in.' + cls, { type: 'text', value: g[key], 'aria-label': t(label, { n: i + 1 }), autocomplete: 'off',
        dataset: { fid: `re-${key}-${g.key}` }, oninput: (e) => { g[key] = e.target.value; touched(); }, ...extra });
      const mv = (dir) => {
        const j = i + dir, edge = j < 0 || j >= w.ings.length, fid = `re-${dir < 0 ? 'up' : 'down'}-${g.key}`;
        // 手动排过：以后新加的只放进它那一组的最后，不再整张按类别排（ordered）；挪过的这一行自己也不用再放了
        return h('button.icon-btn.mv-btn', { type: 'button', 'aria-label': t(dir < 0 ? 'rcp.moveUp' : 'rcp.moveDown', { name: nameOf(g, i) }), 'aria-disabled': String(edge), dataset: { fid },
          onclick: () => { if (!edge) keepUnderFinger(ctx, main, fid, () => { const [x] = w.ings.splice(i, 1); w.ings.splice(j, 0, x); w.ordered = true; fresh.delete(x.key); touched(); redrawRows(fid); }); } },
        icon(dir < 0 ? 'up' : 'down'));
      };
      const opt = h('button.chip.re-opt', { type: 'button', 'aria-pressed': String(g.optional), 'aria-label': t('rcp.rowOptional', { name: nameOf(g, i) }), dataset: { fid: 're-opt-' + g.key },
        onclick: () => { g.optional = !g.optional; opt.setAttribute('aria-pressed', String(g.optional)); touched(); } }, t('rcp.optional'));
      const err = h('p.f-err', { role: 'alert', hidden: !rowErr.has(g.key) }, rowErr.has(g.key) ? t(rowErr.get(g.key)) : '');
      const slot = h('div.re-dup-slot');
      dupSlots.set(g.key, slot);
      paintDup(g);
      return h('li.re-row', { dataset: { key: g.key } },
        h('div.re-main', null,
          inp('re-name', 'name', 'rcp.rowName', { placeholder: t('rcp.ingName'), maxlength: 200, enterkeyhint: 'next', onchange: () => checkDup(g) }),
          inp('re-qty', 'qty', 'rcp.rowQty', { placeholder: t('rcp.ingQty'), inputmode: 'decimal', 'aria-invalid': rowErr.get(g.key) === 'rcp.err.ingQty' ? 'true' : null }),
          inp('re-unit', 'unit', 'rcp.rowUnit', { placeholder: t('rcp.ingUnit'), maxlength: 20 })),
        h('div.re-sub', null,
          inp('re-note', 'note', 'rcp.rowNote', { placeholder: t('rcp.ingNote') }),
          opt,
          h('span.re-acts', null, mv(-1), mv(1),
            h('button.icon-btn.re-del', { type: 'button', 'aria-label': t('rcp.removeRow', { name: nameOf(g, i) }), dataset: { fid: 're-del-' + g.key },
              onclick: () => removeRow(i) }, icon('trash')))),
        slot,
        err);
    }));
  }
  /** 重画食材以后焦点放回同一个按钮（↑↓ 连着按挪的还是同一样） */
  function redrawRows(fid) {
    drawRows();
    focusFid(fid);
  }
  // ---------- 重复的食材 ----------
  /** 名字写好了（change：离开这个输入框）：这道菜里已经有同一样、又没点过「仍然加一行」→ 提醒；不重复了 → 拿掉提醒 */
  function checkDup(g) {
    const k = normName(g.name);
    const d = k && dismissed.get(g.key) !== k ? duplicateOf(w, g.name, g.key) : null;
    if (d) prompts.set(g.key, d.key); else prompts.delete(g.key);
    paintDup(g);
  }
  function paintDup(g) {
    const slot = dupSlots.get(g.key);
    if (!slot) return;
    const other = prompts.has(g.key) ? w.ings.find(x => x.key === prompts.get(g.key)) : null;
    if (!other) { prompts.delete(g.key); slot.replaceChildren(); slot.hidden = true; return; }
    slot.hidden = false;
    slot.replaceChildren(h('div.re-dup', { role: 'group', 'aria-label': t('rcp.dupHave', { name: other.name.trim() }) },
      h('p.re-dup-msg', { role: 'status' }, t('rcp.dupHave', { name: other.name.trim() })),
      h('div.re-dup-acts', null,
        h('button.btn.small.re-merge', { type: 'button', dataset: { fid: 're-merge-' + g.key }, onclick: () => mergeRow(g, other) }, t('rcp.dupMerge')),
        h('button.btn.small.re-keep', { type: 'button', dataset: { fid: 're-keep-' + g.key }, onclick: () => keepRow(g) }, t('rcp.dupKeep')))));
  }
  /** 输入框里的数量 → 数字；空的、写错了的当没写（合并时写错的不当成数） */
  const num = (x) => { const q = readQty(x); return q != null && Number.isFinite(q) ? q : null; };
  /** 「合并」：这一行并进已经有的那一行（core/recipes.js 的 mergeIngredient：单位一样数量相加，不一样写进备注），这一行去掉；10 秒内能撤销 */
  function mergeRow(g, into) {
    const at = w.ings.indexOf(g);
    if (at < 0 || !w.ings.includes(into)) return;
    const before = { qty: into.qty, unit: into.unit, note: into.note };
    const m = mergeIngredient({ qty: num(into.qty), unit: into.unit, note: into.note }, { qty: num(g.qty), unit: g.unit, note: g.note });
    into.qty = formatQty(m.qty); into.unit = m.unit; into.note = m.note;
    w.ings.splice(at, 1);
    prompts.delete(g.key); fresh.delete(g.key);
    touched();
    redrawRows(`re-qty-${into.key}`);
    ctx.toast(t('rcp.merged', { name: into.name.trim() }), { ms: 10000, action: { label: t('common.undo'), run: () => {
      if (done || unmounted || w.ings.some(x => x.key === g.key) || !w.ings.includes(into)) return;
      Object.assign(into, before);
      w.ings.splice(Math.min(at, w.ings.length), 0, g);
      dismissed.set(g.key, normName(g.name));
      touched();
      redrawRows(`re-name-${g.key}`);
    } } });
  }
  /** 「仍然加一行」（腌料、调味各一份盐）：这个名字不再提醒，接着写数量 */
  function keepRow(g) {
    dismissed.set(g.key, normName(g.name));
    prompts.delete(g.key);
    paintDup(g);
    focusFid(`re-qty-${g.key}`);
  }
  function removeRow(i) {
    const [gone] = w.ings.splice(i, 1);
    touched();
    drawRows();
    // 焦点给顶上来的那一行的删除按钮（删的是最后一行就给上一行，都没了给「加一样」）
    const next = w.ings[Math.min(i, w.ings.length - 1)];
    const el = next ? main.querySelector(`[data-fid="re-del-${next.key}"]`) : addBtn;
    if (el) el.focus({ preventScroll: true });
    // 删掉一行不问（编辑页的「取消」整个都能放弃），但手湿着点偏了一点就少一样：写过东西的行给 10 秒「撤销」，放回原来的位置
    if (gone && (gone.name.trim() || gone.qty.trim() || gone.unit.trim() || gone.note.trim())) {
      ctx.toast(t('rcp.rowRemoved', { name: nameOf(gone, i) }), { ms: 10000, action: { label: t('common.undo'), run: () => {
        if (done || unmounted || w.ings.some(g => g.key === gone.key)) return;
        w.ings.splice(Math.min(i, w.ings.length), 0, gone);
        touched();
        redrawRows(`re-del-${gone.key}`);
      } } });
    }
  }
  const blank = (x = {}) => ({ key: newId('g_'), name: '', qty: '', unit: '', note: '', optional: false, ...x });
  // 「加一样」：先接在最后（写着名字时不挪），保存时再按类别放好（fresh → saveRecipe 的 place）
  const addBtn = h('button.btn.re-add', { type: 'button', dataset: { fid: 're-add' }, onclick: () => {
    const row = blank();
    w.ings.push(row);
    fresh.add(row.key);
    touched();
    drawRows();
    const el = main.querySelector(`[data-fid="re-name-${row.key}"]`);
    if (el) el.focus();
  } }, icon('plus'), t('rcp.addRow'));
  const pasteBtn = h('button.btn.re-paste', { type: 'button', dataset: { fid: 're-paste' }, onclick: () => pasteSheet(ctx, (got) => {
    // 只有一行空的（刚点了「加一样」还没写）：换掉它，不留一个空行在中间
    if (w.ings.length && w.ings.every(g => !g.name.trim() && !g.qty.trim() && !g.unit.trim() && !g.note.trim())) { w.ings = []; fresh.clear(); }
    const added = got.map(g => blank(g));
    // 粘贴进来的马上按类别放好：没手动排过的整张排（第 20 步起存过的也是，和保存时一样）；排过的放进各自那一组的最后（原来的几行是用户自己的顺序）
    const keep = w.ordered;
    w.ings = placeIngredients(ctx.state, [...w.ings, ...added], added.map(g => g.key), keep);
    if (!keep) fresh.clear();
    touched();
    drawRows();
    ctx.toast(t('rcp.pasted', { n: added.length }));
    // 焦点回到「粘贴食材」（不给新的一行的输入框：iPhone 会弹出键盘盖住刚加的那几样），刚加的第一样滚到看得见
    const first = main.querySelector(`[data-fid="re-name-${added[0].key}"]`);
    if (first && first.scrollIntoView) first.scrollIntoView({ block: 'nearest' });
    pasteBtn.focus({ preventScroll: true });
  }, { have: () => w.ings.map(g => g.name) }) }, icon('paste'), t('rcp.paste'));
  // 「按类别重新排」：整张按组排一次（同一组里先后不变），以后新加的也照组放（去掉 ordered）
  const sortBtn = h('button.link-btn.re-sort', { type: 'button', dataset: { fid: 're-sort' }, onclick: () => {
    w.ings = sortIngredients(ctx.state, w.ings);
    w.ordered = false;
    fresh.clear();
    touched();
    redrawRows('re-sort');
    ctx.toast(t('rcp.sorted'));
  } }, t('rcp.sortGroups'));

  // ---------- 标签 ----------
  const collator = collatorFor(ctx.lang());
  // 标签开关的 fid 用 tagId 的哈希：自己加的标签里可能有引号，不能直接放进选择器；预设是键，换了写法也是同一个
  const tagFid = (g, name) => `re-tag-${g}-${hash64(tagId(g, name))}`;
  const tagEls = Object.fromEntries(TAG_GROUPS.map(g => [g, h('div.chips.re-tag-chips', { role: 'group', 'aria-label': t('rcp.tag.' + g), dataset: { group: g } })]));
  /** 一组的开关：预设（存键，界面语言写出来）→ 别的食谱用过的 → 这一道自己加的（tagChoices），最后「自己加」 */
  function drawTags(g) {
    tagEls[g].replaceChildren(...tagChoices(ctx.state, g, w.tags[g], collator, t).map(name => {
      const chip = h('button.chip.re-tag', { type: 'button', 'aria-pressed': String(hasTag(w.tags, g, name)), dataset: { fid: tagFid(g, name) },
        onclick: () => {
          const on = !hasTag(w.tags, g, name);
          w.tags = on ? /** @type {any} */ (addTag(w.tags, g, name)).tags : removeTag(w.tags, g, name);
          chip.setAttribute('aria-pressed', String(on));
          touched();
        } }, tagLabel(g, name, t));
      return chip;
    }), h('button.chip.re-tag-add', { type: 'button', dataset: { fid: 're-tag-add-' + g }, onclick: () => customTag(g) }, icon('plus'), t('rcp.tagAdd')));
  }
  function customTag(g) {
    const cu = g === 'cuisine';
    nameSheet(ctx, { title: t(cu ? 'rcp.tagAddCuisine' : 'rcp.tagAddStyle'), label: t('rcp.tagName'), placeholder: t(cu ? 'rcp.tagPhCuisine' : 'rcp.tagPhStyle'),
      submitLabel: t('rcp.tagAddGo'), focus: true,
      save: ({ name }) => {
        const r = addTag(w.tags, g, name);
        if (!r.ok) return { ok: false, errors: { name: r.error } };
        w.tags = r.tags;
        touched();
        drawTags(g);
        // 面板关上以后焦点给刚加的（选上了的）那个
        setTimeout(() => focusFid(tagFid(g, name)), 0);
        return { ok: true };
      } });
  }
  const tagsRow = h('div.f-row.re-tags', null, h('h2.group-h', null, t('rcp.tags')),
    TAG_GROUPS.map(g => h('div.re-tag-group', null, h('div.f-label', { 'aria-hidden': 'true' }, t('rcp.tag.' + g)), tagEls[g])),
    h('p.f-help', null, t('rcp.tagHelp')));

  const stepsIn = h('textarea.f-in.re-steps', { rows: 6, value: w.steps, placeholder: t('rcp.stepsPh'), dataset: { fid: 're-steps' }, oninput: () => { w.steps = stepsIn.value; touched(); } });
  const sourceIn = h('input.f-in', { type: 'text', value: w.source, placeholder: t('rcp.sourcePh'), autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false', enterkeyhint: 'done',
    dataset: { fid: 're-source' }, onkeydown: onEnter(() => sourceIn.blur()), oninput: () => { w.source = sourceIn.value; touched(); } });
  const noteIn = h('textarea.f-in', { rows: 3, value: w.note, dataset: { fid: 're-note' }, oninput: () => { w.note = noteIn.value; touched(); } });

  // ---------- 每人份营养（第 13 步） ----------
  const NUT_LABEL = { kcal: 'log.kcalField', protein: 'log.proteinField', carbs: 'log.carbsField', fat: 'log.fatField' };
  /** @type {Record<string, any>} */
  const nutIns = {}, nutRows = {};
  for (const k of NUTRIENTS) {
    // 热量存的是整数：整数的数字键盘（和记一样吃的面板、饮食目标一样）
    nutIns[k] = h('input.f-in.nut-in', { type: 'text', inputmode: k === 'kcal' ? 'numeric' : 'decimal', value: w.nutrition[k], autocomplete: 'off', enterkeyhint: 'done', dataset: { fid: 're-nut-' + k },
      onkeydown: onEnter(() => nutIns[k].blur()), oninput: () => { w.nutrition[k] = nutIns[k].value; showErr(nutRows[k], null); touched(); } });
    nutRows[k] = field(t(NUT_LABEL[k]), nutIns[k]);
  }
  // 按食材估算（第 15 步）：按这一页现在的食材算（没保存的也算）
  estLine = h('p.re-est-line');
  fillBtn = h('button.link-btn', { type: 'button', 'aria-label': t('est.fillLabel'), dataset: { fid: 're-est-fill' }, onclick: () => fillEst() }, t('est.fill'));
  estBox = h('div.re-est', { hidden: true }, h('div.re-est-label', null, t('est.fromIngs')), estLine,
    h('div.re-est-acts', null,
      h('button.link-btn', { type: 'button', 'aria-label': t('est.open'), dataset: { fid: 're-est-open' }, onclick: () => { estSheet = estimateSheet(ctx, { recipe: draftRecipe, editing: true }); } }, t('est.details')),
      fillBtn),
    estWhy = h('p.f-help.re-est-why', { hidden: true }),
    h('p.f-help', null, t('est.editHelp')));
  const nutRow = h('div.f-row.re-nut', null, h('h2.group-h', null, t('log.perServing')), h('div.lg-nut-grid', null, NUTRIENTS.map(k => nutRows[k])),
    h('p.f-help', null, t('log.recipeNutHelp')), estBox);
  /** 这一页现在写的食谱（只要算估算用的：几人份、食材；写错的行不算） */
  function draftRecipe() {
    const v = validateRecipe({ ...w, nutrition: undefined });
    return { servings: v.clean.servings, ings: v.clean.ings };
  }
  function drawEst() {
    if (!estLine) return;
    lastEst = estimateRecipe(ctx.state, draftRecipe());
    const txt = estimateText(lastEst);
    estBox.hidden = !txt;
    if (!txt) return;
    estLine.replaceChildren(...nowrapParts(txt.main), txt.note ? h('span.rcp-est-note', null, txt.note) : null);
    // 「填进去」只填能用的：上面是每人份的格子，没写几人份（一整道）的不填；超过一份上限的填进去也存不了，说一句
    const ok = usableEstimate(lastEst) && !lastEst.whole;
    fillBtn.hidden = !ok;
    const why = ok || !lastEst.counted || lastEst.blank ? '' : t(lastEst.whole ? 'est.fillWhole' : 'est.tooBig');
    estWhy.textContent = why;
    estWhy.hidden = !why;
    if (estSheet && estSheet.isOpen()) estSheet.refresh();
  }
  /** 「填进去」：估算的每人份填进上面四格（没算出来的那一样空着），和自己打的一样，保存才算 */
  function fillEst() {
    if (!lastEst || !usableEstimate(lastEst) || lastEst.whole) return;
    for (const k of NUTRIENTS) {
      const v = lastEst.perServing[k];
      nutIns[k].value = w.nutrition[k] = v == null ? '' : formatQty(v);
      showErr(nutRows[k], null);
    }
    persistSoon();
    nutIns.kcal.focus();
  }

  // AI 导入的：「请核对」和 AI 说的拿不准的地方（它写的字，只当文字放）；没放进来的食材有几样。不给「放弃修改」：不要了点「取消」
  const banner = aiInfo && dirty() ? h('div.lp-banner.re-ai', { role: 'status' },
    h('div.re-ai-text', null,
      h('b', null, t('ai.banner')),
      h('p', null, t('ai.bannerHelp')),
      aiInfo.warnings.length ? h('p.re-ai-warn-h', null, t('ai.bannerWarn')) : null,
      aiInfo.warnings.length ? h('ul.re-ai-warn', null, aiInfo.warnings.map(x => h('li', null, x))) : null,
      aiInfo.more ? h('p', null, t('ai.more', { n: aiInfo.more })) : null))
    : draft && dirty() ? h('div.lp-banner.re-draft', { role: 'status' }, h('span', null, t('rcp.draftBack')),
      h('button.btn.small', { type: 'button', dataset: { fid: 're-drop' }, onclick: () => discard() }, t('rcp.draftDrop'))) : null;

  main.append(navbar, h('div.page.form.re-form', null,
    banner,
    nameRow,
    svRow,
    photoRow,
    h('div.f-row.re-ings', null, h('div.re-ings-head', null, h('h2.group-h', null, t('rcp.ings')), sortBtn), emptyNote, rowsEl, h('div.re-ing-acts', null, addBtn, pasteBtn)),
    nutRow,
    tagsRow,
    field(t('rcp.steps'), stepsIn),
    field(t('rcp.source'), sourceIn),
    field(t('rcp.note'), noteIn)));
  drawRows();
  drawPhoto();
  for (const g of TAG_GROUPS) drawTags(g);
  if (isNew && !draft) nameIn.focus({ preventScroll: true });
  if (ho) {
    // 马上另存（App 随时可能被关掉）、地址换回 #/r/new（刷新、下次打开都是接着改这份草稿，不会再找那个记号）；换掉的那份草稿里刚加的图没人用了就删掉
    persist();
    if (ctx.replaceHash) ctx.replaceHash('/r/new');
    const old = photoShas(before && normalizePhoto(before.w.photo));
    if (old.length) sweep(old);
  }

  // ---------- 保存、取消 ----------
  let saving = false;
  async function save() {
    if (saving) return;
    if (photoBusy && photoJob) {
      // 「正在处理图片…」时点了保存（⌘S）：等这张处理好了一起存；没处理成（打不开、存不了）就留在这一页，错误写在这一栏下面
      saving = true;
      const ok = await photoJob.catch(() => false);
      saving = false;
      if (unmounted || done) return;
      if (!ok) { focusFid(w.photo ? 're-photo-replace' : 're-photo-add'); return; }
    }
    const v = validateRecipe(w);
    showErr(nameRow, v.errors.name);
    showErr(svRow, v.errors.servings);
    rowErr.clear();
    for (const [i, key] of Object.entries(v.errors.ings || {})) rowErr.set(w.ings[Number(i)].key, key);
    const nutErr = v.errors.nutrition || {};
    for (const k of NUTRIENTS) showErr(nutRows[k], nutErr[k] || null);
    if (!v.ok) {
      drawRows();
      // 焦点给页面上第一个错的：名字 → 几人份 → 食材 → 每人份营养
      const firstRow = Object.keys(v.errors.ings || {})[0], firstNut = NUTRIENTS.find(k => nutErr[k]);
      const el = v.errors.name ? nameIn : v.errors.servings ? svIn
        : firstRow === undefined ? (firstNut ? nutIns[firstNut] : null)
        : main.querySelector(`[data-fid="re-${rowErr.get(w.ings[Number(firstRow)].key) === 'rcp.err.ingQty' ? 'qty' : 'name'}-${w.ings[Number(firstRow)].key}"]`);
      if (el) el.focus();
      return;
    }
    drawRows();
    let target = id;
    if (id && !liveRecipe(ctx.state, id)) {
      // 在别的设备上删掉了：存成一道新的（问一下），不然改的全丢了
      saving = true;
      const ok = await ctx.confirm({ message: t('rcp.goneSaveQ'), confirmLabel: t('rcp.saveNew') });
      saving = false;
      if (!ok) return;
      target = null;
    }
    // 「加一样」写的那几行这时按类别放好（place）：写着的时候没挪，免得点空
    const prev = target ? liveRecipe(ctx.state, target) : null;
    const res = ctx.mutate(s => saveRecipe(s, target, { ...w, place: [...fresh] }, Date.now()));
    if (!res.ok) { if (res.errors.recipe) ctx.toast(t(res.errors.recipe)); return; }
    // 直接在这里改了名字的食材（「火龙果」改成「红龙果」），别的食谱里也没有旧名字了：存好、换了页以后问要不要把设置带过去、设成别名
    const saved = liveRecipe(ctx.state, res.id);
    const asks = prev && saved ? renamedInSave(ctx.state, prev.ings, saved.ings) : [];
    done = true;
    dropDraft();
    sweep();                            // 换掉了的、加了又删掉的（存好的那张有食谱用着，不删）
    if (aiInfo) clearImport(aiInfo.id);  // AI 导入的存好了：面板里贴的还是那一次的（之后没改过）就不用再留着
    // 收件匣来的存好了：那一则分享删掉（本机先记着、马上不再列；仓库里的文件马上删，没网就下次同步再删）
    if (aiInfo && aiInfo.share && ctx.inbox) ctx.inbox.drop(aiInfo.share);
    ctx.guard(null);
    if (!target) ctx.navigate('/r/' + encodeURIComponent(res.id), { replace: true });
    else ctx.back(backTo);
    if (!asks.length) return;
    // 等换好页再一样一样问（确认框在食谱页上面）：后退是 history.back，晚一点才换页——先开了确认框的话，关上时焦点回到已经不在的
    // 「保存」上，落到 <body>（键盘、读屏的人回到最上面）
    await landed();
    for (const a of asks) await askAlias(ctx, a.alias, a.to, { edit: true });
  }
  async function cancel() {
    if (dirty() && !done && !(await ctx.confirm({ message: t('item.discardQ'), cancelLabel: t('common.keepEditing'), confirmLabel: t('item.discard'), danger: true }))) return;
    done = true;
    dropDraft();
    sweep();
    ctx.guard(null);
    ctx.back(backTo);
  }
  /** 横幅上的「放弃修改」：丢掉另存的草稿，回到这道食谱现在的样子（新建的回到空白） */
  function discard() {
    dropDraft();
    Object.assign(w, workingCopy(src && liveRecipe(ctx.state, id), ctx.state));
    sweep();                            // 草稿里加的图（这道食谱没在用的）
    base = canon(w);
    nameIn.value = w.name; svIn.value = w.servings; stepsIn.value = w.steps; sourceIn.value = w.source; noteIn.value = w.note;
    for (const k of NUTRIENTS) { nutIns[k].value = w.nutrition[k]; showErr(nutRows[k], null); }
    rowErr.clear(); prompts.clear(); dismissed.clear(); fresh.clear();
    photoErr = '';
    drawRows();
    drawPhoto();
    for (const g of TAG_GROUPS) drawTags(g);
    if (banner) banner.remove();
    nameIn.focus({ preventScroll: true });
  }
  // Esc = 取消、⌘S / ⌘回车（别的系统 Ctrl）= 保存（面板开着时是面板自己的键）。听这一页自己（照 babble）：双栏时左栏「食谱」搜索框里的 Esc 是清空搜索，不能连带把右栏的编辑取消了
  function onKey(e) {
    if (e.isComposing || e.defaultPrevented || document.querySelector('dialog[open]')) return;
    if ((e.metaKey || e.ctrlKey) && (String(e.key).toLowerCase() === 's' || e.key === 'Enter')) { e.preventDefault(); save(); return; }
    if (e.key !== 'Escape') return;
    e.preventDefault();
    cancel();
  }
  main.addEventListener('keydown', onKey);
  // 页面被收起（关标签页、Safari 换页）：马上存一份，之后可能直接没了
  const onPageHide = () => { if (!done) persist(); };
  window.addEventListener('pagehide', onPageHide);
  let unmounted = false;

  return {
    // 别的设备同步来的改动不重画这一页（正在打的字不能被冲掉）；只有估算跟着 foods 变（撤销了「指定成」、别的设备填了食材的营养）
    onChange() { drawEst(); },
    // 切到后台（app 在 visibilitychange → hidden 时调）：马上存，不等 0.4 秒（iOS 页面一隐藏就停掉计时器，之后可能被系统直接关掉）
    flush() { if (!done) persist(); },
    cleanup() {
      unmounted = true;
      main.removeEventListener('keydown', onKey);
      window.removeEventListener('pagehide', onPageHide);
      if (!done) persist(); else dropDraft();
      if (editor) editor.close();
      photos.revoke();
      shotUrls.revoke();
    },
  };
}
