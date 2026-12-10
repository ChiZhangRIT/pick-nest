import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergeStates, normalizeState, canon, ensureSeeds, blankState } from '../src/core/store.js';
import { rememberFood, foodId } from '../src/core/foods.js';
import { findFood } from '../src/core/nutrition.js';
import { saveIngredientFood, clearIngredientFood, clearIngredientNutrition, resolveIngredient, estimateRecipe } from '../src/core/estimate.js';
import { saveRecipe, addTag, deleteTag, setTagHidden } from '../src/core/recipes.js';
import { setIngredientCategory, setIngredientStore, forgetIngredient, ingredientRow, aliasInto, unalias } from '../src/core/ingredients.js';
import { setStaple, recordUse, recordPurchase, canonicalKey, canonicalName, memoryOf } from '../src/core/memory.js';

// 合并规则的整体性质（见 docs/DATA_MODEL.md「合并」）：items、memory、foods 各自从头建的同一条要补字段，这让合并不满足结合律，
// 所以这里不查结合律，查真正要紧的：顺序无关、重复合并不变，以及三台设备经过同一个仓库轮流同步时会收敛、不来回上传、不丢补过来的字段。
// 随机数据用固定种子（每次跑一样），只用编出来的内容。

// mulberry32（32 位整数运算）。以前用的 (s * 1103515245 + 12345) % 2^31 在浮点数里乘出来超过 2^53、丢了精度，一万来个数就转回原处，
// 几百组里来来回回是同样的几种数据，有的情况一次也碰不到（各自从头建的、买过以后才写的那种就没碰到过）
function prng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function maker(rnd) {
  const pickOf = a => a[Math.floor(rnd() * a.length)];
  const item = created => ({
    id: 'i_x', listId: 'l_groceries', name: '牛奶', qty: pickOf([1, 2, null]), unit: pickOf(['', '盒']),
    note: pickOf(['', '要低脂', '大瓶的']), url: pickOf(['', 'https://example.com/a']), price: pickOf([null, 3.5]),
    categoryId: pickOf([null, 'c_dairy']), storeId: pickOf([null, 's_costco', 's_target']), status: pickOf(['need', 'done']),
    doneAt: null, needs: {}, createdAt: created, updatedAt: created + Math.floor(rnd() * 5000),
  });
  // 第 20 步：选过的分类（categorySet）、常备品、自己指定的商店（storeId），约 15% 是忘掉了的（软删除）
  const mem = created => ({
    id: 'm_x', name: '牛奶', kind: 'grocery', categoryId: pickOf([null, 'c_dairy']), unit: pickOf(['', '盒']), qty: null,
    ...(rnd() < 0.4 ? { categorySet: true } : {}), ...(rnd() < 0.3 ? { staple: true } : {}), ...(rnd() < 0.4 ? { storeId: pickOf(['s_hmart', 's_costco']) } : {}),
    stores: Object.fromEntries(pickOf([[], [['s_costco', { n: 2, at: 1500 }]], [['s_target', { n: 1, at: 2500 }]]])),
    uses: Math.floor(rnd() * 5), lastAt: Math.floor(rnd() * 5000), createdAt: created, updatedAt: created + Math.floor(rnd() * 5000),
    ...(rnd() < 0.15 ? { deleted: true, deletedAt: created + 10 } : {}),
  });
  return (created = pickOf([1000, 2000, 3000])) =>
    ensureSeeds(normalizeState({ app: 'picknest', v: 1, data: { items: { i_x: item(created) }, memory: { m_x: mem(created) } } }));
}
const merged = (a, b) => ensureSeeds(normalizeState(mergeStates(a, b)));

test('合并：顺序无关、重复合并结果不变（随机数据）', () => {
  const make = maker(prng(7));
  for (let k = 0; k < 500; k++) {
    const a = make(), b = make();
    const ab = merged(a, b);
    assert.equal(canon(ab), canon(merged(b, a)), `第 ${k} 组：merge(a,b) ≠ merge(b,a)`);
    assert.equal(canon(merged(ab, a)), canon(ab), `第 ${k} 组：再合并 a 变了`);
    assert.equal(canon(merged(ab, b)), canon(ab), `第 ${k} 组：再合并 b 变了`);
    assert.equal(canon(merged(ab, ab)), canon(ab), `第 ${k} 组：和自己合并变了`);
  }
});

test('三台设备经过同一个仓库轮流同步：会收敛、上传次数有限、各自建的那几份上的备注不丢', () => {
  const rnd = prng(11), make = maker(rnd);
  for (let k = 0; k < 400; k++) {
    const created = [1000, 2000, 3000];
    // 一半的组三份都是各自从头建的（createdAt 都不一样），另一半随机（有的是同一条的不同版本）
    const independent = k % 2 === 0;
    const devs = [0, 1, 2].map(i => make(independent ? created[i] : undefined));
    const notes = devs.map(d => d.data.items.i_x.note).filter(Boolean);
    let remote = null, pushes = 0, quiet = 0, rounds = 0, last = 0;
    // 同步一轮 = 拉取、合并、和云端不一样就上传。随机挑设备，直到三台轮着来都没有变化
    while (quiet < 3 && rounds < 300) {
      rounds++;
      const i = quiet > 0 ? (last + 1) % 3 : Math.floor(rnd() * 3);
      last = i;
      const m = remote ? merged(devs[i], remote) : devs[i];
      devs[i] = m;
      if (!remote || canon(m) !== canon(remote)) { remote = m; pushes++; quiet = 0; } else quiet++;
    }
    assert.ok(rounds < 300, `第 ${k} 组没有收敛`);
    assert.ok(pushes <= 6, `第 ${k} 组上传了 ${pushes} 次`);
    for (const d of devs) assert.equal(canon(d), canon(remote), `第 ${k} 组：设备和云端不一样`);
    if (independent && notes.length) assert.ok(remote.data.items.i_x.note, `第 ${k} 组：各自建的备注丢了`);
  }
});

// ---------- items 的状态、各道菜的那几份、买过的（第 10 步以后的字段）----------
// 一台勾成已买、另一台不知道又改了（boughtMeanwhile）这条规则，各自从头建的两条（createdAt 不一样）和同一条要定得一样：
// 第一次合并后 createdAt 取了早的，再和原来那两份合并时走的是同一条的路，定得不一样就会改判（重复合并结果会变）。
// 这里的数据照实际的样子编：状态改过才有 statusAt（在 createdAt 和 updatedAt 之间，已买的 doneAt 就是那一刻），约 15% 是旧版改的、没有 statusAt；
// needs 有计划的（p:）和食谱页加的（a:）来源，boughtFor 记着以前买过的几道菜；有删除的、不写数量的
const SOURCES = ['p:mon', 'p:tue', 'p:tue#2', 'p:fri', 'a:k1', 'a:k2'];
function itemMaker(rnd) {
  const pickOf = a => a[Math.floor(rnd() * a.length)];
  const needs = () => Object.fromEntries(SOURCES.filter(() => rnd() < 0.3)
    .map(k => [k, { qty: pickOf([1, 2, 200, null]), unit: pickOf(['个', 'g']), label: pickOf(['红烧肉', '咖喱']), recipeId: null }]));
  /** 在 from 之后写的一个版本：status 改了才盖 statusAt（from 和 updatedAt 之间） */
  const version = (r, from) => {
    r.updatedAt = from + 100 * (1 + Math.floor(rnd() * 30));   // 整百：各自从头建的两条常常一样新（按内容排的那条路也要走到）
    const status = pickOf(['need', 'need', 'done', 'done', 'later']);
    if (status !== r.status || rnd() < 0.2) {
      const at = from + 1 + Math.floor(rnd() * (r.updatedAt - from));
      if (rnd() < 0.85) r.statusAt = at; else delete r.statusAt;      // 旧版改的状态：没有 statusAt
      r.doneAt = status === 'done' ? at : null;
    }
    r.status = status;
    if (status !== 'done') r.doneAt = null;
    if (rnd() < 0.5) r.needs = needs();
    if (rnd() < 0.4) r.qty = pickOf([1, 2, null]);
    if (rnd() < 0.3) r.unit = pickOf(['', '个', 'g']);
    if (rnd() < 0.3) r.note = pickOf(['', '红的', '要小的']);
    if (rnd() < 0.3) r.boughtFor = Object.fromEntries(pickOf([[['p:mon', from]], [['p:tue', from]], [['p:mon', from], ['a:k1', from]]]));
    if (rnd() < 0.15) Object.assign(r, { deleted: true, deletedAt: r.updatedAt }); else { delete r.deleted; delete r.deletedAt; }
    return r;
  };
  /** 从头建的一条（新建时是要买 / 以后再说，没有 statusAt），之后可能改过几次 */
  const fresh = created => {
    const r = { id: 'i_x', listId: 'l_groceries', name: '洋葱', qty: pickOf([1, 2, null]), unit: pickOf(['', '个']), note: pickOf(['', '红的']),
      url: '', price: null, categoryId: null, storeId: pickOf([null, 's_hmart']), status: pickOf(['need', 'need', 'later']), doneAt: null,
      needs: needs(), createdAt: created, updatedAt: created };
    return rnd() < 0.25 ? r : version(r, created);
  };
  const wrap = r => ensureSeeds(normalizeState({ app: 'picknest', v: 1, data: { items: { i_x: r } } }));
  return {
    fresh: (created = pickOf([1000, 2000, 3000])) => wrap(fresh(created)),
    /** 同一条记录（同步过的一份）在一台设备上接着改 */
    edit: s => wrap(version(structuredClone(s.data.items.i_x), s.data.items.i_x.updatedAt)),
  };
}

