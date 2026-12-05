# -*- coding: utf-8 -*-
"""故事单元提示词：全书基线 + 故事单元补充 + 章级补充。

设计原则：
- 全书基线（config.prompts）负责格式、保真、讽刺基调与 NARRATOR 锁定；
- 故事单元只补充人物、关系、情境与表演要点，不得改变旁白基调；
- 章级补充只用于过渡章/特殊章，不重复人物表。
"""
import json
import os

STORY_ARCS_FILENAME = "story_arcs.json"
DEFAULT_NARRATOR = {
    "lock": True,
    "instruct": "平静、克制、略带冷意的叙述。",
    "title_instruct": "平稳叙述章节标题",
}


def default_doc():
    return {
        "version": 1,
        "narrator": dict(DEFAULT_NARRATOR),
        "arcs": [],
        "chapter_prompts": {},
        "speaker_aliases": {},
    }


def load_doc(path):
    if not path or not os.path.exists(path):
        return default_doc()
    try:
        with open(path, "r", encoding="utf-8") as f:
            data = json.load(f)
    except (OSError, ValueError):
        return default_doc()
    return normalize_doc(data)


def normalize_doc(data):
    doc = default_doc()
    if isinstance(data, dict):
        doc["version"] = int(data.get("version") or 1)
        narrator = data.get("narrator")
        if isinstance(narrator, dict):
            doc["narrator"].update({
                "lock": bool(narrator.get("lock", True)),
                "instruct": str(narrator.get("instruct") or DEFAULT_NARRATOR["instruct"]),
                "title_instruct": str(narrator.get("title_instruct") or DEFAULT_NARRATOR["title_instruct"]),
            })
        arcs = data.get("arcs")
        if isinstance(arcs, list):
            doc["arcs"] = [normalize_arc(a) for a in arcs if isinstance(a, dict)]
        chapter_prompts = data.get("chapter_prompts")
        if isinstance(chapter_prompts, dict):
            doc["chapter_prompts"] = {
                str(k): str(v) for k, v in chapter_prompts.items() if str(v).strip()
            }
        aliases = data.get("speaker_aliases")
        if isinstance(aliases, dict):
            cleaned = {}
            for key, value in aliases.items():
                key = str(key or "").strip()
                value = str(value or "").strip()
                if key and value and key != value:
                    cleaned[key] = value
            doc["speaker_aliases"] = cleaned
    return doc


def normalize_arc(arc):
    prompts = arc.get("prompts") if isinstance(arc.get("prompts"), dict) else {}
    chapters = []
    for value in arc.get("chapters") or []:
        try:
            chapters.append(int(value))
        except (TypeError, ValueError):
            continue
    arcs_id = str(arc.get("id") or "").strip()
    name = str(arc.get("name") or "").strip()
    return {
        "id": arcs_id or name or "arc",
        "name": name or arcs_id or "未命名故事",
        "chapters": sorted(set(chapters)),
        "prompts": {
            "system_append": str(prompts.get("system_append") or ""),
            "user_append": str(prompts.get("user_append") or ""),
            "review_append": str(prompts.get("review_append") or ""),
            "persona_append": str(prompts.get("persona_append") or ""),
        },
    }


def save_doc(path, data):
    doc = normalize_doc(data)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(doc, f, indent=2, ensure_ascii=False)
    os.replace(tmp, path)
    return doc


def arc_for_chapter(doc, index):
    try:
        idx = int(index)
    except (TypeError, ValueError):
        return None
    for arc in (doc or {}).get("arcs") or []:
        if idx in (arc.get("chapters") or []):
            return arc
    return None


def chapter_prompt(doc, index):
    return ((doc or {}).get("chapter_prompts") or {}).get(str(index), "")


def _format_chapters(chapters):
    if not chapters:
        return ""
    chunks = []
    start = prev = chapters[0]
    for n in chapters[1:]:
        if n == prev + 1:
            prev = n
            continue
        chunks.append(str(start) if start == prev else f"{start}-{prev}")
        start = prev = n
    chunks.append(str(start) if start == prev else f"{start}-{prev}")
    return "、".join(chunks)


def narrator_block(doc):
    narrator = (doc or {}).get("narrator") or {}
    if not narrator.get("lock", True):
        return ""
    instruct = narrator.get("instruct") or DEFAULT_NARRATOR["instruct"]
    title_instruct = narrator.get("title_instruct") or DEFAULT_NARRATOR["title_instruct"]
    return (
        "【全书旁白锁定（最高优先级）】\n"
        f"- 所有 speaker 为 NARRATOR 的条目，instruct 必须严格写成「{instruct}」。\n"
        f"- 章节标题条目使用「{title_instruct}」。\n"
        "- 不得按故事、章或情绪改变旁白 instruct；旁白始终是同一人声、同一克制基调。\n"
        "- 不得给旁白添加人物化的表演、评价或解释。"
    )


def arc_block(arc, doc=None):
    if not arc:
        return ""
    name = arc.get("name") or arc.get("id") or "本故事"
    chapters = _format_chapters(arc.get("chapters") or [])
    head = f"【本故事单元：{name}"
    if chapters:
        head += f"（第 {chapters} 章）"
    head += "】"
    body = (arc.get("prompts") or {}).get("system_append") or ""
    tail = ("本节只补充本故事的人物与情境，不得改变全书旁白基调和整体风格；"
            "不得添加原文没有的人物、情节或评价。")
    return "\n".join(part for part in (head, body.strip(), tail) if part)


def chapter_block(prompt):
    text = (prompt or "").strip()
    if not text:
        return ""
    return "【本章补充】\n" + text


