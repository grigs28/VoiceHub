"""音色库：扫描只读目录，按来源站点分类，提供列表、筛选与试听。

目录结构约定：

    voice_library/
      manifest.json
      aishell3/...
      thchs30/...
      self_recorded/...

manifest.json 可以是 {"items": [...]} 或直接数组；每条至少包含 path，
推荐字段见 README。没有 manifest 时仍可扫描目录，但只能按目录猜站点，
中文标签和 ref_text 需要 manifest 提供。
"""

import hashlib
import json
import mimetypes
import os
import shutil
import subprocess
import threading
import time
from typing import Optional

from fastapi import APIRouter, Body, HTTPException
from fastapi.responses import FileResponse

VOICE_ROOT = os.environ.get("VOICEHUB_VOICE_LIBRARY_DIR", "/app/data/voice_library")
DATA_ROOT = os.path.realpath(os.environ.get("VOICEHUB_DATA_DIR", "/app"))
_MANIFEST_LOCK = threading.Lock()
ALLOWED_EXTS = {".wav", ".mp3", ".ogg", ".flac", ".m4a", ".opus"}
MEDIA_TYPES = {
    ".wav": "audio/wav",
    ".mp3": "audio/mpeg",
    ".ogg": "audio/ogg",
    ".flac": "audio/flac",
    ".m4a": "audio/mp4",
    ".opus": "audio/ogg",
}

# 来源站点中文名；manifest 里的 site_label 优先
SITE_LABELS = {
    "aishell3": "AISHELL-3",
    "aishell-3": "AISHELL-3",
    "thchs30": "清华 THCHS-30",
    "thchs-30": "清华 THCHS-30",
    "magicdata": "MagicData",
    "stcmds": "ST-CMDS",
    "primewords": "Primewords",
    "emilia": "Emilia",
    "qwen_demo": "Qwen3-TTS 示例",
    "moss_demo": "MOSS 示例",
    "fire red": "FireRedTTS",
    "firered": "FireRedTTS",
    "self": "自录",
    "self_recorded": "自录",
    "generated": "本书生成",
}

GENDER_LABELS = {"male": "男声", "female": "女声", "other": "其他", "group": "群声"}
AGE_LABELS = {"child": "童声", "young": "青年", "middle": "中年", "old": "老年"}


def _root():
    return os.path.realpath(VOICE_ROOT)


def _safe_path(rel):
    root = _root()
    path = os.path.realpath(os.path.join(root, rel))
    try:
        if os.path.commonpath([root, path]) != root:
            return None
    except ValueError:
        return None
    return path if os.path.isfile(path) else None


def _load_manifest():
    path = os.path.join(_root(), "manifest.json")
    try:
        with open(path, "r", encoding="utf-8") as f:
            data = json.load(f)
    except (OSError, ValueError):
        return {}
    items = data.get("items") if isinstance(data, dict) else data
    result = {}
    for item in items or []:
        if isinstance(item, dict) and item.get("path"):
            result[os.path.normpath(item["path"])] = item
    return result


def _site_label(site, meta):
    if meta.get("site_label"):
        return str(meta["site_label"])
    return SITE_LABELS.get(str(site or "").lower(), site or "未分类")


def _cn_label(meta):
    """按性别/年龄/风格生成中文名，如“中年男声·说书人”。"""
    gender = str(meta.get("gender") or "").lower()
    age = str(meta.get("age") or "").lower()
    style = meta.get("style") or meta.get("tags") or []
    if isinstance(style, str):
        style = [style]
    style = [str(s).strip() for s in style if str(s).strip()]
    if age == "child":
        base = "童声"
    else:
        base = (AGE_LABELS.get(age, "") + GENDER_LABELS.get(gender, "")).strip()
    if not base:
        base = GENDER_LABELS.get(gender, "") or "音色"
    if style:
        return base + "·" + style[0]
    return base


def _manifest_path():
    return os.path.join(_root(), "manifest.json")


def _save_manifest(items):
    path = _manifest_path()
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump({"items": items}, f, ensure_ascii=False, indent=2)
    os.replace(tmp, path)