test('合并 items（状态、needs、boughtFor、statusAt）：顺序无关、重复合并结果不变——各自从头建的、同一条的两个版本都是', () => {
  const rnd = prng(29), m = itemMaker(rnd);
  for (let k = 0; k < 900; k++) {
    let a, b;
    if (k % 3 === 0) [a, b] = [m.fresh(1000 + Math.floor(rnd() * 3) * 1000), m.fresh(4000)];   // 各自从头建的
    else if (k % 3 === 1) { const base = m.fresh(); [a, b] = [m.edit(base), m.edit(base)]; } // 同一条，两台设备各自改
    else [a, b] = [m.fresh(), m.fresh()];                                                     // 随便两份（createdAt 可能碰巧一样）
    const ab = merged(a, b);
    assert.equal(canon(ab), canon(merged(b, a)), `第 ${k} 组：merge(a,b) ≠ merge(b,a)`);
    assert.equal(canon(merged(ab, a)), canon(ab), `第 ${k} 组：再合并 a 变了`);
    assert.equal(canon(merged(ab, b)), canon(ab), `第 ${k} 组：再合并 b 变了`);
    assert.equal(canon(merged(ab, ab)), canon(ab), `第 ${k} 组：和自己合并变了`);
  }
});

test('合并 items（状态、needs、boughtFor、statusAt）：三台设备经过同一个仓库轮流同步会收敛，最多上传 6 次', () => {
  const rnd = prng(31), m = itemMaker(rnd);
  for (let k = 0; k < 450; k++) {
    let devs;
    if (k % 3 === 0) devs = [1000, 2000, 3000].map(c => m.fresh(c));                     // 三台各自从头建的
    else if (k % 3 === 1) { const base = m.fresh(); devs = [m.edit(base), m.edit(base), m.edit(base)]; }   // 同一条，各自改
    else { const base = m.fresh(1000); devs = [m.edit(base), m.edit(base), m.fresh(2000 + Math.floor(rnd() * 2) * 1000)]; } // 两台同一条、一台从头建的
    let remote = null, pushes = 0, quiet = 0, rounds = 0, last = 0;
    while (quiet < 3 && rounds < 300) {
      rounds++;
      const i = quiet > 0 ? (last + 1) % 3 : Math.floor(rnd() * 3);
      last = i;
      const next = remote ? merged(devs[i], remote) : devs[i];
      devs[i] = next;
      if (!remote || canon(next) !== canon(remote)) { remote = next; pushes++; quiet = 0; } else quiet++;
    }
    assert.ok(rounds < 300, `第 ${k} 组没有收敛`);
    assert.ok(pushes <= 6, `第 ${k} 组上传了 ${pushes} 次`);
    for (const d of devs) assert.equal(canon(d), canon(remote), `第 ${k} 组：设备和云端不一样`);
  }
});

test('各自从头建的两条和同一条一样定：一台买过以后另一台（新设备）才快速添加——购买算数、自己写的数量留着；合并出来的再和哪一份合并都不变', () => {
  const L = 'l_groceries', base = { id: 'i_x', listId: L, name: '洋葱', unit: '个', note: '', url: '', price: null, categoryId: null, storeId: null };
  const st = r => ensureSeeds(normalizeState({ app: 'picknest', v: 1, data: { items: { i_x: { ...base, ...r } } } }));
  // B：周一、汤要的洋葱，4106 勾成已买、7933 又改过别的；A：新设备 2000 建的，5787（买过以后、没见过）快速添加「洋葱 1」
  const B = st({ status: 'done', qty: null, needs: { 'p:a': { qty: 2, unit: '个', label: '红烧肉' }, 'a:x': { qty: 1, unit: '个', label: '汤' } },
    createdAt: 3000, updatedAt: 7933, statusAt: 4106, doneAt: 4106 });
  const A = st({ status: 'need', qty: 1, needs: {}, createdAt: 2000, updatedAt: 5787 });
  const ab = merged(A, B), it = ab.data.items.i_x;
  assert.deepEqual([it.status, it.qty, it.needs, it.createdAt, it.statusAt], ['need', 1, {}, 2000, 4106], '新的一轮：只剩自己写的 1 个');
  assert.deepEqual(it.boughtFor, { 'p:a': 4106, 'a:x': 4106 }, '买过的几份记着（计划只看 p:）');
  for (const x of [A, B, ab]) assert.equal(canon(merged(ab, x)), canon(ab));
  // 买过的那一份是 createdAt 早的：合并出来的和还没买那份的 createdAt 还是不一样，再合并也不能把买过的几份补回来
  const D = st({ status: 'done', qty: null, needs: { 'p:a': { qty: 2, unit: '个' }, 'a:x': { qty: 1, unit: '个' } }, createdAt: 1000, updatedAt: 4200, statusAt: 4100, doneAt: 4100 });
  const P = st({ status: 'need', qty: null, needs: { 'p:a': { qty: 2, unit: '个' }, 'a:x': { qty: 1, unit: '个' }, 'p:b': { qty: 1, unit: '个' } }, createdAt: 2000, updatedAt: 5000 });
  const dp = merged(D, P);
  assert.deepEqual([dp.data.items.i_x.status, Object.keys(dp.data.items.i_x.needs)], ['need', ['p:b']], '只剩周二新加的');
  for (const x of [D, P]) assert.equal(canon(merged(dp, x)), canon(dp));
  // 没有多出来的（还没买那份没写自己的数量、菜都买过了）→ 已买
  const Q = st({ status: 'need', qty: null, needs: { 'p:a': { qty: 2, unit: '个' } }, createdAt: 2000, updatedAt: 5000 });
  const dq = merged(D, Q);
  assert.deepEqual([dq.data.items.i_x.status, dq.data.items.i_x.doneAt], ['done', 4100]);
  for (const x of [D, Q]) assert.equal(canon(merged(dq, x)), canon(dq));
  // 两条一样新、没补到东西，只是 createdAt 换成了早的：结果也要晚 1 毫秒，不然再和另一条合并时（createdAt 一样了）按内容排可能取了另一条
  const E = st({ status: 'need', qty: null, needs: {}, note: '红的', createdAt: 3000, updatedAt: 3300, statusAt: 3081, deleted: true, deletedAt: 3300 });
  const F = st({ status: 'later', qty: 1, needs: { 'p:a': { qty: 2, unit: '个' } }, note: '红的', createdAt: 1000, updatedAt: 3300, statusAt: 1205 });
  const ef = merged(E, F);
  assert.deepEqual([ef.data.items.i_x.createdAt, ef.data.items.i_x.updatedAt], [1000, 3301]);
  for (const x of [E, F]) assert.equal(canon(merged(ef, x)), canon(ef));
});

