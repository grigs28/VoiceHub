import os
import sys
import json
import re
import argparse
import time
from openai import OpenAI
from default_prompts import DEFAULT_SYSTEM_PROMPT, DEFAULT_USER_PROMPT
from scenes.generator import (generate_scene_cards, generate_scene_lines,
                               public_scene, scene_part_path)
from story_arcs import (
    load_doc as load_story_arcs,
    compose_system as compose_arc_system,
    compose_user as compose_arc_user,
    arc_for_chapter,
    chapter_prompt as arc_chapter_prompt,
    enforce_narrator,
    normalize_speakers,
)

# Cap for single-speaker mode: entries at this size pass through
# group_into_chunks (MAX_CHUNK_CHARS=500) as-is without further splitting.
SINGLE_SPEAKER_MAX_CHARS = 500
# 章节标题读完后、正文开始前的停顿（毫秒）
TITLE_PAUSE_AFTER_MS = 800

def clean_json_string(text):
    """Clean and extract valid JSON array from LLM response."""
    # Remove thinking tags (various formats used by different models)
    # GLM, DeepSeek, Qwen, etc. use different thinking tag formats
    text = re.sub(r'<think>[\s\S]*?</think>', '', text)
    text = re.sub(r'<thinking>[\s\S]*?</thinking>', '', text)
    text = re.sub(r'<reflection>[\s\S]*?</reflection>', '', text)
    text = re.sub(r'<reasoning>[\s\S]*?</reasoning>', '', text)
    # Handle unclosed thinking tags (model started thinking but didn't close)
    text = re.sub(r'<think>[\s\S]*$', '', text)
    text = re.sub(r'<thinking>[\s\S]*$', '', text)

    # Remove markdown code blocks
    if "```" in text:
        # Find content between ```json and ``` or just ``` and ```
        match = re.search(r'```(?:json)?\s*([\s\S]*?)```', text)
        if match:
            text = match.group(1).strip()

    # Find the JSON array - match from first [ to its closing ]
    # Use a bracket counter to find the correct closing bracket
    start = text.find('[')
    if start == -1:
        return None

    bracket_count = 0
    end = -1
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
        if char == '[':
            bracket_count += 1
        elif char == ']':
            bracket_count -= 1
            if bracket_count == 0:
                end = i + 1
                break

    if end == -1:
        # No closing bracket found, try to salvage
        last_complete = text.rfind('},')
        if last_complete > start:
            return text[start:last_complete+1] + ']'
        return None

    json_text = text[start:end]

    # Clean control characters inside strings (common LLM issue)
    # Replace literal newlines/tabs inside JSON strings with escaped versions
    def fix_control_chars(match):
        s = match.group(0)
        # Replace unescaped control characters
        s = s.replace('\n', '\\n')
        s = s.replace('\r', '\\r')
        s = s.replace('\t', '\\t')
        return s

    # Fix control characters inside string values
    json_text = re.sub(r'"[^"\\]*(?:\\.[^"\\]*)*"', fix_control_chars, json_text)

    return json_text


def repair_json_array(json_text):
    """Attempt to repair common JSON array issues from LLM output."""
    if not json_text:
        return None

    def _filter_entries(lst):
        """Keep only dict entries; LLMs sometimes emit bare strings in the array."""
        filtered = [e for e in lst if isinstance(e, dict)]
        if len(filtered) < len(lst):
            print(f"  Warning: Dropped {len(lst) - len(filtered)} non-object entries from LLM JSON array")
        return filtered if filtered else None

    # Try parsing as-is first
    try:
        result = json.loads(json_text)
        if isinstance(result, list):
            return _filter_entries(result)
    except json.JSONDecodeError:
        pass

    # Fix 1: Add missing commas between objects (}\s*{" -> },\n{")
    fixed = re.sub(r'\}\s*\{', '},\n{', json_text)
    try:
        result = json.loads(fixed)
        if isinstance(result, list):
            return _filter_entries(result)
    except json.JSONDecodeError:
        pass

    # Fix 2: Remove trailing commas before ]
    fixed = re.sub(r',\s*\]', ']', fixed)
    try:
        result = json.loads(fixed)
        if isinstance(result, list):
            return _filter_entries(result)
    except json.JSONDecodeError:
        pass

    # Fix 3: Try to extract individual entries and rebuild
    entries = []
    # Match individual JSON objects
    pattern = r'\{\s*"speaker"\s*:\s*"[^"]*"\s*,\s*"text"\s*:\s*"(?:[^"\\]|\\.)*"\s*,\s*"instruct"\s*:\s*"(?:[^"\\]|\\.)*"\s*\}'
    matches = re.findall(pattern, json_text, re.DOTALL)

    for match in matches:
        try:
            entry = json.loads(match)
            entries.append(entry)
        except json.JSONDecodeError:
            continue

    if entries:
        return entries

    # Fix 4: Last resort - find last complete entry and truncate
    last_complete = json_text.rfind('},')
    if last_complete > 0:
        try:
            truncated = json_text[:last_complete+1] + ']'
            # Ensure it starts with [
            if not truncated.strip().startswith('['):
                truncated = '[' + truncated
            result = json.loads(truncated)
            if isinstance(result, list):
                return _filter_entries(result)
        except json.JSONDecodeError:
            pass

    return None