def _audio_info(path):
    """返回 duration/sample_rate/channels；优先 soundfile，失败用 ffprobe。"""
    try:
        import soundfile as sf
        info = sf.info(path)
        dur = float(info.frames) / float(info.samplerate) if info.samplerate else 0.0
        return {"duration": round(dur, 3), "sample_rate": int(info.samplerate),
                "channels": int(info.channels)}
    except Exception:
        pass
    try:
        out = subprocess.check_output(
            ["ffprobe", "-v", "error", "-select_streams", "a:0",
             "-show_entries", "stream=sample_rate,channels",
             "-show_entries", "format=duration", "-of", "json", path],
            text=True, timeout=20)
        data = json.loads(out or "{}")
        stream = (data.get("streams") or [{}])[0]
        return {"duration": round(float((data.get("format") or {}).get("duration") or 0), 3),
                "sample_rate": int(stream.get("sample_rate") or 0),
                "channels": int(stream.get("channels") or 0)}
    except Exception:
        return {"duration": 0.0, "sample_rate": 0, "channels": 0}


def _resolve_source(audio_path):
    """把用户给的路径解析到数据目录内的真实音频文件。"""
    if not audio_path:
        return None
    raw = str(audio_path).strip()
    path = raw if os.path.isabs(raw) else os.path.join(DATA_ROOT, raw)
    path = os.path.realpath(path)
    try:
        if os.path.commonpath([DATA_ROOT, path]) != DATA_ROOT:
            return None
    except ValueError:
        return None
    if not os.path.isfile(path):
        return None
    if os.path.splitext(path)[1].lower() not in ALLOWED_EXTS:
        return None
    return path


def _validate_clone_source(path, ref_text):
    info = _audio_info(path)
    dur = float(info["duration"] or 0)
    sr = int(info["sample_rate"] or 0)
    ch = int(info["channels"] or 0)
    warnings = []
    ready = True
    if not str(ref_text or "").strip():
        ready = False
        warnings.append("缺少参考文本，不能作为 clone 源")
    if dur <= 0:
        ready = False
        warnings.append("无法读取音频时长")
    elif dur < 1.5 or dur > 30:
        ready = False
        warnings.append(f"时长 {dur:.1f}s，建议 3–10s，最长不超过 30s")
    elif dur < 3 or dur > 15:
        warnings.append(f"时长 {dur:.1f}s，3–10s 克隆效果最好")
    if sr and sr < 16000:
        ready = False
        warnings.append(f"采样率 {sr}Hz，低于 16kHz")
    elif sr and sr < 24000:
        warnings.append(f"采样率 {sr}Hz，略低，建议 24kHz 以上")
    if ch > 1:
        warnings.append(f"{ch} 声道，建议单声道")
    if dur > 0 and str(ref_text or "").strip():
        cps = len(str(ref_text).strip()) / dur
        if cps < 1.5 or cps > 8:
            warnings.append(f"文本与音频比例异常（{cps:.1f} 字/秒），请核对 ref_text")
    return {"clone_ready": ready, "duration": dur, "sample_rate": sr,
            "channels": ch, "warnings": warnings}


def _infer_name(text):
    text = str(text or "")
    gender = "男声" if "男" in text else ("女声" if "女" in text else "")
    age = ""
    for key in ("老年", "中年", "青年", "少年", "童"):
        if key in text:
            age = "童声" if key == "童" else key
            break
    styles = [s for s in ("说书人", "评书", "沉稳", "醇厚", "清亮", "沙哑",
                          "官腔", "市井", "腐儒", "粗豪", "尖细", "温柔", "刚烈")
              if s in text]
    base = "童声" if age == "童声" else (age + gender)
    if not base:
        base = gender or "音色"
    return base + ("·" + styles[0] if styles else "")


