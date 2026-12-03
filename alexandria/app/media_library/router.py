"""合并音频播放列表接口。"""

import glob
import json
import os
import re
from typing import Callable

from fastapi import APIRouter, HTTPException
from fastapi.responses import FileResponse


def _file_info(path: str, url: str) -> dict | None:
    if not path or not os.path.isfile(path):
        return None
    stat = os.stat(path)
    return {
        "url": url,
        "filename": os.path.basename(path),
        "size": stat.st_size,
        "mtime": int(stat.st_mtime),
    }


def _chapter_url(index: int) -> str:
    return f"/api/chapter_audio/{index}"


def create_media_router(combined_path: Callable[[], str],
                        chapter_audio_dir: Callable[[], str]) -> APIRouter:
    router = APIRouter()

    @router.get("/api/merged_audio")
    async def list_merged_audio():
        """返回整本合并音频与按章合并文件，供播放抽匣使用。"""
        combined = _file_info(combined_path(), "/api/audiobook")
        cdir = chapter_audio_dir()
        manifest_path = os.path.join(cdir, "manifest.json")
        chapters = []

        data = {}
        try:
            with open(manifest_path, "r", encoding="utf-8") as f:
                data = json.load(f)
        except (OSError, ValueError):
            data = {}

        seen_files = set()
        for item in (data.get("chapters") or []) if isinstance(data, dict) else []:
            try:
                index = int(item.get("chapter"))
            except (TypeError, ValueError):
                continue
            filename = item.get("filename") or f"chapter_{index:05d}.mp3"
            path = os.path.join(cdir, filename)
            info = _file_info(path, _chapter_url(index))
            if not info:
                continue
            info["chapter"] = index
            info["title"] = item.get("title") or f"第 {index} 章"
            info["duration"] = item.get("duration_sec")
            chapters.append(info)
            seen_files.add(filename)

        # manifest 缺失或不完整时，补扫目录
        for path in glob.glob(os.path.join(cdir, "chapter_*.mp3")):
            filename = os.path.basename(path)
            if filename in seen_files:
                continue
            match = re.search(r"chapter_(\d+)(?:_([A-Za-z0-9._-]+))?\.mp3$", filename)
            if not match:
                continue
            index = int(match.group(1))
            suffix = match.group(2)
            url = (f"/api/model_compare/{filename}" if suffix
                   else _chapter_url(index))
            info = _file_info(path, url)
            if not info:
                continue
            info["chapter"] = index
            info["variant"] = suffix or ""
            info["title"] = f"第 {index} 章" + (f" · {suffix}" if suffix else "")
            info["duration"] = None
            chapters.append(info)

        chapters.sort(key=lambda item: (item.get("chapter") or 0, item.get("variant") or ""))
        return {"combined": combined, "chapters": chapters}

    @router.get("/api/model_compare/{filename}")
    async def get_model_variant(filename: str):
        if not re.fullmatch(r"[A-Za-z0-9._-]+\.mp3", filename or ""):
            raise HTTPException(status_code=400, detail="非法文件名")
        path = os.path.join(chapter_audio_dir(), filename)
        if not os.path.isfile(path):
            raise HTTPException(status_code=404, detail="对比音频不存在")
        return FileResponse(path, filename=filename, media_type="audio/mpeg")

    return router
