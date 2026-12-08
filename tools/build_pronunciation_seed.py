#!/usr/bin/env python3
"""生成发音词典的静态种子数据。

只在本机开发时运行；运行时只读取生成的 JSON，不依赖 pypinyin。

用法：
    python3 tools/build_pronunciation_seed.py /tmp/ru_allchars.txt

输出（写到 alexandria/app/）：
    pronunciation_homophones.json   拼音 -> 常用同音字
    pronunciation_system.json       系统库种子（常用单读音字 + 本书生僻字）
    pronunciation_pinyin.json       字 -> 读音表，供界面自动补全
    pronunciation_project_ru.json   儒林外史推荐作品词条
"""

import json
import sys
from pathlib import Path

from pypinyin import Style, pinyin

APP_DIR = Path(__file__).resolve().parent.parent / "alexandria" / "app"

# 本书专名/古字的人工读音。系统库会优先使用这里的值。
MANUAL = {
    "蘧": ("qu2", "渠", "本书专名蘧公孙；系统默认 qú"),
    "笏": ("hu4", "户", "朝笏；读 hù"),
    "瞿": ("qu2", "渠", "本书姓氏瞿申夫；读 qú"),
    "䌷": ("chou2", "绸", "同“绸”，红䌷、茧䌷"),
    "䜩": ("yan4", "宴", "同“宴”，䜩集"),
    "䰀": ("wo3", "我", "䰀𩭀，形容发髻"),
    "𩭀": ("duo3", "朵", "䰀𩭀，形容发髻"),
    "𤇹": ("bi4", "毕", "火声，𤇹𤇹烞烞"),
    "𪢮": ("luan2", "栾", "同“圞”，团𪢮"),
    "𫗴": ("zhan1", "沾", "同“饘”，𫗴粥"),
    "𬬻": ("lu2", "炉", "同“鑪/炉”，银𬬻"),
    "𬳽": ("shen1", "申", "同“駪”，蘧𬳽夫"),
}