test('买过的按来源、按谁知道的那次购买晚来认：同一道菜不算两遍，买过的不会经过中间的一次合并、或者从更早的一轮回到清单上', () => {
  const L = 'l_groceries', base = { id: 'i_x', listId: L, name: '洋葱', unit: '', note: '', url: '', price: null, categoryId: null, storeId: null };
  const st = r => ensureSeeds(normalizeState({ app: 'picknest', v: 1, data: { items: { i_x: { ...base, ...r } } } }));
  const it = s => s.data.items.i_x;
  const stable = (m, ...xs) => { for (const x of [...xs, m]) assert.equal(canon(merged(m, x)), canon(m)); };
  // 两台设备各自生成了周一的红烧肉：一台是「1 个 + 200 g」（'p:a'、'p:a#2'），另一台改过食谱、后生成的只有「300 g」。
  // 同一个来源只用较新那条的：按键一个一个取会合成「300 g + 200 g」
  const A = st({ status: 'need', qty: null, needs: { 'p:a': { qty: 1, unit: '个', label: '红烧肉' }, 'p:a#2': { qty: 200, unit: 'g', label: '红烧肉' } }, createdAt: 1000, updatedAt: 2000 });
  const B = st({ status: 'need', qty: null, needs: { 'p:a': { qty: 300, unit: 'g', label: '红烧肉' } }, createdAt: 1500, updatedAt: 3000 });
  const ab = merged(A, B);
  assert.deepEqual(it(ab).needs, { 'p:a': { qty: 300, unit: 'g', label: '红烧肉' } });
  stable(ab, A, B);
  // D 4200 买了周二、周五的（'p:b'、'p:z'）；P1、P2 是两台新设备各自建的，都是买过以后才写的（没见过）：P1 加了周一的、P2 加了周一和周五的。
  // P2 上周五那份就是买过的那份：直接和 D 合并会拿掉，先和 P1 合并出来的（记着周五买过）再和 P2 合并也要拿掉——三台怎么先后同步都一样
  const D = st({ status: 'done', qty: null, needs: { 'p:b': { qty: 2, unit: '个' }, 'p:z': { qty: 3, unit: '个' } }, createdAt: 1000, updatedAt: 5200, statusAt: 4200, doneAt: 4200 });
  const P1 = st({ status: 'need', qty: 1, needs: { 'p:a': { qty: 1, unit: '个' } }, createdAt: 1500, updatedAt: 8700 });
  const P2 = st({ status: 'need', qty: 2, needs: { 'p:a': { qty: 1, unit: '个' }, 'p:z': { qty: 3, unit: '个' } }, createdAt: 2000, updatedAt: 10000 });
  for (const [x, y, z] of [[D, P1, P2], [D, P2, P1], [P1, P2, D]]) {
    const m = merged(merged(x, y), z);
    assert.deepEqual([it(m).status, Object.keys(it(m).needs)], ['need', ['p:a']], '周五的买过了，只剩周一的');
  }
  // 同一条：P 在周五那份第一轮买（1300）之前就分开了，D 后来又加回来（boughtFor 记着 1300）、4000 买了周二的。
  // P 5000 加了周三的：周五那份 P 没见过那次购买，是买过的；只留周三的
  const D2 = st({ status: 'done', qty: null, needs: { 'p:b': { qty: 2, unit: '个' } }, boughtFor: { 'p:z': 1300 }, createdAt: 1000, updatedAt: 4100, statusAt: 4000, doneAt: 4000 });
  const Pz = st({ status: 'need', qty: null, needs: { 'p:z': { qty: 3, unit: '个' }, 'p:c': { qty: 1, unit: '个' } }, createdAt: 1000, updatedAt: 5000, statusAt: 1000 });
  const dp = merged(D2, Pz);
  assert.deepEqual([it(dp).status, Object.keys(it(dp).needs)], ['need', ['p:c']]);
  stable(dp, D2, Pz);
  // P 自己也记着那次购买（1300）：周五那份是买过以后又自己加的，留着
  const Pk = st({ status: 'need', qty: null, needs: { 'p:z': { qty: 3, unit: '个' } }, boughtFor: { 'p:z': 1300 }, createdAt: 1000, updatedAt: 5000, statusAt: 2000 });
  const dk = merged(D2, Pk);
  assert.deepEqual([it(dk).status, Object.keys(it(dk).needs)], ['need', ['p:z']]);
  stable(dk, D2, Pk);
});

// ---------- foods（第三版：常吃的，按名字算 id，和 memory 一样各自从头建的补字段）----------
// 照实际的样子编：每份的营养有的填了有的没填，偶尔是食材的营养（每 100 g，和每份的不互相补），单位重量、次数、最近一次、一份是多少、是不是估算的
function foodMaker(rnd) {
  const pickOf = a => a[Math.floor(rnd() * a.length)];
  const per = () => Object.fromEntries(['kcal', 'protein', 'carbs', 'fat'].map(k => [k, pickOf([null, null, 5, 190, 7.5])]));
  return (created = pickOf([1000, 2000, 3000])) => ensureSeeds(normalizeState({ app: 'picknest', v: 1, data: { foods: { f_x: {
    id: 'f_x', name: pickOf(['拿铁', '拿鐵']), kind: rnd() < 0.15 ? 'ingredient' : 'food', per: per(),
    grams: Object.fromEntries(pickOf([[], [['杯', 350]], [['杯', 400], ['小杯', 240]]])), ref: pickOf([null, null, 'usda:1']),
    // 第 18 步：一份是多少、记住的每份是不是估算的（较新那条一个数也没有、数都是从另一条补来的时跟着另一条）
    serving: pickOf(['', '', '1 杯', '1 个（约 182 g）']), estimated: rnd() < 0.3,
    uses: Math.floor(rnd() * 5), lastAt: Math.floor(rnd() * 5000), createdAt: created, updatedAt: created + 100 * Math.floor(rnd() * 30),
    ...(rnd() < 0.1 ? { deleted: true, deletedAt: created + 50 } : {}),
  } } } }));
}

test('合并 foods：顺序无关、重复合并结果不变（随机数据）', () => {
  const make = foodMaker(prng(41));
  for (let k = 0; k < 500; k++) {
    const a = make(), b = make();
    const ab = merged(a, b);
    assert.equal(canon(ab), canon(merged(b, a)), `第 ${k} 组：merge(a,b) ≠ merge(b,a)`);
    assert.equal(canon(merged(ab, a)), canon(ab), `第 ${k} 组：再合并 a 变了`);
    assert.equal(canon(merged(ab, b)), canon(ab), `第 ${k} 组：再合并 b 变了`);
    assert.equal(canon(merged(ab, ab)), canon(ab), `第 ${k} 组：和自己合并变了`);
  }
});

test('合并 foods：三台设备经过同一个仓库轮流同步会收敛，最多上传 6 次，填过的营养不丢', () => {
  const rnd = prng(43), make = foodMaker(rnd);
  for (let k = 0; k < 400; k++) {
    const devs = (k % 2 === 0 ? [1000, 2000, 3000] : [undefined, undefined, undefined]).map(c => make(c));
    const kinds = new Set(devs.map(d => d.data.foods.f_x.kind));
    // 删掉的（食材「用回自动认的」）不往别的上面补，删掉以后的那几样从头来：只查都没删过的
    const kcalSomewhere = devs.some(d => d.data.foods.f_x.per.kcal != null) && !devs.some(d => d.data.foods.f_x.deleted);
    let remote = null, pushes = 0, quiet = 0, rounds = 0, last = 0;
    while (quiet < 3 && rounds < 300) {
      rounds++;
      const i = quiet > 0 ? (last + 1) % 3 : Math.floor(rnd() * 3);
      last = i;
      const next = remote ? merged(devs[i], remote) : devs[i];
      devs[i] = next;
      if (!remote || canon(next) !== canon(remote)) { remote = next; pushes++; quiet = 0; } else quiet++;
    }
    assert.ok(rounds < 300, `第 ${k} 组没有收敛`);
    assert.ok(pushes <= 6, `第 ${k} 组上传了 ${pushes} 次`);
    for (const d of devs) assert.equal(canon(d), canon(remote), `第 ${k} 组：设备和云端不一样`);
    if (k % 2 === 0 && kinds.size === 1 && kcalSomewhere) assert.ok(remote.data.foods.f_x.per.kcal != null, `第 ${k} 组：各自记的热量丢了`);
  }
});

