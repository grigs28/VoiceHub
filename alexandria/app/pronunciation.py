"""发音词典：系统库 + 作品库，生成各模型可用的 tts_text。

网关只负责协议转换（/opt/vLLM/ImageHub/docs/TTS多模型API调用说明.md）：
- indextts2-5：<字|PINYIN> 逐字注音
- indextts2：拼音 token 直接替换
- moss15 / moss15-8b：小写带调拼音 + 空格
- 其余模型：homophone_only，由 VoiceHub 做同音字替换

本模块只做查词、最长匹配和按模型渲染，不直接调用网关。
"""

import json
import os
import re
import threading
import time
import unicodedata

APP_DIR = os.path.dirname(os.path.abspath(__file__))
SEED_SYSTEM = os.path.join(APP_DIR, "pronunciation_system.json")
SEED_HOMOPHONES = os.path.join(APP_DIR, "pronunciation_homophones.json")
SEED_PINYIN = os.path.join(APP_DIR, "pronunciation_pinyin.json")
SEED_PROJECT_RU = os.path.join(APP_DIR, "pronunciation_project_ru.json")

SYSTEM_FILENAME = "system.json"
PROJECT_FILENAME = "pronunciation.json"

# 与网关 PRON_MODES 保持一致
PRON_MODES = {
    "indextts2-5": "inline_annotation",
    "indextts2": "mixed_pinyin",
    "moss15": "mixed_pinyin",
    "moss15-8b": "mixed_pinyin",
    "cosyvoice3": "homophone_only",
    "qwen3-tts": "homophone_only",
    "breeze-tts": "homophone_only",
    "fish-s2-pro": "fish_phoneme",
    "voxcpm2": "brace_pinyin",
    "gpt-sovits": "homophone_only",
    "moss": "homophone_only",
    "moss-vg": "homophone_only",
}

_CACHE = {}
_CACHE_LOCK = threading.Lock()
_WRITE_LOCK = threading.Lock()


def _read_json(path, default=None):
    try:
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return default


def _write_json(path, data):
    with _WRITE_LOCK:
        tmp = path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, indent=1)
        os.replace(tmp, path)


def _cached_json(path, default=None):
    """按 mtime/size 缓存只读 JSON；系统库较大，避免每段重复解析。"""
    try:
        stat = os.stat(path)
    except OSError:
        return default
    key = (path, stat.st_mtime_ns, stat.st_size)
    with _CACHE_LOCK:
        if key in _CACHE:
            return _CACHE[key]
    data = _read_json(path, default)
    with _CACHE_LOCK:
        # 只保留最新一份，避免缓存无限增长
        for old in list(_CACHE):
            if old[0] == path:
                _CACHE.pop(old, None)
        _CACHE[key] = data
    return data


def system_path(data_dir):
    return os.path.join(data_dir, "pronunciation", SYSTEM_FILENAME)


def project_path(novel_dir):
    return os.path.join(novel_dir, PROJECT_FILENAME)


def ensure_system_seed(data_dir):
    """首次运行时把只读种子复制到数据目录；之后用户编辑数据目录里的副本。"""
    target = system_path(data_dir)
    if os.path.isfile(target):
        return target
    seed = _read_json(SEED_SYSTEM, {"version": 1, "entries": []})
    if seed:
        os.makedirs(os.path.dirname(target), exist_ok=True)
        _write_json(target, seed)
    return target


def load_system(data_dir):
    ensure_system_seed(data_dir)
    data = _cached_json(system_path(data_dir), {"version": 1, "entries": []}) or {}
    entries = data.get("entries") if isinstance(data, dict) else data
    if not isinstance(entries, list):
        entries = []
    return [e for e in entries if isinstance(e, dict) and e.get("text")]


def load_project(novel_dir):
    data = _cached_json(project_path(novel_dir), {"version": 1, "entries": []}) or {}
    entries = data.get("entries") if isinstance(data, dict) else data
    if not isinstance(entries, list):
        entries = []
    return [e for e in entries if isinstance(e, dict) and e.get("text")]