def _scan():
    root = _root()
    if not os.path.isdir(root):
        return []
    manifest = _load_manifest()
    items = []
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [d for d in dirnames if not d.startswith(".")]
        for filename in filenames:
            if filename.startswith(".") or filename == "manifest.json":
                continue
            ext = os.path.splitext(filename)[1].lower()
            if ext not in ALLOWED_EXTS:
                continue
            full = os.path.join(dirpath, filename)
            rel = os.path.relpath(full, root).replace(os.sep, "/")
            meta = manifest.get(os.path.normpath(rel), {})
            sid = hashlib.sha1(rel.encode("utf-8")).hexdigest()[:16]
            parts = rel.split("/")
            site = meta.get("site") or (parts[0] if len(parts) > 1 else "")
            name = meta.get("name") or _cn_label(meta) or os.path.splitext(filename)[0]
            tags = meta.get("tags") or meta.get("style") or []
            if isinstance(tags, str):
                tags = [tags]
            items.append({
                "id": sid,
                "path": rel,
                "site": site,
                "site_label": _site_label(site, meta),
                "name": name,
                "gender": meta.get("gender") or "",
                "age": meta.get("age") or "",
                "tags": [str(t) for t in tags if str(t).strip()],
                "language": meta.get("language") or "",
                "license": meta.get("license") or "",
                "source_url": meta.get("source_url") or "",
                "author": meta.get("author") or "",
                "notes": meta.get("notes") or "",
                "ref_text": meta.get("ref_text") or "",
                "has_ref_text": bool((meta.get("ref_text") or "").strip()),
                "duration": meta.get("duration"),
                "sample_rate": meta.get("sample_rate"),
                "size": os.path.getsize(full),
                "mtime": int(os.path.getmtime(full)),
                "abs_path": os.path.join(root, rel),
                "url": f"/api/voice_library/{sid}/audio",
            })
    items.sort(key=lambda item: (item["site"], item["name"]))
    return items


