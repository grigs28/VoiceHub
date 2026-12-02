"""音效库：扫描只读目录，提供列表、搜索与音频播放。"""

import hashlib
import json
import mimetypes
import os
from typing import Optional

from fastapi import APIRouter, HTTPException
from fastapi.responses import FileResponse

SFX_ROOT = os.environ.get("VOICEHUB_SFX_DIR", "/app/sfx")
ALLOWED_EXTS = {".wav", ".mp3", ".ogg", ".flac", ".m4a"}
MEDIA_TYPES = {
    ".wav": "audio/wav",
    ".mp3": "audio/mpeg",
    ".ogg": "audio/ogg",
    ".flac": "audio/flac",
    ".m4a": "audio/mp4",
}


def _root():
    return os.path.realpath(SFX_ROOT)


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
    root = _root()
    path = os.path.join(root, "manifest.json")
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


def _scan():
    root = _root()
    if not os.path.isdir(root):
        return []
    manifest = _load_manifest()
    items = []
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [d for d in dirnames if not d.startswith(".")]
        for filename in filenames:
            if filename.startswith("."):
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
            fallback_category = parts[1] if len(parts) > 2 else "未分类"
            category = meta.get("category") or fallback_category
            items.append({
                "id": sid,
                "path": rel,
                "site": site,
                "name": meta.get("name") or os.path.splitext(filename)[0],
                "category": category,
                "tags": meta.get("tags") or [],
                "license": meta.get("license") or "",
                "source_url": meta.get("source_url") or "",
                "author": meta.get("author") or "",
                "notes": meta.get("notes") or "",
                "duration": meta.get("duration"),
                "size": os.path.getsize(full),
                "mtime": int(os.path.getmtime(full)),
                "url": f"/api/sfx/{sid}/audio",
            })
    items.sort(key=lambda item: (item["category"], item["name"]))
    return items


def create_sfx_router() -> APIRouter:
    router = APIRouter()

    @router.get("/api/sfx")
    async def list_sfx(q: Optional[str] = None, category: Optional[str] = None,
                       site: Optional[str] = None):
        root = _root()
        exists = os.path.isdir(root)
        items = _scan() if exists else []
        if site:
            items = [item for item in items if item.get("site") == site]
        if category:
            items = [item for item in items if item.get("category") == category]
        if q:
            needle = q.strip().lower()
            items = [item for item in items if needle in (
                (item.get("name") or "") + " " + " ".join(item.get("tags") or []) + " " +
                (item.get("path") or "")).lower()]
        categories = sorted({item.get("category") for item in items if item.get("category")})
        sites = sorted({item.get("site") for item in items if item.get("site")})
        return {
            "root": root,
            "exists": exists,
            "count": len(items),
            "categories": categories,
            "sites": sites,
            "items": items,
        }

    @router.get("/api/sfx/{sfx_id}/audio")
    async def get_sfx_audio(sfx_id: str):
        for item in _scan():
            if item["id"] != sfx_id:
                continue
            path = _safe_path(item["path"])
            if not path:
                raise HTTPException(status_code=404, detail="音效文件不存在")
            ext = os.path.splitext(path)[1].lower()
            return FileResponse(
                path,
                filename=os.path.basename(path),
                media_type=MEDIA_TYPES.get(ext) or mimetypes.guess_type(path)[0] or "application/octet-stream",
            )
        raise HTTPException(status_code=404, detail="音效不存在")

    return router