def save_system(data_dir, entries):
    ensure_system_seed(data_dir)
    _write_json(system_path(data_dir), {"version": 1, "entries": entries,
                                        "updated_at": _now()})
    _invalidate(system_path(data_dir))


def save_project(novel_dir, entries):
    os.makedirs(novel_dir, exist_ok=True)
    _write_json(project_path(novel_dir), {"version": 1, "entries": entries,
                                          "updated_at": _now()})
    _invalidate(project_path(novel_dir))


def _invalidate(path):
    with _CACHE_LOCK:
        for key in list(_CACHE):
            if key[0] == path:
                _CACHE.pop(key, None)


def _now():
    return time.strftime("%Y-%m-%dT%H:%M:%S")


def merged_entries(data_dir, novel_dir):
    """系统库为底，作品库按 text 覆盖；作品禁用可压掉系统同名条目。"""
    merged = {}
    for entry in load_system(data_dir):
        text = entry.get("text") or ""
        if text and entry.get("enabled", True):
            item = dict(entry)
            item["source"] = item.get("source") or "system"
            merged[text] = item
    for entry in load_project(novel_dir):
        text = entry.get("text") or ""
        if not text:
            continue
        # 作品库即使禁用也要覆盖，用来关闭系统库里的同名条目
        item = dict(entry)
        item["source"] = item.get("source") or "project"
        merged[text] = item
    return [e for e in merged.values() if e.get("enabled", True)]


def _tokens(value):
    raw = str(value or "").strip().lower()
    if not raw:
        return []
    out = []
    for token in re.split(r"\s+", raw):
        if not token:
            continue
        if len(token) > 12 or not re.fullmatch(r"[a-z]+[1-5]?", token):
            return []
        out.append(token)
    return out if len(out) <= 64 else []


def pinyin_positions(text):
    """拼音音节对应的字符下标；跳过标点和空白。"""
    return [i for i, ch in enumerate(str(text or ""))
            if not ch.isspace() and not unicodedata.category(ch).startswith("P")]


def _rank(entry):
    return 2 if entry.get("source") == "project" else 1


def build_index(entries):
    """按首字建索引；同一层最长匹配优先。"""
    by_first = {}
    active = [e for e in entries if e.get("enabled", True) and e.get("apply", True)]
    for order, entry in enumerate(active):
        word = entry.get("text") or ""
        if not word:
            continue
        by_first.setdefault(word[0], []).append((order, entry))
    for items in by_first.values():
        items.sort(key=lambda pair: (-_rank(pair[1]), -len(pair[1].get("text") or ""),
                                     -int(pair[1].get("priority") or 0), pair[0]))
    return by_first


def resolve(text, entries):
    """最长匹配，作品库优先；返回互不重叠的命中。"""
    return resolve_index(text, build_index(entries))


def resolve_index(text, by_first):
    text = str(text or "")
    if not text:
        return []
    matches = []
    index = 0
    length = len(text)
    while index < length:
        chosen = None
        for _, entry in by_first.get(text[index], []):
            word = entry.get("text") or ""
            if word and text.startswith(word, index):
                chosen = entry
                break
        if chosen is None:
            index += 1
            continue
        word = chosen.get("text") or ""
        matches.append({
            "id": chosen.get("id") or "",
            "text": word,
            "pinyin": chosen.get("pinyin") or "",
            "homophone": chosen.get("homophone") or "",
            "substitute": bool(chosen.get("substitute", False)),
            "priority": chosen.get("priority") or 0,
            "source": chosen.get("source") or "system",
            "note": chosen.get("note") or "",
            "start": index,
            "end": index + len(word),
        })
        index += len(word)
    return matches


def _read_pinyin():
    return _cached_json(SEED_PINYIN, {}) or {}