def create_voice_router() -> APIRouter:
    router = APIRouter()

    @router.get("/api/voice_library")
    async def list_voices(q: Optional[str] = None, site: Optional[str] = None,
                          gender: Optional[str] = None, age: Optional[str] = None,
                          tag: Optional[str] = None):
        root = _root()
        exists = os.path.isdir(root)
        items = _scan() if exists else []
        if site:
            items = [item for item in items if item.get("site") == site]
        if gender:
            items = [item for item in items if item.get("gender") == gender]
        if age:
            items = [item for item in items if item.get("age") == age]
        if tag:
            items = [item for item in items if tag in item.get("tags", [])]
        if q:
            needle = q.strip().lower()
            items = [item for item in items if needle in (
                (item.get("name") or "") + " " + " ".join(item.get("tags") or []) + " " +
                (item.get("path") or "")).lower()]

        sites = sorted({item.get("site") for item in items if item.get("site")})
        site_labels = {}
        for item in items:
            if item.get("site"):
                site_labels.setdefault(item["site"], item.get("site_label") or item["site"])
        tags = sorted({t for item in items for t in item.get("tags", [])})
        return {
            "root": root,
            "exists": exists,
            "count": len(items),
            "sites": sites,
            "site_labels": site_labels,
            "genders": sorted({item.get("gender") for item in items if item.get("gender")}),
            "ages": sorted({item.get("age") for item in items if item.get("age")}),
            "tags": tags,
            "items": items,
        }

    @router.post("/api/voice_library/check")
    def check_voice(payload: dict = Body(...)):
        path = _resolve_source(payload.get("audio_path"))
        if not path:
            raise HTTPException(status_code=400, detail="音频路径不存在或不在允许目录内")
        result = _validate_clone_source(path, payload.get("ref_text"))
        result["audio_path"] = path
        return result

    @router.post("/api/voice_library/add")
    def add_voice(payload: dict = Body(...)):
        path = _resolve_source(payload.get("audio_path"))
        if not path:
            raise HTTPException(status_code=400, detail="音频路径不存在或不在允许目录内")
        ref_text = str(payload.get("ref_text") or "").strip()
        check = _validate_clone_source(path, ref_text)
        if not check["clone_ready"]:
            raise HTTPException(status_code=400,
                                detail={"message": "不能作为 clone 源", "warnings": check["warnings"]})
        with open(path, "rb") as f:
            raw = f.read()
        digest = hashlib.sha256(raw).hexdigest()
        ext = os.path.splitext(path)[1].lower()
        style = payload.get("style") or []
        if isinstance(style, str):
            style = [s.strip() for s in style.replace("，", ",").split(",") if s.strip()]
        style = [str(s).strip() for s in style if str(s).strip()]
        name = str(payload.get("name") or "").strip()
        description = str(payload.get("description") or "").strip()
        if not name:
            name = _infer_name(description) if description else _cn_label({
                "gender": payload.get("gender") or "",
                "age": payload.get("age") or "",
                "style": style})
        item = {
            "path": "",
            "name": name,
            "site": "generated",
            "site_label": "本书生成",
            "gender": payload.get("gender") or "",
            "age": payload.get("age") or "",
            "style": style,
            "tags": style,
            "language": payload.get("language") or "zh-CN",
            "license": payload.get("license") or "本书生成",
            "source_url": "",
            "author": "VoiceHub",
            "notes": payload.get("notes") or payload.get("source") or "",
            "ref_text": ref_text,
            "duration": check["duration"],
            "sample_rate": check["sample_rate"],
            "sha256": digest,
            "created": time.time(),
        }
        with _MANIFEST_LOCK:
            items = list(_load_manifest().values())
            existing = None
            for it in items:
                if it.get("site") != "generated" or not it.get("path"):
                    continue
                old_hash = it.get("sha256")
                if not old_hash:
                    old_path = _safe_path(it["path"])
                    if old_path:
                        try:
                            with open(old_path, "rb") as f:
                                old_hash = hashlib.sha256(f.read()).hexdigest()
                        except OSError:
                            old_hash = None
                    if old_hash:
                        it["sha256"] = old_hash
                if old_hash == digest:
                    existing = it
                    break
            if existing:
                for key in ("name", "gender", "age", "style", "tags", "ref_text",
                            "license", "notes", "duration", "sample_rate"):
                    if item.get(key) not in (None, "", []):
                        existing[key] = item[key]
                _save_manifest(items)
                rel = existing["path"]
                duplicate = True
            else:
                fname = digest[:16] + ext
                rel = "generated/" + fname
                dst = os.path.join(_root(), rel)
                os.makedirs(os.path.dirname(dst), exist_ok=True)
                if not os.path.exists(dst):
                    shutil.copy2(path, dst)
                item["path"] = rel
                items.append(item)
                _save_manifest(items)
                duplicate = False
        found = next((it for it in _scan() if it["path"] == rel), None)
        if not found:
            raise HTTPException(status_code=500, detail="入库后未能读取音色")
        found["duplicate"] = duplicate
        return found

    @router.delete("/api/voice_library/{voice_id}")
    def delete_voice(voice_id: str):
        with _MANIFEST_LOCK:
            items = list(_load_manifest().values())
            target = None
            for it in items:
                rel = it.get("path") or ""
                if hashlib.sha1(rel.encode("utf-8")).hexdigest()[:16] == voice_id:
                    target = it
                    break
            if not target:
                raise HTTPException(status_code=404, detail="音色不存在")
            items.remove(target)
            _save_manifest(items)
        path = _safe_path(target.get("path") or "")
        if path:
            try:
                os.remove(path)
            except OSError:
                pass
        return {"ok": True, "path": target.get("path")}

    @router.get("/api/voice_library/{voice_id}/audio")
    async def get_voice_audio(voice_id: str):
        for item in _scan():
            if item["id"] != voice_id:
                continue
            path = _safe_path(item["path"])
            if not path:
                raise HTTPException(status_code=404, detail="音色文件不存在")
            ext = os.path.splitext(path)[1].lower()
            return FileResponse(
                path,
                filename=os.path.basename(path),
                media_type=MEDIA_TYPES.get(ext) or mimetypes.guess_type(path)[0] or "application/octet-stream",
            )
        raise HTTPException(status_code=404, detail="音色不存在")

    return router