// ---------- foods 里食材的说法（第 15 步：按名字算 id，「指定成…」「自己填」「用回自动认的」）----------
// 照实际的操作编：每台设备上先可能记过同名的常吃的（每份），再随机做几次指定成表里的、自己填每 100 g、自己填一个多重、用回自动认的
// （存不了的——表里没有、也没填营养——什么也不改）。合并以后每台设备上的估算一样
function ingredientMaker(rnd) {
  const pickOf = a => a[Math.floor(rnd() * a.length)];
  const tofu = [findFood('豆腐').id, findFood('嫩豆腐').id];
  return (created = pickOf([1000, 2000, 3000])) => {
    const s = ensureSeeds(blankState());
    let at = created;
    if (rnd() < 0.2) rememberFood(s, '鱼豆腐', { kcal: 150 }, { use: true }, at);
    for (let i = 0, n = 1 + Math.floor(rnd() * 3); i < n; i++) {
      at += 100 * (1 + Math.floor(rnd() * 20));
      const op = rnd();
      if (op < 0.3) saveIngredientFood(s, pickOf(['鱼豆腐', '魚豆腐（切块）']), { ref: pickOf(tofu) }, at);
      else if (op < 0.6) saveIngredientFood(s, '鱼豆腐', { per: { kcal: pickOf(['', '200', '210']), protein: pickOf(['', '12']), carbs: '', fat: pickOf(['', '10']) } }, at);
      else if (op < 0.85) saveIngredientFood(s, '鱼豆腐', { grams: pickOf(['15', '20', '']), unit: pickOf(['个', '块']) }, at);
      else clearIngredientFood(s, '鱼豆腐', at);
    }
    return ensureSeeds(normalizeState(s));
  };
}
const RECIPE = { servings: 2, ings: [{ key: 'a', name: '鱼豆腐', qty: 200, unit: 'g' }, { key: 'b', name: '鱼豆腐', qty: 6, unit: '个' }, { key: 'c', name: '五花肉', qty: 300, unit: 'g' }] };

test('合并 foods 里食材的说法：顺序无关、重复合并结果不变（随机操作）', () => {
  const make = ingredientMaker(prng(47));
  for (let k = 0; k < 500; k++) {
    const a = make(), b = make();
    const ab = merged(a, b);
    assert.equal(canon(ab), canon(merged(b, a)), `第 ${k} 组：merge(a,b) ≠ merge(b,a)`);
    assert.equal(canon(merged(ab, a)), canon(ab), `第 ${k} 组：再合并 a 变了`);
    assert.equal(canon(merged(ab, b)), canon(ab), `第 ${k} 组：再合并 b 变了`);
  }
});

test('合并 foods 里食材的说法：三台设备轮流同步会收敛，最多上传 6 次，每台设备的估算一样', () => {
  const rnd = prng(53), make = ingredientMaker(rnd);
  for (let k = 0; k < 300; k++) {
    const devs = (k % 2 === 0 ? [1000, 2000, 3000] : [undefined, undefined, undefined]).map(c => make(c));
    let remote = null, pushes = 0, quiet = 0, rounds = 0, last = 0;
    while (quiet < 3 && rounds < 300) {
      rounds++;
      const i = quiet > 0 ? (last + 1) % 3 : Math.floor(rnd() * 3);
      last = i;
      const next = remote ? merged(devs[i], remote) : devs[i];
      devs[i] = next;
      if (!remote || canon(next) !== canon(remote)) { remote = next; pushes++; quiet = 0; } else quiet++;
    }
    assert.ok(rounds < 300 && pushes <= 6, `第 ${k} 组：没有收敛或上传了 ${pushes} 次`);
    const want = canon(estimateRecipe(remote, RECIPE).perServing);
    for (const d of devs) assert.equal(canon(estimateRecipe(d, RECIPE).perServing), want, `第 ${k} 组：估算不一样`);
  }
});

test('合并 foods 里食材的说法：各自从头建的，较新的是「指定成…」时不补另一条自己填的每 100 g；较新的是自己填的，空着的 ref 照补', () => {
  const dev = (fn) => { const s = ensureSeeds(blankState()); fn(s); return s; };
  const tofu = findFood('豆腐').id;
  const own = dev(s => saveIngredientFood(s, '鱼豆腐', { per: { kcal: '200', protein: '12' } }, 1000));
  const pick = dev(s => saveIngredientFood(s, '鱼豆腐', { ref: tofu, grams: '20', unit: '个' }, 2000));
  const m = merged(own, pick), f = m.data.foods[foodId('鱼豆腐')];
  assert.deepEqual([f.ref, f.per.kcal, f.grams.个, f.createdAt], [String(tofu), null, 20, 1000]);
  assert.equal(line0(m), 'manual', '后来的「指定成」算数');
  const own2 = dev(s => saveIngredientFood(s, '鱼豆腐', { per: { kcal: '200' } }, 3000));
  const m2 = merged(own2, pick), f2 = m2.data.foods[foodId('鱼豆腐')];
  assert.deepEqual([f2.ref, f2.per.kcal, f2.grams.个], [String(tofu), 200, 20]);
  assert.equal(line0(m2), 'mine');
  assert.equal(canon(merged(m2, own2)), canon(m2));
  assert.equal(canon(merged(m2, pick)), canon(m2));
});
const line0 = (s) => estimateRecipe(s, RECIPE).lines[0].source;

// 「用回自动认的」以后再存：撤掉的指定、自己填的每 100 g、一个多重不能在下一次同步时回来。同一台设备删了再存是同一条（createdAt 照旧，
// 整条取较新的）；另一台设备从头建的同名那条也不从删掉的那条补（store.js 的 blend）
test('合并 foods 里食材的说法：用回自动认的 → 同步 → 再自己填 → 同步，撤掉的指定、每 100 g 不回来', () => {
  const dev = () => ensureSeeds(blankState());
  const leg = { servings: 1, ings: [{ key: 'a', name: '鸡腿', qty: 1, unit: '个' }] };
  const belly = { servings: 1, ings: [{ key: 'a', name: '五花肉', qty: 100, unit: 'g' }, { key: 'b', name: '五花肉', qty: 1, unit: '片' }] };
  const breast = String(findFood('鸡胸肉').id);
  // 一：鸡腿指定成鸡胸肉 → 同步 → 用回自动认的 → 同步 → 自己填一个 150 g → 同步
  let a = dev(), cloud = null;
  saveIngredientFood(a, '鸡腿', { ref: breast }, 1000);
  cloud = a = merged(a, cloud || dev());
  clearIngredientFood(a, '鸡腿', 2000);
  cloud = a = merged(a, cloud);
  saveIngredientFood(a, '鸡腿', { grams: '150', unit: '个' }, 3000);
  const local = estimateRecipe(a, leg).lines[0];
  assert.deepEqual([local.source, local.food.zh[0], local.status], ['table', '鸡腿', 'ok']);
  const m = merged(a, cloud), f = m.data.foods[foodId('鸡腿')];
  assert.deepEqual([f.ref, f.grams.个, f.deleted], [null, 150, undefined], '指定的鸡胸肉没回来');
  assert.equal(estimateRecipe(m, leg).lines[0].source, 'table');
  assert.equal(canon(merged(cloud, a)), canon(m));
  // 删了还没同步就又存（云端还是删之前的那条）：一样
  let b = dev();
  saveIngredientFood(b, '鸡腿', { ref: breast }, 1000);
  const before = merged(b, dev());
  clearIngredientFood(b, '鸡腿', 2000);
  saveIngredientFood(b, '鸡腿', { grams: '150', unit: '个' }, 3000);
  assert.equal(merged(b, before).data.foods[foodId('鸡腿')].ref, null);
  // 二：五花肉自己填 300 / 15 / 0 / 25 → 同步 → 用回自动认的 → 同步 → 只填一片 20 g → 同步：每 100 g 照表里的
  let c = dev();
  saveIngredientFood(c, '五花肉', { per: { kcal: '300', protein: '15', carbs: '0', fat: '25' } }, 1000);
  cloud = c = merged(c, dev());
  clearIngredientFood(c, '五花肉', 2000);
  cloud = c = merged(c, cloud);
  saveIngredientFood(c, '五花肉', { grams: '20', unit: '片' }, 3000);
  const m2 = merged(c, cloud), e2 = estimateRecipe(m2, belly);
  assert.deepEqual(m2.data.foods[foodId('五花肉')].per, { kcal: null, protein: null, carbs: null, fat: null });
  assert.deepEqual([e2.lines[0].source, e2.lines[0].nutrition.kcal, e2.lines[1].grams], ['table', findFood('五花肉').per100.kcal, 20]);
  // 三：另一台设备（没见过那一条）从头填的同名那条，也不从云端删掉的那条补
  let d = dev();
  saveIngredientFood(d, '鸡腿', { ref: breast, grams: '150', unit: '个' }, 1000);
  clearIngredientFood(d, '鸡腿', 2000);
  const fresh = dev();
  saveIngredientFood(fresh, '鸡腿', { per: { kcal: '180' } }, 4000);
  const m3 = merged(fresh, d), f3 = m3.data.foods[foodId('鸡腿')];
  assert.deepEqual([f3.ref, f3.per.kcal, f3.grams.个, f3.deleted], [null, 180, undefined, undefined], '删掉的那条什么也不补');
  assert.equal(canon(merged(d, fresh)), canon(m3));
  assert.equal(canon(merged(m3, d)), canon(m3));
  assert.equal(canon(merged(m3, fresh)), canon(m3));
});

