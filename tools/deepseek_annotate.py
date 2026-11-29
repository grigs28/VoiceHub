#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把第8-9章 + 标注规范发给 DeepSeek，生成对照标注 CSV。"""
import json
import os
import re
import urllib.request

SRC = "/opt/vLLM/ImageHub/upload/御兽从零分开始.txt"
DST = "/opt/vLLM/ImageHub/upload/御兽从零分开始_第8-9章_有声剧标注_deepseek.csv"
START, END = 1006, 1198
KEY = os.environ["DEEPSEEK_KEY"]
URL = "https://api.deepseek.com/v1/chat/completions"

SPEC = """你是中文有声剧的标注助手。把小说文本切成逐句标注，输出 CSV（表头固定）：
行号,文本,轨,情绪,声线参数,音效prompt,停顿时长ms

轨的取值只有：旁白 / 乔桑 / 心声 / 牙宝 / 胖家鸠 / 漠尾狐 / 系统 / 章节标题
规则：
1. 引号“”内的对白按说话人归属；这两章人类对白基本全是女主乔桑。宠兽只说叫声（如“牙！”“牙牙！”“鸠。”“漠！！”），归到对应宠兽，文本保留叫声原文。
2. 心声：乔桑的第一人称吐槽/心理活动（短句、感叹、反问），与叙述区分开。
3. 纯归属语（例如“乔桑道。”“她说。”）不单独成行，并入上一条对白。
4. 情节里的技能音效写进音效prompt（如 火之牙=fire fang 火花+咬合；猛撞=撞击+扬尘；翼斩=翼刃破空；空气利刃=锋利的空气切割；尾巴=尾巴缠绕），没有就留空。
5. 情绪取值：平静/轻松/紧张/高燃/吐槽/低落/沉默。
6. 声线参数用简短中文描述即可（旁白=青年女声稳定1.0x；乔桑=少女声线清亮1.05x尾音下压；心声=近耳-3dB 1.1x带气音；牙宝=幼犬短吠；胖家鸠=鸟类短鸣；漠尾狐=狐类低鸣）。
7. 停顿时长：宠兽叫声300，心声150，感叹/战斗200，普通旁白220，章节标题600。
8. 章节标题行：轨=章节标题，停顿时长600。
只输出 CSV 正文（第一行是表头），不要代码块标记，不要任何解释。行号从1连续编号。
"""


def load_text():
    raw = open(SRC, "rb").read().decode("gb18030", errors="replace")
    lines = raw.replace("\r\n", "\n").split("\n")[START - 1:END]
    out = []
    for ln in lines:
        s = re.sub(r"^[\s　]+", "", ln).rstrip()
        if s:
            out.append(s)
    return "\n".join(out)


def call(text):
    body = {
        "model": "deepseek-flash",
        "messages": [
            {"role": "system", "content": SPEC},
            {"role": "user", "content": "请标注下面这本小说的第8、9章：\n\n" + text},
        ],
        "temperature": 0.2,
        "max_tokens": 60000,
        "reasoning_effort": "low",
    }
    req = urllib.request.Request(
        URL, data=json.dumps(body).encode(),
        headers={"Content-Type": "application/json",
                 "Authorization": f"Bearer {KEY}"})
    with urllib.request.urlopen(req, timeout=900) as r:
        d = json.loads(r.read())
    return d["choices"][0]["message"]["content"], d.get("usage", {})


def strip_fence(s):
    s = s.strip()
    s = re.sub(r"^```[a-zA-Z]*\n", "", s)
    s = re.sub(r"\n```$", "", s)
    return s.strip()


def main():
    text = load_text()
    print("输入字符数:", len(text))
    out, usage = call(text)
    csv_text = strip_fence(out)
    open(DST, "w", encoding="utf-8-sig").write(csv_text + "\n")
    print("已写入:", DST)
    print("用量:", usage)
    print("行数:", len(csv_text.splitlines()))


if __name__ == "__main__":
    main()
