// 搜索（#/search）：首页的入口、搜索框、没输入时的说明、找到几样、没找到；2026-12-15 起也搜食谱、食材（组名、「显示全部」）。
// 繁體（台灣）用台灣用語（搜尋、封存……）；动态字段 {x} 三种语言一致（测试会查）。英文单复数：en(一个, 多个)
const en = (one, many) => (v) => (Number(v.n) === 1 ? one : many).replace('{n}', v.n);

export const STRINGS = {
  'zh-Hans': {
    'search.ph': '搜索清单、食谱、食材', 'search.label': '搜索清单里的东西、食谱和食材',
    'search.hint': '清单里的东西（名字和备注）、食谱（名字、食材、标签）、食材（名字和别名）一起搜，简体繁体、大小写都算：搜「鸡蛋」也能找到「雞蛋」。已归档的清单也在里面。',
    'search.found': '找到 {parts}', 'search.nItems': '{n} 样东西', 'search.nRecipes': '{n} 道食谱', 'search.nIngs': '{n} 样食材',
    'search.none': '没有找到「{q}」', 'search.noneHint': '换个写法试试，或者少写几个字。',
    'search.archived': '已归档', 'search.ingsH': '食材的设置', 'search.moreRecipes': '显示全部 {n} 道', 'search.moreIngs': '显示全部 {n} 样',
  },
  'zh-Hant-TW': {
    'search.ph': '搜尋清單、食譜、食材', 'search.label': '搜尋清單裡的東西、食譜和食材',
    'search.hint': '清單裡的東西（名稱和備註）、食譜（名稱、食材、標籤）、食材（名稱和別名）一起搜尋，簡體繁體、大小寫都算：搜「雞蛋」也找得到「鸡蛋」。已封存的清單也包括在內。',
    'search.found': '找到 {parts}', 'search.nItems': '{n} 樣東西', 'search.nRecipes': '{n} 道食譜', 'search.nIngs': '{n} 樣食材',
    'search.none': '找不到「{q}」', 'search.noneHint': '換個寫法試試，或是少打幾個字。',
    'search.archived': '已封存', 'search.ingsH': '食材的設定', 'search.moreRecipes': '顯示全部 {n} 道', 'search.moreIngs': '顯示全部 {n} 項',
  },
  en: {
    'search.ph': 'Search lists, recipes, ingredients', 'search.label': 'Search list items, recipes and ingredients',
    'search.hint': 'Searches list items (names and notes), recipes (names, ingredients, tags) and ingredients (names and other names), ignoring case and Simplified vs. Traditional Chinese (鸡蛋 also finds 雞蛋). Archived lists are included.',
    'search.found': 'Found {parts}', 'search.nItems': en('{n} item', '{n} items'), 'search.nRecipes': en('{n} recipe', '{n} recipes'), 'search.nIngs': en('{n} ingredient', '{n} ingredients'),
    'search.none': 'No results for “{q}”', 'search.noneHint': 'Try a different spelling or fewer words.',
    'search.archived': 'Archived', 'search.ingsH': 'Ingredient Settings', 'search.moreRecipes': en('Show {n} Recipe', 'Show All {n} Recipes'), 'search.moreIngs': en('Show {n} Ingredient', 'Show All {n} Ingredients'),
  },
};
