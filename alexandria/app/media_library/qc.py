"""生成音频质检。

只做可稳定判定的结构性问题：无音频、解码失败、时长异常。
静音、响度、重复音频等深度检查留给后续版本，通过配置开关预留。
"""

import datetime
import json
import os
import shutil
import subprocess

DEFAULT_CONFIG = {
    "enabled": True,
    # 音频时长 ≈ duration_per_char × 字数 + duration_base
    "duration_per_char": 0.248,
    "duration_base": 0.45,
    # 非短句：时长 / 预期时长 的允许范围
    "duration_tolerance": 0.28,
    "duration_bad_low": 0.45,
    "duration_bad_high": 2.0,
    # 可疑区间：低于 0.55 或高于 1.60 才提示，避免正常快语速被大量误报
    "duration_warn_low": 0.55,
    "duration_warn_high": 1.60,
    # 短句只用绝对时长判断，避免比例误报
    "short_text_chars": 8,
    "short_min_duration": 0.35,
    "short_max_duration": 6.0,
    # 长段落的绝对上限保护
    "max_duration_slack": 15.0,
    # 深度检查（静音/响度/重复），P2 使用
    "deep_checks": False,
}


def load_config(global_config_path, novel_dir):
    """合并默认值、全局配置和当前作品配置；作品优先。"""
    cfg = dict(DEFAULT_CONFIG)
    candidates = [global_config_path, os.path.join(novel_dir or "", "config.json")]
    seen = set()
    for path in candidates:
        if not path:
            continue
        real = os.path.realpath(path)
        if real in seen or not os.path.isfile(real):
            continue
        seen.add(real)
        try:
            with open(real, "r", encoding="utf-8") as f:
                data = json.load(f)
            section = data.get("qc")
            if isinstance(section, dict):
                cfg.update(section)
        except (OSError, ValueError):
            continue
    return cfg


def expected_duration(chars, cfg=None):
    cfg = cfg or DEFAULT_CONFIG
    return (float(cfg.get("duration_per_char", 0.248)) * max(0, int(chars))
            + float(cfg.get("duration_base", 0.45)))


def _now():
    return datetime.datetime.now().isoformat(timespec="seconds")


def _result(status, reasons, metrics):
    return {
        "status": status,
        "reasons": reasons,
        "metrics": metrics,
        "checked_at": _now(),
    }


def probe_duration(audio_path):
    """返回音频秒数；无法读取时返回 None。"""
    if not audio_path or not os.path.isfile(audio_path):
        return None
    exe = shutil.which("ffprobe")
    if exe:
        try:
            proc = subprocess.run(
                [exe, "-v", "error", "-show_entries", "format=duration",
                 "-of", "default=nw=1:nk=1", audio_path],
                capture_output=True, text=True, timeout=20,
            )
            if proc.returncode == 0:
                return float(proc.stdout.strip())
        except (OSError, ValueError, subprocess.SubprocessError):
            pass
    # 没有 ffprobe 时退回 pydub
    try:
        from pydub import AudioSegment
        return len(AudioSegment.from_file(audio_path)) / 1000.0
    except Exception:  # noqa: BLE001
        return None


def check_chunk(chunk, audio_path, cfg=None):
    """检查单个分段，返回可写入 chunk['qc'] 的字典。"""
    cfg = cfg or DEFAULT_CONFIG
    text = str(chunk.get("text") or "")
    chars = len(text.strip())
    if chars == 0:
        return None

    if chunk.get("status") == "error":
        return _result("bad", ["generation_failed"], {"chars": chars})

    # pending / generating 且还没有音频，不属于“生成结果异常”，直接跳过。
    if chunk.get("status") != "done" and not audio_path:
        return None

    size = os.path.getsize(audio_path) if audio_path and os.path.isfile(audio_path) else 0
    if size < 512:
        return _result("bad", ["missing_audio"], {"chars": chars, "size": size})

    duration = probe_duration(audio_path)
    if duration is None or duration <= 0:
        return _result("bad", ["decode_failed"], {"chars": chars, "size": size})

    expected = expected_duration(chars, cfg)
    ratio = duration / expected if expected > 0 else 0.0
    metrics = {
        "chars": chars,
        "duration": round(duration, 3),
        "expected": round(expected, 3),
        "ratio": round(ratio, 3),
        "size": size,
        "audio_mtime": int(os.path.getmtime(audio_path)),
    }

    status, reasons = classify_duration(chars, duration, expected, cfg)
    return _result(status, reasons, metrics)