// 随机操作，中间穿插同步（有时先拉一次再改，改完推上去）：会收敛；先拉过再改的，推上去以后的估算和它本机的一样
// （刚做的不被云端旧的、删掉的那条补回来）。没先拉的是没见过云端那条，各自建的照旧互相补
test('合并 foods 里食材的说法：操作和同步穿插着来（用回自动认的以后再存），收敛，刚做的不被补回旧的', () => {
  const rnd = prng(59);
  const pickOf = a => a[Math.floor(rnd() * a.length)];
  const tofu = [findFood('豆腐').id, findFood('嫩豆腐').id];
  const op = (s, at) => {
    const x = rnd();
    if (x < 0.25) saveIngredientFood(s, '鱼豆腐', { ref: pickOf(tofu) }, at);
    else if (x < 0.5) saveIngredientFood(s, '鱼豆腐', { per: { kcal: pickOf(['', '200', '210']), protein: pickOf(['', '12']), carbs: '', fat: pickOf(['', '10']) } }, at);
    else if (x < 0.75) saveIngredientFood(s, '鱼豆腐', { grams: pickOf(['15', '20', '']), unit: pickOf(['个', '块']) }, at);
    else clearIngredientFood(s, '鱼豆腐', at);
  };
  for (let k = 0; k < 200; k++) {
    const devs = [0, 1, 2].map(() => ensureSeeds(blankState()));
    let cloud = ensureSeeds(blankState()), at = 1000;
    for (let step = 0; step < 12; step++) {
      const i = Math.floor(rnd() * 3);
      const pulled = rnd() < 0.6;
      if (pulled) devs[i] = merged(devs[i], cloud);
      at += 100;
      op(devs[i], at);
      const mine = canon(estimateRecipe(devs[i], RECIPE).perServing);
      cloud = devs[i] = merged(devs[i], cloud);
      if (pulled) assert.equal(canon(estimateRecipe(cloud, RECIPE).perServing), mine, `第 ${k} 组第 ${step} 步：刚做的被合并改了`);
    }
    for (let r = 0; r < 2; r++) for (let i = 0; i < 3; i++) cloud = devs[i] = merged(devs[i], cloud);
    for (const d of devs) assert.equal(canon(d), canon(cloud), `第 ${k} 组：没有收敛`);
  }
});

// ---------- 删除 / 恢复标签（管理标签）：食谱整条取较新的，删掉的预设是同步的设置里一个预设一个键（hiddenTags.<组>.<键>，按 settingsAt） ----------
// 删一个用着的预设在一次修改里既改食谱、又写设置；恢复只写设置；编辑页又把删掉的预设写回食谱上。几台设备各做各的、穿插着同步，照样要收敛
function tagMaker(rnd) {
  const pickOf = a => a[Math.floor(rnd() * a.length)];
  // 三台设备从同一份同步过的数据开始（食谱 id 一样）
  const seed = ensureSeeds(blankState());
  const ids = [saveRecipe(seed, null, { name: '水煮鱼', tags: { cuisine: ['川菜'], style: ['下饭', '空气炸锅'] } }, 1000).id,
    saveRecipe(seed, null, { name: '番茄意面', tags: { cuisine: ['意式'], style: ['快手'] } }, 1000).id];
  const base = () => ensureSeeds(normalizeState(structuredClone(seed)));
  const TAGS = [['cuisine', '#sichuan'], ['cuisine', '#italian'], ['cuisine', '#mexican'], ['style', '#withRice'], ['style', '#quick'], ['style', '空气炸锅']];
  /** 在一台设备上做一样：删除（用着的、没用的、自己写的）、恢复、把一个标签加回食谱上 */
  const op = (s, at) => {
    const [g, tag] = pickOf(TAGS), x = rnd();
    if (x < 0.45) deleteTag(s, g, tag, at);
    else if (x < 0.7) setTagHidden(s, g, tag, false, at);
    else {
      const id = pickOf(ids), r = s.data.recipes[id];
      const add = addTag(r.tags, g, tag);
      if (add.ok) saveRecipe(s, id, { name: r.name, tags: add.tags }, at);
    }
    return s;
  };
  return { base, op };
}

test('删除 / 恢复标签：顺序无关、重复合并结果不变（随机操作）', () => {
  const rnd = prng(61), { base, op } = tagMaker(rnd);
  for (let k = 0; k < 300; k++) {
    const a = base(), b = base();
    let at = 2000;
    for (const s of [a, b]) for (let i = 0, n = 1 + Math.floor(rnd() * 4); i < n; i++) op(s, (at += 100 * (1 + Math.floor(rnd() * 5))));
    const ab = merged(a, b);
    assert.equal(canon(ab), canon(merged(b, a)), `第 ${k} 组：merge(a,b) ≠ merge(b,a)`);
    assert.equal(canon(merged(ab, a)), canon(ab), `第 ${k} 组：再合并 a 变了`);
    assert.equal(canon(merged(ab, b)), canon(ab), `第 ${k} 组：再合并 b 变了`);
    assert.equal(canon(merged(ab, ab)), canon(ab), `第 ${k} 组：和自己合并变了`);
  }
});

test('删除 / 恢复标签：三台设备操作和同步穿插着来，会收敛，每个预设删没删以最后写的那一台为准', () => {
  const rnd = prng(67), { base, op } = tagMaker(rnd);
  for (let k = 0; k < 200; k++) {
    const devs = [base(), base(), base()];
    let remote = null, at = 2000;
    const sync = (i) => {
      const next = remote ? merged(devs[i], remote) : devs[i];
      devs[i] = next;
      if (!remote || canon(next) !== canon(remote)) { remote = next; return true; }
      return false;
    };
    // 先穿插着来：每一步随机一台设备做一样，或者同步一次
    for (let step = 0; step < 12; step++) {
      const i = Math.floor(rnd() * 3);
      if (rnd() < 0.6) op(devs[i], (at += 100)); else sync(i);
    }
    // 每台设备最后写的那一刻（settingsAt），停下以后谁写得晚就是谁的
    const keys = new Set(devs.flatMap(d => Object.keys(d.settingsAt).filter(x => x.startsWith('hiddenTags.'))));
    const want = Object.fromEntries([...keys].map(key => {
      const d = devs.reduce((p, c) => ((c.settingsAt[key] || 0) > (p.settingsAt[key] || 0) ? c : p));
      return [key, d.settings[key] === true];
    }));
    let pushes = 0, quiet = 0, rounds = 0, last = 0;
    while (quiet < 3 && rounds < 300) {
      rounds++;
      const i = quiet > 0 ? (last + 1) % 3 : Math.floor(rnd() * 3);
      last = i;
      if (sync(i)) { pushes++; quiet = 0; } else quiet++;
    }
    assert.ok(rounds < 300 && pushes <= 6, `第 ${k} 组：没有收敛或上传了 ${pushes} 次`);
    for (const d of devs) assert.equal(canon(d), canon(remote), `第 ${k} 组：设备和云端不一样`);
    for (const [key, hidden] of Object.entries(want)) assert.equal(remote.settings[key] === true, hidden, `第 ${k} 组：${key}`);
  }
});