# 作品库推荐词条：text, pinyin, homophone, note。
# homophone 只替换真正有歧义的字，其余保持原字。
PROJECT_RU = [
    ("蘧公孙", "qu2 gong1 sun1", "渠公孙", "本书人名；蘧读 qú"),
    ("瞿申夫", "qu2 shen1 fu1", "渠申夫", "本书人名；瞿读 qú"),
    ("翟买办", "zhai2 mai3 ban4", "宅买办", "翟作姓读 zhái"),
    ("籥翟", "yue4 di2", "月笛", "古乐舞；翟读 dí"),
    ("莺脰湖", "ying1 dou4 hu2", "莺豆湖", "地名；脰读 dòu"),
    ("张国重", "zhang1 guo2 zhong4", "张国众", "人名；重读 zhòng"),
    ("监生", "jian4 sheng1", "件生", "科举身份；监读 jiàn"),
    ("相公", "xiang4 gong1", "向公", "称谓；相读 xiàng"),
    ("夯", "ben4", "笨", "夯汉、粗夯；本书读 bèn"),
    ("抢地", "qiang1 di4", "枪地", "呼天抢地；抢读 qiāng"),
    ("籥、翟", "yue4 di2", "月、笛", "祭孔乐舞；籥读 yuè，翟读 dí"),
    ("菉豆", "lv4 dou4", "绿豆", "同“绿豆”；菉读 lǜ"),
    # 以下依据网络注音资料 + 原文上下文补充
    ("帖", "tie3", "铁", "帖子的帖；本书多读 tiě"),
    ("帖子", "tie3 zi", "铁子", "帖子读 tiě zi"),
    ("报帖", "bao4 tie3", "报铁", "报帖读 bào tiě"),
    ("请帖", "qing3 tie3", "请铁", "请帖读 qǐng tiě"),
    ("妥帖", "tuo3 tie1", "妥贴", "妥帖读 tuǒ tiē"),
    ("帖著", "tie1 zhe5", "贴著", "遮阳上帖著；帖同“贴”，读 tiē"),
    ("亲家", "qing4 jia1", "庆家", "亲家读 qìng jia"),
    ("长亲", "zhang3 qin1", "掌亲", "长亲读 zhǎng qīn"),
    ("星宿", "xing1 xiu4", "星秀", "星宿读 xīng xiù"),
    ("一宿", "yi1 xiu3", "一朽", "一宿读 yī xiǔ"),
    ("不省人事", "bu4 xing3 ren2 shi4", "不醒人事", "省读 xǐng"),
    ("直裰", "zhi2 duo1", "直多", "直裰读 zhí duō"),
    ("廪生", "lin3 sheng1", "凛生", "廪生读 lǐn shēng"),
    ("衣衾", "yi1 qin1", "衣钦", "衣衾读 yī qīn"),
    ("装奁", "zhuang1 lian2", "装连", "装奁读 zhuāng lián"),
    ("诰命", "gao4 ming4", "告命", "诰命读 gào mìng"),
    ("权厝", "quan2 cuo4", "权错", "权厝读 quán cuò"),
    ("带挈", "dai4 qie4", "带怯", "带挈读 dài qiè"),
    ("腆", "tian3", "舔", "腆著肚子；腆读 tiǎn"),
    ("啐", "cui4", "脆", "啐在脸上；啐读 cuì"),
    ("绾", "wan3", "挽", "自绾头发；绾读 wǎn"),
    ("蒉", "kui4", "愧", "周蒉轩；蒉读 kuì"),
    ("瓒", "zan4", "赞", "娄瓒；瓒读 zàn"),
    ("娄瓒", "lou2 zan4", "娄赞", "娄瓒；瓒读 zàn"),
    ("琫", "beng3", "", "娄琫；琫读 běng，暂无安全同音字"),
    ("旃", "zhan1", "沾", "朕甚悯旃；旃读 zhān"),
    ("尚飨", "shang4 xiang3", "尚享", "尚飨读 shàng xiǎng"),
    ("爨", "cuan4", "篡", "执炊爨之役；爨读 cuàn"),
    ("手槁", "shou3 gao3", "手稿", "手槁同“手稿”，读 shǒu gǎo"),
    ("翟", "zhai2", "宅", "翟作姓读 zhái；籥、翟由词条覆盖"),
    ("戗", "qiang1", "枪", "说戗了；戗读 qiāng（逆、言语冲突）"),
    ("校士", "jiao4 shi4", "较士", "校士即考校士子；校读 jiào"),
    # 回目多音字/地名/官名（网络查证）
    ("立朝", "li4 chao2", "立潮", "立朝=在朝为官；朝读 cháo"),
    ("相府", "xiang4 fu3", "向府", "相府=宰相府；相读 xiàng"),
    ("送丧", "song4 sang1", "送桑", "送丧=送葬；丧读 sāng"),
    ("乐清", "yue4 qing1", "月清", "乐清地名；乐读 yuè"),
    ("重游", "chong2 you2", "虫游", "重游=再次游历；重读 chóng"),
    ("重修", "chong2 xiu1", "虫修", "重修=重新修建；重读 chóng"),
    ("长安", "chang2 an1", "常安", "长安地名；长读 cháng"),
    ("天长", "tian1 chang2", "天常", "天长地名；长读 cháng"),
    ("诸葛", "zhu1 ge3", "朱舸", "诸葛复姓；葛读 gě"),
    ("神乐观", "shen2 yue4 guan4", "神月贯", "南京神乐观；乐读 yuè，观读 guàn"),
    ("礼乐", "li3 yue4", "礼月", "礼乐=礼与音乐；乐读 yuè"),
    ("还家", "huan2 jia1", "环家", "还家=回家；还读 huán"),
    ("逢雠", "feng2 chou2", "逢仇", "雠同仇；读 chóu"),
    ("少卿", "shao4 qing1", "绍卿", "少卿官名；少读 shào"),
    ("少保", "shao4 bao3", "绍保", "少保官名；少读 shào"),
    ("少俊", "shao4 jun4", "绍俊", "少俊=年轻俊才；少读 shào"),
    ("沈", "shen3", "审", "本书沈姓读 shěn"),
    ("押解", "ya1 jie4", "押介", "押解读 yā jiè"),
    ("江都", "jiang1 du1", "江督", "江都地名；都读 dū"),
    ("酋长", "qiu2 zhang3", "酋掌", "酋长；长读 zhǎng"),
    ("弹一曲", "tan2 yi1 qu3", "谈一取", "弹奏一曲；弹读 tán，曲读 qǔ"),
    # 回名专用：只给 Index 注音，同音字留空 → Breeze 不处理
    ("横事", "heng4 shi4", "", "回名；横读 hèng，Breeze 不处理，Index 注音"),
    ("横遭", "heng4 zao1", "", "回名；横读 hèng，Breeze 不处理，Index 注音"),
    ("救难", "jiu4 nan4", "", "回名；难读 nàn，Breeze 不处理，Index 注音"),
    ("丧父", "sang4 fu4", "", "回名；丧读 sàng，Breeze 不处理，Index 注音"),
    ("世好", "shi4 hao3", "", "回名；世好读 shì hǎo（词典有分歧），Breeze 不处理"),
    ("难新郎", "nan2 xin1 lang2", "", "回名；难读 nán，Breeze 不处理，Index 注音"),
    ("少妇", "shao4 fu4", "", "回名；少读 shào，Breeze 不处理，Index 注音"),
]

