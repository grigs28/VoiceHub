"""分段音量：临时副本试听，保存时备份并替换原音频。"""

import os
import shutil
import subprocess
import tempfile
import time
import uuid

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from media_library import qc as qc_lib

VOLUME_MIN = -24.0
VOLUME_MAX = 12.0
CODECS = {
    ".mp3": ["-c:a", "libmp3lame", "-q:a", "2"],
    ".wav": ["-c:a", "pcm_s16le"],
    ".m4a": ["-c:a", "aac", "-b:a", "192k"],
    ".flac": ["-c:a", "flac"],
    ".ogg": ["-c:a", "libvorbis", "-q:a", "5"],
}


class VolumeRequest(BaseModel):
    volume_db: float = 0.0


def _clamp_db(value):
    try:
        return max(VOLUME_MIN, min(VOLUME_MAX, float(value)))
    except (TypeError, ValueError):
        raise HTTPException(status_code=400, detail="音量参数无效")


def _source_path(manager, chunk):
    rel = chunk.get("audio_path")
    if not rel:
        raise HTTPException(status_code=400, detail="该分段还没有音频，请先生成")
    path = os.path.realpath(os.path.join(manager.root_dir, rel))
    if not os.path.isfile(path):
        raise HTTPException(status_code=404, detail="分段音频文件不存在")
    return path


def _render(src, dst, db):
    gain = 10 ** (db / 20.0)
    filters = f"volume={gain:.6f}"
    if db > 0:
        filters += ",alimiter=limit=0.95"
    ext = os.path.splitext(src)[1].lower()
    codec = CODECS.get(ext, ["-c:a", "libmp3lame", "-q:a", "2"])
    cmd = ["ffmpeg", "-y", "-i", src, "-af", filters, *codec, dst]
    proc = subprocess.run(cmd, capture_output=True, timeout=300)
    if proc.returncode != 0:
        tail = (proc.stderr or b"").decode("utf-8", "ignore")[-400:]
        raise HTTPException(status_code=500, detail=f"音量处理失败：{tail}")


def _preview_dir(manager):
    path = os.path.join(os.path.realpath(manager.voicelines_dir), "previews")
    os.makedirs(path, exist_ok=True)
    return path


def _cleanup_previews(path, max_age=3600):
    now = time.time()
    try:
        for name in os.listdir(path):
            full = os.path.join(path, name)
            try:
                if os.path.isfile(full) and now - os.path.getmtime(full) > max_age:
                    os.remove(full)
            except OSError:
                pass
    except OSError:
        pass


def create_volume_router(manager) -> APIRouter:
    router = APIRouter()

    @router.post("/api/chunks/{index}/volume/preview")
    async def preview_chunk_volume(index: int, request: VolumeRequest):
        chunks = manager.load_chunks()
        if not (0 <= index < len(chunks)):
            raise HTTPException(status_code=404, detail="分段不存在")
        db = _clamp_db(request.volume_db)
        src = _source_path(manager, chunks[index])
        pdir = _preview_dir(manager)
        _cleanup_previews(pdir)
        ext = os.path.splitext(src)[1].lower() or ".mp3"
        name = f"chunk_{index}_{uuid.uuid4().hex[:8]}{ext}"
        dst = os.path.join(pdir, name)
        _render(src, dst, db)
        return {
            "status": "ok",
            "url": f"/voicelines/previews/{name}?t={int(time.time())}",
            "volume_db": db,
            "preview": True,
        }

    @router.post("/api/chunks/{index}/volume/save")
    async def save_chunk_volume(index: int, request: VolumeRequest):
        chunks = manager.load_chunks()
        if not (0 <= index < len(chunks)):
            raise HTTPException(status_code=404, detail="分段不存在")
        db = _clamp_db(request.volume_db)
        src = _source_path(manager, chunks[index])
        if abs(db) < 0.05:
            return {"status": "ok", "volume_db": 0, "audio_path": chunks[index].get("audio_path")}
        ext = os.path.splitext(src)[1].lower() or ".mp3"
        fd, tmp = tempfile.mkstemp(prefix=".vol_", suffix=ext, dir=os.path.dirname(src))
        os.close(fd)
        try:
            _render(src, tmp, db)
            backup = src + ".bak-" + time.strftime("%Y%m%d-%H%M%S")
            shutil.copy2(src, backup)
            os.replace(tmp, src)
            tmp = None
        finally:
            if tmp and os.path.exists(tmp):
                try:
                    os.remove(tmp)
                except OSError:
                    pass
        qc_result = None
        try:
            qc_result = qc_lib.check_chunk(
                {**chunks[index], "status": "done"}, src, manager._qc_config())
        except Exception:  # noqa: BLE001
            pass
        manager._update_chunk_fields(index, volume_db=0, qc=qc_result)
        return {
            "status": "ok",
            "volume_db": 0,
            "applied_db": db,
            "audio_path": chunks[index].get("audio_path"),
            "backup": os.path.basename(backup),
        }

    @router.post("/api/voices/{speaker}/volume/preview")
    async def preview_voice_volume(speaker: str, request: VolumeRequest):
        """角色级音量试听：取该角色一个较短的分段，临时加增益后播放。"""
        chunks = manager.load_chunks()
        candidates = [
            c for c in chunks
            if str(c.get("speaker") or "") == speaker
            and c.get("status") == "done"
            and c.get("audio_path")
        ]
        if not candidates:
            raise HTTPException(status_code=404, detail="该角色还没有可试听的分段，请先生成音频")
        candidates.sort(key=lambda c: (
            0 if 4 <= len(str(c.get("text") or "")) <= 80 else 1,
            len(str(c.get("text") or "")),
        ))
        sample = candidates[0]
        src = _source_path(manager, sample)
        db = _clamp_db(request.volume_db)
        pdir = _preview_dir(manager)
        _cleanup_previews(pdir)
        ext = os.path.splitext(src)[1].lower() or ".mp3"
        name = f"voice_{uuid.uuid4().hex[:10]}{ext}"
        dst = os.path.join(pdir, name)
        _render(src, dst, db)
        return {
            "status": "ok",
            "url": f"/voicelines/previews/{name}?t={int(time.time())}",
            "volume_db": db,
            "sample_chunk": sample.get("id"),
        }

    return router