// ---------- memory 上一样食材的设置（第 20 步：「设置 → 食材」改分类、指定商店、常备品、忘掉、忘掉以后再记）----------
// 照实际的操作编：每台设备上随机做几次加进清单（recordUse）、勾掉记次数、改分类、指定 / 去掉商店、标 / 取消常备品、忘掉；
// 带说明的写法（「藕（切片）」）也写到「藕」那一条上。合并以后每台设备上「藕」这一行（分类、商店、常备品）一样
function ingredientMemMaker(rnd) {
  const pickOf = a => a[Math.floor(rnd() * a.length)];
  return (created = pickOf([1000, 2000, 3000])) => {
    const s = ensureSeeds(blankState());
    let at = created;
    for (let i = 0, n = 1 + Math.floor(rnd() * 4); i < n; i++) {
      at += 100 * (1 + Math.floor(rnd() * 20));
      const op = rnd(), name = pickOf(['藕', '藕（切片）', '藕, 去皮']);
      if (op < 0.2) recordUse(s, name, 'grocery', at);
      else if (op < 0.3) recordPurchase(s, name, pickOf(['s_costco', 's_hmart']), 'grocery', at);
      else if (op < 0.5) setIngredientCategory(s, name, pickOf(['c_produce', 'c_frozen', null, 'auto']), at);
      else if (op < 0.65) setIngredientStore(s, name, pickOf(['s_hmart', 's_target', null]), at);
      else if (op < 0.8) setStaple(s, name, rnd() < 0.5, at);
      else forgetIngredient(s, name, at);
    }
    return ensureSeeds(normalizeState(s));
  };
}
const ingLook = (s) => { const r = ingredientRow(s, '藕'); return canon([r.category, r.store, r.staple, r.own]); };

test('合并 memory 上一样食材的设置（第 20 步）：顺序无关、重复合并结果不变（随机操作，有忘掉、忘掉以后再记）', () => {
  const make = ingredientMemMaker(prng(61));
  for (let k = 0; k < 500; k++) {
    const a = make(), b = make();
    const ab = merged(a, b);
    assert.equal(canon(ab), canon(merged(b, a)), `第 ${k} 组：merge(a,b) ≠ merge(b,a)`);
    assert.equal(canon(merged(ab, a)), canon(ab), `第 ${k} 组：再合并 a 变了`);
    assert.equal(canon(merged(ab, b)), canon(ab), `第 ${k} 组：再合并 b 变了`);
    assert.equal(canon(merged(ab, ab)), canon(ab), `第 ${k} 组：和自己合并变了`);
  }
});

test('合并 memory 上一样食材的设置（第 20 步）：三台设备轮流同步会收敛，最多上传 6 次，收敛以后每台设备上「藕」的分类、商店、常备品一样', () => {
  const rnd = prng(67), make = ingredientMemMaker(rnd);
  for (let k = 0; k < 300; k++) {
    const devs = (k % 2 === 0 ? [1000, 2000, 3000] : [undefined, undefined, undefined]).map(c => make(c));
    let remote = null, pushes = 0, quiet = 0, rounds = 0, last = 0;
    while (quiet < 3 && rounds < 300) {
      rounds++;
      const i = quiet > 0 ? (last + 1) % 3 : Math.floor(rnd() * 3);
      last = i;
      const next = remote ? merged(devs[i], remote) : devs[i];
      devs[i] = next;
      if (!remote || canon(next) !== canon(remote)) { remote = next; pushes++; quiet = 0; } else quiet++;
    }
    assert.ok(rounds < 300 && pushes <= 6, `第 ${k} 组：没有收敛或上传了 ${pushes} 次`);
    for (const d of devs) assert.equal(ingLook(d), ingLook(remote), `第 ${k} 组：「藕」的设置不一样`);
  }
});

test('合并 memory：忘掉了的不会从另一台设备从头建的那条回来；操作、同步穿插着来（先拉过再改的，推上去以后和本机的一样）', () => {
  const rnd = prng(71);
  const pickOf = a => a[Math.floor(rnd() * a.length)];
  for (let k = 0; k < 200; k++) {
    // 一台设备设了分类、商店，同步；另一台离线时从头建了「藕」（只记了一次用），这一台忘掉了「藕」
    let a = ensureSeeds(blankState()), b = ensureSeeds(blankState());
    setIngredientCategory(a, '藕', 'c_frozen', 1000);
    setIngredientStore(a, '藕', 's_hmart', 1100);
    recordUse(b, '藕', 'grocery', 1200 + 100 * Math.floor(rnd() * 10));
    forgetIngredient(a, '藕', 2500 + 100 * Math.floor(rnd() * 10));
    const ab = merged(a, b);
    const r = ingredientRow(ab, '藕');
    assert.deepEqual([r.category, r.store.set], [{ id: 'c_produce', set: false }, false], `第 ${k} 组：忘掉的分类、商店回来了`);
    // 再穿插着改、同步
    let remote = ab;
    for (let i = 0; i < 6; i++) {
      const dev = i % 2 ? a : b, at = 4000 + i * 500;
      const next = merged(dev, remote);
      const op = pickOf([0, 1, 2, 3]);
      if (op === 0) setIngredientCategory(next, '藕（切片）', pickOf(['c_meat', 'auto']), at);
      else if (op === 1) setIngredientStore(next, '藕', pickOf(['s_costco', null]), at);
      else if (op === 2) forgetIngredient(next, '藕', at);
      else setStaple(next, '藕', rnd() < 0.5, at);
      const local = ingLook(next);
      remote = merged(next, remote);
      assert.equal(ingLook(remote), local, `第 ${k} 组第 ${i} 次：推上去以后和本机的不一样`);
      if (i % 2) a = remote; else b = remote;
    }
  }
});

// ---------- 「设置 → 食材」里只把营养用回自动认的、留着一个多重（第 20 步：clearIngredientNutrition 留着那一条，记上 auto）----------
// 留着的那一条营养是空的：没有 auto 的话，较新那条空着的营养会从另一台设备从头建的那条补回来（store.js 的 blend），用户刚撤掉的每 100 g、指定又回来了。
// 照实际的操作编（表里认得的「藕」）：自己填每 100 g、指定成表里的、填一个多重、只把营养用回自动认的、整条用回自动认的
const LOTUS = { servings: 1, ings: [{ key: 'a', name: '藕', qty: 200, unit: 'g' }, { key: 'b', name: '藕（切片）', qty: 1, unit: '根' }, { key: 'c', name: '藕', qty: 3, unit: '节' }] };
function lotusOp(rnd) {
  const pickOf = a => a[Math.floor(rnd() * a.length)];
  const refs = [findFood('土豆').id, findFood('莲藕').id];
  return (s, at) => {
    const x = rnd();
    if (x < 0.25) saveIngredientFood(s, '藕', { per: { kcal: pickOf(['', '80', '99']), protein: pickOf(['', '2']), carbs: '', fat: '' } }, at);
    else if (x < 0.4) saveIngredientFood(s, '藕', { ref: pickOf(refs) }, at);
    else if (x < 0.65) saveIngredientFood(s, pickOf(['藕', '藕（切片）']), { grams: pickOf(['120', '150', '']), unit: pickOf(['根', '节']) }, at);
    else if (x < 0.9) clearIngredientNutrition(s, pickOf(['藕', '藕（切片）']), at);
    else clearIngredientFood(s, '藕', at);
  };
}
function lotusMaker(rnd) {
  const op = lotusOp(rnd);
  return (created = [1000, 2000, 3000][Math.floor(rnd() * 3)]) => {
    const s = ensureSeeds(blankState());
    let at = created;
    for (let i = 0, n = 1 + Math.floor(rnd() * 4); i < n; i++) { at += 100 * (1 + Math.floor(rnd() * 20)); op(s, at); }
    return ensureSeeds(normalizeState(s));
  };
}
const lotusLook = (s) => canon([estimateRecipe(s, LOTUS).perServing, resolveIngredient(s, '藕').source]);

