# 生成「存到 PickNest」捷径（未签名的 WFWorkflow plist；用法：python3 -I tools/build-shortcut.py 输出.shortcut，签名见 README「开发检查」）。公开文件里不放任何令牌：设定（JSON：repo、token）在安装时由导入问题填进第 0 个「文本」动作。
# 只用参数格式稳定的老动作（文本、词典、替换、正则以外的都避开新版改成 App Intents 的拆分 / 合并文本、匹配文本），不靠系统语言的类型名分辨图和字：
#   字：把分享进来的整个放进「文本」（链接就是网址本身，不去打开网页）；图：分享里没有链接时才「从输入中获取图像」（有链接时它会把网页上的图都拿来）
import plistlib, uuid, sys

OBJ = '￼'
def U(): return str(uuid.uuid4()).upper()
def var(name): return {'Type': 'Variable', 'VariableName': name}
def out(u, name): return {'Type': 'ActionOutput', 'OutputUUID': u, 'OutputName': name}
INPUT = {'Type': 'ExtensionInput'}
def att(v): return {'Value': v, 'WFSerializationType': 'WFTextTokenAttachment'}
def tok(*parts):
    s, rng = '', {}
    for p in parts:
        if isinstance(p, str): s += p
        else:
            rng['{%d, 1}' % (len(s.encode('utf-16-le')) // 2)] = p   # 位置按 UTF-16 算
            s += OBJ
    v = {'string': s}
    if rng: v['attachmentsByRange'] = rng
    return {'Value': v, 'WFSerializationType': 'WFTextTokenString'}
def cond(v, code, **extra): return dict(WFCondition=code, WFInput={'Type': 'Variable', 'Variable': att(v)}, **extra)
def dict_field(pairs):
    return {'Value': {'WFDictionaryFieldValueItems': [{'WFItemType': 0, 'WFKey': tok(k), 'WFValue': tok(*v)} for k, v in pairs]},
            'WFSerializationType': 'WFDictionaryFieldValue'}
def A(ident, **params): return {'WFWorkflowActionIdentifier': 'is.workflow.actions.' + ident, 'WFWorkflowActionParameters': params}
HAS, EMPTY = 100, 101                      # 「有任何值」「没有任何值」

acts = []; add = acts.append
# 0 设定（安装时贴进来：{"app":"picknest","repo":"…","token":"…"}）
u_cfg = U(); add(A('gettext', UUID=u_cfg, WFTextActionText=''))
u_dict = U(); add(A('detect.dictionary', UUID=u_dict, WFInput=att(out(u_cfg, 'Text'))))
u_repo = U(); add(A('getvalueforkey', UUID=u_repo, WFInput=att(out(u_dict, 'Dictionary')), WFDictionaryKey='repo', WFGetDictionaryValueType='Value'))
add(A('setvariable', WFVariableName='Repo', WFInput=att(out(u_repo, 'Dictionary Value'))))
u_tok = U(); add(A('getvalueforkey', UUID=u_tok, WFInput=att(out(u_dict, 'Dictionary')), WFDictionaryKey='token', WFGetDictionaryValueType='Value'))
add(A('setvariable', WFVariableName='Token', WFInput=att(out(u_tok, 'Dictionary Value'))))
g = U()
add(A('conditional', GroupingIdentifier=g, WFControlFlowMode=0, **cond(var('Token'), EMPTY)))
add(A('alert', WFAlertActionTitle='PickNest', WFAlertActionMessage=tok('設定碼不對：在 PickNest「設定 → 分享到 PickNest」重新複製設定碼，刪掉這個捷徑再重新加入一次。'), WFAlertActionCancelButtonShown=False))
add(A('exit'))
add(A('conditional', GroupingIdentifier=g, WFControlFlowMode=2))
# 编号：ISO 8601（公历、ASCII 数字、带时区：不受 12 小时制、民国纪年、语言影响）→ 去掉冒号、+ 换成 p → 2026-12-11T093005p0800-482
u_date = U(); add(A('format.date', UUID=u_date, WFDate=tok({'Type': 'CurrentDate'}), WFDateFormatStyle='ISO 8601', WFISO8601IncludeTime=True))
u_r1 = U(); add(A('text.replace', UUID=u_r1, WFInput=tok(out(u_date, 'Formatted Date')), WFReplaceTextFind=':', WFReplaceTextReplace='', WFReplaceTextRegularExpression=False))
u_r2 = U(); add(A('text.replace', UUID=u_r2, WFInput=tok(out(u_r1, 'Updated Text')), WFReplaceTextFind='+', WFReplaceTextReplace='p', WFReplaceTextRegularExpression=False))
u_rand = U(); add(A('number.random', UUID=u_rand, WFRandomNumberMinimum=100, WFRandomNumberMaximum=999))
u_id = U(); add(A('gettext', UUID=u_id, WFTextActionText=tok(out(u_r2, 'Updated Text'), '-', out(u_rand, 'Random Number'))))
add(A('setvariable', WFVariableName='ShareID', WFInput=att(out(u_id, 'Text'))))

HEADERS = [('Authorization', ['Bearer ', var('Token')]), ('Accept', ['application/vnd.github+json'])]
def upload(name_parts, content_uuid):
    u_put = U()
    add(A('downloadurl', UUID=u_put, WFURL=tok('https://api.github.com/repos/', var('Repo'), '/contents/inbox/', *name_parts),
          WFHTTPMethod='PUT', ShowHeaders=True, WFHTTPHeaders=dict_field(HEADERS), WFHTTPBodyType='JSON',
          WFJSONValues=dict_field([('message', ['PickNest']), ('content', [out(content_uuid, 'Base64 Encoded')])])))
    u_commit = U(); add(A('getvalueforkey', UUID=u_commit, WFInput=att(out(u_put, 'Contents of URL')), WFDictionaryKey='commit', WFGetDictionaryValueType='Value'))
    gg = U()
    add(A('conditional', GroupingIdentifier=gg, WFControlFlowMode=0, **cond(out(u_commit, 'Dictionary Value'), EMPTY)))
    u_msg = U(); add(A('getvalueforkey', UUID=u_msg, WFInput=att(out(u_put, 'Contents of URL')), WFDictionaryKey='message', WFGetDictionaryValueType='Value'))
    add(A('alert', WFAlertActionTitle='沒存上 PickNest', WFAlertActionMessage=tok(out(u_msg, 'Dictionary Value')), WFAlertActionCancelButtonShown=False))
    add(A('exit'))
    add(A('conditional', GroupingIdentifier=gg, WFControlFlowMode=2))

# 字（链接也在里面）：分享进来的整个当成文本；只有图的时候这里是图的名字，App 会去掉只有文件名的行
u_txt = U(); add(A('gettext', UUID=u_txt, WFTextActionText=tok(INPUT)))
g = U()
add(A('conditional', GroupingIdentifier=g, WFControlFlowMode=0, **cond(out(u_txt, 'Text'), HAS)))
u_b64 = U(); add(A('base64encode', UUID=u_b64, WFInput=att(out(u_txt, 'Text')), WFEncodeMode='Encode', WFBase64LineBreakMode='None'))
upload([var('ShareID'), '.txt'], u_b64)
add(A('conditional', GroupingIdentifier=g, WFControlFlowMode=2))
# 图：分享里没有链接时才取（有链接时「从输入中获取图像」会把网页上的图都拿来）；长边缩到 1600 → JPEG（不带地点）→ base64
# 「从输入中获取 URL」要的是文本形式的输入（给附件的话编辑器里是淡色的「输入」，等于没给，会拿上一个动作的输出）
u_urls = U(); add(A('detect.link', UUID=u_urls, WFInput=tok(INPUT)))
g = U()
add(A('conditional', GroupingIdentifier=g, WFControlFlowMode=0, **cond(out(u_urls, 'URLs'), EMPTY)))
u_imgs = U(); add(A('detect.images', UUID=u_imgs, WFInput=att(INPUT)))
g2 = U()
add(A('repeat.each', GroupingIdentifier=g2, WFControlFlowMode=0, WFInput=att(out(u_imgs, 'Images'))))
u_rs = U(); add(A('image.resize', UUID=u_rs, WFImage=att(var('Repeat Item')), WFImageResizeKey='Longest Edge', WFImageResizeLength='1600'))
u_cv = U(); add(A('image.convert', UUID=u_cv, WFInput=att(out(u_rs, 'Resized Image')), WFImageFormat='JPEG', WFImageCompressionQuality=0.85, WFImagePreserveMetadata=False))
u_b64i = U(); add(A('base64encode', UUID=u_b64i, WFInput=att(out(u_cv, 'Converted Image')), WFEncodeMode='Encode', WFBase64LineBreakMode='None'))
upload([var('ShareID'), '-', var('Repeat Index'), '.jpg'], u_b64i)
add(A('repeat.each', GroupingIdentifier=g2, WFControlFlowMode=2))
add(A('conditional', GroupingIdentifier=g, WFControlFlowMode=2))
add(A('notification', WFNotificationActionTitle='PickNest', WFNotificationActionBody='已存到收件匣'))

wf = {
  'WFWorkflowActions': acts,
  'WFWorkflowClientVersion': '2302.0.4',
  'WFWorkflowMinimumClientVersion': 900,
  'WFWorkflowMinimumClientVersionString': '900',
  'WFWorkflowIcon': {'WFWorkflowIconStartColor': 463140863, 'WFWorkflowIconGlyphNumber': 59511},
  'WFWorkflowImportQuestions': [{'ActionIndex': 0, 'Category': 'Parameter', 'DefaultValue': '', 'ParameterKey': 'WFTextActionText',
                                 'Text': '貼上 PickNest「設定 → 分享到 PickNest」裡複製的設定碼'}],
  'WFWorkflowInputContentItemClasses': ['WFImageContentItem', 'WFPhotoMediaContentItem', 'WFStringContentItem', 'WFURLContentItem'],
  'WFWorkflowTypes': ['ActionExtension'],
  'WFWorkflowHasShortcutInputVariables': True,
  'WFWorkflowOutputContentItemClasses': [],
}
with open(sys.argv[1], 'wb') as f: plistlib.dump(wf, f, fmt=plistlib.FMT_BINARY)
print(len(acts), 'actions')