def salvage_json_entries(json_text):
    """Last resort: extract individual valid entries with regex."""
    entries = []
    # Match individual JSON objects with speaker, text, instruct fields
    pattern = r'\{\s*"speaker"\s*:\s*"([^"]*)"\s*,\s*"text"\s*:\s*"((?:[^"\\]|\\.)*)"\s*,\s*"instruct"\s*:\s*"((?:[^"\\]|\\.)*)"\s*\}'
    matches = re.finditer(pattern, json_text, re.DOTALL)

    for match in matches:
        try:
            entry = {
                "speaker": match.group(1),
                "text": match.group(2).replace('\\"', '"').replace('\\n', '\n'),
                "instruct": match.group(3).replace('\\"', '"').replace('\\n', '\n')
            }
            entries.append(entry)
        except Exception:
            continue

    return entries if entries else None


def fix_mojibake(text):
    """Fix common mojibake characters resulting from CP1252-as-UTF8."""
    replacements = {
        'â€™': ''',  # Right single quote
        'â€˜': ''',  # Left single quote
        'â€œ': '"',  # Left double quote
        'â€\x9d': '"', # Right double quote
        'â€?': '"', # Sometimes ? if undefined
        'â€"': '—',  # Em dash
        'â€"': '–',  # En dash
        'â€¦': '…',  # Ellipsis
    }

    for bad, good in replacements.items():
        text = text.replace(bad, good)

    return text

def _split_sentences(text):
    """按中英文句末标点切分，保留标点。"""
    parts = re.split(r'(?<=[。！？!?；;…])', text)
    return [p for p in parts if p]


def _hard_split(text, max_size):
    """无标点的超长文本：优先在逗号/空格处硬切，保证不超过 max_size。"""
    out = []
    while len(text) > max_size:
        cut = max(text.rfind("，", 0, max_size),
                  text.rfind(",", 0, max_size),
                  text.rfind("、", 0, max_size),
                  text.rfind(" ", 0, max_size))
        cut = cut + 1 if cut >= max_size // 2 else max_size
        out.append(text[:cut])
        text = text[cut:]
    if text:
        out.append(text)
    return out


def split_into_chunks(text, max_size=3000):
    """按段落/句子边界切分文本，保证每个分段不超过 max_size，且不丢字。

    中文网文常用单换行分段；若整段超长，再按句末标点切，仍超长才硬切。
    """
    paragraphs = [p.strip() for p in re.split(r'\n\s*\n', text) if p.strip()]
    chunks = []
    current = ""

    def flush():
        nonlocal current
        if current.strip():
            chunks.append(current.strip())
        current = ""

    for para in paragraphs:
        if len(para) <= max_size and len(current) + len(para) + 2 <= max_size:
            current = current + "\n\n" + para if current else para
            continue

        flush()
        if len(para) <= max_size:
            current = para
            continue

        # 超长段落：先按单行拆，再按句子拆，最后硬切
        units = []
        for line in para.split("\n"):
            line = line.strip()
            if not line:
                continue
            if len(line) <= max_size:
                units.append(line)
                continue
            for sent in _split_sentences(line):
                sent = sent.strip()
                if not sent:
                    continue
                if len(sent) <= max_size:
                    units.append(sent)
                else:
                    units.extend(_hard_split(sent, max_size))

        for unit in units:
            if len(current) + len(unit) + 1 > max_size:
                flush()
                if len(unit) > max_size:
                    chunks.extend(_hard_split(unit, max_size))
                    continue
            current = current + "\n" + unit if current else unit

    flush()
    return chunks

