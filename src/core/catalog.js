// @ts-check
// 内置的常见食材对照：新加的东西没有记住的分类时，按名字猜一个（牛奶 → 蛋奶、苹果 → 蔬果）。只给食材清单用，分错了改一次就记住了（memory）。
// 键都写成 normName 的样子（简体、小写）：繁体的输入折成简体后就对得上；台湾的叫法（凤梨、马铃薯、优格、洋芋片……）另外列了。
// 匹配：先看整个名字；名字里有「冻干 / freeze-dried」的是零食；有「冷冻 / 速冻 / frozen」的、「冻」加上一样对照表里的东西（冻虾仁、冻豆腐）
// 是冷冻（「冷冻草莓」不是蔬果；光看「冻」开头会把冻顶乌龙茶、冻柠茶也算成冷冻）；再找名字里包含的最长的键
// （中文至少两个字：单字的「盐」「葱」只认整个名字；英文按整个词，复数也算），一样长取靠后的：中文英文都是后面的词说了算（「猪肉水饺」是水饺）。
import { normName } from './store.js';
import { own, isObj } from './util.js';

/** 分类（预置分类的 sys）→ 名字 @type {Record<string, string[]>} */
const NAMES = {
  produce: [
    '苹果', '香蕉', '橙子', '橘子', '柠檬', '青柠', '莱姆', '葡萄', '草莓', '蓝莓', '西瓜', '梨', '桃子', '芒果', '菠萝', '凤梨', '牛油果', '酪梨',
    '猕猴桃', '奇异果', '樱桃', '车厘子', '番茄', '西红柿', '黄瓜', '土豆', '马铃薯', '红薯', '地瓜', '洋葱', '大蒜', '蒜', '姜', '葱', '小葱',
    '胡萝卜', '萝卜', '西兰花', '花椰菜', '菜花', '菠菜', '生菜', '白菜', '大白菜', '卷心菜', '包菜', '高丽菜', '青椒', '甜椒', '辣椒', '茄子',
    '芹菜', '蘑菇', '香菇', '金针菇', '豆芽', '玉米', '南瓜', '香菜', '韭菜', '青菜', '油麦菜', '空心菜', '四季豆', '豆角', '山药', '莲藕',
    '冬瓜', '丝瓜', '苦瓜', '豆腐',
    // 第 20 步补的：营养表认得、对照表认不出的常见食材（藕、芋头、娃娃菜……；小米辣要比「小米」长才不会分到粮油）
    '藕', '藕片', '芋头', '芋艿', '竹笋', '春笋', '冬笋', '笋尖', '娃娃菜', '上海青', '油菜', '青江菜', '菜心', '西芹', '香芹', '芫荽',
    '香葱', '青葱', '葱花', '葱段', '葱白', '大葱', '京葱', '红葱头', '蒜苗', '青蒜', '蒜头', '蒜瓣', '蒜末', '蒜蓉', '生姜', '老姜', '嫩姜',
    '姜片', '姜丝', '姜末', '小米辣', '尖椒', '朝天椒', '杭椒', '线椒', '螺丝椒', '彩椒', '红椒', '柿子椒', '青瓜', '番薯', '紫薯', '山芋',
    '淮山', '西葫芦', '佛手瓜', '西蓝花', '花菜', '芥兰', '芥蓝', '茼蒿', '苋菜', '甘蓝', '紫甘蓝', '包心菜', '羽衣甘蓝', '秋葵', '芦笋',
    '豌豆', '荷兰豆', '甜豆', '扁豆', '豇豆', '蚕豆', '毛豆', '甜菜根', '牛蒡', '荸荠', '马蹄', '银芽', '平菇', '杏鲍菇', '蟹味菇', '白玉菇',
    '鸿喜菇', '口蘑', '冬菇', '花菇', '茴香', '苦菊', '芝麻菜', '香茅', '罗勒', '九层塔', '鳄梨', '豆干', '香干', '豆泡',
    '橙', '脐橙', '柳丁', '柳橙', '桔子', '柑橘', '沃柑', '提子', '青提', '红提', '树莓', '覆盆子', '黑莓', '哈密瓜', '甜瓜', '香瓜',
    '桃', '水蜜桃', '黄桃', '油桃', '李子', '柚子', '西柚', '石榴', '柿子', '木瓜', '榴莲', '百香果', '无花果', '荔枝', '龙眼', '金桔',
    '枇杷', '杨桃', '芭乐', '番石榴', '山竹', '雪梨', '鸭梨', '红富士',
    'apple', 'banana', 'orange', 'lemon', 'lime', 'grape', 'strawberry', 'blueberry', 'raspberry', 'watermelon', 'pear', 'peach', 'mango',
    'pineapple', 'avocado', 'kiwi', 'cherry', 'tomato', 'cucumber', 'potato', 'sweet potato', 'onion', 'green onion', 'scallion', 'garlic',
    'ginger', 'carrot', 'broccoli', 'cauliflower', 'spinach', 'lettuce', 'kale', 'cabbage', 'napa cabbage', 'bok choy', 'bell pepper',
    'eggplant', 'celery', 'mushroom', 'corn', 'zucchini', 'pumpkin', 'cilantro', 'green beans', 'tofu',
  ],
  meat: [
    '肉', '猪肉', '五花肉', '排骨', '牛肉', '肥牛', '牛排', '羊肉', '鸡肉', '鸡腿', '鸡翅', '鸡胸肉', '鸭', '培根', '火腿', '香肠', '肉末', '绞肉',
    '鱼', '三文鱼', '鲑鱼', '鳕鱼', '鲈鱼', '带鱼', '虾', '虾仁', '螃蟹', '蛤蜊', '扇贝', '鱿鱼',
    // 第 20 步补的
    '里脊', '里脊肉', '肋排', '小排', '猪蹄', '猪脚', '猪肝', '猪肚', '肥肠', '大肠', '猪耳', '猪舌', '腊肉', '咸肉', '梅花肉', '前腿肉',
    '后腿肉', '瘦肉', '肉馅', '肉片', '肉丝', '猪排', '大排', '午餐肉', '牛腩', '牛腱', '牛腱子', '牛里脊', '牛柳', '牛小排', '牛肚', '毛肚',
    '牛百叶', '牛舌', '羊排', '羊腿', '鸡胸', '琵琶腿', '鸡中翅', '翅中', '翅根', '鸡块', '鸡丁', '整鸡', '三黄鸡', '乌鸡', '土鸡', '鸡爪',
    '凤爪', '鸡胗', '鸡肝', '鸭肉', '鸭子', '烤鸭', '鹅肉', '鹌鹑', '乳鸽', '鸽子', '火鸡', '鲜虾', '大虾', '基围虾', '明虾', '对虾', '墨鱼',
    '乌贼', '花枝', '章鱼', '八爪鱼', '鳝鱼', '黄鳝', '鲅鱼', '罗非鱼', '鲤鱼', '鲫鱼', '草鱼', '鲢鱼', '鱼头', '黄花鱼', '黄鱼', '金枪鱼',
    '鲭鱼', '沙丁鱼', '鳗鱼', '龙利鱼', '巴沙鱼', '鲳鱼', '大闸蟹', '蟹肉', '龙虾', '小龙虾', '花蛤', '生蚝', '牡蛎', '青口', '贻贝', '鲍鱼',
    '带子', '鲜贝', '蟹棒',
    'pork', 'pork belly', 'ribs', 'beef', 'ground beef', 'steak', 'lamb', 'chicken', 'chicken breast', 'chicken thighs', 'chicken wings',
    'turkey', 'bacon', 'ham', 'sausage', 'fish', 'salmon', 'tuna', 'cod', 'shrimp', 'crab', 'scallop',
  ],
  dairy: [
    '牛奶', '鲜奶', '酸奶', '优格', '优酪乳', '鸡蛋', '蛋', '黄油', '奶油', '奶酪', '芝士', '起司', '淡奶油', '豆浆', '燕麦奶',
    // 第 20 步补的（鹌鹑蛋要比「鹌鹑」长才不会分到肉类）
    '蛋液', '蛋黄', '鸭蛋', '咸鸭蛋', '咸蛋', '皮蛋', '松花蛋', '鹌鹑蛋', '脱脂奶', '奶粉', '炼乳', '炼奶', '淡奶', '乳酪', '切达', '马苏里拉', '帕玛森',
    'milk', 'oat milk', 'almond milk', 'soy milk', 'chocolate milk', 'egg', 'butter', 'cheese', 'cream cheese', 'sour cream', 'heavy cream',
    'yogurt', 'half and half',
  ],
  bakery: [
    '面包', '吐司', '贝果', '馒头', '包子', '花卷', '蛋糕', '牛角包', '可颂', '法棍', '面包糠',
    'bread', 'bagel', 'croissant', 'baguette', 'muffin', 'tortilla', 'buns', 'cake',
  ],
  frozen: [
    '冻饺子', '饺子', '水饺', '汤圆', '馄饨', '鱼丸', '冰淇淋', '雪糕', '冰块', '薯条',
    '冰激凌',
    'dumplings', 'ice cream', 'ice', 'frozen pizza', 'fries',
  ],
  pantry: [
    '大米', '米', '面条', '挂面', '方便面', '泡面', '意大利面', '意面', '面粉', '燕麦', '麦片', '谷片', '食用油', '油', '橄榄油', '花生油',
    '罐头', '红豆', '绿豆', '黄豆', '糯米', '小米', '粉丝', '米粉', '年糕', '木耳', '紫菜', '蜂蜜', '高汤', '鸡蛋面',
    // 第 20 步补的（玉米油、土豆淀粉、红薯粉要比「玉米」「土豆」「红薯」长）
    '糙米', '粳米', '江米', '大麦', '薏米', '薏仁', '藜麦', '荞麦', '小麦粉', '全麦粉', '淀粉', '生粉', '玉米淀粉', '土豆淀粉', '红薯粉',
    '木薯粉', '杏仁粉', '西米', '粉条', '宽粉', '河粉', '米线', '荞麦面', '通心粉', '意粉', '云吞皮', '饺子皮', '馄饨皮', '春卷皮', '赤小豆', '黑豆',
    '芸豆', '鹰嘴豆', '豆沙', '腐竹', '大豆', '芝麻', '白芝麻', '黑芝麻', '红枣', '枸杞', '莲子', '桂圆干', '海带', '昆布', '裙带菜', '银耳',
    '酵母', '泡打粉', '小苏打', '可可粉', '吉利丁', '椰浆', '植物油', '色拉油', '菜籽油', '葵花籽油', '玉米油', '猪油', '椰子油',
    'rice', 'noodles', 'ramen', 'pasta', 'spaghetti', 'flour', 'oats', 'oatmeal', 'cereal', 'olive oil', 'vegetable oil', 'beans',
    'canned tomatoes', 'broth', 'chicken broth', 'honey', 'coconut milk',
  ],
  condiments: [
    '生抽', '老抽', '酱油', '醋', '香醋', '陈醋', '米醋', '蚝油', '料酒', '盐', '糖', '白糖', '冰糖', '红糖', '胡椒粉', '辣椒酱', '老干妈',
    '辣椒油', '辣椒粉', '番茄酱', '蛋黄酱', '美乃滋', '沙拉酱', '芥末', '豆瓣酱', '芝麻酱', '花生酱', '果酱', '香油', '芝麻油', '麻油', '花椒', '八角', '鸡精',
    '味精', '咖喱', '咖哩', '火锅底料',
    // 第 20 步补的（干辣椒、红椒粉、小茴香要比「辣椒」「红椒」「茴香」长）
    '黄酒', '绍兴酒', '花雕酒', '米酒', '白醋', '黑醋', '鱼露', '海鲜酱', '甜面酱', '照烧酱', '烧烤酱', '叉烧酱', '蒜蓉辣酱', '剁椒', '豆豉',
    '腐乳', '味噌', '郫县豆瓣', '孜然', '桂皮', '肉桂', '香叶', '丁香', '大料', '姜黄', '白胡椒', '黑胡椒', '胡椒', '五香粉', '十三香', '鸡粉',
    '浓汤宝', '耗油', '白砂糖', '砂糖', '黑糖', '糖粉', '枫糖浆', '麦芽糖', '干辣椒', '辣椒面', '红椒粉', '小茴香',
    '八角茴香', '茴香籽', '小茴香籽', '芫荽籽',   // 香料：要比「茴香」「芫荽」（菜）长
    'soy sauce', 'vinegar', 'rice vinegar', 'oyster sauce', 'salt', 'sugar', 'black pepper', 'ketchup', 'mayo', 'mayonnaise', 'mustard',
    'hot sauce', 'sriracha', 'peanut butter', 'jam', 'sesame oil', 'curry', 'salsa', 'dressing', 'bbq sauce', 'cooking wine',
  ],
  snacks: [
    '薯片', '洋芋片', '饼干', '巧克力', '糖果', '坚果', '花生', '瓜子', '爆米花', '牛肉干', '果冻', '海苔', '辣条', '果汁', '可乐', '汽水',
    '雪碧', '矿泉水', '水', '气泡水', '啤酒', '红酒', '葡萄酒', '咖啡', '茶叶', '茶', '奶茶', '乌龙茶', '绿茶', '红茶', '柠檬茶', '柠茶', '奶糖',
    // 第 20 步补的
    '葡萄干', '提子干', '核桃', '杏仁', '腰果', '开心果', '松子', '栗子', '板栗', '榛子', '夏威夷果', '碧根果', '葵花籽',
    '冰糖雪梨',   // 瓶装的饮料：不是「冰糖」，也不是「雪梨」
    'chips', 'cookies', 'crackers', 'chocolate', 'candy', 'nuts', 'almonds', 'popcorn', 'pretzels', 'jerky', 'juice', 'orange juice',
    'apple juice', 'soda', 'coke', 'water', 'sparkling water', 'beer', 'wine', 'coffee', 'tea', 'granola bars',
  ],
  household: [
    '洗洁精', '洗碗块', '洗衣液', '洗衣粉', '洗衣球', '柔顺剂', '漂白水', '卫生纸', '纸巾', '面纸', '抽纸', '厨房纸', '垃圾袋', '保鲜膜',
    '保鲜袋', '锡纸', '铝箔纸', '洗发水', '洗发精', '护发素', '沐浴露', '沐浴乳', '牙膏', '牙刷', '牙线', '洗手液', '肥皂', '湿巾', '湿纸巾',
    '电池', '海绵', '卫生巾',
    'dish soap', 'dishwasher pods', 'laundry detergent', 'fabric softener', 'bleach', 'toilet paper', 'paper towels', 'tissues',
    'trash bags', 'plastic wrap', 'aluminum foil', 'ziploc bags', 'shampoo', 'conditioner', 'body wash', 'toothpaste', 'toothbrush',
    'floss', 'hand soap', 'soap', 'wipes', 'batteries', 'sponge',
  ],
};
// 名字里有这几个词就是冷冻：比别的键都优先（「冷冻草莓」「frozen strawberries」不该归到蔬果）
const FROZEN = ['冷冻', '速冻', 'frozen'];
// 冻干的多是零食（冻干草莓、冻干咖啡），比冷冻、比名字里的「草莓」都优先
const FREEZE_DRIED = ['冻干', 'freeze-dried', 'freeze dried'];

