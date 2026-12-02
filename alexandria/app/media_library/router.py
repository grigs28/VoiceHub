"""合并音频播放列表接口。"""

import glob
import json
import os
import re
from typing import Callable

from fastapi import APIRouter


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

        seen = set()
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
            seen.add(index)

        # manifest 缺失或不完整时，补扫目录
        for path in glob.glob(os.path.join(cdir, "chapter_*.mp3")):
            match = re.search(r"chapter_(\d+)\.mp3$", os.path.basename(path))
            if not match:
                continue
            index = int(match.group(1))
            if index in seen:
                continue
            info = _file_info(path, _chapter_url(index))
            if not info:
                continue
            info["chapter"] = index
            info["title"] = f"第 {index} 章"
            info["duration"] = None
            chapters.append(info)

        chapters.sort(key=lambda item: item.get("chapter") or 0)
        return {"combined": combined, "chapters": chapters}

    return router
