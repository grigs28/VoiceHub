#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把《御兽从零分开始》第8-9章转成有声剧标注 CSV。

输出列：行号,文本,轨,情绪,声线参数,音效prompt,停顿时长ms
轨：旁白 / 乔桑 / 心声 / 牙宝 / 胖家鸠 / 漠尾狐 / 系统 / 章节标题
"""
import csv
import re

SRC = "/opt/vLLM/ImageHub/upload/御兽从零分开始.txt"
DST = "/opt/vLLM/ImageHub/upload/御兽从零分开始_第8-9章_有声剧标注.csv"
START, END = 1006, 1198          # 第8章起始行 ~ 第9章结束（第10章前）

VOICE = {
    "旁白": "青年女声·干净稳定·叙述感·1.0x·句间220ms",
    "乔桑": "少女声线15岁·清亮中低·1.05x·咬字干脆·尾音下压",
    "心声": "近耳·音量-3dB·1.1x·带气音·句尾收快",
    "牙宝": "幼犬短吠Ya·明亮·战斗时升调",
    "胖家鸠": "鸟类短鸣鸠·轻快",
    "漠尾狐": "狐类低鸣漠·冷冽",
    "系统": "中性电子声·平静·1.05x·音量-12dB",
}
SFX = [
    ("火之牙", "fire fang: 120ms tooth-scrape spark + compact bite"),
    ("烈焰冲锋", "hot air pressure burst + doppler pass"),
    ("猛撞", "body slam impact + dust puff"),
    ("翼斩", "wing blade whoosh, dry and sharp"),
    ("空气利刃", "air blade cut, directional"),
    ("尾巴", "tail wrap, soft constrict"),
    ("跳", "light clawed jump"),
    ("跑", "clawed steps, quick"),
]
BEAST = [("牙", "牙宝"), ("鸠", "胖家鸠"), ("漠", "漠尾狐")]
CN_NUM = {"8": "第8章", "9": "第9章"}


def emotion(text, track):
    if re.search(r"(使用|猛撞|火之牙|翼斩|利刃|冲|躲开|捆住|战斗|对战)", text):
        return "高燃"
    if re.search(r"(惊|慌|急|快躲|危险|受伤)", text):
        return "紧张"
    if re.search(r"(笑|高兴|开心|好吃|舒服|乖)", text):
        return "轻松"
    if re.search(r"(哭|委屈|难过|受伤)", text):
        return "低落"
    if track == "心声":
        return "吐槽"
    return "平静"


def sfx_for(text):
    for k, v in SFX:
        if k in text:
            return v
    return ""


def pause_for(text, track):
    if track in ("牙宝", "胖家鸠", "漠尾狐"):
        return 300
    if track == "心声":
        return 150
    if text.rstrip().endswith(("！", "?", "？")) or "高燃" == emotion(text, track):
        return 200
    return 220


def split_line(line):
    """把一行拆成 [(片段, 是否对白), ...]"""
    out = []
    for part in re.split(r"(“[^”]*”)", line):
        part = part.strip()
        if not part:
            continue
        if part.startswith("“") and part.endswith("”"):
            out.append((part[1:-1].strip(), True))
        else:
            out.append((part, False))
    return out


def beast_speaker(text):
    t = text.strip()
    if len(t) <= 6 and not re.search(r"[一-鿿]{2,}[一-鿿]", t):
        for prefix, name in BEAST:
            if t.startswith(prefix):
                return name
    return None


def main():
    raw = open(SRC, "rb").read().decode("gb18030", errors="replace")
    lines = raw.replace("\r\n", "\n").split("\n")[START - 1:END]

    rows = []
    for line in lines:
        s = re.sub(r"^[\s　]+", "", line).strip()
        if not s:
            continue
        if s.startswith("【") and s.endswith("】"):
            rows.append([s, "系统", "平静", VOICE["系统"], "", 300])
            continue
        if re.match(r"^第\d+章", s):
            rows.append([s, "章节标题", "平静", "—", "", 600])
            continue
        for frag, is_dialog in split_line(s):
            if is_dialog:
                beast = beast_speaker(frag)
                if beast:
                    rows.append([frag, beast, emotion(frag, beast), VOICE[beast],
                                 sfx_for(frag), 300])
                    continue
                # 对白默认是乔桑；纯符号（“……”）归为停顿
                if not re.search(r"[一-鿿A-Za-z0-9]", frag):
                    rows.append([frag, "乔桑", "沉默", VOICE["乔桑"], "", 800])
                    continue
                rows.append([frag, "乔桑", emotion(frag, "乔桑"), VOICE["乔桑"],
                             sfx_for(frag), pause_for(frag, "乔桑")])
            else:
                # 纯归属语（乔桑道。/她说。）直接并入上一条，不单独成行
                if re.fullmatch(r"[^“”]{0,8}(道|说|说道|问道|答道|笑道|喊道|嘟囔道|解释道)。?", frag):
                    continue
                mm = re.match(r"^(?P<a>.+?)[，,](?P<b>(?:乔桑|她).{0,8}(?:不由感慨|心里|心中|心想|暗道|默默想)[。！？…]?)$", frag)
                if mm:
                    rows.append([mm.group("a").strip("，,"), "心声", "吐槽",
                                 VOICE["心声"], sfx_for(frag), 150])
                    rows.append([mm.group("b"), "旁白", "平静", VOICE["旁白"], "", 220])
                    continue
                other_subj = bool(re.match(r"^(火牙狗|漠尾狐|胖家鸠|徐铃岚|叶湘婷|妈妈|班主任|方思思|白云淼|金非凡)", frag))
                if (not other_subj and len(frag) <= 40
                        and (re.search(r"(心想|暗道|心里|内心|不由感慨|忍不住想|默默想|心中)", frag)
                        or (len(frag) <= 40 and frag.rstrip().endswith(("！", "？", "…"))
                            and re.search(r"(我|咱|谁|难道|岂|这不|真|太|居然|竟然)", frag)
                            and not re.search(r"(他|她|乔桑)(说|道)", frag)))):
                    rows.append([frag, "心声", "吐槽", VOICE["心声"],
                                 sfx_for(frag), 150])
                else:
                    rows.append([frag, "旁白", emotion(frag, "旁白"), VOICE["旁白"],
                                 sfx_for(frag), pause_for(frag, "旁白")])

    with open(DST, "w", encoding="utf-8-sig", newline="") as f:
        w = csv.writer(f)
        w.writerow(["行号", "文本", "轨", "情绪", "声线参数", "音效prompt", "停顿时长ms"])
        for i, r in enumerate(rows, 1):
            w.writerow([i] + r)
    print(f"已生成 {DST}，共 {len(rows)} 行")
    from collections import Counter
    print("轨分布：", dict(Counter(r[1] for r in rows)))


if __name__ == "__main__":
    main()