/** normName 后的名字 → 分类的 sys @type {Map<string, string>} */
export const CATALOG = new Map();
for (const [sys, names] of Object.entries(NAMES)) for (const n of names) CATALOG.set(n, sys);

const CJK = /[㐀-鿿豈-﫿]/;
const esc = (/** @type {string} */ s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** 英文的键按整个词找，复数也算（berry → berries、tomato → tomatoes） @param {string} k */
const wordRe = k => new RegExp('(?:^|[^a-z0-9])(' + (k.endsWith('y') ? esc(k.slice(0, -1)) + '(?:y|ies)' : esc(k) + '(?:s|es)?') + ')(?=$|[^a-z0-9])', 'g');
/** 能拿来在名字里找的键：中文至少两个字，英文全部；[键, 分类, 找它的办法] @type {[string, string, RegExp | null][]} */
const KEYS = [...CATALOG].filter(([k]) => !CJK.test(k) || k.length >= 2).map(([k, sys]) => [k, sys, CJK.test(k) ? null : wordRe(k)]);

/** 键在名字里最后一次出现的结束位置；没有 → -1 @param {string} name @param {string} k @param {RegExp | null} re */
function lastEnd(name, k, re) {
  if (!re) { const i = name.lastIndexOf(k); return i < 0 ? -1 : i + k.length; }
  let end = -1;
  re.lastIndex = 0;
  for (let m = re.exec(name); m; m = re.exec(name)) end = m.index + m[0].length;
  return end;
}

// 名字里有这几个词就是罐头（粮油干货）：比名字里的「金枪鱼」「黄桃」优先（第 20 步补了「金枪鱼」以后「金枪鱼罐头」不该跑到肉类）
const CANNED = ['罐头'];
// 中文名字的最后一个字说了这是什么：「蒜蓉酱」是酱、「苹果醋」是醋、「核桃油」是油、「杏仁奶」是奶、「柚子茶」是茶、「胡椒饼」「蛋黄酥」「芋头糕」「豆沙包」是点心。
// 只在对上的键没到名字最后时才按它（「蒜蓉」「柚子」「蛋黄」只是它的味道、馅）；一个键也没对上的不猜（「书包」不是点心）
/** @type {Map<string, string>} */
const SUFFIX = new Map([['酱', 'condiments'], ['醋', 'condiments'], ['油', 'pantry'], ['奶', 'dairy'], ['茶', 'snacks'], ['饼', 'bakery'], ['酥', 'bakery'], ['糕', 'bakery'], ['包', 'bakery']]);

/** 名字是不是对照表里的一样东西（整个名字一样）。parse.js 用它别把「2 包子」拆成「2 包 / 子」 @param {unknown} name */
export const isCatalogName = name => CATALOG.has(normName(name));

/** 按名字猜分类的 sys（不看 state）；猜不出 → null @param {unknown} name @returns {string | null} */
export function catalogSys(name) {
  const key = normName(name);
  if (!key) return null;
  const exact = CATALOG.get(key);
  if (exact) return exact;
  const has = (/** @type {string} */ k) => lastEnd(key, k, CJK.test(k) ? null : wordRe(k)) >= 0;
  if (FREEZE_DRIED.some(has)) return 'snacks';
  // 「冻」开头只在后面整个是一样吃的时才算（冻虾仁、冻肉）；冻奶茶、冻柠茶是冰饮料，冻顶乌龙是茶名
  const rest = key.startsWith('冻') ? CATALOG.get(key.slice(1).trim()) : null;
  if ((rest && rest !== 'snacks') || FROZEN.some(has)) return 'frozen';
  if (CANNED.some(has)) return 'pantry';
  let best = null, bestLen = 0, bestEnd = -1;
  for (const [k, sys, re] of KEYS) {
    const end = lastEnd(key, k, re);
    if (end < 0) continue;
    if (k.length > bestLen || (k.length === bestLen && end > bestEnd)) { best = sys; bestLen = k.length; bestEnd = end; }
  }
  const tail = best && bestEnd < key.length && CJK.test(key) ? SUFFIX.get(key[key.length - 1]) : undefined;
  // 调料做的油（花椒油、芥末油）还是调料，不算食用油
  return tail && !(tail === 'pantry' && best === 'condiments') ? tail : best;
}

/**
 * 新加的东西用哪个分类（只给食材清单）：对照表猜出的预置分类还在（没删除、不是只给一般清单用的）才用，不然 → null
 * @param {import('./store.js').State} state @param {unknown} name @param {string} [kind] 清单的类型
 * @returns {string | null}
 */
export function catalogCategory(state, name, kind = 'grocery') {
  if (kind !== 'grocery') return null;
  const sys = catalogSys(name);
  if (!sys) return null;
  const cat = own(isObj(state && state.data) ? state.data.categories : null, 'c_' + sys);
  return cat && !cat.deleted && cat.kind !== 'general' ? cat.id : null;
}
