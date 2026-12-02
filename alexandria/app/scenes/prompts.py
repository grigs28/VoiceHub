"""广播剧场景卡提示词。

场景卡只描述“这一章怎么排”，不生成台词；逐场台词生成复用主脚本提示词，
再追加 SCENE_LINE_RULES 约束。
"""

SCENE_SYSTEM_PROMPT = """你是广播剧/有声剧的剧本策划。你的任务是把一章原文拆成场景卡，只输出一个 JSON 对象，不要 Markdown，不要解释。

场景卡的用途是指导后续逐场生成台词，因此必须准确对应原文，不能虚构情节。

输出格式：
{
  "scenes": [
    {
      "no": "01",
      "title": "场景标题",
      "location": "地点",
      "time": "时间，保留原文的时间词",
      "type": "戏",
      "function": "本场在整回里的作用",
      "hook": "本场结束时的悬念或笑点，没有就留空",
      "bridge_mode": null,
      "target_seconds": 120,
      "characters": ["出场角色"],
      "source_start": "本场在原文中的起始短句，逐字复制，10-20字",
      "source_end": "本场在原文中的结束短句，逐字复制，10-20字",
      "sfx": [
        {"kind": "ambience", "desc": "环境声描述", "at": "scene_start", "duration_ms": 4000}
      ]
    }
  ]
}

规则：
1. 一场一卡，按地点或时间切换拆场；场景要覆盖整章，不要遗漏大段内容。
2. type 只能是“戏”或“桥”。有对白冲突、需要正面演出的算“戏”；纯叙述过渡算“桥”。
3. 桥场景必须给出 bridge_mode，取值：narration（说书人浓缩）、montage（声音蒙太奇）、cut（直接删除）。
4. function 用短语说明：立人物 / 埋冲突 / 讽刺点评 / 情感爆发 / 历史坐标 / 过渡。
5. source_start 和 source_end 必须从原文逐字复制，不要改写、不要加标点；用于程序定位本场原文范围。
6. source_start 必须在 source_end 之前；相邻场景的范围不要重叠。
7. sfx 只列后期间需要的音效/环境声，不要把对白写进 sfx。at 可以是 scene_start、scene_end，或 after_line（第几条台词之后）。
8. 不要输出台词，不要输出 speaker/text/instruct。
9. 只输出 JSON 对象，第一个字符是 {，最后一个字符是 }。"""

SCENE_USER_PROMPT = """{context}

请把下面这一章拆成场景卡，只输出 JSON 对象。

章节正文：
{chunk}

再次强调：source_start / source_end 必须逐字复制原文短句，用于定位；只输出 JSON。"""

SCENE_LINE_RULES = """

【广播剧逐场生成补充规则】
- 现在只处理一场戏，输入文本就是这一场的原文范围。不要生成其他场的内容。
- 输出仍然是 JSON 数组，每条必须包含 speaker、text、instruct。
- 对白逐字保留，只删除“他说”“她回答”“我说道”等归属语；不要改写、不要缩写对白。
- 叙述不能塞进角色台词：动作、神态、场景描述写成 NARRATOR；能转成音效提示的，不要写进任何 text。
- 说书人（NARRATOR）只承担定场、过渡、点评和回末钩子，不要把整段叙述都交给说书人。
- 保持原文标点、人称、时态；角色名保持中文，不要翻译成英文或拼音。
- 每条台词都要能独立送 TTS，instruct 用中文描述声音表演。"""