def _diff_mask(word, homophone):
    """用作品库显式同音字判断哪些字需要注音/替换。

    例如 监生 -> 件生，只标注“监”；籥翟 -> 月笛，两个字都标注。
    """
    if homophone and len(homophone) == len(word):
        return [h != c for c, h in zip(word, homophone)]
    return None


def render(text, matches, model):
    """按模型能力渲染 tts_text；返回 (tts_text, mode, applied)。"""
    text = str(text or "")
    mode = PRON_MODES.get((model or "").strip(), "homophone_only")
    if not text or not matches:
        return text, mode, 0

    if mode == "inline_annotation":
        ann = {}
        applied = 0
        for match in matches:
            tokens = _tokens(match.get("pinyin"))
            word = match.get("text") or ""
            positions = pinyin_positions(word)
            if len(tokens) != len(positions):
                continue
            mask = _diff_mask(word, match.get("homophone") or "")
            for token, offset in zip(tokens, positions):
                if mask is not None and not mask[offset]:
                    continue
                ann[match["start"] + offset] = token.upper()
            applied += 1
        if not applied:
            return text, mode, 0
        out = []
        for index, char in enumerate(text):
            token = ann.get(index)
            out.append(f"<{char}|{token}>" if token else char)
        return "".join(out), mode, applied

    if mode == "mixed_pinyin":
        out = []
        cursor = 0
        applied = 0
        for match in matches:
            tokens = _tokens(match.get("pinyin"))
            word = match.get("text") or ""
            if not tokens or match["start"] < cursor:
                continue
            positions = pinyin_positions(word)
            if len(tokens) != len(positions):
                continue
            mask = _diff_mask(word, match.get("homophone") or "")
            pieces = list(word)
            for token, offset in zip(tokens, positions):
                if mask is not None and not mask[offset]:
                    continue
                pieces[offset] = token.upper() if model == "indextts2" else token.lower() + " "
            replacement = "".join(pieces)
            out.append(text[cursor:match["start"]])
            out.append(replacement)
            cursor = match["end"]
            applied += 1
        if not applied:
            return text, mode, 0
        out.append(text[cursor:])
        return "".join(out), mode, applied

    if mode in ("fish_phoneme", "brace_pinyin"):
        out = []
        cursor = 0
        applied = 0
        for match in matches:
            tokens = _tokens(match.get("pinyin"))
            word = match.get("text") or ""
            if not tokens or match["start"] < cursor:
                continue
            positions = pinyin_positions(word)
            if len(tokens) != len(positions):
                continue
            mask = _diff_mask(word, match.get("homophone") or "")
            pieces = list(word)
            for token, offset in zip(tokens, positions):
                if mask is not None and not mask[offset]:
                    continue
                if mode == "fish_phoneme":
                    pieces[offset] = (f"<|phoneme_start|>{token.lower()}"
                                      f"<|phoneme_end|>")
                else:  # brace_pinyin：{hang2} 替换原字
                    pieces[offset] = "{" + token.lower() + "}"
            replacement = "".join(pieces)
            if replacement == word:
                continue
            out.append(text[cursor:match["start"]])
            out.append(replacement)
            cursor = match["end"]
            applied += 1
        if not applied:
            return text, mode, 0
        out.append(text[cursor:])
        return "".join(out), mode, applied

    # homophone_only：只替换明确启用的字/词
    out = []
    cursor = 0
    applied = 0
    for match in matches:
        if not match.get("substitute"):
            continue
        if match["start"] < cursor:
            continue
        word = match.get("text") or ""
        explicit = match.get("homophone") or ""
        # 同音字为空 = 明确不处理；不再从同音字表自动补，避免
        # 横事→横士、救难→厩难、丧父→丧赴 这类误替换。
        if not explicit or len(explicit) != len(word):
            continue
        replacement = explicit
        if replacement == word:
            continue
        out.append(text[cursor:match["start"]])
        out.append(replacement)
        cursor = match["end"]
        applied += 1
    if not applied:
        return text, mode, 0
    out.append(text[cursor:])
    return "".join(out), mode, applied


