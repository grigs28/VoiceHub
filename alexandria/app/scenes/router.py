"""场景卡 HTTP 接口。

以工厂函数返回 APIRouter，避免与 app.py 形成循环依赖。
"""

import json
import os
from typing import Callable, Dict, List

from fastapi import APIRouter
from pydantic import BaseModel

from utils import atomic_json_write


class SceneDocUpdate(BaseModel):
    version: int = 1
    scenes: List[Dict] = []


def _load_json(path, default):
    try:
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return default


def create_scenes_router(scenes_path: Callable[[], str],
                         log_event: Callable[[str, str], None]) -> APIRouter:
    router = APIRouter()

    def load_doc():
        data = _load_json(scenes_path(), None)
        if not isinstance(data, dict):
            return {"version": 1, "scenes": []}
        scenes = data.get("scenes")
        if not isinstance(scenes, list):
            scenes = []
        return {"version": int(data.get("version") or 1), "scenes": scenes}

    @router.get("/api/script_scenes")
    async def get_script_scenes():
        """返回当前小说的场景卡；没有时返回空列表。"""
        return load_doc()

    @router.put("/api/script_scenes")
    async def update_script_scenes(request: SceneDocUpdate):
        """保存场景卡（前端编辑场景用）。"""
        path = scenes_path()
        os.makedirs(os.path.dirname(path), exist_ok=True)
        doc = {"version": request.version or 1, "scenes": request.scenes}
        atomic_json_write(doc, path)
        log_event("script_edit", f"保存场景卡：{len(request.scenes)} 场")
        return {"status": "ok", "scenes": len(request.scenes)}

    return router