LANGUAGE_RULE = ("\n\n【语言要求（必须遵守）】角色名和所有内容使用中文；"
                 "角色名保持原文中文，不要翻译成英文或拼音（“乔桑”不要写成 QIAO SANG）；"
                 "只有 NARRATOR 标签保留英文；instruct 使用中文描述。")


def process_chunk(client, model_name, chunk, chunk_num, total_chunks, previous_entries=None, max_retries=2, system_prompt=None, user_prompt_template=None, max_tokens=4096, temperature=0.6, top_p=0.8, top_k=0, min_p=0, presence_penalty=0.0, banned_tokens=None, context_label=None, context_entries=3):
    """Process a text chunk and return JSON script entries"""
    # Use provided prompts or fall back to defaults
    sys_prompt = system_prompt or DEFAULT_SYSTEM_PROMPT
    if "不要翻译成英文或拼音" not in sys_prompt:
        sys_prompt += LANGUAGE_RULE
    usr_template = user_prompt_template or DEFAULT_USER_PROMPT

    context_parts = []

    if context_label:
        context_parts.append(context_label)
    elif chunk_num == 1:
        context_parts.append("(Beginning of text)")
    elif chunk_num == total_chunks:
        context_parts.append("(End of text)")
    else:
        context_parts.append(f"(Part {chunk_num} of {total_chunks})")

    if previous_entries and len(previous_entries) > 0:
        # Build character roster for name consistency across chunks
        characters_seen = sorted(set(
            entry.get("speaker", "") for entry in previous_entries
            if entry.get("speaker", "") and entry.get("speaker", "") != "NARRATOR"
        ))
        if characters_seen:
            context_parts.append(f"Characters in this book: {', '.join(characters_seen)}")

        # Include previous entries so the model can maintain style and tone continuity.
        # 1M 上下文模型可以把 context_entries 调大，例如 200 / 1000。
        try:
            limit = int(context_entries)
        except (TypeError, ValueError):
            limit = 3
        tail = previous_entries[-limit:] if limit > 0 else []
        if tail:
            context_parts.append("\nPrevious section ended with:")
        for entry in tail:
            context_parts.append(json.dumps(entry, ensure_ascii=False))

    context = "\n".join(context_parts)
    user_prompt = usr_template.format(context=context, chunk=chunk)

    for attempt in range(max_retries + 1):
        try:
            response = client.chat.completions.create(
                model=model_name,
                messages=[
                    {"role": "system", "content": sys_prompt},
                    {"role": "user", "content": user_prompt}
                ],
                temperature=temperature,
                top_p=top_p,
                presence_penalty=presence_penalty,
                max_tokens=max_tokens,
                extra_body={
                    k: v for k, v in {
                        "top_k": top_k if top_k else None,
                        "min_p": min_p if min_p else None,
                        "banned_tokens": banned_tokens if banned_tokens else None,
                    }.items() if v is not None
                }
            )

            choice = response.choices[0]
            text = choice.message.content.strip()
            finish_reason = choice.finish_reason
            usage = getattr(response, 'usage', None)

            # Log raw response for debugging
            log_dir = os.path.join(os.path.dirname(__file__), "..", "logs")
            os.makedirs(log_dir, exist_ok=True)
            log_path = os.path.join(log_dir, "llm_responses.log")
            with open(log_path, "a", encoding="utf-8") as lf:
                lf.write(f"\n{'='*80}\n")
                lf.write(f"CHUNK {chunk_num}/{total_chunks} | attempt {attempt + 1} | finish_reason={finish_reason}\n")
                if usage:
                    lf.write(f"tokens: prompt={getattr(usage, 'prompt_tokens', '?')} completion={getattr(usage, 'completion_tokens', '?')}\n")
                lf.write(f"{'─'*80}\n")
                lf.write(text)
                lf.write(f"\n{'='*80}\n")

            print(f"  finish_reason={finish_reason}", end="")
            if usage:
                print(f" | tokens: prompt={getattr(usage, 'prompt_tokens', '?')} completion={getattr(usage, 'completion_tokens', '?')}", end="")
            print()

            if finish_reason == "length":
                print(f"  WARNING: Response was truncated (hit max_tokens={max_tokens}). Consider increasing max_tokens.")

        except Exception as e:
            print(f"Error calling LLM API (attempt {attempt + 1}): {e}")
            if attempt < max_retries:
                continue
            return []

        # Clean and extract JSON from response
        json_text = clean_json_string(text)

        if not json_text:
            print(f"Warning: Could not find JSON array in chunk {chunk_num} response (attempt {attempt + 1})")
            if attempt < max_retries:
                print("Retrying...")
                continue
            print(f"Response preview: {text[:300]}...")
            return []

        # Try to parse, with repair attempts
        entries = repair_json_array(json_text)

        if entries and len(entries) > 0:
            if attempt > 0:
                print(f"  Succeeded on retry {attempt + 1}")
            return entries

        # If repair failed, show warning
        print(f"Warning: Could not parse chunk {chunk_num} response as JSON (attempt {attempt + 1})")
        print(f"JSON preview: {json_text[:300]}...")

        if attempt < max_retries:
            print("Retrying with lower temperature...")

        # Last resort: extract individual valid entries with regex
        salvaged_entries = salvage_json_entries(json_text)
        if salvaged_entries:
            print(f"Regex-salvaged {len(salvaged_entries)} entries from malformed response")
            return salvaged_entries

    return []

