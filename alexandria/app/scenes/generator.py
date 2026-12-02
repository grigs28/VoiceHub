"""场景卡生成：第一遍拆卡，第二遍逐场生成台词。

不直接读写项目文件；调用方负责保存 part 与最终 script_scenes.json。
"""

import json
import os
import re

from default_prompts import DEFAULT_SYSTEM_PROMPT
from .prompts import SCENE_SYSTEM_PROMPT, SCENE_USER_PROMPT, SCENE_LINE_RULES

__all__ = [
    "clean_json_object",
    "repair_json_object",
    "normalize_scene_cards",
    "public_scene",
    "generate_scene_cards",
    "generate_scene_lines",
    "scene_part_path",
]


def clean_json_object(text):
    """从 LLM 回复中提取第一个完整 JSON 对象。"""
    if not text:
        return None
    text = re.sub(r'<think>[\s\S]*?</think>', '', text)
    text = re.sub(r'<thinking>[\s\S]*?</thinking>', '', text)
    text = re.sub(r'<reflection>[\s\S]*?</reflection>', '', text)
    text = re.sub(r'<reasoning>[\s\S]*?</reasoning>', '', text)
    text = re.sub(r'<think>[\s\S]*$', '', text)
    if "```" in text:
        match = re.search(r'```(?:json)?\s*([\s\S]*?)```', text)
        if match:
            text = match.group(1).strip()
    start = text.find('{')
    if start == -1:
        return None
    depth = 0
    in_string = False
    escape_next = False
    for i, char in enumerate(text[start:], start):
        if escape_next:
            escape_next = False
            continue
        if char == '\\':
            escape_next = True
            continue
        if char == '"' and not escape_next:
            in_string = not in_string
            continue
        if in_string:
            continue
        if char == '{':
            depth += 1
        elif char == '}':
            depth -= 1
            if depth == 0:
                return text[start:i + 1]
    return None


def repair_json_object(json_text):
    """解析场景卡 JSON 对象，容忍尾逗号和轻微格式问题。"""
    if not json_text:
        return None
    candidates = [json_text]
    candidates.append(re.sub(r',\s*([}\]])', r'\1', json_text))
    for candidate in candidates:
        try:
            data = json.loads(candidate)
            if isinstance(data, dict):
                return data
            if isinstance(data, list):
                return {"scenes": data}
        except json.JSONDecodeError:
            continue
    return None


def write_scene_log(chunk_label, text):
    log_dir = os.path.join(os.path.dirname(__file__), "..", "logs")
    try:
        os.makedirs(log_dir, exist_ok=True)
        with open(os.path.join(log_dir, "llm_responses.log"), "a", encoding="utf-8") as lf:
            lf.write(f"\n{'=' * 80}\nSCENE {chunk_label}\n{'─' * 80}\n{text}\n{'=' * 80}\n")
    except OSError:
        pass


def normalize_scene_cards(data, chapter_idx, chapter_title, text):
    """校验场景卡并把 source_start/source_end 定位成原文范围。"""
    raw_scenes = data.get("scenes") if isinstance(data, dict) else None
    if not isinstance(raw_scenes, list) or not raw_scenes:
        return None
    scenes = []
    cursor = 0
    for pos, raw in enumerate(raw_scenes, 1):
        if not isinstance(raw, dict):
            continue
        raw_no = str(raw.get("no") or pos).strip()
        safe_no = re.sub(r'[^0-9A-Za-z_-]+', '', raw_no) or str(pos)
        start_anchor = str(raw.get("source_start") or "").strip()
        end_anchor = str(raw.get("source_end") or "").strip()
        if not start_anchor or not end_anchor:
            print(f"  场景卡缺少原文锚点，回退整章生成：第 {raw_no} 场")
            return None
        start = text.find(start_anchor, cursor)
        if start < 0 and len(start_anchor) > 6:
            start = text.find(start_anchor[:8], cursor)
        end_at = text.find(end_anchor, start if start >= 0 else cursor)
        if start < 0 or end_at < 0:
            print(f"  场景卡锚点无法定位，回退整章生成：第 {raw_no} 场")
            return None
        end = end_at + len(end_anchor)
        if end <= start:
            print(f"  场景范围无效，回退整章生成：第 {raw_no} 场")
            return None
        scene = {
            "id": f"ch{chapter_idx:03d}-s{safe_no.zfill(2)}",
            "chapter": chapter_idx,
            "chapter_title": chapter_title,
            "no": raw_no,
            "title": str(raw.get("title") or f"第 {raw_no} 场").strip(),
            "location": str(raw.get("location") or "").strip(),
            "time": str(raw.get("time") or "").strip(),
            "type": "桥" if str(raw.get("type") or "").strip() == "桥" else "戏",
            "function": str(raw.get("function") or "").strip(),
            "hook": str(raw.get("hook") or "").strip(),
            "bridge_mode": raw.get("bridge_mode") if raw.get("bridge_mode") in ("narration", "montage", "cut") else None,
            "target_seconds": int(raw.get("target_seconds") or 0) or None,
            "characters": [str(c) for c in (raw.get("characters") or []) if str(c).strip()],
            "source_start": start_anchor,
            "source_end": end_anchor,
            "source_start_offset": start,
            "source_end_offset": end,
            "sfx": [s for s in (raw.get("sfx") or []) if isinstance(s, dict)],
            "_source": text[start:end],
        }
        scenes.append(scene)
        cursor = end
    if not scenes:
        return None
    _fill_scene_gaps(scenes, text)
    # 至少覆盖整章的大部分内容，避免模型只拆出开头几场
    covered = sum(len(s["_source"]) for s in scenes)
    if len(text) > 200 and covered < len(text) * 0.5:
        print(f"  场景卡覆盖原文不足（{covered}/{len(text)} 字），回退整章生成")
        return None
    return scenes