# 前次 TTS 归一化实际改过的字（chunks.json.bak-ttsnorm 对比得出）。
# 系统库默认只对这些字“生效 + 同音替换”，其余生僻字仅作参考，避免大面积改写。
FOCUS_RARE = set("䌷䜩䰀伕俛倣偢偪冐劄勦咶囮夯姪寔嵚嵺巉帨悧慇懮戗捵掯揝搧摽撚擡敔斲旛柷櫺毌毬烞煖熝珮琫眊瞭砲碁祐箓簷籐籥粧縠绖缾罏罝耑脰腌臜臞舖荽菉蒝蔴薙蛸蟏袨裌襆襕賸趖遯鎗鐹隄靸飏𤇹𩭀𪢮𫗴𬬻𬳽")

COMMON_POLYPHONIC = set("行长重着还都了发差数相监翟乐曾单查解仇朴区华任燕纪盖句过")


def readings(ch):
    """返回 (默认读音, 去重后的全部读音)。"""
    default = pinyin(ch, style=Style.TONE3, heteronym=False, errors="ignore")
    allr = pinyin(ch, style=Style.TONE3, heteronym=True, errors="ignore")
    default = default[0][0] if default and default[0] else ""
    vals = []
    if allr and allr[0]:
        for v in allr[0]:
            v = str(v).strip().lower()
            if v and v not in vals:
                vals.append(v)
    if default and default not in vals:
        vals.insert(0, default)
    return default.lower(), vals


def gb2312_level1():
    out = []
    for hi in range(0xB0, 0xD8):
        for lo in range(0xA1, 0xFF):
            try:
                out.append(bytes([hi, lo]).decode("gb2312"))
            except UnicodeDecodeError:
                pass
    return out