def _write_script_output(all_entries):
    """Write annotated_script.json and clear stale chunks.json."""
    output_path = os.path.join("..", "annotated_script.json")
    with open(output_path, 'w', encoding='utf-8') as f:
        json.dump(all_entries, f, indent=2, ensure_ascii=False)

    chunks_path = os.path.join("..", "chunks.json")
    _real_chunks = os.path.realpath(chunks_path) if os.path.islink(chunks_path) else chunks_path
    if os.path.exists(_real_chunks):
        os.remove(_real_chunks)
        print("Cleared old chunks.json")

    speakers = set(entry.get("speaker") or entry.get("type") or "UNKNOWN" for entry in all_entries)
    print(f"\nGenerated {len(all_entries)} script entries")
    print(f"Speakers found: {', '.join(sorted(speakers))}")
    print(f"Output saved to: {output_path}")


def run_single_speaker(book_content, speaker_name, instruct):
    """Bypass the LLM and emit one entry per text segment, all attributed
    to a single speaker. Used for first-person memoirs, non-fiction, etc.,
    where character detection is unnecessary."""
    segments = split_into_chunks(book_content, max_size=SINGLE_SPEAKER_MAX_CHARS)
    print(f"Split into {len(segments)} narration segments at paragraph/sentence boundaries")

    entries = [
        {"speaker": speaker_name, "text": segment, "instruct": instruct}
        for segment in segments
    ]

    if not entries:
        print("Error: No script entries generated (input text is empty?)")
        sys.exit(1)

    _write_script_output(entries)


def read_book_text(path):
    """按 UTF-8(含 BOM) → GB18030 解码，兼容常见中文 txt。"""
    try:
        with open(path, "r", encoding="utf-8-sig") as f:
            return f.read()
    except UnicodeDecodeError:
        with open(path, "r", encoding="gb18030", errors="replace") as f:
            return f.read()


def _fmt_duration(seconds):
    total = int(max(0, seconds))
    h, rem = divmod(total, 3600)
    m, sec = divmod(rem, 60)
    if h:
        return f"{h} 小时 {m} 分 {sec} 秒"
    if m:
        return f"{m} 分 {sec} 秒"
    return f"{sec} 秒"


def load_config():
    config_path = (os.environ.get("ALEXANDRIA_CONFIG_PATH")
                   or os.path.join(os.path.dirname(__file__), "config.json"))
    config = {}
    if os.path.exists(config_path):
        try:
            with open(config_path, "r", encoding="utf-8") as f:
                config = json.load(f)
        except Exception as e:
            print(f"Warning: Failed to load config.json: {e}")
    else:
        print("Warning: config.json not found. Using defaults.")
    return config


def _load_json(path, default):
    try:
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return default


def _save_json(path, data):
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=2, ensure_ascii=False)
    os.replace(tmp, path)


def _part_path(parts_dir, index):
    return os.path.join(parts_dir, f"chapter_{int(index):05d}.json")


