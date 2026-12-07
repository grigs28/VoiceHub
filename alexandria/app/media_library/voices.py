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
from typing import Optional

from fastapi import APIRouter, HTTPException
from fastapi.responses import FileResponse

VOICE_ROOT = os.environ.get("VOICEHUB_VOICE_LIBRARY_DIR", "/app/data/voice_library")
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