def match_applies(match, model):
    """判断单个命中词条在指定模型下是否真的会被处理。

    与 render() 的判定保持一致：拼音模型要求词条带拼音且音节数匹配；
    同音字模型要求 substitute=true、同音字非空且长度匹配。
    """
    mode = PRON_MODES.get((model or "").strip(), "homophone_only")
    match = match or {}
    word = match.get("text") or ""
    if not word:
        return False
    if mode == "homophone_only":
        if not match.get("substitute"):
            return False
        homophone = match.get("homophone") or ""
        if not homophone or len(homophone) != len(word):
            return False
        return homophone != word
    tokens = _tokens(match.get("pinyin"))
    positions = pinyin_positions(word)
    if not tokens or len(tokens) != len(positions):
        return False
    if mode in ("fish_phoneme", "brace_pinyin"):
        mask = _diff_mask(word, match.get("homophone") or "")
        if mask is not None and not any(mask):
            return False
    return True


def apply_to_text(data_dir, novel_dir, text, model):
    """完整流程：合并词典 -> 匹配 -> 按模型渲染。"""
    entries = merged_entries(data_dir, novel_dir)
    matches = resolve(text, entries)
    tts_text, mode, applied = render(text, matches, model)
    return {
        "text": text,
        "tts_text": tts_text,
        "mode": mode,
        "applied": applied,
        "matches": matches,
        "model": model,
    }


def preview(data_dir, novel_dir, text, model):
    result = apply_to_text(data_dir, novel_dir, text, model)
    result["entries"] = len(merged_entries(data_dir, novel_dir))
    return result


def lookup_pinyin(text):
    """按字返回候选读音；用于界面新增词条时自动补全。"""
    table = _read_pinyin()
    out = []
    for char in str(text or ""):
        out.append({"char": char, "readings": table.get(char, [])})
    return out


def recommended_project_entries():
    data = _read_json(SEED_PROJECT_RU, {"entries": []}) or {}
    return [e for e in (data.get("entries") or []) if isinstance(e, dict)]


def scan_chunks(data_dir, novel_dir, chunks, model, limit=200):
    """扫描分段，返回命中统计和样例，不修改任何数据。"""
    entries = merged_entries(data_dir, novel_dir)
    index = build_index(entries)
    total = 0
    hit_chunks = 0
    samples = []
    by_entry = {}
    skipped = {}
    for chunk in chunks or []:
        text = str(chunk.get("text") or "")
        if not text:
            continue
        total += 1
        matches = resolve_index(text, index)
        if not matches:
            continue
        tts_text, mode, applied = render(text, matches, model)
        for match in matches:
            if match.get("substitute") and not match.get("homophone"):
                key = match.get("text") or ""
                skipped[key] = skipped.get(key, 0) + 1
        if not applied:
            continue
        hit_chunks += 1
        for match in matches:
            key = match.get("text") or ""
            by_entry[key] = by_entry.get(key, 0) + 1
        if len(samples) < limit:
            samples.append({
                "id": chunk.get("id"),
                "chapter": chunk.get("chapter") or "",
                "speaker": chunk.get("speaker") or "",
                "text": text,
                "tts_text": tts_text,
                "mode": mode,
                "applied": applied,
                "matches": matches,
            })
    top = sorted(by_entry.items(), key=lambda kv: kv[1], reverse=True)[:50]
    skipped_top = sorted(skipped.items(), key=lambda kv: kv[1], reverse=True)[:50]
    return {
        "total_chunks": total,
        "hit_chunks": hit_chunks,
        "hit_entries": len(by_entry),
        "top_entries": [{"text": k, "count": v} for k, v in top],
        "skipped_entries": [{"text": k, "count": v} for k, v in skipped_top],
        "samples": samples,
        "model": model,
    }