def _fill_scene_gaps(scenes, text):
    """把场景锚点之间的漏段并入相邻场景，避免逐场生成时丢原文。"""
    if not scenes:
        return
    cursor = 0
    for idx, scene in enumerate(scenes):
        start = scene["source_start_offset"]
        end = scene["source_end_offset"]
        if start > cursor:
            gap = text[cursor:start]
            if gap.strip():
                if idx == 0:
                    scene["_source"] = gap + scene["_source"]
                    scene["source_start_offset"] = cursor
                    scene["source_start"] = gap.strip()[:20]
                else:
                    prev = scenes[idx - 1]
                    prev["_source"] = prev["_source"] + gap
                    prev["source_end_offset"] = start
                    prev["source_end"] = gap.strip()[-20:]
        cursor = max(cursor, end)
    if cursor < len(text):
        tail = text[cursor:]
        if tail.strip():
            last = scenes[-1]
            last["_source"] = last["_source"] + tail
            last["source_end_offset"] = len(text)
            last["source_end"] = tail.strip()[-20:]


def public_scene(scene):
    return {k: v for k, v in scene.items() if not k.startswith("_")}


def generate_scene_cards(client, model_name, text, chapter_idx, chapter_title,
                         cast_names, previous_scenes, max_tokens, temperature,
                         top_p=0.8, top_k=0, min_p=0, presence_penalty=0.0,
                         banned_tokens=None):
    """第一遍：把一章拆成场景卡。失败返回 None，由调用方回退整章生成。"""
    context_parts = [f"(Current chapter: {chapter_title})"]
    if cast_names:
        context_parts.append("Characters in this book: " + ", ".join(cast_names))
    if previous_scenes:
        context_parts.append("Previous scenes ended with:")
        for sc in previous_scenes[-3:]:
            context_parts.append(json.dumps(
                {k: sc.get(k) for k in ("no", "title", "type", "hook")},
                ensure_ascii=False))
    context = "\n".join(context_parts)
    user_prompt = SCENE_USER_PROMPT.format(context=context, chunk=text)

    # deepseek-flash 等推理模型的 reasoning 会占用 completion 额度；
    # 场景卡输出较长，4096 经常在 reasoning 阶段就被截断，正文为空。
    scene_max_tokens = max(16384, min(int(max_tokens or 32768), 32768))
    for attempt in range(3):
        try:
            response = client.chat.completions.create(
                model=model_name,
                messages=[
                    {"role": "system", "content": SCENE_SYSTEM_PROMPT},
                    {"role": "user", "content": user_prompt},
                ],
                temperature=max(0.1, temperature - 0.2 * attempt),
                top_p=top_p,
                presence_penalty=presence_penalty,
                max_tokens=scene_max_tokens,
                extra_body={
                    k: v for k, v in {
                        "top_k": top_k if top_k else None,
                        "min_p": min_p if min_p else None,
                        "banned_tokens": banned_tokens if banned_tokens else None,
                    }.items() if v is not None
                },
            )
            choice = response.choices[0]
            raw = (choice.message.content or "").strip()
            finish_reason = getattr(choice, "finish_reason", "?")
            reasoning = getattr(choice.message, "reasoning_content", None) or ""
            write_scene_log(
                f"cards {chapter_title} attempt {attempt + 1} "
                f"finish={finish_reason} content={len(raw)} reasoning={len(reasoning)}",
                raw)
            if not raw:
                print(f"  场景卡响应为空（finish={finish_reason}，"
                      f"reasoning={len(reasoning)} 字，max_tokens={scene_max_tokens}）")
                continue
            data = repair_json_object(clean_json_object(raw))
            if not data:
                print(f"  场景卡 JSON 解析失败（第 {attempt + 1} 次）")
                continue
            scenes = normalize_scene_cards(data, chapter_idx, chapter_title, text)
            if scenes:
                return scenes
        except Exception as e:
            print(f"  场景卡生成出错（第 {attempt + 1} 次）：{e}")
    return None


def generate_scene_lines(process_chunk, client, model_name, scene, chapter_title,
                         previous_entries, system_prompt, user_prompt_template,
                         max_tokens, temperature, top_p=0.8, top_k=0, min_p=0,
                         presence_penalty=0.0, banned_tokens=None):
    """第二遍：只针对一场生成台词。失败返回空列表。"""
    line_system = (system_prompt or DEFAULT_SYSTEM_PROMPT)
    if SCENE_LINE_RULES not in line_system:
        line_system += SCENE_LINE_RULES
    label = (f"(Current chapter: {chapter_title} / Scene {scene.get('no')} "
             f"{scene.get('title')} / type={scene.get('type')})")
    got = process_chunk(
        client, model_name, scene["_source"], 1, 1,
        previous_entries=previous_entries or None,
        system_prompt=line_system,
        user_prompt_template=user_prompt_template,
        max_tokens=max_tokens,
        temperature=temperature,
        top_p=top_p,
        top_k=top_k,
        min_p=min_p,
        presence_penalty=presence_penalty,
        banned_tokens=banned_tokens,
        context_label=label,
    )
    entries = []
    for entry in got or []:
        if not isinstance(entry, dict) or "text" not in entry:
            continue
        entry["scene_id"] = scene["id"]
        entries.append(entry)
    return entries


def scene_part_path(scene_parts_dir, index):
    return os.path.join(scene_parts_dir, f"chapter_{int(index):05d}.json")