def run_chapter_mode(args, config):
    """逐章生成脚本；每章完成即写 part 与进度，支持断点续跑。"""
    llm_config = config.get("llm", {})
    base_url = llm_config.get("base_url", "http://localhost:11434/v1")
    api_key = llm_config.get("api_key", "local")
    model_name = llm_config.get("model_name", "richardyoung/qwen3-14b-abliterated:Q8_0")

    prompts_config = config.get("prompts", {})
    system_prompt = prompts_config.get("system_prompt") or DEFAULT_SYSTEM_PROMPT
    user_prompt_template = prompts_config.get("user_prompt") or DEFAULT_USER_PROMPT
    arcs_doc = load_story_arcs(getattr(args, "story_arcs_file", None))
    narrator_cfg = arcs_doc.get("narrator") or {}
    title_instruct = narrator_cfg.get("title_instruct") or "平稳叙述章节标题"

    generation_config = config.get("generation", {})
    chunk_size = generation_config.get("chunk_size", 3000)
    max_tokens = generation_config.get("max_tokens", 4096)
    context_entries = generation_config.get("context_entries", 3)
    chapter_split_chars = generation_config.get("chapter_split_chars", 6000)
    temperature = generation_config.get("temperature", 0.6)
    top_p = generation_config.get("top_p", 0.8)
    top_k = generation_config.get("top_k", 0)
    min_p = generation_config.get("min_p", 0)
    presence_penalty = generation_config.get("presence_penalty", 0.0)
    banned_tokens = generation_config.get("banned_tokens", [])

    doc = _load_json(args.chapters_file, None)
    chapters = (doc or {}).get("chapters") or []
    if not chapters:
        print("Error: 章节列表为空，请先解析章节")
        sys.exit(1)

    if args.chapter_indices:
        wanted = {int(x) for x in args.chapter_indices.split(",") if x.strip()}
        targets = [ch for ch in chapters if int(ch.get("index", 0)) in wanted]
    else:
        targets = [ch for ch in chapters if ch.get("selected", True)]
    if not targets:
        print("Error: 没有选中任何章节")
        sys.exit(1)

    progress_doc = _load_json(args.progress_file, {})
    progress = progress_doc.get("chapters", {}) if isinstance(progress_doc, dict) else {}
    source = (doc or {}).get("source", "")

    os.makedirs(args.parts_dir, exist_ok=True)
    scene_parts_dir = (getattr(args, "scene_parts_dir", None)
                       or os.path.join(args.parts_dir, "scenes"))
    if args.scene_mode:
        os.makedirs(scene_parts_dir, exist_ok=True)

    if not args.resume:
        for ch in targets:
            idx = int(ch.get("index", 0))
            progress.pop(str(idx), None)
            part = _part_path(args.parts_dir, idx)
            if os.path.exists(part):
                os.remove(part)
            scene_part = scene_part_path(scene_parts_dir, idx)
            if os.path.exists(scene_part):
                os.remove(scene_part)

    # 已完成的章节条目/场景卡作为后续章节的上下文
    global_entries = []
    global_scenes = []
    for ch in chapters:
        idx = int(ch.get("index", 0))
        part = _part_path(args.parts_dir, idx)
        if os.path.exists(part):
            global_entries.extend(_load_json(part, []))
        scene_part = scene_part_path(scene_parts_dir, idx)
        if os.path.exists(scene_part):
            scene_doc = _load_json(scene_part, {}) or {}
            scenes = scene_doc.get("scenes") if isinstance(scene_doc, dict) else None
            if isinstance(scenes, list):
                global_scenes.extend(scenes)

    print(f"Connecting to: {base_url}")
    print(f"Using model: {model_name}")
    print(f"Chunk size: {chunk_size} chars, Max tokens: {max_tokens}")
    print(f"Chapter mode: {len(targets)} selected chapters")
    print(f"开始时间：{time.strftime('%Y-%m-%d %H:%M:%S')}")
    run_start = time.time()

    client = OpenAI(base_url=base_url, api_key=api_key)
    failed = []

    for pos, ch in enumerate(targets, 1):
        idx = int(ch.get("index", 0))
        title = ch.get("title", "")
        text = ch.get("text", "") or ""
        arc = arc_for_chapter(arcs_doc, idx)
        chap_prompt = arc_chapter_prompt(arcs_doc, idx)
        if getattr(args, "story_arcs_file", None):
            chapter_system = compose_arc_system(system_prompt, arcs_doc, arc, chap_prompt,
                                                is_scene=getattr(args, "scene_mode", False))
            chapter_user = compose_arc_user(user_prompt_template, arcs_doc, arc, chap_prompt)
        else:
            chapter_system = system_prompt
            chapter_user = user_prompt_template
        part = _part_path(args.parts_dir, idx)
        status = progress.get(str(idx), {})

        if args.resume and status.get("status") == "done" and os.path.exists(part):
            print(f"[{pos}/{len(targets)}] 跳过已完成：{title}")
            continue

        print(f"[{pos}/{len(targets)}] {title} ({len(text)} chars)")
        if arc:
            print(f"  故事单元：{arc.get('name') or arc.get('id')}")
        if chap_prompt.strip():
            print("  本章补充提示词已启用")
        if not text.strip():
            progress[str(idx)] = {"status": "done", "entries": 0, "error": ""}
            _save_json(args.progress_file,
                       {"source": source, "chapters": progress})
            print("  空章节，跳过")
            continue

        progress[str(idx)] = {"status": "running", "entries": 0, "error": ""}
        _save_json(args.progress_file, {"source": source, "chapters": progress})
        chapter_start = time.time()

        try:
            entries = []
            if args.include_chapter_title and title:
                entries.append({"speaker": "NARRATOR", "text": title,
                                "instruct": title_instruct,
                                "chapter": idx, "chapter_title": title,
                                "pause_after": TITLE_PAUSE_AFTER_MS})

            scene_part = scene_part_path(scene_parts_dir, idx)
            got = []
            scene_ok = False
            if args.scene_mode:
                cast_names = sorted(set(
                    str(e.get("speaker", "")).strip()
                    for e in global_entries
                    if e.get("speaker") and e.get("speaker") != "NARRATOR"
                ))
                print(f"  第一遍：拆场景卡（{len(text)} 字符）...")
                print("  Progress: 0/1 场景卡")
                scenes = generate_scene_cards(
                    client, model_name, text, idx, title, cast_names,
                    list(global_scenes[-6:]),
                    max_tokens, temperature, top_p, top_k, min_p,
                    presence_penalty, banned_tokens,
                )
                if scenes:
                    _save_json(scene_part, {"version": 1, "scenes": [
                        public_scene(sc) for sc in scenes]})
                    print(f"  拆出 {len(scenes)} 场，开始逐场生成台词...")
                    print(f"  Progress: 0/{len(scenes)} 场景")
                    scene_ok = True
                    scene_entries = []
                    for scene_index, sc in enumerate(scenes, start=1):
                        print(f"    第 {sc.get('no')} 场 {sc.get('title')}"
                              f"（{len(sc.get('_source', ''))} 字）...")
                        lines = generate_scene_lines(
                            process_chunk, client, model_name, sc, title,
                            (list(global_entries) + scene_entries) or None,
                            chapter_system, chapter_user,
                            max_tokens, temperature, top_p, top_k, min_p,
                            presence_penalty, banned_tokens,
                        )
                        if not lines:
                            print(f"    第 {sc.get('no')} 场未生成台词，回退整章生成")
                            scene_ok = False
                            break
                        scene_entries.extend(lines)
                        print(f"    Progress: {scene_index}/{len(scenes)} 场景")
                    if scene_ok and scene_entries:
                        got = scene_entries
                        global_scenes.extend(public_scene(sc) for sc in scenes)
                        print(f"  场景模式完成：{len(scenes)} 场 / {len(got)} 条")
                    else:
                        scene_ok = False
                else:
                    print("  场景卡生成失败，回退整章生成")

            if not scene_ok:
                try:
                    if os.path.exists(scene_part):
                        os.remove(scene_part)
                except OSError:
                    pass

                try:
                    split_chars = int(chapter_split_chars)
                except (TypeError, ValueError):
                    split_chars = 6000
                if split_chars > 0 and len(text) > split_chars:
                    parts = split_into_chunks(text, max_size=split_chars)
                else:
                    parts = [text]
                if len(parts) > 1:
                    print(f"  章节较长（{len(text)} 字符），拆成 {len(parts)} 段解析")

                def run_parts(part_list):
                    got_all = []
                    for part_no, part_text in enumerate(part_list, 1):
                        print(f"  第 {part_no}/{len(part_list)} 段（{len(part_text)} 字符）...")
                        prev = list(global_entries or []) + list(entries) + got_all
                        part_got = process_chunk(
                            client, model_name, part_text, part_no, len(part_list),
                            previous_entries=prev or None,
                            system_prompt=chapter_system,
                            user_prompt_template=chapter_user,
                            max_tokens=max_tokens,
                            temperature=temperature,
                            top_p=top_p,
                            top_k=top_k,
                            min_p=min_p,
                            presence_penalty=presence_penalty,
                            banned_tokens=banned_tokens,
                            context_label=f"(Current chapter: {title}, part {part_no}/{len(part_list)})",
                            context_entries=context_entries,
                        )
                        if not part_got:
                            return []
                        got_all.extend(part_got)
                    return got_all

                got = run_parts(parts)
                # 整章一次失败（常见于模型重复循环）：强制拆成两段再试
                if not got and len(parts) == 1 and len(text) > 1200:
                    retry_parts = split_into_chunks(text, max_size=max(1200, len(text) // 2))
                    if len(retry_parts) > 1:
                        print(f"  整章生成失败，改为拆 {len(retry_parts)} 段重试")
                        got = run_parts(retry_parts)

            # include_chapter_title 已经单独加了一条标题；模型常把原文开头的
            # 标题再输出一次，这里把重复的领头标题去掉，避免标题读两遍。
            if getattr(args, "include_chapter_title", False) and title:
                def _norm_title(value):
                    return re.sub(r"[\s:：]+", "", str(value or ""))
                want = _norm_title(title)
                while got and got[0].get("speaker") == "NARRATOR" \
                        and _norm_title(got[0].get("text", "")) == want:
                    got.pop(0)

            for entry in got:
                entry["chapter"] = idx
                entry["chapter_title"] = title
            entries.extend(got)
            if getattr(args, "story_arcs_file", None):
                enforce_narrator(entries, arcs_doc,
                                 [title] if args.include_chapter_title else [])
                normalize_speakers(entries, arcs_doc)
            global_entries.extend(got)
            generated = len(got)

            if generated == 0:
                raise RuntimeError("未生成任何条目")
            _save_json(part, entries)
            progress[str(idx)] = {"status": "done", "entries": len(entries), "error": ""}
            _save_json(args.progress_file, {"source": source, "chapters": progress})
            elapsed = time.time() - chapter_start
            print(f"  完成：{len(entries)} 条，本章用时 {elapsed:.1f} 秒，"
                  f"累计 {_fmt_duration(time.time() - run_start)}")
        except Exception as e:
            progress[str(idx)] = {"status": "failed", "entries": 0, "error": str(e)}
            _save_json(args.progress_file, {"source": source, "chapters": progress})
            failed.append((idx, title, str(e)))
            elapsed = time.time() - chapter_start
            print(f"  本章失败：{e}；本章用时 {elapsed:.1f} 秒，继续下一章")

    # 按章节顺序拼装最终脚本
    all_entries = []
    all_scenes = []
    for ch in chapters:
        idx = int(ch.get("index", 0))
        part = _part_path(args.parts_dir, idx)
        if os.path.exists(part):
            all_entries.extend(_load_json(part, []))
        scene_part = scene_part_path(scene_parts_dir, idx)
        if os.path.exists(scene_part):
            scene_doc = _load_json(scene_part, {}) or {}
            scenes = scene_doc.get("scenes") if isinstance(scene_doc, dict) else None
            if isinstance(scenes, list):
                all_scenes.extend(scenes)

    if getattr(args, "scenes_file", None):
        _save_json(args.scenes_file, {"version": 1, "scenes": all_scenes})

    if not all_entries:
        print("Error: 没有生成任何脚本条目")
        sys.exit(1)

    _write_script_output(all_entries)
    print(f"结束时间：{time.strftime('%Y-%m-%d %H:%M:%S')}，总用时 {_fmt_duration(time.time() - run_start)}")
    if failed:
        print(f"完成，但有 {len(failed)} 章失败：")
        for idx, title, err in failed:
            print(f"  第 {idx} 章 {title}: {err}")
    else:
        print("全部选中章节已完成")


def main():
    parser = argparse.ArgumentParser(description="Generate annotated audiobook script.")
    parser.add_argument("input_file_path", nargs="?",
                        help="Path to the input text/markdown/EPUB text file.")
    parser.add_argument("--single-speaker", action="store_true",
                        help="Skip LLM and attribute the whole text to one speaker.")
    parser.add_argument("--speaker-name", default="Narrator",
                        help="Speaker name used in single-speaker mode (default: Narrator).")
    parser.add_argument("--instruct", default="Neutral narration.",
                        help="Voice direction used in single-speaker mode.")
    parser.add_argument("--chapters-file", help="chapters.json path for chapter mode.")
    parser.add_argument("--progress-file", help="chapter_progress.json path.")
    parser.add_argument("--parts-dir", help="Directory for per-chapter script parts.")
    parser.add_argument("--scene-mode", action="store_true",
                        help="先拆场景卡，再逐场生成台词（广播剧）。")
    parser.add_argument("--scenes-file", help="Path for assembled script_scenes.json.")
    parser.add_argument("--scene-parts-dir",
                        help="Directory for per-chapter scene card parts.")
    parser.add_argument("--chapter-indices", help="Comma-separated chapter indices.")
    parser.add_argument("--story-arcs-file", help="story_arcs.json path for per-story prompts.")
    parser.add_argument("--include-chapter-title", action="store_true",
                        help="Add the chapter title as a NARRATOR entry.")
    parser.add_argument("--no-resume", dest="resume", action="store_false",
                        default=True,
                        help="Regenerate selected chapters even if already done.")
    args = parser.parse_args()

    if args.chapters_file:
        run_chapter_mode(args, load_config())
        return

    if not args.input_file_path:
        print("Error: input file is required outside chapter mode")
        sys.exit(1)

    input_file_path = args.input_file_path
    print(f"Processing book from: {input_file_path}")

    if not os.path.exists(input_file_path):
        print(f"Error: Input file not found: {input_file_path}")
        sys.exit(1)

    book_content = read_book_text(input_file_path)
    # Fix encoding artifacts
    book_content = fix_mojibake(book_content)

    print(f"Read {len(book_content)} characters")

    if args.single_speaker:
        print(f"Single-speaker mode: attributing all narration to '{args.speaker_name}'")
        run_single_speaker(book_content, args.speaker_name, args.instruct)
        return

    # Load LLM config
    config = load_config()

    llm_config = config.get("llm", {})
    base_url = llm_config.get("base_url", "http://localhost:11434/v1")
    api_key = llm_config.get("api_key", "local")
    model_name = llm_config.get("model_name", "richardyoung/qwen3-14b-abliterated:Q8_0")

    # Load custom prompts or use defaults
    prompts_config = config.get("prompts", {})
    system_prompt = prompts_config.get("system_prompt") or DEFAULT_SYSTEM_PROMPT
    user_prompt_template = prompts_config.get("user_prompt") or DEFAULT_USER_PROMPT

    # Load generation settings
    generation_config = config.get("generation", {})
    chunk_size = generation_config.get("chunk_size", 3000)
    max_tokens = generation_config.get("max_tokens", 4096)
    context_entries = generation_config.get("context_entries", 3)
    chapter_split_chars = generation_config.get("chapter_split_chars", 6000)
    temperature = generation_config.get("temperature", 0.6)
    top_p = generation_config.get("top_p", 0.8)
    top_k = generation_config.get("top_k", 0)
    min_p = generation_config.get("min_p", 0)
    presence_penalty = generation_config.get("presence_penalty", 0.0)
    banned_tokens = generation_config.get("banned_tokens", [])

    print(f"Connecting to: {base_url}")
    print(f"Using model: {model_name}")
    print(f"Chunk size: {chunk_size} chars, Max tokens: {max_tokens}")
    if banned_tokens:
        print(f"Banned tokens: {banned_tokens}")

    # Create OpenAI client with custom base URL
    client = OpenAI(
        base_url=base_url,
        api_key=api_key
    )

    # Split into chunks at natural boundaries（0 = 不分段）
    if chunk_size and chunk_size > 0:
        chunks = split_into_chunks(book_content, max_size=chunk_size)
        print(f"Split into {len(chunks)} chunks at paragraph/sentence boundaries")
    else:
        chunks = [book_content]
        print("Chunk size 0: sending the whole book in one request")
    total_chunks = len(chunks)

    all_entries = []
    run_start = time.time()
    for i, chunk in enumerate(chunks, 1):
        print(f"Processing chunk {i}/{total_chunks} ({len(chunk)} chars)...")
        chunk_start = time.time()

        previous = all_entries if len(all_entries) > 0 else None
        entries = process_chunk(
            client, model_name, chunk, i, total_chunks,
            previous_entries=previous,
            system_prompt=system_prompt,
            user_prompt_template=user_prompt_template,
            max_tokens=max_tokens,
            temperature=temperature,
            top_p=top_p,
            top_k=top_k,
            min_p=min_p,
            presence_penalty=presence_penalty,
            banned_tokens=banned_tokens,
            context_entries=context_entries
        )
        all_entries.extend(entries)
        print(f"  完成：{len(entries)} 条，本节用时 {time.time() - chunk_start:.1f} 秒")

    if not all_entries:
        print("Error: No script entries generated")
        sys.exit(1)

    _write_script_output(all_entries)
    print(f"全部完成，总用时 {_fmt_duration(time.time() - run_start)}")


if __name__ == '__main__':
    main()