def reminder_block(doc):
    narrator = (doc or {}).get("narrator") or {}
    if not narrator.get("lock", True):
        return "【关键约束提醒】对白逐字；不写场景；不添加原文没有的内容。"
    instruct = narrator.get("instruct") or DEFAULT_NARRATOR["instruct"]
    return (
        "【关键约束提醒】"
        f"旁白 instruct 固定为「{instruct}」；对白逐字；不写场景；不添加原文没有的内容。"
    )


def alias_block(doc):
    aliases = (doc or {}).get("speaker_aliases") or {}
    if not aliases:
        return ""
    lines = [f"- {alias} → {canonical}" for alias, canonical in aliases.items()]
    return (
        "【角色名统一（必须遵守）】\n"
        "同一人物只使用一个规范名，不要用身份、排行或昵称代替：\n"
        + "\n".join(lines)
        + "\n每个条目的 speaker 只能有一个人名；不要写「甲、乙」「那两人」这类合并标签。"
    )


def normalize_speakers(entries, doc):
    """按 speaker_aliases 统一角色名。"""
    aliases = (doc or {}).get("speaker_aliases") or {}
    if not aliases:
        return entries
    for entry in entries or []:
        speaker = str(entry.get("speaker") or "").strip()
        canonical = aliases.get(speaker)
        if canonical:
            entry["speaker"] = canonical
    return entries


def compose_system(base_system, doc, arc, chapter_prompt_text, is_scene=False):
    parts = [base_system.rstrip()]
    narrator = narrator_block(doc)
    if narrator and not is_scene:
        parts.append(narrator)
    alias = alias_block(doc)
    if alias:
        parts.append(alias)
    arc_text = arc_block(arc, doc)
    if arc_text:
        parts.append(arc_text)
    ch_text = chapter_block(chapter_prompt_text)
    if ch_text:
        parts.append(ch_text)
    parts.append(reminder_block(doc))
    return "\n\n".join(p for p in parts if p)


def compose_user(base_user, doc, arc, chapter_prompt_text):
    extra = []
    arc_user = ((arc or {}).get("prompts") or {}).get("user_append") or ""
    if arc_user.strip():
        extra.append("【本故事声音与人物】\n" + arc_user.strip())
    ch_text = chapter_block(chapter_prompt_text)
    if ch_text:
        extra.append(ch_text)
    if not extra:
        return base_user
    block = "\n\n".join(extra)
    if "{chunk}" in base_user:
        return base_user.replace("\n\n源文本：\n{chunk}",
                                 "\n\n" + block + "\n\n源文本：\n{chunk}")
    if "源文本：" in base_user:
        return base_user.replace("源文本：", block + "\n\n源文本：", 1)
    return base_user.rstrip() + "\n\n" + block


def compose_review_system(base_system, doc, chapter_indices):
    arcs = []
    seen = set()
    for idx in chapter_indices or []:
        arc = arc_for_chapter(doc, idx)
        if arc and arc.get("id") not in seen:
            seen.add(arc.get("id"))
            arcs.append(arc)
    parts = [base_system.rstrip()]
    if len(arcs) == 1:
        arc = arcs[0]
        text = ((arc.get("prompts") or {}).get("review_append") or "").strip()
        if text:
            parts.append(f"【本故事复查重点：{arc.get('name') or arc.get('id')}】\n{text}")
    elif arcs:
        lines = []
        for arc in arcs:
            text = ((arc.get("prompts") or {}).get("review_append") or "").strip()
            if text:
                lines.append(f"- {arc.get('name') or arc.get('id')}：{text}")
        if lines:
            parts.append("【本批涉及故事的复查重点】\n" + "\n".join(lines))
    narrator = narrator_block(doc)
    if narrator:
        parts.append(narrator)
    alias = alias_block(doc)
    if alias:
        parts.append(alias)
    parts.append("【多播说话人规则】每个条目的 speaker 只能有一个人名；"
                 "遇到「甲、乙」「那两人」等合并标签时，按对白归属拆成独立条目；"
                 "不要用身份泛称代替具体人物。")
    return "\n\n".join(p for p in parts if p)


def compose_persona_system(base_system, doc, arc_list, include_narrator=False):
    parts = [base_system.rstrip()]
    seen = set()
    for arc in arc_list or []:
        if not arc or arc.get("id") in seen:
            continue
        seen.add(arc.get("id"))
        text = ((arc.get("prompts") or {}).get("persona_append") or "").strip()
        if text:
            parts.append(f"【本故事音色重点：{arc.get('name') or arc.get('id')}】\n{text}")
    if include_narrator:
        narrator = narrator_block(doc)
        if narrator:
            parts.append(narrator)
    return "\n\n".join(p for p in parts if p)


def enforce_narrator(entries, doc, title_texts=None):
    """把 NARRATOR 条目的 instruct 锁定为全书模板。"""
    narrator = (doc or {}).get("narrator") or {}
    if not narrator.get("lock", True):
        return entries
    instruct = narrator.get("instruct") or DEFAULT_NARRATOR["instruct"]
    title_instruct = narrator.get("title_instruct") or DEFAULT_NARRATOR["title_instruct"]
    titles = set(title_texts or [])
    for entry in entries or []:
        if str(entry.get("speaker") or "").strip().upper() != "NARRATOR":
            continue
        text = str(entry.get("text") or "").strip()
        chapter_title = str(entry.get("chapter_title") or "").strip()
        entry["instruct"] = title_instruct if (text in titles or (text and text == chapter_title)) else instruct
    return entries