def classify_duration(chars, duration, expected, cfg=None):
    """按字数、时长和配置返回 (status, reasons)，供扫描与重新分级复用。"""
    cfg = cfg or DEFAULT_CONFIG
    chars = max(0, int(chars or 0))
    duration = float(duration or 0)
    expected = float(expected or expected_duration(chars, cfg))
    ratio = duration / expected if expected > 0 else 0.0
    reasons = []
    short_chars = int(cfg.get("short_text_chars", 8))
    if chars <= short_chars:
        if duration < float(cfg.get("short_min_duration", 0.35)):
            reasons.append("too_short")
        if duration > float(cfg.get("short_max_duration", 6.0)):
            reasons.append("too_long")
    else:
        low = float(cfg.get("duration_bad_low", 0.45))
        high = float(cfg.get("duration_bad_high", 2.0))
        warn_low = float(cfg.get("duration_warn_low", 0.55))
        warn_high = float(cfg.get("duration_warn_high", 1.60))
        if ratio < low:
            reasons.append("too_short")
        elif ratio > high:
            reasons.append("too_long")
        elif ratio < warn_low or ratio > warn_high:
            reasons.append("duration_warn")
        if duration > expected + float(cfg.get("max_duration_slack", 15.0)):
            if "too_long" not in reasons:
                reasons.append("too_long")

    if "too_short" in reasons or "too_long" in reasons:
        return "bad", reasons
    if reasons:
        return "warn", reasons
    return "ok", reasons


def error_result(reason="generation_failed", chars=0, error=""):
    metrics: dict = {"chars": int(chars)}
    if error:
        metrics["error"] = str(error)[:500]
    return _result("bad", [reason], metrics)


def scan_chunks(chunks, root_dir, cfg=None, indices=None, force=False,
                skip_approved=True):
    """扫描一组分段；原地写入 chunk['qc']，返回统计。"""
    cfg = cfg or DEFAULT_CONFIG
    stats = {"ok": 0, "warn": 0, "bad": 0, "skipped": 0}
    if indices is None:
        indices = range(len(chunks))
    for index in indices:
        if not (0 <= index < len(chunks)):
            continue
        chunk = chunks[index]
        qc = chunk.get("qc") or {}
        if skip_approved and qc.get("status") == "approved" and not force:
            stats["skipped"] += 1
            continue
        audio_path = chunk.get("audio_path")
        full_path = None
        if audio_path:
            full_path = audio_path if os.path.isabs(audio_path) \
                else os.path.join(root_dir, audio_path)
        result = check_chunk(chunk, full_path, cfg)
        if result is None:
            stats["skipped"] += 1
            continue
        chunk["qc"] = result
        stats[result["status"]] += 1
    return stats


def summary(chunks):
    """返回异常列表需要的汇总。"""
    out = {"bad": 0, "warn": 0, "ok": 0, "approved": 0,
           "dismissed": 0, "unchecked": 0, "error": 0}
    for chunk in chunks:
        qc_status = (chunk.get("qc") or {}).get("status")
        if qc_status == "dismissed":
            out["dismissed"] += 1
            continue
        if chunk.get("status") == "error":
            out["error"] += 1
            continue
        status = qc_status or "unchecked"
        if status not in out:
            status = "unchecked"
        out[status] += 1
    out["attention"] = out["bad"] + out["warn"] + out["error"]
    return out
