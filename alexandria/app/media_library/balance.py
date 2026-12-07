"""角色/分段两级自动音量平衡。

- 第一级：按 speaker 统计已完成分段的 integrated LUFS 中位数，算角色增益
- 第二级：按角色中位数修正离群分段（死区 2 dB，单段最多 ±3 dB）
- 结果非破坏式保存：voice_config.gain_db + chunk.auto_gain_db
- 实际增益在合并时应用，不改原音频文件
"""

import json
import os
import re
import subprocess
from concurrent.futures import ThreadPoolExecutor, as_completed
from typing import Dict, List, Optional

from fastapi import APIRouter, Body, HTTPException
from pydantic import BaseModel

STAGE1_LIMIT = 6.0
STAGE2_DEADBAND = 2.0
STAGE2_LIMIT = 3.0


def _lufs(path):
    """用 ffmpeg ebur128 测 integrated LUFS 和 true peak。"""
    try:
        proc = subprocess.run(
            ["ffmpeg", "-hide_banner", "-nostats", "-i", path,
             "-af", "ebur128=peak=true", "-f", "null", "-"],
            capture_output=True, text=True, timeout=120)
    except Exception:
        return None
    text = (proc.stderr or "") + (proc.stdout or "")
    lufs = None
    peak = None
    for m in re.finditer(r"I:\s*(-?\d+(?:\.\d+)?)\s*LUFS", text):
        lufs = float(m.group(1))
    for m in re.finditer(r"Peak:\s*(-?\d+(?:\.\d+)?)\s*dBFS", text):
        peak = float(m.group(1))
    if lufs is None or lufs <= -70:
        return None
    return {"lufs": round(lufs, 1), "peak": round(peak, 1) if peak is not None else None}


def _median(values):
    values = sorted(v for v in values if v is not None)
    if not values:
        return None
    n = len(values)
    return values[n // 2] if n % 2 else (values[n // 2 - 1] + values[n // 2]) / 2.0


def _clamp(value, limit):
    return max(-limit, min(limit, value))


class AnalyzeRequest(BaseModel):
    chapters: Optional[List[int]] = None


class ApplyRequest(BaseModel):
    speakers: Dict[str, float] = {}
    chunks: Dict[int, float] = {}


def create_balance_router(manager) -> APIRouter:
    router = APIRouter()

    def _voice_config():
        try:
            with open(manager.voice_config_path, "r", encoding="utf-8") as f:
                return json.load(f)
        except (OSError, ValueError):
            return {}

    @router.post("/api/voice_balance/analyze")
    def analyze(request: AnalyzeRequest = Body(default=AnalyzeRequest())):
        chunks = manager.load_chunks()
        wanted = set(request.chapters or [])
        targets = []
        for chunk in chunks:
            if wanted and chunk.get("chapter") not in wanted:
                continue
            rel = chunk.get("audio_path")
            if not rel:
                continue
            path = os.path.join(manager.root_dir, rel)
            if not os.path.isfile(path):
                continue
            targets.append((chunk, path))
        if not targets:
            raise HTTPException(status_code=400, detail="没有可测量的已完成音频")

        measured = {}
        with ThreadPoolExecutor(max_workers=8) as ex:
            futures = {ex.submit(_lufs, path): chunk for chunk, path in targets}
            for future in as_completed(futures):
                chunk = futures[future]
                try:
                    info = future.result()
                except Exception:
                    info = None
                if info:
                    measured[chunk.get("id")] = info

        if not measured:
            raise HTTPException(status_code=400, detail="LUFS 测量失败")

        by_speaker = {}
        for chunk, _path in targets:
            info = measured.get(chunk.get("id"))
            if not info:
                continue
            by_speaker.setdefault(chunk.get("speaker") or "NARRATOR", []).append((chunk, info))

        medians = {}
        for speaker, items in by_speaker.items():
            medians[speaker] = _median([i["lufs"] for _, i in items])
        ref_speaker = "NARRATOR" if medians.get("NARRATOR") is not None else None
        if ref_speaker is None:
            ref_speaker = max(medians, key=lambda s: len(by_speaker.get(s, [])))
        reference = medians.get(ref_speaker)
        if reference is None:
            raise HTTPException(status_code=400, detail="无法确定基准响度")

        speakers_out = []
        speaker_gain = {}
        for speaker, items in sorted(by_speaker.items(), key=lambda kv: -len(kv[1])):
            med = medians.get(speaker)
            if med is None:
                continue
            raw = reference - med
            gain = round(_clamp(raw, STAGE1_LIMIT), 1)
            speaker_gain[speaker] = gain
            speakers_out.append({
                "name": speaker,
                "count": len(items),
                "lufs": round(med, 1),
                "gain": gain,
                "raw_gain": round(raw, 1),
                "clamped": abs(raw) > STAGE1_LIMIT,
            })

        segments_out = []
        for speaker, items in by_speaker.items():
            med = medians.get(speaker)
            if med is None:
                continue
            g1 = speaker_gain.get(speaker, 0.0)
            for chunk, info in items:
                deviation = med - info["lufs"]
                correction = 0.0
                if abs(deviation) > STAGE2_DEADBAND:
                    correction = round(_clamp(deviation, STAGE2_LIMIT), 1)
                segments_out.append({
                    "id": chunk.get("id"),
                    "speaker": speaker,
                    "lufs": info["lufs"],
                    "peak": info.get("peak"),
                    "gain": g1,
                    "correction": correction,
                    "deviation": round(deviation, 1),
                })
        segments_out.sort(key=lambda x: (x["speaker"], abs(x["correction"]), x["id"]), reverse=False)

        return {
            "reference_speaker": ref_speaker,
            "reference_lufs": round(reference, 1),
            "speakers": speakers_out,
            "segments": segments_out,
            "measured": len(measured),
            "targets": len(targets),
        }

    @router.post("/api/voice_balance/apply")
    def apply(request: ApplyRequest = Body(...)):
        voice_cfg = _voice_config()
        changed_speakers = 0
        for speaker, gain in (request.speakers or {}).items():
            try:
                gain = round(_clamp(float(gain), 12.0), 1)
            except (TypeError, ValueError):
                continue
            cfg = voice_cfg.setdefault(speaker, {})
            if abs(gain) < 0.05:
                cfg.pop("gain_db", None)
            else:
                cfg["gain_db"] = gain
            changed_speakers += 1
        if changed_speakers:
            real = os.path.realpath(manager.voice_config_path)
            tmp = real + ".tmp"
            with open(tmp, "w", encoding="utf-8") as f:
                json.dump(voice_cfg, f, ensure_ascii=False, indent=2)
            os.replace(tmp, real)

        chunks = manager.load_chunks()
        by_id = {c.get("id"): c for c in chunks}
        changed_chunks = 0
        for raw_id, gain in (request.chunks or {}).items():
            try:
                cid = int(raw_id)
                gain = round(_clamp(float(gain), 6.0), 1)
            except (TypeError, ValueError):
                continue
            chunk = by_id.get(cid)
            if not chunk:
                continue
            if abs(gain) < 0.05:
                chunk.pop("auto_gain_db", None)
            else:
                chunk["auto_gain_db"] = gain
            changed_chunks += 1
        if changed_chunks:
            manager.save_chunks(chunks)

        return {"status": "ok", "speakers": changed_speakers, "chunks": changed_chunks}

    return router