def build_homophones(common):
    """拼音 -> 同音常用字。优先选单读音、笔画少的 GB2312 一级字。"""
    candidates = {}
    for idx, ch in enumerate(common):
        default, allr = readings(ch)
        if not default:
            continue
        for r in allr:
            # 模型对单字通常读默认读音；默认读音与目标一致才算安全同音字
            candidates.setdefault(r, []).append((idx, ch, default == r, len(allr) == 1))
    out = {}
    for r, items in candidates.items():
        safe = [x for x in items if x[2]]
        if not safe:
            continue
        # 默认读音一致优先，其次本身单读音，最后按 GB2312 顺序
        safe.sort(key=lambda x: (not x[3], x[0]))
        out[r] = safe[0][1]
    # 人工修正：确保本书关键读音落到常见字
    out.update({
        "qu2": "渠", "shen1": "申", "zhi2": "直", "hu4": "户",
        "yue4": "月", "dou4": "豆", "chou2": "绸", "yan4": "宴",
        "wo3": "我", "duo3": "朵", "bi4": "毕", "luan2": "栾",
        "zhan1": "沾", "lu2": "炉", "zhai2": "宅", "zhong4": "众",
        "jian4": "件", "xiang4": "向",
    })
    return out


def build_system(book_chars, common, homophones):
    common_set = set(common)
    entries = []
    for ch in sorted(set(book_chars) | common_set):
        if len(ch) != 1:
            continue
        apply = False
        if ch in MANUAL:
            py, homo, note = MANUAL[ch]
            rare = ch not in common_set
            apply = True
        else:
            default, allr = readings(ch)
            if not default:
                continue
            if ch in common_set:
                # 常用多音字不进系统单字库，交给作品词条
                if len(allr) > 1:
                    continue
                rare = False
            else:
                # 生僻字即使 pypinyin 有冷僻异读，也按默认读音收录；
                # 只有实际被 TTS 改过的字默认生效，其余仅参考。
                rare = True
                apply = ch in FOCUS_RARE
            py, homo, note = default, homophones.get(default, ""), ""
            if homo == ch:
                homo = ""
        entries.append({
            "id": "sys_" + ch,
            "text": ch,
            "pinyin": py,
            "homophone": homo,
            "apply": bool(apply),
            "substitute": bool(apply),
            "priority": 0,
            "enabled": True,
            "note": note,
            "source": "system",
        })
    return entries


def build_pinyin_table(book_chars, common, system_entries):
    table = {}
    for ch in sorted(set(book_chars) | set(common) | {e["text"] for e in system_entries}):
        if len(ch) != 1:
            continue
        default, allr = readings(ch)
        if default:
            table[ch] = allr or [default]
    return table


def main():
    src = Path(sys.argv[1]) if len(sys.argv) > 1 else Path("/tmp/ru_allchars.txt")
    book_chars = [ch for ch in src.read_text(encoding="utf-8").strip() if ch.strip()]
    common = gb2312_level1()
    homophones = build_homophones(common)
    system = build_system(book_chars, common, homophones)
    pinyin_table = build_pinyin_table(book_chars, common, system)

    project = []
    for text, py, homo, note in PROJECT_RU:
        project.append({
            "id": "prj_" + text,
            "text": text,
            "pinyin": py,
            "homophone": homo,
            "apply": True,
            "substitute": True,
            "priority": 10,
            "enabled": True,
            "note": note,
            "source": "project",
        })

    APP_DIR.mkdir(parents=True, exist_ok=True)
    (APP_DIR / "pronunciation_homophones.json").write_text(
        json.dumps(homophones, ensure_ascii=False, indent=1, sort_keys=True),
        encoding="utf-8")
    (APP_DIR / "pronunciation_system.json").write_text(
        json.dumps({"version": 1, "entries": system}, ensure_ascii=False, indent=1),
        encoding="utf-8")
    (APP_DIR / "pronunciation_pinyin.json").write_text(
        json.dumps(pinyin_table, ensure_ascii=False, indent=1, sort_keys=True),
        encoding="utf-8")
    (APP_DIR / "pronunciation_project_ru.json").write_text(
        json.dumps({"version": 1, "entries": project}, ensure_ascii=False, indent=1),
        encoding="utf-8")

    print("book chars:", len(set(book_chars)))
    print("system entries:", len(system))
    print("homophones:", len(homophones))
    print("pinyin table:", len(pinyin_table))
    print("project entries:", len(project))


if __name__ == "__main__":
    main()