test('只把营养用回自动认的（留着一个多重）→ 合并：另一台设备从头填的营养、指定不补回来；之后再填的照常算', () => {
  const dev = () => ensureSeeds(blankState());
  const b = dev();
  saveIngredientFood(b, '藕', { per: { kcal: '99' } }, 1000);
  const a = dev();
  saveIngredientFood(a, '藕', { per: { kcal: '80' } }, 2000);
  saveIngredientFood(a, '藕', { grams: '150', unit: '根' }, 2100);
  clearIngredientNutrition(a, '藕', 2200);
  assert.equal(a.data.foods[foodId('藕')].auto, true);
  const ab = merged(a, b), f = ab.data.foods[foodId('藕')];
  assert.deepEqual([resolveIngredient(ab, '藕').source, f.per.kcal, f.ref, f.grams.根, f.auto], ['table', null, null, 150, true], '撤掉的没回来，一个多重留着');
  assert.equal(canon(merged(b, a)), canon(ab));
  assert.equal(canon(merged(ab, b)), canon(ab));
  // 另一台设备上的「指定成…」也一样不补
  const c = dev();
  saveIngredientFood(c, '藕', { ref: findFood('土豆').id, grams: '90', unit: '节' }, 1500);
  const ac = merged(a, c);
  assert.deepEqual([resolveIngredient(ac, '藕').source, ac.data.foods[foodId('藕')].grams], ['table', { 根: 150, 节: 90 }], '一个多重两边都留');
  // 之后再填：不再是 auto，照常
  saveIngredientFood(a, '藕', { per: { kcal: '70' } }, 3000);
  assert.equal('auto' in a.data.foods[foodId('藕')], false);
  const ab2 = merged(a, b);
  assert.deepEqual([resolveIngredient(ab2, '藕').source, ab2.data.foods[foodId('藕')].per.kcal], ['mine', 70]);
  // 只填一个多重不算又说了营养：auto 留着
  clearIngredientNutrition(a, '藕', 3100);
  saveIngredientFood(a, '藕', { grams: '160', unit: '根' }, 3200);
  assert.equal(a.data.foods[foodId('藕')].auto, true);
  // 较新的是另一台设备后来填的：那是后来的说法，照它的
  const d = dev();
  saveIngredientFood(d, '藕', { per: { kcal: '88' } }, 5000);
  assert.equal(resolveIngredient(merged(a, d), '藕').source, 'mine');
});

test('合并 foods：只把营养用回自动认的混在随机操作里，顺序无关、重复合并结果不变、三台设备轮流同步会收敛、估算一样', () => {
  const make = lotusMaker(prng(73));
  for (let k = 0; k < 400; k++) {
    const a = make(), b = make();
    const ab = merged(a, b);
    assert.equal(canon(ab), canon(merged(b, a)), `第 ${k} 组：merge(a,b) ≠ merge(b,a)`);
    assert.equal(canon(merged(ab, a)), canon(ab), `第 ${k} 组：再合并 a 变了`);
    assert.equal(canon(merged(ab, b)), canon(ab), `第 ${k} 组：再合并 b 变了`);
  }
  const rnd = prng(79), make3 = lotusMaker(rnd);
  for (let k = 0; k < 200; k++) {
    const devs = (k % 2 === 0 ? [1000, 2000, 3000] : [undefined, undefined, undefined]).map(c => make3(c));
    let remote = null, pushes = 0, quiet = 0, rounds = 0, last = 0;
    while (quiet < 3 && rounds < 300) {
      rounds++;
      const i = quiet > 0 ? (last + 1) % 3 : Math.floor(rnd() * 3);
      last = i;
      const next = remote ? merged(devs[i], remote) : devs[i];
      devs[i] = next;
      if (!remote || canon(next) !== canon(remote)) { remote = next; pushes++; quiet = 0; } else quiet++;
    }
    assert.ok(rounds < 300 && pushes <= 6, `第 ${k} 组：没有收敛或上传了 ${pushes} 次`);
    for (const d of devs) assert.equal(lotusLook(d), lotusLook(remote), `第 ${k} 组：估算不一样`);
  }
});

test('合并 foods：只把营养用回自动认的和同步穿插着来，先拉过再改的推上去以后和本机的一样（撤掉的不被补回来），最后收敛', () => {
  const rnd = prng(83), op = lotusOp(rnd);
  for (let k = 0; k < 200; k++) {
    const devs = [0, 1, 2].map(() => ensureSeeds(blankState()));
    let cloud = ensureSeeds(blankState()), at = 1000;
    for (let step = 0; step < 12; step++) {
      const i = Math.floor(rnd() * 3);
      const pulled = rnd() < 0.6;
      if (pulled) devs[i] = merged(devs[i], cloud);
      at += 100;
      op(devs[i], at);
      const mine = lotusLook(devs[i]);
      cloud = devs[i] = merged(devs[i], cloud);
      if (pulled) assert.equal(lotusLook(cloud), mine, `第 ${k} 组第 ${step} 步：刚做的被合并改了`);
    }
    for (let r = 0; r < 2; r++) for (let i = 0; i < 3; i++) cloud = devs[i] = merged(devs[i], cloud);
    for (const d of devs) assert.equal(canon(d), canon(cloud), `第 ${k} 组：没有收敛`);
  }
});

// ---------- 别名（第 21 步：设上 / 拿掉、两台设备弄出的循环，混着加进清单、改分类、标常备品、指定商店、填营养、忘掉）----------
// 别名不跟着整条，跟着 aliasAt 大的那份（store.js 的 withAlias）：顺序无关、重复合并不变、会收敛，收敛以后每台设备算出的 canonical 一样；
// 各台设备随机朝不同的方向设（一台「莲藕 → 藕」、一台「藕 → 莲藕」）就是两台设备的循环
const LOTUS_NAMES = ['藕', '莲藕', '藕片', '莲藕（切片）', '片藕'];
function aliasOp(rnd) {
  const pickOf = a => a[Math.floor(rnd() * a.length)];
  return (s, at) => {
    const x = rnd(), name = pickOf(LOTUS_NAMES);
    if (x < 0.3) { const into = pickOf(LOTUS_NAMES); aliasInto(s, name, into, at); }
    else if (x < 0.45) unalias(s, name, at);
    else if (x < 0.55) recordUse(s, name, 'grocery', at);
    else if (x < 0.62) recordPurchase(s, name, pickOf(['s_costco', 's_hmart']), 'grocery', at);
    else if (x < 0.72) setIngredientCategory(s, name, pickOf(['c_produce', 'c_frozen', null, 'auto']), at);
    else if (x < 0.78) setStaple(s, name, rnd() < 0.5, at);
    else if (x < 0.84) setIngredientStore(s, name, pickOf(['s_hmart', null]), at);
    else if (x < 0.92) saveIngredientFood(s, name, pickOf([{ per: { kcal: pickOf(['70', '80']) } }, { grams: pickOf(['150', '']), unit: '节' }]), at);
    else forgetIngredient(s, name, at);
  };
}
function aliasMaker(rnd) {
  const op = aliasOp(rnd);
  return (created = [1000, 2000, 3000][Math.floor(rnd() * 3)]) => {
    const s = ensureSeeds(blankState());
    let at = created;
    for (let i = 0, n = 1 + Math.floor(rnd() * 5); i < n; i++) { at += 100 * (1 + Math.floor(rnd() * 20)); op(s, at); }
    return ensureSeeds(normalizeState(s));
  };
}
/** 每个写法走到哪、「藕」那一行的分类、常备品、商店、营养 */
const aliasLook = (s) => canon([LOTUS_NAMES.map(n => [canonicalKey(s, n), canonicalName(s, n)]),
  LOTUS_NAMES.map(n => { const r = ingredientRow(s, n); return [r.key, r.category, r.staple, r.store, r.nutrition, r.aliases]; })]);

test('合并别名（第 21 步）：顺序无关、重复合并结果不变（随机设上 / 拿掉，有两台设备的循环、忘掉、营养）', () => {
  const make = aliasMaker(prng(89));
  let loops = 0;
  for (let k = 0; k < 500; k++) {
    const a = make(), b = make();
    const ab = merged(a, b);
    assert.equal(canon(ab), canon(merged(b, a)), `第 ${k} 组：merge(a,b) ≠ merge(b,a)`);
    assert.equal(canon(merged(ab, a)), canon(ab), `第 ${k} 组：再合并 a 变了`);
    assert.equal(canon(merged(ab, b)), canon(ab), `第 ${k} 组：再合并 b 变了`);
    assert.equal(canon(merged(ab, ab)), canon(ab), `第 ${k} 组：和自己合并变了`);
    // 循环：有一样的 canonical 自己还有 aliasOf（循环里最小的那个）
    if (LOTUS_NAMES.some(n => { const m = memoryOf(ab, canonicalKey(ab, n)); return m && m.aliasOf; })) loops++;
  }
  assert.ok(loops > 5, `随机数据里要有两台设备弄出的循环（只有 ${loops} 组）`);
});

test('合并别名（第 21 步）：三台设备轮流同步会收敛，最多上传 6 次，收敛以后每台设备算出的 canonical、「藕」那一行一样', () => {
  const rnd = prng(97), make = aliasMaker(rnd);
  for (let k = 0; k < 300; k++) {
    const devs = (k % 2 === 0 ? [1000, 2000, 3000] : [undefined, undefined, undefined]).map(c => make(c));
    let remote = null, pushes = 0, quiet = 0, rounds = 0, last = 0;
    while (quiet < 3 && rounds < 300) {
      rounds++;
      const i = quiet > 0 ? (last + 1) % 3 : Math.floor(rnd() * 3);
      last = i;
      const next = remote ? merged(devs[i], remote) : devs[i];
      devs[i] = next;
      if (!remote || canon(next) !== canon(remote)) { remote = next; pushes++; quiet = 0; } else quiet++;
    }
    assert.ok(rounds < 300 && pushes <= 6, `第 ${k} 组：没有收敛或上传了 ${pushes} 次`);
    for (const d of devs) { assert.equal(canon(d), canon(remote), `第 ${k} 组：设备和云端不一样`); assert.equal(aliasLook(d), aliasLook(remote), `第 ${k} 组`); }
  }
});

test('合并别名（第 21 步）：操作和同步穿插着来，先拉过再改的推上去以后和本机的一样（刚设的、刚拿掉的别名不被旧的盖掉），最后收敛', () => {
  const rnd = prng(101), op = aliasOp(rnd);
  for (let k = 0; k < 200; k++) {
    const devs = [0, 1, 2].map(() => ensureSeeds(blankState()));
    let cloud = ensureSeeds(blankState()), at = 1000;
    for (let step = 0; step < 14; step++) {
      const i = Math.floor(rnd() * 3);
      const pulled = rnd() < 0.6;
      if (pulled) devs[i] = merged(devs[i], cloud);
      at += 100;
      op(devs[i], at);
      const mine = aliasLook(devs[i]);
      cloud = devs[i] = merged(devs[i], cloud);
      if (pulled) assert.equal(aliasLook(cloud), mine, `第 ${k} 组第 ${step} 步：刚做的被合并改了`);
    }
    for (let r = 0; r < 2; r++) for (let i = 0; i < 3; i++) cloud = devs[i] = merged(devs[i], cloud);
    for (const d of devs) assert.equal(canon(d), canon(cloud), `第 ${k} 组：没有收敛`);
  }
});

// ---------- 成品图的编辑（第 22 步）：photo 带原图 orig、编辑参数 edit，跟着整条食谱取较新的 ----------
// 编辑参数里有小数（拉直、裁剪框）、会被夹回图里：整理要是不稳（再整理一次又变），合并就不收敛。随机换图、编辑、还原原图、改名字
function photoMaker(rnd) {
  const pickOf = a => a[Math.floor(rnd() * a.length)];
  const seed = ensureSeeds(blankState());
  const id = saveRecipe(seed, null, { name: '红烧肉' }, 1000).id;
  const base = () => ensureSeeds(normalizeState(structuredClone(seed)));
  const SHAS = ['a', 'b', 'c', 'd'].map(c => c.repeat(64));
  const num = (lo, hi) => lo + rnd() * (hi - lo);
  const op = (s, at) => {
    const r = s.data.recipes[id], x = rnd();
    let photo;
    if (x < 0.2) photo = { sha256: pickOf(SHAS), mime: 'image/jpeg', w: 1600, h: 1200, bytes: 300000 };
    else if (x < 0.6) {
      const orig = { sha256: pickOf(SHAS), mime: 'image/jpeg', w: pickOf([1600, 1200, 1067]), h: pickOf([1200, 1600]), bytes: 300000 };
      photo = { sha256: pickOf(SHAS), mime: 'image/jpeg', w: 1200, h: 1200, bytes: 200000, orig,
        edit: { crop: { x: num(-200, 900), y: num(-200, 900), w: num(10, 2000), h: num(10, 2000) }, rotate: pickOf([0, 90, 180, 270, 45]), straighten: num(-20, 20),
          aspect: pickOf(['square', 'free', 'r16x9', 'x']), filter: pickOf(['none', 'mono', 'vintage', '?']), strength: num(-10, 120), adjust: { brightness: num(-150, 150), warmth: num(-50, 50) }, auto: rnd() < 0.3 } };
    } else if (x < 0.8) photo = r.photo && r.photo.orig ? r.photo.orig : null;      // 还原原图（没有原图就删掉图）
    if (x < 0.8) saveRecipe(s, id, { name: r.name, photo }, at);
    else saveRecipe(s, id, { name: pickOf(['红烧肉', '红烧肉（妈妈的）', '东坡肉']) }, at);
    return s;
  };
  return { base, op };
}

test('成品图的编辑：顺序无关、重复合并结果不变、整理两次一样；三台设备穿插着同步会收敛（随机操作）', () => {
  const rnd = prng(73), { base, op } = photoMaker(rnd);
  for (let k = 0; k < 200; k++) {
    const a = base(), b = base();
    let at = 2000;
    for (const s of [a, b]) for (let i = 0, n = 1 + Math.floor(rnd() * 4); i < n; i++) op(s, (at += 100 * (1 + Math.floor(rnd() * 5))));
    for (const s of [a, b]) assert.equal(canon(normalizeState(structuredClone(s))), canon(s), `第 ${k} 组：整理两次不一样`);
    const ab = merged(a, b);
    assert.equal(canon(ab), canon(merged(b, a)), `第 ${k} 组：merge(a,b) ≠ merge(b,a)`);
    assert.equal(canon(merged(ab, a)), canon(ab), `第 ${k} 组：再合并 a 变了`);
    assert.equal(canon(merged(ab, ab)), canon(ab), `第 ${k} 组：和自己合并变了`);
  }
  for (let k = 0; k < 100; k++) {
    const devs = [base(), base(), base()];
    let cloud = devs[0], at = 2000;
    for (let step = 0; step < 10; step++) {
      const i = Math.floor(rnd() * 3);
      if (rnd() < 0.6) op(devs[i], (at += 100)); else cloud = devs[i] = merged(devs[i], cloud);
    }
    for (let r = 0; r < 2; r++) for (let i = 0; i < 3; i++) cloud = devs[i] = merged(devs[i], cloud);
    for (const d of devs) assert.equal(canon(d), canon(cloud), `第 ${k} 组：没有收敛`);
  }
});
