import os
import sys
import gc
import csv
import json
import asyncio
import shutil
import logging
import base64
import hashlib
import hmac
import secrets
import uuid
from fastapi import (FastAPI, UploadFile, File, Form, HTTPException,
                     BackgroundTasks, Request)
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse, Response, RedirectResponse, JSONResponse
from pydantic import BaseModel, field_validator
from starlette.middleware.base import BaseHTTPMiddleware
from typing import List, Optional, Dict
import re
import time
import datetime
import queue
import threading
import zipfile
import io
import subprocess
import aiofiles
import requests
from utils import atomic_json_write
from scenes.router import create_scenes_router
from media_library.router import create_media_router
from media_library.volume import create_volume_router
from media_library.sfx import create_sfx_router
from media_library.voices import (create_voice_router, _load_manifest as _load_voice_library_manifest,
                                  _save_manifest as _save_voice_library_manifest,
                                  _validate_clone_source as _validate_voice_library_source,
                                  _MANIFEST_LOCK as _VOICE_LIBRARY_LOCK)
from media_library.balance import create_balance_router
from media_library.pronunciation_api import create_pronunciation_router
from media_library import qc as qc_lib
from html.parser import HTMLParser
import xml.etree.ElementTree as ET
from math import ceil

# Import ProjectManager
from project import (MODEL_ALIAS_DICT, MODEL_ALIAS_TITLE, ProjectManager)
from tts import TTSEngine
import pronunciation as pronunciation_lib
from default_prompts import load_default_prompts
from review_prompts import load_review_prompts
from persona_prompts import load_persona_prompts
from hf_utils import fetch_builtin_manifest, download_builtin_adapter, is_adapter_downloaded
from story_arcs import (
    STORY_ARCS_FILENAME,
    default_doc as default_story_arcs,
    load_doc as load_story_arcs,
    save_doc as save_story_arcs,
    arc_for_chapter,
    chapter_prompt as arc_chapter_prompt,
    compose_system as compose_arc_system,
    compose_user as compose_arc_user,
    compose_review_system as compose_arc_review,
    compose_persona_system as compose_arc_persona,
)

# Setup logging
logging.basicConfig(level=logging.INFO)
logger = logging.getLogger("VoiceHubUI")

APP_VERSION = "0.3.39"
app = FastAPI(title="VoiceHub 书声")

# Paths
BASE_DIR = os.path.dirname(os.path.abspath(__file__))
ROOT_DIR = os.path.dirname(BASE_DIR)
CONFIG_PATH = os.environ.get("ALEXANDRIA_CONFIG_PATH") or os.path.join(BASE_DIR, "config.json")
DATA_DIR = os.path.dirname(CONFIG_PATH)
AUTH_OVERRIDE_PATH = os.path.join(DATA_DIR, "auth.json")
CHAPTERS_PATH = os.path.join(DATA_DIR, "chapters.json")
CHAPTER_PROGRESS_PATH = os.path.join(DATA_DIR, "chapter_progress.json")
SCRIPT_PARTS_DIR = os.path.join(DATA_DIR, "script_parts")

# ── 小说库：每个小说一个目录，通过 data/ 下的符号链接切换当前小说 ──
def _novel_json(path, default):
    try:
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return default


NOVELS_ROOT = os.path.join(DATA_DIR, "novels")
NOVELS_INDEX = os.path.join(DATA_DIR, "novels.json")
NOVEL_TYPES = {"single", "multi", "radio_drama", "short_video"}
NOVEL_TYPE_DEFAULT = "multi"

NOVEL_ITEMS = [
    "chapters.json", "chapter_progress.json", "annotated_script.json",
    "script_scenes.json",
    "chunks.json", "voice_config.json", "state.json", "config.json",
    "cloned_audiobook.mp3", "audiobook.m4b",
    "script_parts", "uploads", "voicelines", "designed_voices",
    "clone_voices", "merge_assets", "chapter_audio", "logs",
    "scripts", "preparer_output", "dataset_builder", "lora_datasets",
    "lora_models", "persona_refs",
]


def _novel_dir(novel_id: str) -> str:
    return os.path.join(NOVELS_ROOT, novel_id)


def _active_novel_record():
    index = _novels_index()
    active = index.get("active") or ""
    if not active:
        return None
    return next((n for n in index.get("novels", []) if n.get("id") == active), None)


def _active_scenes_path() -> str:
    novel = _active_novel_record()
    if novel:
        return os.path.join(_novel_dir(novel["id"]), "script_scenes.json")
    return SCENES_PATH


def _active_story_arcs_path() -> str:
    novel = _active_novel_record()
    if novel:
        return os.path.join(_novel_dir(novel["id"]), STORY_ARCS_FILENAME)
    return os.path.join(DATA_DIR, STORY_ARCS_FILENAME)


def _with_story_arcs(cmd):
    path = _active_story_arcs_path()
    if os.path.exists(path):
        cmd += ["--story-arcs-file", path]
    return cmd


def _scene_mode_active() -> bool:
    novel = _active_novel_record()
    return bool(novel and novel.get("type") == "radio_drama")


# 场景卡接口独立在 scenes/router.py；这里只注入当前小说的存储路径。
app.include_router(create_scenes_router(
    _active_scenes_path, lambda *args: _log_event(*args)))
app.include_router(create_media_router(
    lambda: AUDIOBOOK_PATH, lambda: project_manager.chapter_audio_dir))


def _ensure_novel_config(novel_id: str):
    """每个小说独立的 config.json；首次创建/打开时从当前配置继承。"""
    target = os.path.join(_novel_dir(novel_id), "config.json")
    if os.path.exists(target):
        return
    try:
        source = os.path.realpath(CONFIG_PATH)
        if os.path.isfile(source) and os.path.realpath(target) != source:
            os.makedirs(os.path.dirname(target), exist_ok=True)
            shutil.copy2(source, target)
    except OSError:
        pass


def _novels_index():
    data = _novel_json(NOVELS_INDEX, None)
    if not isinstance(data, dict):
        return {"active": "", "novels": []}
    data.setdefault("active", "")
    data.setdefault("novels", [])
    return data


def _save_novels_index(data):
    os.makedirs(NOVELS_ROOT, exist_ok=True)
    atomic_json_write(data, NOVELS_INDEX)


def _new_novel_id(name):
    base = re.sub(r"[^A-Za-z0-9\u4e00-\u9fff_-]+", "_", name or "novel")[:40]
    return f"{base}_{uuid.uuid4().hex[:6]}"


def _switch_novel_links(novel_id):
    """把 data/ 下的条目指向 novels/<id>/，让现有全局接口自动使用当前小说。"""
    target_dir = _novel_dir(novel_id)
    os.makedirs(target_dir, exist_ok=True)
    for item in NOVEL_ITEMS:
        target = os.path.join(target_dir, item)
        link = os.path.join(DATA_DIR, item)
        if item.endswith(".json") or item.endswith(".mp3") or item.endswith(".m4b"):
            os.makedirs(os.path.dirname(target), exist_ok=True)
        else:
            os.makedirs(target, exist_ok=True)
        if os.path.islink(link):
            try:
                os.unlink(link)
            except OSError:
                pass
        elif os.path.exists(link):
            # 首次迁移：把现有数据挪进当前小说目录
            try:
                shutil.move(link, target)
            except Exception as e:
                logger.warning(f"迁移 {link} 失败: {e}")
        if not os.path.lexists(link):
            os.symlink(target, link)


def _novel_source_name(novel_id):
    state = _novel_json(os.path.join(_novel_dir(novel_id), "state.json"), {})
    if not isinstance(state, dict):
        return ""
    sources = state.get("sources")
    if isinstance(sources, list) and len(sources) > 1:
        return f"{len(sources)} 个源文件"
    path = state.get("input_file_path")
    return os.path.basename(path) if path else ""


def _source_entries(novel_id=None):
    """当前小说（或指定小说）的源文件列表。"""
    state_path = (os.path.join(_novel_dir(novel_id), "state.json")
                  if novel_id else os.path.join(ROOT_DIR, "state.json"))
    state = _load_json_file(state_path, {})
    if not isinstance(state, dict):
        return []
    sources = state.get("sources")
    if isinstance(sources, list) and sources:
        entries = [s for s in sources if isinstance(s, dict) and s.get("path")]
        return sorted(entries, key=lambda s: int(s.get("order") or 0))
    path = state.get("input_file_path")
    return [{"path": path, "name": os.path.basename(path), "order": 1}] if path else []


def _source_text(novel_id=None):
    """按顺序拼接全部源文件文本；返回 (names, text)。"""
    entries = _source_entries(novel_id)
    names = []
    parts = []
    for entry in entries:
        path = entry.get("path")
        if not path or not os.path.exists(path):
            continue
        try:
            text = _read_text_auto(path)
        except OSError:
            continue
        if text.strip():
            parts.append(text.strip())
            names.append(entry.get("name") or os.path.basename(path))
    return names, "\n\n".join(parts)


def _novel_phase(novel_id):
    d = _novel_dir(novel_id)
    chapters = _novel_json(os.path.join(d, "chapters.json"), None)
    script = _novel_json(os.path.join(d, "annotated_script.json"), None)
    chunks = _novel_json(os.path.join(d, "chunks.json"), None)
    voices = _novel_json(os.path.join(d, "voice_config.json"), None)
    progress = _novel_json(os.path.join(d, "chapter_progress.json"), None)

    chapter_list = chapters.get("chapters", []) if isinstance(chapters, dict) else []
    chapter_count = len(chapter_list)
    selected_indices = set()
    for ch in chapter_list:
        if not isinstance(ch, dict) or not ch.get("selected", True):
            continue
        try:
            selected_indices.add(int(ch.get("index")))
        except (TypeError, ValueError):
            pass

    script_list = script if isinstance(script, list) else []
    entries = len(script_list)
    chunk_list = chunks if isinstance(chunks, list) else []
    chunk_total = len(chunk_list)
    chunk_done = sum(1 for c in chunk_list if c.get("status") == "done")
    voice_map = voices if isinstance(voices, dict) else {}
    voice_count = len(voice_map)

    progress_map = {}
    if isinstance(progress, dict):
        progress_map = progress.get("chapters", {}) or {}
    progress_done = set()
    for key, value in progress_map.items():
        if isinstance(value, dict) and value.get("status") == "done":
            try:
                progress_done.add(int(key))
            except (TypeError, ValueError):
                pass

    script_chapters = set()
    for entry in script_list:
        chapter = entry.get("chapter") if isinstance(entry, dict) else None
        if chapter is None:
            continue
        try:
            script_chapters.add(int(chapter))
        except (TypeError, ValueError):
            pass

    if selected_indices:
        script_total = len(selected_indices)
        script_done = len(selected_indices & (script_chapters | progress_done))
    else:
        script_total = 1 if entries else 0
        script_done = 1 if entries else 0

    speakers = set()
    for entry in script_list:
        if not isinstance(entry, dict):
            continue
        if selected_indices:
            try:
                if int(entry.get("chapter")) not in selected_indices:
                    continue
            except (TypeError, ValueError):
                continue
        speaker = entry.get("speaker")
        if speaker:
            speakers.add(speaker)

    voice_total = len(speakers)
    voice_done = sum(
        1 for speaker in speakers
        if _voice_config_complete(voice_map.get(speaker, {}))
    )
    merged = os.path.exists(os.path.join(d, "cloned_audiobook.mp3"))

    step_done = [
        os.path.isfile(os.path.join(d, "config.json")),
        bool(chapter_count and selected_indices),
        bool(entries),
        bool(voice_total and voice_done >= voice_total),
        bool(chunk_total and chunk_done >= chunk_total),
        bool(merged),
    ]
    # 步骤必须按顺序完成；前置步骤未完成时，后续步骤也不算完成
    for i in range(1, len(step_done)):
        if not step_done[i - 1]:
            step_done[i] = False

    if not step_done[1]:
        phase = "chapters" if chapter_count else "uploaded"
    elif not step_done[2]:
        phase = "chapters"
    elif not step_done[3]:
        phase = "script"
    elif not step_done[4]:
        phase = "voices"
    elif not step_done[5]:
        phase = "audio"
    else:
        phase = "done"

    return {
        "phase": phase,
        "chapter_count": chapter_count,
        "chapter_selected": len(selected_indices),
        "script_entries": entries,
        "script_total": script_total,
        "script_done": script_done,
        "voice_count": voice_count,
        "voice_total": voice_total,
        "voice_done": voice_done,
        "chunk_total": chunk_total,
        "chunk_done": chunk_done,
        "merged": merged,
        "step_done": step_done,
    }

def _novel_public(item):
    nid = item.get("id", "")
    stats = _novel_phase(nid)
    source = _novel_source_name(nid) or item.get("source_file", "")
    name = item.get("name") or "未命名小说"
    if name in ("默认小说", "未命名小说") and source:
        name = os.path.splitext(source)[0] or name
    ntype = item.get("type") or NOVEL_TYPE_DEFAULT
    if ntype not in NOVEL_TYPES:
        ntype = NOVEL_TYPE_DEFAULT
    return {
        "id": nid,
        "name": name,
        "type": ntype,
        "source_file": source,
        "created_at": item.get("created_at", ""),
        "updated_at": item.get("updated_at", ""),
        **stats,
    }


def ensure_novels():
    os.makedirs(NOVELS_ROOT, exist_ok=True)
    index = _novels_index()
    if not index["novels"]:
        nid = _new_novel_id("默认小说")
        os.makedirs(_novel_dir(nid), exist_ok=True)
        now = datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S")
        index = {"active": nid, "novels": [{
            "id": nid, "name": "默认小说", "type": NOVEL_TYPE_DEFAULT,
            "created_at": now, "updated_at": now,
            "source_file": "",
        }]}
        _save_novels_index(index)
    active = index.get("active") or index["novels"][0]["id"]
    if not any(n.get("id") == active for n in index["novels"]):
        active = index["novels"][0]["id"]
    index["active"] = active
    _save_novels_index(index)
    _ensure_novel_config(active)
    _switch_novel_links(active)
    return active


def active_novel_id():
    return _novels_index().get("active", "")

ensure_novels()


def _update_active_novel(**fields):
    index = _novels_index()
    active = index.get("active")
    for item in index["novels"]:
        if item.get("id") == active:
            item.update(fields)
            item["updated_at"] = datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S")
            break
    _save_novels_index(index)
VOICE_CONFIG_PATH = os.path.join(ROOT_DIR, "voice_config.json")
SCRIPT_PATH = os.path.join(ROOT_DIR, "annotated_script.json")
SCENES_PATH = os.path.join(DATA_DIR, "script_scenes.json")
AUDIOBOOK_PATH = os.path.join(ROOT_DIR, "cloned_audiobook.mp3")
M4B_PATH = os.path.join(ROOT_DIR, "audiobook.m4b")
UPLOADS_DIR = os.path.join(BASE_DIR, "uploads")
SCRIPTS_DIR = os.path.join(ROOT_DIR, "scripts")
CHUNKS_PATH = os.path.join(ROOT_DIR, "chunks.json")
DESIGNED_VOICES_DIR = os.path.join(ROOT_DIR, "designed_voices")
TTS_COMPARE_DIR = os.path.join(DATA_DIR, "tts_compare")
os.makedirs(TTS_COMPARE_DIR, exist_ok=True)
CLONE_VOICES_DIR = os.path.join(ROOT_DIR, "clone_voices")
LORA_MODELS_DIR = os.path.join(ROOT_DIR, "lora_models")
LORA_DATASETS_DIR = os.path.join(ROOT_DIR, "lora_datasets")
BUILTIN_LORA_DIR = os.path.join(ROOT_DIR, "builtin_lora")
DATASET_BUILDER_DIR = os.path.join(ROOT_DIR, "dataset_builder")
PREPARER_SCRIPT_PATH = os.path.join(BASE_DIR, "alexandria_preparer.py")
PREPARER_OUTPUT_DIR = os.path.join(ROOT_DIR, "preparer_output")

os.makedirs(UPLOADS_DIR, exist_ok=True)
os.makedirs(SCRIPTS_DIR, exist_ok=True)
os.makedirs(DESIGNED_VOICES_DIR, exist_ok=True)
os.makedirs(CLONE_VOICES_DIR, exist_ok=True)
os.makedirs(LORA_MODELS_DIR, exist_ok=True)
os.makedirs(LORA_DATASETS_DIR, exist_ok=True)
os.makedirs(DATASET_BUILDER_DIR, exist_ok=True)
os.makedirs(PREPARER_OUTPUT_DIR, exist_ok=True)

# Mount static files with absolute path
STATIC_DIR = os.path.join(BASE_DIR, "static")
os.makedirs(STATIC_DIR, exist_ok=True)
app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")

# Create voicelines directory if it doesn't exist to prevent startup error
VOICELINES_DIR = os.path.join(ROOT_DIR, "voicelines")
os.makedirs(VOICELINES_DIR, exist_ok=True)
app.mount("/voicelines", StaticFiles(directory=VOICELINES_DIR), name="voicelines")

# Designed voices directory for voice designer feature
app.mount("/designed_voices", StaticFiles(directory=DESIGNED_VOICES_DIR), name="designed_voices")
app.mount("/tts_compare", StaticFiles(directory=TTS_COMPARE_DIR), name="tts_compare")

# 全局音色库：供浏览器试听 /app/data/voice_library 下的参考音
VOICE_LIBRARY_DIR = os.environ.get("VOICEHUB_VOICE_LIBRARY_DIR", "/app/data/voice_library")
os.makedirs(VOICE_LIBRARY_DIR, exist_ok=True)
app.mount("/voice_library", StaticFiles(directory=VOICE_LIBRARY_DIR), name="voice_library")

# Clone voices directory for user-uploaded reference audio
app.mount("/clone_voices", StaticFiles(directory=CLONE_VOICES_DIR), name="clone_voices")

# LoRA models directory for trained adapter test audio
app.mount("/lora_models", StaticFiles(directory=LORA_MODELS_DIR), name="lora_models")

# Built-in LoRA adapters directory
os.makedirs(BUILTIN_LORA_DIR, exist_ok=True)
app.mount("/builtin_lora", StaticFiles(directory=BUILTIN_LORA_DIR), name="builtin_lora")

# Dataset builder directory for preview audio
app.mount("/dataset_builder", StaticFiles(directory=DATASET_BUILDER_DIR), name="dataset_builder")

# Initialize Project Manager
project_manager = ProjectManager(ROOT_DIR)


def _chunk_log_sink(index, entry):
    """把手动分段日志同步到全局“运行日志”。"""
    message = f"分段 #{index + 1} {entry.get('event') or ''}"
    if entry.get("message"):
        message += " · " + str(entry["message"])
    if entry.get("model"):
        message += " · " + str(entry["model"])
    _log_event("audio", message)


project_manager.set_chunk_log_sink(_chunk_log_sink)
app.include_router(create_volume_router(project_manager))
app.include_router(create_sfx_router())
app.include_router(create_voice_router())
app.include_router(create_balance_router(project_manager))
app.include_router(create_pronunciation_router(project_manager))

# Reset any chunks stuck in "generating" from a prior interrupted session
_startup_chunks = project_manager.load_chunks()
if _startup_chunks:
    _reset_count = 0
    for chunk in _startup_chunks:
        if chunk.get("status") == "generating":
            chunk["status"] = "pending"
            _reset_count += 1
    if _reset_count:
        project_manager.save_chunks(_startup_chunks)
        print(f"Startup: reset {_reset_count} stuck 'generating' chunk(s) to 'pending'")
    del _startup_chunks, _reset_count

# 容器重启时，上次中断的章节生成会停留在 running，重置为待生成以便继续。
try:
    if os.path.exists(CHAPTER_PROGRESS_PATH):
        with open(CHAPTER_PROGRESS_PATH, "r", encoding="utf-8") as f:
            _startup_progress = json.load(f)
        _progress_changed = 0
        for _item in (_startup_progress.get("chapters", {}) or {}).values():
            if isinstance(_item, dict) and _item.get("status") == "running":
                _item["status"] = "pending"
                _item["error"] = "上次任务中断，等待继续"
                _progress_changed += 1
        if _progress_changed:
            atomic_json_write(_startup_progress, CHAPTER_PROGRESS_PATH)
            print(f"Startup: reset {_progress_changed} interrupted chapter(s) to pending")
        del _startup_progress, _progress_changed
except (OSError, ValueError, TypeError):
    pass

_SESSION_TTL = 24 * 3600

_SESSION_SECRET = os.environ.get("VOICEHUB_SESSION_SECRET")
if not _SESSION_SECRET:
    _SESSION_SECRET = secrets.token_hex(32)
    logger.warning(
        "VOICEHUB_SESSION_SECRET 未设置，使用进程内随机密钥；重启后会话失效")


def _session_secret():
    assert _SESSION_SECRET, "会话密钥未初始化"
    return _SESSION_SECRET


def _cookie_secure():
    # 默认 Secure；仅本地 HTTP 调试时显式设置 VOICEHUB_INSECURE_COOKIE=1
    return os.environ.get("VOICEHUB_INSECURE_COOKIE", "").lower() not in (
        "1", "true", "yes", "on")


def _epoch_path():
    return os.path.join(os.path.dirname(CONFIG_PATH), "session_epoch")


def _current_epoch():
    try:
        with open(_epoch_path(), "r", encoding="utf-8") as f:
            return int(f.read().strip() or "0")
    except Exception:
        return 0


def _bump_epoch():
    epoch = _current_epoch() + 1
    try:
        path = _epoch_path()
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w", encoding="utf-8") as f:
            f.write(str(epoch))
        os.chmod(path, 0o600)
    except OSError:
        logger.warning("session epoch 写入失败，退出登录只在当前进程内生效")
    return epoch


def _sign_session(user):
    exp = int(time.time()) + _SESSION_TTL
    epoch = _current_epoch()
    payload = f"{user}|{exp}|{epoch}"
    sig = hmac.new(_session_secret().encode(), payload.encode(),
                   hashlib.sha256).hexdigest()
    return base64.urlsafe_b64encode(f"{payload}|{sig}".encode()).decode()


def _verify_session(token):
    try:
        raw = base64.urlsafe_b64decode((token or "").encode()).decode()
        user, exp, epoch, sig = raw.rsplit("|", 3)
        if int(exp) < time.time() or int(epoch) != _current_epoch():
            return None
        expected = hmac.new(_session_secret().encode(),
                            f"{user}|{exp}|{epoch}".encode(),
                            hashlib.sha256).hexdigest()
        return user if hmac.compare_digest(sig, expected) else None
    except Exception:
        return None


# --- 登录限速（内存态，按客户端 IP；防暴力破解） ---
_LOGIN_MAX_FAILS = int(os.environ.get("VOICEHUB_LOGIN_MAX_FAILS", "5"))
_LOGIN_WINDOW = float(os.environ.get("VOICEHUB_LOGIN_WINDOW", "600"))
_LOGIN_LOCK_BASE = float(os.environ.get("VOICEHUB_LOGIN_LOCK_BASE", "300"))
_LOGIN_LOCK_MAX = float(os.environ.get("VOICEHUB_LOGIN_LOCK_MAX", "3600"))
_LOGIN_STATE_MAX = 4096
_login_fails: Dict[str, list] = {}
_login_locks: Dict[str, tuple] = {}
_login_guard = threading.Lock()


def _login_key(request):
    ip = request.client.host if request.client else "unknown"
    return (ip or "unknown")[:64]


def _login_lock_remaining(key):
    now = time.time()
    with _login_guard:
        until = _login_locks.get(key, (0.0, 0.0))[0]
    return max(0, int(until - now))


def _login_fail(key):
    now = time.time()
    with _login_guard:
        fails = [t for t in _login_fails.get(key, []) if now - t < _LOGIN_WINDOW]
        fails.append(now)
        if len(fails) >= _LOGIN_MAX_FAILS:
            _, streak = _login_locks.get(key, (0.0, 0.0))
            delay = min(_LOGIN_LOCK_MAX,
                        _LOGIN_LOCK_BASE * (2 ** min(int(streak), 10)))
            _login_locks[key] = (now + delay, streak + 1)
            fails = []
        _login_fails[key] = fails
        if len(_login_fails) + len(_login_locks) > _LOGIN_STATE_MAX:
            for k, (until, _s) in list(_login_locks.items()):
                if until <= now:
                    _login_locks.pop(k, None)
            for k, ts in list(_login_fails.items()):
                if not ts or now - ts[-1] > _LOGIN_WINDOW:
                    _login_fails.pop(k, None)


def _login_success(key):
    with _login_guard:
        _login_fails.pop(key, None)
        _login_locks.pop(key, None)


_PASSWORD_ITERATIONS = 260000


def _hash_password(password, salt_hex, iterations=_PASSWORD_ITERATIONS):
    return hashlib.pbkdf2_hmac(
        "sha256", password.encode("utf-8"),
        bytes.fromhex(salt_hex), int(iterations)).hex()


def _read_auth_override():
    data = _load_json_file(AUTH_OVERRIDE_PATH, None)
    if not isinstance(data, dict):
        return None
    user = str(data.get("user") or "")
    salt = str(data.get("salt") or "")
    password_hash = str(data.get("password_hash") or "")
    iterations = data.get("iterations")
    if not user or not salt or not password_hash:
        return None
    try:
        int(iterations)
    except (TypeError, ValueError):
        return None
    return {
        "user": user,
        "salt": salt,
        "password_hash": password_hash,
        "iterations": int(iterations),
    }


def _auth_config():
    """返回 (用户名, env 密码, 覆盖密码)。覆盖文件优先于部署环境变量。"""
    override = _read_auth_override()
    if override:
        return override["user"], "", override
    return (os.environ.get("VOICEHUB_AUTH_USER", ""),
            os.environ.get("VOICEHUB_AUTH_PASS", ""), None)


def _password_matches(password, env_password, override):
    if override:
        expected = _hash_password(password, override["salt"], override["iterations"])
        return hmac.compare_digest(expected, override["password_hash"])
    return bool(env_password) and secrets.compare_digest(password, env_password)


class _SessionAuthMiddleware(BaseHTTPMiddleware):
    """Cookie 会话登录；设置 VOICEHUB_AUTH_USER/PASS 后生效。"""

    async def dispatch(self, request, call_next):
        user, pwd, override = _auth_config()
        if not user or not (override or pwd):
            request.state.user = "anonymous"
            return await call_next(request)
        path = request.url.path
        if (path == "/login" or path.startswith("/static/")
                or path == "/favicon.ico" or path == "/api/tls/cert"):
            return await call_next(request)
        session_user = _verify_session(request.cookies.get("voicehub_session"))
        if session_user and hmac.compare_digest(session_user, user):
            request.state.user = session_user
            return await call_next(request)
        if path.startswith("/api/") or path.startswith("/v1/"):
            return JSONResponse({"detail": "未登录"}, status_code=401)
        return RedirectResponse("/login", status_code=303)


app.add_middleware(_SessionAuthMiddleware)


@app.middleware("http")
async def _static_revalidate(request, call_next):
    """静态 JS/CSS 每次向服务器校验，HTML 不缓存，避免升级后浏览器用旧脚本/旧结构。"""
    response = await call_next(request)
    path = request.url.path
    if path.startswith("/static/"):
        response.headers["Cache-Control"] = "no-cache"
    elif path == "/" or path == "/login" or path.endswith(".html"):
        response.headers["Cache-Control"] = "no-store"
    return response

_LOGIN_HTML = r"""<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>登录 · VoiceHub 书声</title>
<link href="https://cdn.jsdelivr.net/npm/bootstrap@5.3.0/dist/css/bootstrap.min.css" rel="stylesheet">
<link href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.0.0/css/all.min.css" rel="stylesheet">
<style>
  :root {
    --ink: #0F1A18;
    --paper: #F3EEE3;
    --card: #FFFCF4;
    --cinnabar: #A6402F;
    --brass: #B58A4A;
    --brass-soft: #D8B97C;
    --line: #DCD2BF;
    --muted: #6F6A5E;
  }
  body {
    min-height: 100vh;
    margin: 0;
    background:
      radial-gradient(60rem 30rem at 85% -10%, rgba(181, 138, 74, 0.16), transparent 60%),
      radial-gradient(50rem 26rem at 0% 100%, rgba(62, 107, 90, 0.10), transparent 55%),
      linear-gradient(180deg, #14221F 0%, #0C1614 100%);
    font-family: "PingFang SC", "Noto Sans CJK SC", "Microsoft YaHei", system-ui, sans-serif;
  }
  .login-shell {
    min-height: 100vh;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 24px;
  }
  .login-card {
    width: 100%;
    max-width: 420px;
    background: var(--card);
    border: 1px solid var(--line);
    border-top: 3px solid var(--cinnabar);
    border-radius: 12px;
    box-shadow: 0 40px 90px -50px rgba(0, 0, 0, 0.85);
    padding: 32px 30px 26px;
  }
  .brand-row { display: flex; align-items: center; gap: 12px; margin-bottom: 4px; }
  .brand-wave { display: inline-flex; align-items: flex-end; gap: 4px; height: 30px; }
  .brand-wave i {
    display: block; width: 4px; border-radius: 2px;
    background: linear-gradient(180deg, var(--brass-soft), var(--brass));
  }
  .brand-wave i:nth-child(1) { height: 9px; }
  .brand-wave i:nth-child(2) { height: 17px; }
  .brand-wave i:nth-child(3) { height: 27px; }
  .brand-wave i:nth-child(4) { height: 15px; }
  .brand-wave i:nth-child(5) { height: 7px; }
  .brand-title {
    font-family: "Songti SC", "Noto Serif CJK SC", "Source Han Serif SC", "SimSun", serif;
    font-size: 1.5rem; color: var(--ink); letter-spacing: 0.06em; line-height: 1.1;
  }
  .brand-sub { font-size: 0.72rem; letter-spacing: 0.24em; color: var(--brass); }
  .version-line { font-family: ui-monospace, monospace; font-size: 0.7rem; color: var(--muted); letter-spacing: 0.08em; margin-bottom: 22px; }
  .form-label { font-weight: 600; color: #3A352B; font-size: 0.9rem; }
  .form-control {
    background: #FFFDF8; border-color: var(--line); border-radius: 6px; padding: 0.6rem 0.75rem;
  }
  .form-control:focus {
    background: #FFFDF8; border-color: var(--cinnabar);
    box-shadow: 0 0 0 0.2rem rgba(166, 64, 47, 0.12);
  }
  .btn-primary {
    background: var(--cinnabar); border-color: var(--cinnabar); border-radius: 6px;
    font-weight: 600; letter-spacing: 0.02em; padding: 0.62rem 1rem;
  }
  .btn-primary:hover, .btn-primary:focus { background: #8A3123; border-color: #8A3123; }
  .btn-outline-secondary {
    border-color: #C7BAA4; color: #5F584B; border-radius: 6px; font-weight: 600;
  }
  .btn-outline-secondary:hover { background: #6E6556; border-color: #6E6556; }
  .alert-danger {
    border: 1px solid #E3C3BC; border-left: 3px solid #98372C;
    background: #FBF0ED; color: #6E2A22; border-radius: 6px; font-size: 0.9rem;
  }
  .hint { font-size: 0.76rem; color: var(--muted); line-height: 1.6; }
  .divider { height: 1px; background: var(--line); margin: 18px 0 16px; }
  .lang-row {
    display: flex; justify-content: flex-end; align-items: center; gap: 6px;
    margin: -12px 0 14px; font-size: 0.72rem;
  }
  .login-lang {
    background: none; border: 0; padding: 2px 4px; color: var(--muted);
    font-size: 0.72rem; letter-spacing: 0.04em;
  }
  .login-lang.active { color: var(--cinnabar); font-weight: 700; }
  .lang-sep { color: #C7BAA4; }
</style>
</head>
<body>
<div class="login-shell">
  <div class="login-card">
    <div class="brand-row">
      <span class="brand-wave" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span>
      <div>
        <div class="brand-title">VoiceHub 书声</div>
        <div class="brand-sub">有声剧制作台</div>
      </div>
    </div>
    <div class="version-line">VOICEHUB STUDIO · v__VERSION__</div>
    <div class="lang-row">
      <button type="button" class="login-lang" data-lang="zh" onclick="setLoginLang('zh')">中文</button>
      <span class="lang-sep">/</span>
      <button type="button" class="login-lang" data-lang="en" onclick="setLoginLang('en')">English</button>
    </div>
    <!--ERROR-->
    <form method="post" action="/login">
      <div class="mb-3">
        <label class="form-label">用户名</label>
        <input class="form-control" name="username" autocomplete="username" required autofocus>
      </div>
      <div class="mb-3">
        <label class="form-label">密码</label>
        <input class="form-control" type="password" name="password" autocomplete="current-password" required>
      </div>
      <button class="btn btn-primary w-100" type="submit">登录</button>
    </form>
    <div class="divider"></div>
    <a class="btn btn-outline-secondary w-100" href="/api/tls/cert"
       download="voicehub.crt"><i class="fas fa-download me-1"></i>下载 HTTPS 证书</a>
    <div class="hint mt-2">首次访问请先下载并安装证书到“受信任的根证书颁发机构”。</div>
  </div>
</div>
<script>
(function () {
  var lang = "zh";
  try { lang = localStorage.getItem("voicehub_lang") || "zh"; } catch (e) {}
  var EN = {
    "有声剧制作台": "Audiobook Studio",
    "用户名": "Username",
    "密码": "Password",
    "登录": "Sign in",
    "下载 HTTPS 证书": "Download HTTPS certificate",
    "首次访问请先下载并安装证书到“受信任的根证书颁发机构”。": "On first visit, download and install the certificate into “Trusted Root Certification Authorities”.",
    "用户名或密码错误": "Incorrect username or password"
  };
  function tr(s) {
    var m = s.match(/^(\s*)([\s\S]*?)(\s*)$/);
    if (!m || !m[2]) return s;
    var core = m[2];
    if (Object.prototype.hasOwnProperty.call(EN, core)) {
      return m[1] + EN[core] + m[3];
    }
    var r = core.match(/^尝试次数过多，请 (\d+) 秒后再试$/);
    if (r) {
      return m[1] + "Too many attempts. Try again in " + r[1] + " seconds." + m[3];
    }
    return s;
  }
  function walk(el) {
    if (el.tagName === "SCRIPT" || el.tagName === "STYLE") return;
    var attrs = ["placeholder", "title", "aria-label"];
    for (var i = 0; i < attrs.length; i++) {
      var v = el.getAttribute(attrs[i]);
      if (v) {
        var nv = tr(v);
        if (nv !== v) el.setAttribute(attrs[i], nv);
      }
    }
    for (var j = 0; j < el.childNodes.length; j++) {
      var n = el.childNodes[j];
      if (n.nodeType === Node.TEXT_NODE) {
        var t = tr(n.nodeValue);
        if (t !== n.nodeValue) n.nodeValue = t;
      } else if (n.nodeType === Node.ELEMENT_NODE) {
        walk(n);
      }
    }
  }
  function mark() {
    document.querySelectorAll(".login-lang").forEach(function (b) {
      b.classList.toggle("active", b.dataset.lang === lang);
    });
  }
  window.setLoginLang = function (l) {
    try { localStorage.setItem("voicehub_lang", l); } catch (e) {}
    location.reload();
  };
  function apply() {
    if (lang === "en") {
      document.documentElement.lang = "en";
      document.title = "Sign in · VoiceHub";
      walk(document.body);
    }
    mark();
  }
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", apply);
  } else {
    apply();
  }
})();
</script>
</body>
</html>"""


def _login_page(error="", status=200):
    html = _LOGIN_HTML.replace("__VERSION__", APP_VERSION)
    if error:
        html = html.replace(
            "<!--ERROR-->",
            f'<div class="alert alert-danger py-2">{error}</div>')
    return Response(html, media_type="text/html", status_code=status)


@app.get("/login")
async def login_page():
    return _login_page()


@app.post("/login")
async def login_submit(request: Request):
    key = _login_key(request)
    remaining = _login_lock_remaining(key)
    if remaining:
        resp = _login_page(
            f"尝试次数过多，请 {remaining} 秒后再试", 429)
        resp.headers["Retry-After"] = str(remaining)
        return resp
    form = await request.form()
    username = str(form.get("username") or "")[:128]
    password = str(form.get("password") or "")[:1024]
    user, env_password, override = _auth_config()
    if (user and (override or env_password)
            and secrets.compare_digest(username, user)
            and _password_matches(password, env_password, override)):
        _login_success(key)
        client = request.client.host if request.client else ""
        _log_event("auth", f"登录成功：{username}（{client or 'unknown'}）")
        resp = RedirectResponse("/", status_code=303)
        resp.set_cookie(
            "voicehub_session", _sign_session(username),
            max_age=_SESSION_TTL, httponly=True, samesite="lax",
            secure=_cookie_secure())
        return resp
    _login_fail(key)
    await asyncio.sleep(0.5)  # 拖慢暴力破解节奏
    client = request.client.host if request.client else ""
    _log_event("auth", f"登录失败：{username or '(空用户)'}（{client or 'unknown'}）")
    return _login_page("用户名或密码错误", 401)


@app.get("/logout")
async def logout(request: Request):
    _bump_epoch()
    user = getattr(request.state, "user", "")
    _log_event("auth", f"退出登录：{user or 'anonymous'}")
    resp = RedirectResponse("/login", status_code=303)
    resp.delete_cookie("voicehub_session")
    return resp


@app.get("/api/version")
async def api_version():
    return {"name": "VoiceHub 书声", "version": APP_VERSION}


@app.get("/api/tls/cert")
async def api_tls_cert():
    """下载 HTTPS 公钥证书；私钥永远不对外。"""
    path = os.environ.get("ALEXANDRIA_TLS_CERT") or "/tls/voicehub.crt"
    if not os.path.isfile(path):
        raise HTTPException(404, "证书不存在")
    return FileResponse(path, media_type="application/x-x509-ca-cert",
                        filename="voicehub.crt")


@app.get("/api/changelog")
async def api_changelog():
    path = os.path.join(ROOT_DIR, "CHANGELOG.md")
    if not os.path.isfile(path):
        raise HTTPException(404, "CHANGELOG.md 不存在")
    with open(path, "r", encoding="utf-8") as f:
        md = f.read()
    return Response(md, media_type="text/markdown; charset=utf-8")


@app.get("/api/whoami")
async def whoami(request: Request):
    return {"user": getattr(request.state, "user", "anonymous")}


class PasswordChangeRequest(BaseModel):
    current_password: str
    new_password: str


@app.post("/api/settings/password")
async def change_password(request: Request, payload: PasswordChangeRequest):
    """修改登录密码；写入 data/auth.json，覆盖部署环境变量中的初始密码。"""
    user, env_password, override = _auth_config()
    if not user or not (override or env_password):
        raise HTTPException(status_code=400, detail="当前未启用登录，无需修改密码")
    if not _password_matches(payload.current_password, env_password, override):
        raise HTTPException(status_code=400, detail="当前密码不正确")
    new_password = str(payload.new_password or "")
    if len(new_password) < 6:
        raise HTTPException(status_code=400, detail="新密码至少 6 位")
    if len(new_password) > 1024:
        raise HTTPException(status_code=400, detail="新密码过长")
    salt = secrets.token_hex(16)
    password_hash = _hash_password(new_password, salt)
    data = {
        "user": user,
        "salt": salt,
        "password_hash": password_hash,
        "iterations": _PASSWORD_ITERATIONS,
        "updated_at": datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
    }
    atomic_json_write(data, AUTH_OVERRIDE_PATH)
    try:
        os.chmod(AUTH_OVERRIDE_PATH, 0o600)
    except OSError:
        pass
    logger.info("Password updated for user %s", user)
    _log_event("settings", f"修改密码：用户 {user} 更新成功")
    return {"status": "updated", "user": user}


@app.get("/api/storage")
async def storage_info():
    data_dir = os.path.dirname(CONFIG_PATH)
    try:
        usage = shutil.disk_usage(data_dir)
        disk = {"total": usage.total, "used": usage.used, "free": usage.free}
    except Exception:
        disk = {}
    host_base = os.environ.get("VOICEHUB_HOST_DATA_DIR", "").rstrip("/")
    root_probe = os.environ.get("VOICEHUB_HOST_ROOT_PROBE", "/hostopt")
    root_disk = {}
    try:
        root_usage = shutil.disk_usage(root_probe)
        root_disk = {"total": root_usage.total, "used": root_usage.used,
                     "free": root_usage.free}
    except Exception:
        root_disk = {}
    active = active_novel_id()
    host_novel = f"{host_base}/novels/{active}" if host_base and active else ""
    novel_dir = host_novel or (os.path.join(NOVELS_ROOT, active) if active else data_dir)
    releases_dir = os.environ.get("VOICEHUB_HOST_RELEASES_DIR", "")
    if not releases_dir:
        releases_dir = f"{host_base}/releases" if host_base else "/mnt/HDD/voicehub/releases"
    return {
        "novel_id": active,
        "data_dir": data_dir,
        "host_data_dir": novel_dir,
        "uploads": os.path.join(novel_dir, "uploads"),
        "voicelines": os.path.join(novel_dir, "voicelines"),
        "designed_voices": os.path.join(novel_dir, "designed_voices"),
        "clone_voices": os.path.join(novel_dir, "clone_voices"),
        "annotated_script": os.path.join(novel_dir, "annotated_script.json"),
        "script_parts": os.path.join(novel_dir, "script_parts"),
        "chapter_audio": os.path.join(novel_dir, "chapter_audio"),
        "merged": os.path.join(novel_dir, "audiobook.m4b"),
        "logs": os.path.join(novel_dir, "logs"),
        "backups": host_base or data_dir,
        "docker_dir": os.environ.get("VOICEHUB_HOST_DOCKER_DIR", "/opt/docker"),
        "releases_dir": releases_dir,
        "config": (f"{host_base}/config.json" if host_base else os.path.join(data_dir, "config.json")),
        "disk": disk,
        "root_disk": root_disk,
    }

# --- System Helpers ---

def get_gpu_stats():
    """Get current GPU memory and utilization stats."""
    try:
        import torch
    except ImportError:
        return None

    if not torch.cuda.is_available():
        return None

    stats = {}
    try:
        # Memory stats (works for both NVIDIA and AMD ROCm)
        allocated = torch.cuda.memory_allocated() / 1e9  # GB
        reserved = torch.cuda.memory_reserved() / 1e9    # GB
        total = torch.cuda.get_device_properties(0).total_memory / 1e9  # GB

        stats['allocated_gb'] = allocated
        stats['reserved_gb'] = reserved
        stats['total_gb'] = total
        stats['allocated_percent'] = (allocated / total * 100) if total > 0 else 0

        # Try to get utilization via rocm-smi for AMD GPUs
        try:
            result = subprocess.run(
                ['/opt/rocm/bin/rocm-smi', '--showuse', '--json'],
                capture_output=True,
                text=True,
                timeout=2
            )
            if result.returncode == 0:
                data = json.loads(result.stdout)
                for card_key, card_data in data.items():
                    if not isinstance(card_data, dict):
                        continue
                    for key in ('GPU use (%)', 'GPU Use (%)', 'GPU Activity'):
                        gpu_use_str = card_data.get(key)
                        if gpu_use_str is not None and gpu_use_str != 'N/A':
                            stats['utilization_percent'] = float(gpu_use_str)
                            break
                    break
        except Exception:
            stats['utilization_percent'] = None

    except Exception as e:
        logger.debug(f"Could not get GPU stats: {e}")
        return None

    return stats

def check_disk_space(path, required_gb):
    """Check if disk has enough space. Returns (has_space, free_gb)."""
    try:
        stat = shutil.disk_usage(path)
        free_gb = stat.free / (1024 ** 3)
        return free_gb >= required_gb, free_gb
    except Exception:
        return True, 0

@app.get("/api/system/stats")
async def get_system_stats():
    """Return GPU and Disk statistics."""
    gpu = get_gpu_stats()
    # 统计数据目录所在磁盘（/app/data 通常挂载到大容量盘）
    has_space, free_gb = check_disk_space(DATA_DIR, 1.0)
    
    return {
        "gpu": gpu,
        "disk": {
            "free_gb": round(free_gb, 2),
            "low_space": not has_space
        }
    }

# Data Models
class LLMConfig(BaseModel):
    base_url: str
    api_key: str
    model_name: str

class LLMProfile(BaseModel):
    id: str
    name: str = ""
    base_url: str = ""
    api_key: str = ""
    model_name: str = ""

class TTSConfig(BaseModel):
    mode: str = "local"  # local / external / imagehub / gateway
    url: str = "http://127.0.0.1:7860"  # external mode only
    gateway_url: str = "http://192.168.0.70:5576"
    gateway_key: str = ""
    model: str = "cosyvoice3"
    title_model: str = ""   # 回名分段使用；空 = 跟随 model
    dict_model: str = ""    # 字典命中正文使用；空 = 跟随 model
    design_model: str = ""  # 目标模型不支持设计时，用于生成参考音色的模型
    persona_batch_size: int = 10  # 角色音色设计/预览的分批数量
    device: str = "auto"  # local mode: "auto", "cuda:0", "cpu", etc.
    language: str = "English"  # TTS language
    parallel_workers: int = 2  # concurrent TTS workers
    timeout_sec: int = 7200  # 单次 TTS 请求/模型切换最长等待秒数
    imagehub_batch_items: int = 6  # ImageHub: items per batch request (2 workers × up to 3)
    batch_seed: Optional[int] = None  # Single seed for batch mode, None/-1 = random
    compile_codec: bool = False  # torch.compile the codec for ~3-4x batch throughput (slow first run)
    sub_batch_enabled: bool = True  # split batch by text length to reduce padding waste
    sub_batch_min_size: int = 4  # minimum chunks per sub-batch before allowing a split
    sub_batch_ratio: float = 5.0  # max longest/shortest length ratio before splitting
    sub_batch_max_items: int = 0  # hard cap on sequences per sub-batch (0 = auto from VRAM estimate)
    batch_group_by_type: bool = False  # group chunks by voice type for efficient batching
    pause_between_speakers_ms: int = 500  # silence (ms) between different speakers during merge
    pause_same_speaker_ms: int = 250  # silence (ms) when same speaker continues during merge

class GenerationConfig(BaseModel):
    chunk_size: int = 3000
    max_tokens: int = 4096
    context_entries: int = 3
    chapter_split_chars: int = 6000
    temperature: float = 0.6
    top_p: float = 0.8
    top_k: int = 0
    min_p: float = 0
    presence_penalty: float = 0.0
    banned_tokens: List[str] = []
    merge_narrators: bool = False

class PromptConfig(BaseModel):
    system_prompt: Optional[str] = None
    user_prompt: Optional[str] = None
    review_system_prompt: Optional[str] = None
    review_user_prompt: Optional[str] = None
    persona_system_prompt: Optional[str] = None
    persona_user_prompt: Optional[str] = None
    persona_advanced_prompt: Optional[str] = None

class AppConfig(BaseModel):
    llm: LLMConfig
    tts: TTSConfig
    prompts: Optional[PromptConfig] = None
    generation: Optional[GenerationConfig] = None
    llm_profiles: Optional[List[LLMProfile]] = None
    llm_active_id: Optional[str] = None

class VoiceConfigItem(BaseModel):
    type: str = "custom"
    voice: Optional[str] = "Ryan"
    character_style: Optional[str] = ""
    default_style: Optional[str] = ""  # backward compat, prefer character_style
    seed: Optional[str] = "-1"
    ref_audio: Optional[str] = None
    ref_text: Optional[str] = None
    adapter_id: Optional[str] = None
    adapter_path: Optional[str] = None
    description: Optional[str] = ""  # voice description (for design type)
    alias_of: Optional[str] = None
    persona_fallback: Optional[bool] = None
    persona_preview_failed: Optional[bool] = None
    model: Optional[str] = None
    models: Optional[List[str]] = None
    model_delay_ms: Optional[int] = None
    model_gain_db: Optional[float] = None
    design_sample_text: Optional[str] = None
    duo_with: Optional[List[str]] = None
    duo_delay_ms: Optional[int] = None
    duo_gain_db: Optional[float] = None

    @field_validator("seed", mode="before")
    @classmethod
    def _seed_to_str(cls, value):
        """旧配置里的 seed 可能是整数 -1，统一转成字符串再落库。"""
        if value is None or value == "":
            return "-1"
        return str(value)

class ChunkUpdate(BaseModel):
    text: Optional[str] = None
    instruct: Optional[str] = None
    speaker: Optional[str] = None
    model: Optional[str] = None
    pause_after: Optional[int] = None
    locked: Optional[bool] = None

class BatchGenerateRequest(BaseModel):
    indices: List[int]
    qc: Optional[bool] = True
    workers: Optional[int] = None


class TitleModelRequest(BaseModel):
    model: str = "indextts2-5"


class GenerateAllRequest(BaseModel):
    mode: str = "pending"       # pending | all
    qc: Optional[bool] = True
    chapters: Optional[List[int]] = None
    workers: Optional[int] = None

class QcIndicesRequest(BaseModel):
    indices: List[int]

class QcScanRequest(BaseModel):
    indices: Optional[List[int]] = None
    force: bool = False

class QcTextRequest(BaseModel):
    id: int
    text: str

class VoiceDesignPreviewRequest(BaseModel):
    description: str
    sample_text: str
    language: Optional[str] = None

class VoiceDesignSaveRequest(BaseModel):
    name: str
    description: str
    sample_text: str
    preview_file: str

class LoraTrainingRequest(BaseModel):
    name: str
    dataset_id: str
    epochs: int = 5
    lr: float = 5e-6
    batch_size: int = 1
    lora_r: int = 32
    lora_alpha: int = 128
    gradient_accumulation_steps: int = 8
    language: str = "english"

class LoraTestRequest(BaseModel):
    adapter_id: str
    text: str
    instruct: str = ""

class LoraDatasetSample(BaseModel):
    emotion: str = ""
    text: str

class LoraGenerateDatasetRequest(BaseModel):
    name: str
    description: str  # root voice description
    samples: Optional[List[LoraDatasetSample]] = None  # emotion+text pairs
    texts: Optional[List[str]] = None  # legacy: flat text list (no emotions)
    language: Optional[str] = None

class DatasetSampleGenRequest(BaseModel):
    description: str      # full voice description (root + emotion already combined by frontend)
    text: str
    dataset_name: str     # working directory name
    sample_index: int     # row number
    seed: int = -1        # -1 = random, >= 0 = manual seed

class DatasetBatchGenRequest(BaseModel):
    name: str
    description: str      # root voice description
    samples: List[LoraDatasetSample]
    indices: Optional[List[int]] = None  # which rows to generate (None = all)
    global_seed: int = -1 # -1 = random, >= 0 = same seed for all lines
    seeds: Optional[List[int]] = None  # per-line seeds (overrides global_seed)

class DatasetSaveRequest(BaseModel):
    name: str
    ref_index: int = 0    # which sample to use as ref.wav

class DatasetBuilderCreateRequest(BaseModel):
    name: str

class DatasetBuilderUpdateMetaRequest(BaseModel):
    name: str
    description: str = ""
    global_seed: str = ""

class DatasetBuilderUpdateRowsRequest(BaseModel):
    name: str
    rows: List[dict]  # [{emotion, text, seed}]


class DatasetImportScanRequest(BaseModel):
    name: str
    root: str
    metadata_file: Optional[str] = None
    speaker: Optional[str] = None
    max_rows: int = 500


class DatasetImportRequest(DatasetImportScanRequest):
    replace: bool = False

class ContextualReviewRequest(BaseModel):
    window_size: int = 4

class GeneratePersonasRequest(BaseModel):
    advanced: bool = False
    batch_size: int = 40
    chapters: Optional[List[int]] = None
    speakers: Optional[List[str]] = None
    only_missing: bool = True
    sample_text: Optional[str] = None

class PreparerConfig(BaseModel):
    audio_filename: str
    output_filename: str = "alexandria_dataset.zip"
    lang: str = "en"
    min_confidence: float = 0.85
    min_snr: int = 25

class BatchPreparerTask(BaseModel):
    audio_filename: str
    output_filename: str

class BatchPreparerRequest(BaseModel):
    tasks: List[BatchPreparerTask]
    lang: str = "en"
    min_confidence: float = 0.85
    min_snr: int = 25

# ── 日志落盘：每条任务日志追加到 /app/data/logs/<task>/YYYY-MM-DD.jsonl ──
_LOG_LOCK = threading.Lock()
_LOG_KEEP_DAYS = 30
_LOG_MAX_BYTES = 500 * 1024 * 1024
_log_write_counter = 0


def _task_log_dir(task_name):
    return os.path.join(DATA_DIR, "logs", task_name)


def _persist_task_log(task_name, line):
    global _log_write_counter
    now = datetime.datetime.now()
    directory = _task_log_dir(task_name)
    try:
        os.makedirs(directory, exist_ok=True)
        path = os.path.join(directory, now.strftime("%Y-%m-%d") + ".jsonl")
        with _LOG_LOCK:
            with open(path, "a", encoding="utf-8") as f:
                f.write(json.dumps({"ts": now.strftime("%Y-%m-%d %H:%M:%S"),
                                    "line": line}, ensure_ascii=False) + "\n")
            _log_write_counter += 1
            if _log_write_counter % 200 == 0:
                cleanup_novel_logs()
    except OSError:
        pass


class TaskLog(list):
    """列表式日志：append 时自动补时间戳并落盘。"""

    def __init__(self, task_name):
        super().__init__()
        self.task_name = task_name

    def append(self, message):
        line = str(message)
        if not re.match(r"^\[\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\]", line):
            line = f"[{datetime.datetime.now():%Y-%m-%d %H:%M:%S}] {line}"
        super().append(line)
        _persist_task_log(self.task_name, line)

    def extend(self, items):
        for item in items:
            self.append(item)


def cleanup_novel_logs():
    """每个小说日志保留 30 天且总量不超过 500MB，永久删除最旧文件。"""
    root = os.path.join(DATA_DIR, "logs")
    if not os.path.isdir(root):
        return
    cutoff = time.time() - _LOG_KEEP_DAYS * 86400
    files = []
    total = 0
    for task in os.listdir(root):
        d = os.path.join(root, task)
        if not os.path.isdir(d):
            continue
        for name in os.listdir(d):
            path = os.path.join(d, name)
            if not os.path.isfile(path) or not name.endswith(".jsonl"):
                continue
            try:
                st = os.stat(path)
            except OSError:
                continue
            files.append((st.st_mtime, st.st_size, path))
            total += st.st_size
    files.sort()
    for mtime, size, path in files:
        if mtime < cutoff or total > _LOG_MAX_BYTES:
            try:
                os.remove(path)
                total -= size
            except OSError:
                pass
        else:
            break


def _read_disk_logs(task_name, limit=500):
    directory = _task_log_dir(task_name)
    if not os.path.isdir(directory):
        return []
    names = sorted(n for n in os.listdir(directory) if n.endswith(".jsonl"))
    lines = []
    for name in reversed(names):
        try:
            with open(os.path.join(directory, name), "r", encoding="utf-8") as f:
                rows = f.readlines()
        except OSError:
            continue
        for row in reversed(rows):
            try:
                lines.append(json.loads(row).get("line", ""))
            except ValueError:
                continue
            if len(lines) >= limit:
                return list(reversed(lines))
    return list(reversed(lines))


# Global state for process tracking
process_state = {
    "script": {"running": False, "logs": TaskLog("script"), "cancel": False, "process": None},
    "design": {"running": False, "logs": TaskLog("design")},
    "persona": {"running": False, "logs": TaskLog("persona"), "cancel": False, "process": None},
    "audio": {"running": False, "logs": TaskLog("audio"), "cancel": False, "process": None},
    "qc": {"running": False, "logs": TaskLog("qc"), "cancel": False},
    "audacity_export": {"running": False, "logs": TaskLog("audacity_export"), "cancel": False},
    "m4b_export": {"running": False, "logs": [], "cancel": False},
    "review": {"running": False, "logs": TaskLog("review"), "cancel": False, "process": None},
    "lora_training": {"running": False, "logs": TaskLog("lora_training"), "cancel": False, "process": None},
    "dataset_gen": {"running": False, "logs": TaskLog("dataset_gen"), "cancel": False},
    "dataset_builder": {"running": False, "logs": TaskLog("dataset_builder"), "cancel": False},
    "preparer": {"running": False, "logs": TaskLog("preparer"), "cancel": False, "process": None, "status": "idle", "output_file": None},
    "batch_preparer": {"running": False, "logs": TaskLog("batch_preparer"), "cancel": False, "tasks": [], "current_task_idx": -1},
    "pipeline": {"running": False, "logs": TaskLog("pipeline"), "cancel": False,
                 "novel_id": "", "stage": "", "error": ""},
    # 事件型日志：同步操作没有子进程，只记录关键动作。
    "novel": {"running": False, "logs": TaskLog("novel")},
    "chapters": {"running": False, "logs": TaskLog("chapters")},
    "script_edit": {"running": False, "logs": TaskLog("script_edit")},
    "voice_config": {"running": False, "logs": TaskLog("voice_config")},
    "config": {"running": False, "logs": TaskLog("config")},
    "settings": {"running": False, "logs": TaskLog("settings")},
    "auth": {"running": False, "logs": TaskLog("auth")},
}

# 每批音频渲染独立的取消 Event；不能放进 process_state，
# 否则 /api/status/audio 序列化时会遇到 threading.Lock 不可 JSON 化。
_AUDIO_CANCEL = {"event": None}


def _log_event(task_name, message):
    """向事件型任务写一条关键操作日志，并保留磁盘上的历史。"""
    state = process_state.get(task_name)
    text = str(message or "").strip()
    if not text:
        return
    if state is None:
        _persist_task_log(task_name, text)
        return
    logs = state.get("logs")
    if logs is None:
        logs = TaskLog(task_name)
        state["logs"] = logs
    if not logs:
        disk_lines = _read_disk_logs(task_name, 200)
        if disk_lines:
            logs.extend(disk_lines)
    logs.append(text)

def _task_log(state, message):
    state["logs"].append(f"[{datetime.datetime.now():%Y-%m-%d %H:%M:%S}] {message}")


def run_process(command: List[str], task_name: str):
    """Run a subprocess and stream its output into process_state logs."""
    state = process_state[task_name]
    state["running"] = True
    state["logs"] = TaskLog(task_name)
    state["cancel"] = False

    logger.info(f"Starting task {task_name}: {' '.join(command)}")
    _task_log(state, f"开始执行任务：{task_name}")

    try:
        return_code = _stream_subprocess_to_logs(command, BASE_DIR, state)

        if state.get("cancel"):
            _task_log(state, f"Task {task_name} cancelled.")
        elif return_code == 0:
            _task_log(state, f"Task {task_name} completed successfully.")
        else:
            _task_log(state, f"Task {task_name} failed with return code {return_code}.")

    except Exception as e:
        logger.error(f"Error running {task_name}: {e}")
        _task_log(state, f"Error: {str(e)}")
    finally:
        state["process"] = None
        state["running"] = False



def _pipeline_log(message):
    state = process_state["pipeline"]
    state.setdefault("logs", TaskLog("pipeline")).append(str(message))


def _pipeline_stage(stage, message):
    state = process_state["pipeline"]
    state["stage"] = stage
    _pipeline_log(f"[{stage}] {message}")


def _pipeline_cancelled():
    return bool(process_state["pipeline"].get("cancel"))


def _pipeline_ensure_chapters():
    """没有章节时按源文件自动拆章；已有章节直接复用。"""
    doc = _load_json_file(CHAPTERS_PATH, None)
    if isinstance(doc, dict) and doc.get("chapters"):
        _pipeline_log(f"章节已存在：{len(doc['chapters'])} 章，跳过解析")
        return doc
    state = _load_json_file(os.path.join(ROOT_DIR, "state.json"), {}) or {}
    source = state.get("input_file_path")
    if not source or not os.path.exists(source):
        raise RuntimeError("没有可用的源文件，请先在 STEP 02 上传小说")
    text = _read_text_auto(source)
    keyword = (doc or {}).get("keyword", "第*章") if isinstance(doc, dict) else "第*章"
    chapters = _split_chapters(text, keyword or "第*章")
    if not chapters:
        body = text.strip()
        chapters = [{"index": 1, "title": "全文", "text": body,
                     "chars": len(body), "selected": True}]
        _pipeline_log(f"未识别到「{keyword}」，整本作为 1 章")
    else:
        _pipeline_log(f"自动解析章节：{len(chapters)} 章")
    include_title = bool(doc.get("include_chapter_title")) if isinstance(doc, dict) else False
    doc = {"keyword": keyword or "第*章", "source": source,
           "include_chapter_title": include_title, "chapters": chapters}
    atomic_json_write(doc, CHAPTERS_PATH)
    _save_chapter_progress({}, source)
    _clear_script_parts()
    _log_event("chapters", f"一键转录自动解析章节：{len(chapters)} 章")
    return doc


def _pipeline_assemble_script_from_parts(selected=None):
    """把已完成章节的 script_parts 拼成 annotated_script.json（中断后也能查看结果）。"""
    doc = _load_json_file(CHAPTERS_PATH, {}) or {}
    wanted = set(selected or [])
    entries = []
    for ch in doc.get("chapters", []):
        try:
            idx = int(ch.get("index"))
        except (TypeError, ValueError):
            continue
        if wanted and idx not in wanted:
            continue
        part = os.path.join(SCRIPT_PARTS_DIR, f"chapter_{idx:05d}.json")
        if not os.path.exists(part):
            continue
        data = _load_json_file(part, [])
        if isinstance(data, list):
            entries.extend(data)
    if not entries:
        return 0
    atomic_json_write(entries, SCRIPT_PATH)
    _pipeline_log(f"已从章节分片组装标注脚本：{len(entries)} 条")
    return len(entries)


def _pipeline_script_stage(doc, selected):
    progress = _load_chapter_progress()

    def status(index):
        return (progress.get(str(index)) or {}).get("status", "pending")

    script_ok = os.path.exists(SCRIPT_PATH) and os.path.getsize(SCRIPT_PATH) > 2
    if not script_ok:
        # 上次中断时已完成的章节分片先组装出来，保证“查看解析结果”有内容。
        _pipeline_assemble_script_from_parts(None)
        script_ok = os.path.exists(SCRIPT_PATH) and os.path.getsize(SCRIPT_PATH) > 2
    pending = [i for i in selected if status(i) != "done"]
    if not pending and script_ok:
        _pipeline_log("脚本已完成，跳过生成")
        return
    targets = pending or selected
    _pipeline_stage("脚本", f"生成脚本：{len(targets)} 章（已完成 {len(selected) - len(pending)} 章）")
    cmd = [sys.executable, "-u", "generate_script.py",
           "--chapters-file", CHAPTERS_PATH,
           "--progress-file", CHAPTER_PROGRESS_PATH,
           "--parts-dir", SCRIPT_PARTS_DIR,
           "--chapter-indices", ",".join(str(i) for i in targets)]
    arcs_path = _active_story_arcs_path()
    if os.path.exists(arcs_path):
        cmd += ["--story-arcs-file", arcs_path]
    if _scene_mode_active():
        cmd += ["--scene-mode",
                "--scenes-file", _active_scenes_path(),
                "--scene-parts-dir", os.path.join(SCRIPT_PARTS_DIR, "scenes")]
    if doc.get("include_chapter_title"):
        cmd.append("--include-chapter-title")
    run_process(cmd, "script")
    child_stopped = bool(process_state["script"].get("cancel"))
    if child_stopped:
        process_state["pipeline"]["cancel"] = True
    _pipeline_assemble_script_from_parts(None)
    if child_stopped or _pipeline_cancelled():
        raise RuntimeError("已取消")
    if not os.path.exists(SCRIPT_PATH) or os.path.getsize(SCRIPT_PATH) <= 2:
        raise RuntimeError("脚本为空，已停止后续步骤")
    progress = _load_chapter_progress()
    failed = [i for i in targets
              if (progress.get(str(i)) or {}).get("status") == "failed"]
    if failed:
        _pipeline_log(f"脚本完成，失败 {len(failed)} 章：{', '.join(str(i) for i in failed[:20])}")
    else:
        _pipeline_log("脚本生成完成")


def _pipeline_voice_stage(chapters_with_script):
    if not os.path.exists(SCRIPT_PATH):
        return
    script = _load_json_file(SCRIPT_PATH, [])
    if not isinstance(script, list) or not script:
        return
    speakers = set()
    for entry in script:
        speaker = (entry.get("speaker") or entry.get("type") or "").strip()
        if speaker:
            speakers.add(speaker)
    voice_config = _load_json_file(VOICE_CONFIG_PATH, {}) or {}
    missing = sorted(s for s in speakers if not _voice_config_complete(voice_config.get(s, {})))
    if not missing:
        _pipeline_log("音色配置已齐全，跳过角色音色")
        return
    _pipeline_stage("音色", f"生成角色音色：缺少 {len(missing)} 个角色（{', '.join(missing[:12])}）")
    cmd = [sys.executable, "-u", "generate_personas.py", "--new-only"]
    cmd = _with_story_arcs(cmd)
    if chapters_with_script:
        cmd.extend(["--chapters", ",".join(str(i) for i in chapters_with_script)])
    run_process(cmd, "persona")
    child_stopped = bool(process_state["persona"].get("cancel"))
    if child_stopped:
        process_state["pipeline"]["cancel"] = True
    if child_stopped or _pipeline_cancelled():
        raise RuntimeError("已取消")
    _pipeline_log("角色音色生成结束")


def _pipeline_audio_stage(chapters_with_script):
    chunks = project_manager.load_chunks()
    chapter_set = set(chapters_with_script)
    targets = []
    for chunk in chunks:
        if chunk.get("status") == "done" or not str(chunk.get("text") or "").strip():
            continue
        try:
            chapter_index = int(chunk.get("chapter"))
        except (TypeError, ValueError):
            chapter_index = None
        if chapter_set and chapter_index not in chapter_set:
            continue
        targets.append(chunk)
    if not targets:
        _pipeline_log("音频已全部渲染，跳过音频渲染")
        return
    indices = [c["id"] for c in targets]
    _pipeline_stage("音频", f"渲染音频：{len(indices)} 个未完成分段")
    audio_state = process_state["audio"]
    audio_state["running"] = True
    audio_state["cancel"] = False
    audio_state["logs"] = TaskLog("audio")
    audio_state["logs"].append(f"一键转录：开始渲染 {len(indices)} 个分段")

    last_progress = {"completed": -1, "failed": -1}

    def progress_callback(completed, failed, total):
        if (completed == last_progress["completed"]
                and failed == last_progress["failed"]):
            return
        last_progress["completed"] = completed
        last_progress["failed"] = failed
        done = completed + failed
        if done == total or done % 10 == 0 or failed != last_progress.get("last_failed", 0):
            audio_state["logs"].append(
                f"Progress: {done}/{total} ({completed} done, {failed} failed)")
            last_progress["last_failed"] = failed

    def cancel_check():
        return _pipeline_cancelled() or bool(audio_state.get("cancel"))

    cfg = _load_json_file(CONFIG_PATH, {}) or {}
    tts_cfg = cfg.get("tts", {}) if isinstance(cfg, dict) else {}
    mode = tts_cfg.get("mode", "local")
    cancelled = False
    try:
        if mode == "external":
            workers = max(1, int(tts_cfg.get("parallel_workers", 2) or 2))
            results = project_manager.generate_chunks_parallel(
                indices, workers, progress_callback, cancel_check=cancel_check)
        else:
            seed = tts_cfg.get("batch_seed")
            seed = -1 if seed is None or seed == "" else int(seed)
            if mode == "imagehub":
                batch_size = max(1, min(int(tts_cfg.get("imagehub_batch_items", 6) or 6), 12))
            else:
                batch_size = max(1, int(tts_cfg.get("parallel_workers", 4) or 4))
            results = project_manager.generate_chunks_batch(
                indices, seed, batch_size, progress_callback,
                batch_group_by_type=bool(tts_cfg.get("batch_group_by_type", False)),
                cancel_check=cancel_check)
        cancelled = _pipeline_cancelled() or bool(audio_state.get("cancel"))
        completed = len(results.get("completed", []))
        failed = results.get("failed", [])
        audio_state["logs"].append(
            f"一键转录：音频渲染完成 {completed} 个，失败 {len(failed)} 个")
        _pipeline_log(f"音频渲染完成：成功 {completed}，失败 {len(failed)}")
    finally:
        audio_state["running"] = False
        audio_state["cancel"] = False
    if cancelled:
        process_state["pipeline"]["cancel"] = True
        raise RuntimeError("已取消")
    processed = len(results.get("completed", [])) + len(results.get("failed", []))
    if processed < len(indices):
        raise RuntimeError(
            f"音频渲染未完成：只处理 {processed}/{len(indices)} 个分段，已停止后续步骤")
    if results.get("failed"):
        raise RuntimeError(
            f"音频渲染失败 {len(results['failed'])} 个分段，已停止后续步骤")


def _pipeline_merge_stage(chapters_with_script):
    chunks = project_manager.load_chunks()
    by_chapter = {}
    for chunk in chunks:
        try:
            chapter = int(chunk.get("chapter"))
        except (TypeError, ValueError):
            continue
        by_chapter.setdefault(chapter, []).append(chunk)
    eligible = []
    for index in chapters_with_script:
        items = by_chapter.get(index, [])
        if items and all(c.get("status") == "done" for c in items):
            eligible.append(index)
    if not eligible:
        _pipeline_log("没有可合并的完整章节，跳过合并")
        return
    _pipeline_stage("合并", f"按章合并：{len(eligible)} 章")
    success, result = project_manager.merge_audio(
        chapters=eligible, include_intro=False, include_outro=False,
        per_chapter=True, chapter_gap_ms=1000)
    if _pipeline_cancelled():
        raise RuntimeError("已取消")
    if success:
        count = len(result.get("chapters", [])) if isinstance(result, dict) else 0
        _pipeline_log(f"按章合并完成：{count} 个章节文件")
    else:
        raise RuntimeError(f"合并失败：{result}")


def _pipeline_run(novel_id):
    state = process_state["pipeline"]
    try:
        _pipeline_log(f"开始一键转录：{novel_id}（只处理未完成部分）")
        if _pipeline_cancelled():
            raise RuntimeError("已取消")
        doc = _pipeline_ensure_chapters()
        selected = [int(ch["index"]) for ch in doc.get("chapters", [])
                    if ch.get("selected", True)]
        if not selected:
            raise RuntimeError("没有选中章节")
        _pipeline_log(f"章节范围：{len(selected)}/{len(doc.get('chapters', []))} 章")
        _pipeline_script_stage(doc, selected)
        if _pipeline_cancelled():
            raise RuntimeError("已取消")
        script = _load_json_file(SCRIPT_PATH, [])
        chapters_in_script = set()
        if isinstance(script, list):
            for entry in script:
                try:
                    chapters_in_script.add(int(entry.get("chapter")))
                except (TypeError, ValueError):
                    pass
        if not chapters_in_script:
            chapters_in_script = set(selected)
        chapters_with_script = sorted(chapters_in_script & set(selected))
        _pipeline_voice_stage(chapters_with_script)
        if _pipeline_cancelled():
            raise RuntimeError("已取消")
        _pipeline_audio_stage(chapters_with_script)
        if _pipeline_cancelled():
            raise RuntimeError("已取消")
        _pipeline_merge_stage(chapters_with_script)
        _pipeline_stage("完成", "一键转录完成")
    except Exception as exc:
        if _pipeline_cancelled():
            _pipeline_stage("取消", "一键转录已取消")
        else:
            state["error"] = str(exc)
            _pipeline_stage("失败", f"一键转录失败：{exc}")
            logger.error("Pipeline failed: %s", exc)
    finally:
        state["running"] = False
        state["cancel"] = False


def _stream_subprocess_to_logs(command: List[str], cwd: str, state: dict, log_prefix: str = "", max_logs: int = 5000) -> int:
    """Run a subprocess, appending its merged stdout/stderr into state['logs'].

    Uses a reader thread + Queue so the drain loop can check state['cancel']
    between reads without any platform-specific I/O multiplexing (e.g. no
    select.select(), which does not work on Windows pipes).

    Returns the process exit code.
    """
    process = subprocess.Popen(
        command,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        cwd=cwd,
        env=os.environ.copy(),
    )

    if "process" in state:
        state["process"] = process

    log_queue: queue.Queue = queue.Queue()

    def _reader(stream, q):
        try:
            for line in stream:
                q.put(line)
        finally:
            q.put(None)

    reader = threading.Thread(target=_reader, args=(process.stdout, log_queue), daemon=True)
    reader.start()

    while True:
        try:
            line = log_queue.get(timeout=0.05)
        except queue.Empty:
            if state.get("cancel"):
                process.terminate()
            continue
        if line is None:
            break
        log_line = line.strip()
        if log_line:
            ts = datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S")
            entry = f"[{ts}] {log_prefix}{log_line}"
            state["logs"].append(entry)
            if len(state["logs"]) > max_logs:
                state["logs"].pop(0)

    reader.join()
    process.wait()
    return process.returncode


# Endpoints

@app.get("/")
async def read_index():
    return FileResponse(
        os.path.join(STATIC_DIR, "index.html"),
        headers={"Cache-Control": "no-cache, no-store, must-revalidate"}
    )

@app.get("/favicon.ico")
async def read_favicon():
    favicon_path = os.path.join(ROOT_DIR, "icon.png")
    if os.path.exists(favicon_path):
        return FileResponse(favicon_path, media_type="image/png")
    raise HTTPException(status_code=404, detail="Favicon not found")

class NovelCreateRequest(BaseModel):
    name: str = ""
    type: Optional[str] = None


class NovelRenameRequest(BaseModel):
    name: str = ""


@app.get("/api/novels")
async def list_novels():
    index = _novels_index()
    return {
        "active": index.get("active", ""),
        "novels": [_novel_public(n) for n in index.get("novels", [])],
    }


@app.get("/api/novels/{novel_id}/advanced_config")
async def get_novel_advanced_config(novel_id: str):
    """返回指定小说的提示词与高级生成设置，供其他小说复制。"""
    index = _novels_index()
    if not any(n.get("id") == novel_id for n in index.get("novels", [])):
        raise HTTPException(status_code=404, detail="小说不存在")
    config_path = os.path.join(_novel_dir(novel_id), "config.json")
    config = _load_json_file(config_path, {}) or {}
    return {
        "novel_id": novel_id,
        "prompts": config.get("prompts") or {},
        "generation": config.get("generation") or {},
    }


@app.post("/api/novels")
async def create_novel(request: NovelCreateRequest):
    index = _novels_index()
    name = (request.name or "").strip() or "未命名小说"
    ntype = (request.type or NOVEL_TYPE_DEFAULT).strip()
    if ntype not in NOVEL_TYPES:
        ntype = NOVEL_TYPE_DEFAULT
    nid = _new_novel_id(name)
    os.makedirs(_novel_dir(nid), exist_ok=True)
    now = datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    index["novels"].append({
        "id": nid, "name": name, "type": ntype, "created_at": now,
        "updated_at": now, "source_file": "",
    })
    _ensure_novel_config(nid)
    _save_novels_index(index)
    _log_event("novel", f"创建小说：{name}（{nid}）")
    return {"status": "ok", "novel": _novel_public(index["novels"][-1])}


@app.post("/api/novels/{novel_id}/open")
async def open_novel(novel_id: str):
    index = _novels_index()
    if not any(n.get("id") == novel_id for n in index["novels"]):
        raise HTTPException(status_code=404, detail="小说不存在")
    if novel_id == index.get("active"):
        # 打开当前小说不是切换，不打断正在运行的任务。
        opened = next(n for n in index["novels"] if n.get("id") == novel_id)
        return {"status": "ok", "novel": _novel_public(opened)}
    busy = [name for name, st in process_state.items() if st.get("running")]
    if busy:
        raise HTTPException(status_code=400,
                            detail=f"有任务正在运行（{'、'.join(busy)}），停止后再切换小说")
    _ensure_novel_config(novel_id)
    _switch_novel_links(novel_id)
    project_manager.engine = None
    index["active"] = novel_id
    for item in index["novels"]:
        if item.get("id") == novel_id:
            item["updated_at"] = datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S")
            break
    _save_novels_index(index)
    opened = next(n for n in index["novels"] if n.get("id") == novel_id)
    _log_event("novel", f"打开小说：{opened.get('name', novel_id)}")
    return {"status": "ok", "novel": _novel_public(opened)}


@app.post("/api/novels/{novel_id}/reset")
async def reset_novel(novel_id: str):
    """重置小说：保留源文件、配置、状态和日志，清除其余生成内容。"""
    index = _novels_index()
    novel = next((n for n in index["novels"] if n.get("id") == novel_id), None)
    if not novel:
        raise HTTPException(status_code=404, detail="小说不存在")
    busy = [name for name, st in process_state.items() if st.get("running")]
    if busy:
        raise HTTPException(status_code=400,
                            detail=f"有任务正在运行（{'、'.join(busy)}），停止后再重置")
    ndir = _novel_dir(novel_id)
    keep = {"uploads", "config.json", "state.json", "logs"}
    for name in os.listdir(ndir):
        if name in keep or name.startswith("config.json."):
            continue
        path = os.path.join(ndir, name)
        try:
            if os.path.isdir(path) and not os.path.islink(path):
                shutil.rmtree(path)
            else:
                os.remove(path)
        except FileNotFoundError:
            pass
        except OSError as e:
            logger.warning(f"重置小说 {novel_id} 时删除 {name} 失败: {e}")
    if active_novel_id() == novel_id:
        # 重建目录和顶层链接；json 目标不存在时先不创建，等后续写入。
        _switch_novel_links(novel_id)
    novel["updated_at"] = datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    _save_novels_index(index)
    _log_event("novel", f"重置小说：{novel.get('name', novel_id)}")
    return {"status": "ok"}


@app.put("/api/novels/{novel_id}")
async def rename_novel(novel_id: str, request: NovelRenameRequest):
    index = _novels_index()
    name = (request.name or "").strip()
    if not name:
        raise HTTPException(status_code=400, detail="名称不能为空")
    for item in index["novels"]:
        if item.get("id") == novel_id:
            old_name = item.get("name", "")
            item["name"] = name[:100]
            item["updated_at"] = datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S")
            _save_novels_index(index)
            _log_event("novel", f"重命名小说：{old_name} → {item['name']}")
            return {"status": "ok", "novel": _novel_public(item)}
    raise HTTPException(status_code=404, detail="小说不存在")


@app.delete("/api/novels/{novel_id}")
async def delete_novel(novel_id: str):
    index = _novels_index()
    if index.get("active") == novel_id:
        raise HTTPException(status_code=400, detail="不能删除当前打开的小说")
    if any(st.get("running") for st in process_state.values()):
        raise HTTPException(status_code=400, detail="有任务正在运行，暂时不能删除小说")
    before = len(index["novels"])
    deleted_name = next((n.get("name", novel_id) for n in index["novels"]
                         if n.get("id") == novel_id), novel_id)
    index["novels"] = [n for n in index["novels"] if n.get("id") != novel_id]
    if len(index["novels"]) == before:
        raise HTTPException(status_code=404, detail="小说不存在")
    _save_novels_index(index)
    shutil.rmtree(_novel_dir(novel_id), ignore_errors=True)
    _log_event("novel", f"删除小说：{deleted_name}（{novel_id}）")
    return {"status": "ok"}


@app.get("/api/config")
async def get_config():
    default_config = {
        "llm": {
            "base_url": "http://localhost:11434/v1",
            "api_key": "local",
            "model_name": "richardyoung/qwen3-14b-abliterated:Q8_0"
        },
        "tts": {
            "mode": "local",
            "url": "http://127.0.0.1:7860",
            "device": "auto"
        },
        "prompts": {
            "system_prompt": "",
            "user_prompt": ""
        }
    }

    if not os.path.exists(CONFIG_PATH):
        sys_prompt, usr_prompt = load_default_prompts()
        default_config["prompts"]["system_prompt"] = sys_prompt
        default_config["prompts"]["user_prompt"] = usr_prompt
        try:
            rev_sys, rev_usr = load_review_prompts()
            default_config["prompts"]["review_system_prompt"] = rev_sys
            default_config["prompts"]["review_user_prompt"] = rev_usr
        except RuntimeError:
            pass
        try:
            per_sys, per_usr, per_adv = load_persona_prompts()
            default_config["prompts"]["persona_system_prompt"] = per_sys
            default_config["prompts"]["persona_user_prompt"] = per_usr
            default_config["prompts"]["persona_advanced_prompt"] = per_adv
        except RuntimeError:
            pass
        config = default_config
    else:
        with open(CONFIG_PATH, "r", encoding="utf-8") as f:
            config = json.load(f)

    # Ensure prompts section exists with defaults from file
    if "prompts" not in config:
        sys_prompt, usr_prompt = load_default_prompts()
        prompts = {"system_prompt": sys_prompt, "user_prompt": usr_prompt}
        try:
            rev_sys, rev_usr = load_review_prompts()
            prompts["review_system_prompt"] = rev_sys
            prompts["review_user_prompt"] = rev_usr
        except RuntimeError:
            pass
        try:
            per_sys, per_usr, per_adv = load_persona_prompts()
            prompts["persona_system_prompt"] = per_sys
            prompts["persona_user_prompt"] = per_usr
            prompts["persona_advanced_prompt"] = per_adv
        except RuntimeError:
            pass
        config["prompts"] = prompts
    else:
        if not config["prompts"].get("system_prompt") or not config["prompts"].get("user_prompt"):
            sys_prompt, usr_prompt = load_default_prompts()
            if not config["prompts"].get("system_prompt"):
                config["prompts"]["system_prompt"] = sys_prompt
            if not config["prompts"].get("user_prompt"):
                config["prompts"]["user_prompt"] = usr_prompt
        if not config["prompts"].get("review_system_prompt") or not config["prompts"].get("review_user_prompt"):
            try:
                rev_sys, rev_usr = load_review_prompts()
                if not config["prompts"].get("review_system_prompt"):
                    config["prompts"]["review_system_prompt"] = rev_sys
                if not config["prompts"].get("review_user_prompt"):
                    config["prompts"]["review_user_prompt"] = rev_usr
            except RuntimeError:
                pass  # review_prompts.txt missing or malformed — leave fields empty
        if not config["prompts"].get("persona_system_prompt") or not config["prompts"].get("persona_user_prompt") or not config["prompts"].get("persona_advanced_prompt"):
            try:
                per_sys, per_usr, per_adv = load_persona_prompts()
                if not config["prompts"].get("persona_system_prompt"):
                    config["prompts"]["persona_system_prompt"] = per_sys
                if not config["prompts"].get("persona_user_prompt"):
                    config["prompts"]["persona_user_prompt"] = per_usr
                if not config["prompts"].get("persona_advanced_prompt"):
                    config["prompts"]["persona_advanced_prompt"] = per_adv
            except RuntimeError:
                pass

    # Include current input file info if available
    state_path = os.path.join(ROOT_DIR, "state.json")
    if os.path.exists(state_path):
        try:
            with open(state_path, "r", encoding="utf-8") as sf:
                state = json.load(sf)
            input_path = state.get("input_file_path", "")
            if input_path and os.path.exists(input_path):
                config["current_file"] = os.path.basename(input_path)
        except (json.JSONDecodeError, ValueError):
            pass

    # 兼容旧配置：没有配置列表时，用当前 llm 生成一个默认配置
    profiles = config.get("llm_profiles")
    if not isinstance(profiles, list) or not profiles:
        llm = config.get("llm") or {}
        profiles = [{
            "id": "default",
            "name": llm.get("model_name") or "默认配置",
            "base_url": llm.get("base_url") or "",
            "api_key": llm.get("api_key") or "",
            "model_name": llm.get("model_name") or "",
        }]
        config["llm_profiles"] = profiles
        config["llm_active_id"] = "default"
    else:
        for i, profile in enumerate(profiles):
            if not isinstance(profile, dict):
                continue
            if not profile.get("id"):
                profile["id"] = f"profile-{i + 1}"
            if not profile.get("name"):
                profile["name"] = profile.get("model_name") or f"配置 {i + 1}"
        active_id = config.get("llm_active_id")
        if not any(p.get("id") == active_id for p in profiles):
            config["llm_active_id"] = profiles[0].get("id")

    # 不把 LLM 密钥回传给浏览器；保存时若仍是 *** 则保留服务端原值
    if isinstance(config.get("llm"), dict) and config["llm"].get("api_key"):
        config["llm"]["api_key"] = "***"
    for profile in config.get("llm_profiles") or []:
        if isinstance(profile, dict) and profile.get("api_key"):
            profile["api_key"] = "***"

    return config

@app.get("/api/default_prompts")
async def get_default_prompts():
    system_prompt, user_prompt = load_default_prompts()
    result = {
        "system_prompt": system_prompt,
        "user_prompt": user_prompt
    }
    try:
        review_sys, review_usr = load_review_prompts()
        result["review_system_prompt"] = review_sys
        result["review_user_prompt"] = review_usr
    except RuntimeError:
        pass
    try:
        persona_sys, persona_usr, persona_adv = load_persona_prompts()
        result["persona_system_prompt"] = persona_sys
        result["persona_user_prompt"] = persona_usr
        result["persona_advanced_prompt"] = persona_adv
    except RuntimeError:
        pass
    return result

@app.post("/api/config")
async def save_config(config: AppConfig):
    os.makedirs(os.path.dirname(CONFIG_PATH) or ".", exist_ok=True)
    data = config.model_dump()
    old = {}
    try:
        with open(CONFIG_PATH, "r", encoding="utf-8") as f:
            old = json.load(f)
    except (OSError, json.JSONDecodeError, TypeError, ValueError):
        old = {}

    profiles = data.get("llm_profiles")
    if profiles:
        old_profiles = {
            p.get("id"): p for p in (old.get("llm_profiles") or [])
            if isinstance(p, dict) and p.get("id")
        }
        old_llm = old.get("llm") or {}
        for i, profile in enumerate(profiles):
            if not profile.get("id"):
                profile["id"] = f"profile-{i + 1}"
            if not profile.get("name"):
                profile["name"] = profile.get("model_name") or f"配置 {i + 1}"
            incoming_key = (profile.get("api_key") or "").strip()
            if incoming_key not in ("", "***"):
                continue
            previous = old_profiles.get(profile.get("id")) or {}
            previous_key = previous.get("api_key") or ""
            previous_url = (previous.get("base_url") or "").strip()
            if not previous and not old_profiles:
                # 从旧的单配置迁移：base_url 相同才沿用旧 key
                previous_key = old_llm.get("api_key") or ""
                previous_url = (old_llm.get("base_url") or "").strip()
            new_url = (profile.get("base_url") or "").strip()
            profile["api_key"] = previous_key if (previous_key and previous_url == new_url) else ""
        active_id = data.get("llm_active_id")
        if not any(p.get("id") == active_id for p in profiles):
            active_id = profiles[0].get("id")
        data["llm_active_id"] = active_id
        active = next(p for p in profiles if p.get("id") == active_id)
        data["llm"] = {
            "base_url": active.get("base_url") or "",
            "api_key": active.get("api_key") or "",
            "model_name": active.get("model_name") or "",
        }
    else:
        data.pop("llm_profiles", None)
        data.pop("llm_active_id", None)
        incoming_key = ((data.get("llm") or {}).get("api_key") or "").strip()
        if incoming_key in ("", "***"):
            old_key = ((old.get("llm") or {}).get("api_key") or "")
            old_url = ((old.get("llm") or {}).get("base_url") or "").strip()
            new_url = ((data.get("llm") or {}).get("base_url") or "").strip()
            if old_key and old_url == new_url:
                data.setdefault("llm", {})["api_key"] = old_key
            else:
                # base_url 变了：不把旧 key 带到新端点
                data.setdefault("llm", {})["api_key"] = ""

    with open(CONFIG_PATH, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=2, ensure_ascii=False)
    old_tts = (old.get("tts") or {})
    new_tts = (data.get("tts") or {})
    model_changed = any((old_tts.get(k) or "") != (new_tts.get(k) or "")
                        for k in ("model", "title_model", "dict_model"))
    if model_changed and not process_state["audio"].get("running"):
        stats = _refresh_dict_marks()
        _log_event("config", f"模型变更，字典徽章已重判：命中 {stats['hit_chunks']} 段 "
                             f"(橙 {stats['orange']} / 青 {stats['cyan']})")
    # Reset engine so it picks up new TTS settings on next use.
    # 音频渲染进行中不重置，避免在途分段切换模型/被网关卸载打断。
    if process_state["audio"].get("running"):
        process_state["audio"]["reset_engine_after"] = True
        _log_event("config", "配置已保存；音频渲染中，模型引擎在任务结束后再重置")
    else:
        project_manager.engine = None
    llm_model = ((data.get("llm") or {}).get("model_name") or "")[:80]
    tts_mode = (data.get("tts") or {}).get("mode", "")
    _log_event("config", f"保存模型配置：LLM {llm_model or '未设置'} / TTS {tts_mode or '未设置'}")
    return {"status": "saved"}

class LLMProbeRequest(BaseModel):
    base_url: str = ""
    api_key: str = ""
    model_name: str = ""


def _llm_probe_values(request: LLMProbeRequest):
    config = _load_json_file(CONFIG_PATH, {}) or {}
    llm = config.get("llm", {}) if isinstance(config, dict) else {}
    base = (request.base_url or llm.get("base_url") or "").strip().rstrip("/")
    if base.endswith("/chat/completions"):
        base = base[:-len("/chat/completions")].rstrip("/")
    if base.endswith("/models"):
        base = base[:-len("/models")].rstrip("/")
    if not re.match(r"^https?://[^/\s]+", base):
        raise HTTPException(status_code=400, detail="Base URL 必须以 http:// 或 https:// 开头")
    key = request.api_key
    if not key or key == "***":
        key = llm.get("api_key", "")
    return base, key


@app.post("/api/llm/models")
async def llm_models(request: LLMProbeRequest):
    base, key = _llm_probe_values(request)

    def _fetch():
        headers = {"Authorization": f"Bearer {key}"} if key else {}
        r = requests.get(base + "/models", headers=headers, timeout=20)
        if r.status_code != 200:
            raise HTTPException(status_code=r.status_code,
                                detail=f"模型列表请求失败：{r.text[:300]}")
        data = r.json()
        items = data.get("data") if isinstance(data, dict) else None
        if items is None and isinstance(data, dict):
            items = data.get("models")
        models = []
        for item in items or []:
            mid = item.get("id") if isinstance(item, dict) else item
            if mid:
                models.append(str(mid))
        return sorted(set(models))

    try:
        models = await asyncio.to_thread(_fetch)
    except HTTPException:
        raise
    except Exception as e:  # noqa: BLE001
        raise HTTPException(status_code=502, detail=f"连接 LLM 失败：{e}")
    _log_event("config", f"获取 LLM 模型列表：{len(models)} 个")
    return {"models": models}


def _gateway_tls_verify():
    """TTS 网关 TLS 校验，与 TTSEngine 一致：读 VOICEHUB_TTS_GATEWAY_VERIFY。

    空 → True（系统 CA）；false/0/no/off → False；其它值按 CA 文件路径。
    """
    v = (os.environ.get("VOICEHUB_TTS_GATEWAY_VERIFY", "") or "").strip()
    if v.lower() in ("0", "false", "no", "off"):
        return False
    return v or True


@app.get("/api/tts/models")
async def tts_gateway_models():
    """从 70:5576 网关读取可用 TTS 模型，供设置页下拉自动填充。"""
    config = _load_json_file(CONFIG_PATH, {}) or {}
    tts = config.get("tts", {}) if isinstance(config, dict) else {}
    gw = (tts.get("gateway_url")
          or os.environ.get("VOICEHUB_TTS_GATEWAY_URL",
                            "http://192.168.0.70:5576")).rstrip("/")
    key = (tts.get("gateway_key")
           or os.environ.get("VOICEHUB_TTS_GATEWAY_KEY", "")).strip()

    def _fetch():
        headers = {"X-Api-Key": key} if key else {}
        r = requests.get(gw + "/api/models", headers=headers, timeout=10,
                         verify=_gateway_tls_verify())
        r.raise_for_status()
        data = r.json()
        models = []
        for mid, info in (data.get("models") or {}).items():
            if not isinstance(info, dict):
                continue
            desc = info.get("desc") or ""
            models.append({
                "id": mid,
                "desc": desc,
                "design": bool(info.get("design")),
                "capabilities": info.get("capabilities") or {},
                "sample_rate": info.get("sample_rate") or 24000,
                "configured": info.get("configured", 0) or 0,
                "running": info.get("running", 0) or 0,
                "design_only": mid == "moss-vg" or "设计层" in desc,
            })
        models.sort(key=lambda m: (m["design_only"], m["id"]))
        return models

    try:
        models = await asyncio.to_thread(_fetch)
    except Exception as e:  # noqa: BLE001
        return {"models": [], "error": f"连接网关失败：{e}"}
    return {"models": models, "gateway_url": gw}


@app.get("/api/tts/lora")
async def tts_gateway_lora(model: str = "voxcpm2"):
    """从网关读取 LoRA adapter 列表；当前仅 VoxCPM2。"""
    gw, key, write_key, principal, visibility = _lora_gateway()

    def _fetch():
        headers = {"X-Api-Key": key} if key else {}
        if write_key:
            headers = {"X-LoRA-Key": write_key, "X-Principal": principal}
        r = requests.get(gw + "/api/lora", params={"model": model},
                         headers=headers, timeout=10,
                         verify=_gateway_tls_verify())
        r.raise_for_status()
        return r.json()

    try:
        data = await asyncio.to_thread(_fetch)
    except Exception as e:  # noqa: BLE001
        return {"adapters": [], "error": f"连接网关失败：{e}"}
    return data


def _lora_gateway():
    config = _load_json_file(CONFIG_PATH, {}) or {}
    tts = config.get("tts", {}) if isinstance(config, dict) else {}
    gw = (tts.get("gateway_url")
          or os.environ.get("VOICEHUB_TTS_GATEWAY_URL",
                            "http://192.168.0.70:5576")).rstrip("/")
    key = (tts.get("gateway_key")
           or os.environ.get("VOICEHUB_TTS_GATEWAY_KEY", "")).strip()
    write_key = os.environ.get("VOICEHUB_LORA_WRITE_KEY", "").strip()
    principal = (os.environ.get("VOICEHUB_LORA_PRINCIPAL")
                 or "service:voicehub").strip()
    visibility = (os.environ.get("VOICEHUB_LORA_VISIBILITY")
                  or "public").strip()
    return gw, key, write_key, principal, visibility


@app.post("/api/tts/lora/upload")
async def tts_gateway_lora_upload(
        model: str = Form("voxcpm2"),
        adapter_id: str = Form(...),
        overwrite: bool = Form(False),
        file: UploadFile = File(...),
        config: UploadFile = File(...),
        speaker_embedding: Optional[UploadFile] = File(None),
        tts_config: Optional[UploadFile] = File(None),
        lora_scale: Optional[str] = Form(None),
        speaker: Optional[str] = Form(None),
        speaker_id: Optional[str] = Form(None)):
    """把 LoRA adapter 透传给网关：VoxCPM2 原生/PEFT 或 Qwen3-TTS PEFT。"""
    adapter_id = (adapter_id or "").strip()
    if not re.fullmatch(r"[A-Za-z0-9._-]{1,64}", adapter_id):
        raise HTTPException(status_code=400, detail="adapter_id 只能包含字母数字._-，1~64 字符")
    file_data = await file.read()
    config_data = await config.read()
    emb_data = await speaker_embedding.read() if speaker_embedding else None
    tts_data = await tts_config.read() if tts_config else None
    if len(file_data) > 512 * 1024 * 1024:
        raise HTTPException(status_code=400, detail="adapter 不能超过 512MB")
    if len(config_data) > 1024 * 1024:
        raise HTTPException(status_code=400, detail="config 不能超过 1MB")
    if emb_data is not None and len(emb_data) > 128 * 1024 * 1024:
        raise HTTPException(status_code=400, detail="speaker_embedding 不能超过 128MB")
    if tts_data is not None and len(tts_data) > 1024 * 1024:
        raise HTTPException(status_code=400, detail="tts_config 不能超过 1MB")
    gw, key, write_key, principal, visibility = _lora_gateway()
    if not write_key:
        raise HTTPException(status_code=503,
                            detail="VoiceHub 未配置 VOICEHUB_LORA_WRITE_KEY")

    def _post():
        headers = {"X-Api-Key": key} if key else {}
        headers["X-LoRA-Key"] = write_key
        headers["X-Principal"] = principal
        data = {"model": model, "adapter_id": adapter_id,
                "overwrite": "true" if overwrite else "false",
                "owner": principal, "visibility": visibility}
        files = {
            "file": (file.filename or "lora_weights.safetensors",
                     file_data, file.content_type or "application/octet-stream"),
            "config": (config.filename or "lora_config.json",
                       config_data, config.content_type or "application/json"),
        }
        if emb_data is not None:
            files["speaker_embedding"] = (
                speaker_embedding.filename or "speaker_embedding.safetensors",
                emb_data, speaker_embedding.content_type or "application/octet-stream")
        if tts_data is not None:
            files["tts_config"] = (
                tts_config.filename or "tts_config.json",
                tts_data, tts_config.content_type or "application/json")
        if model == "qwen3-tts":
            if lora_scale not in (None, ""):
                data["lora_scale"] = str(lora_scale)
            if speaker:
                data["speaker"] = speaker
            if speaker_id not in (None, ""):
                data["speaker_id"] = str(speaker_id)
        return requests.post(
            gw + "/api/lora/upload",
            headers=headers,
            data=data,
            files=files,
            timeout=600,
            verify=_gateway_tls_verify())

    try:
        r = await asyncio.to_thread(_post)
    except Exception as e:  # noqa: BLE001
        raise HTTPException(status_code=503, detail=f"网关不可达：{e}")
    if r.status_code >= 400:
        raise HTTPException(status_code=r.status_code, detail=r.text[:500])
    _log_event("voice_config", f"上传 LoRA adapter：{adapter_id}")
    return r.json()


@app.delete("/api/tts/lora/{adapter_id}")
async def tts_gateway_lora_delete(adapter_id: str, model: str = "voxcpm2"):
    """删除网关 LoRA adapter；需要网关 LoRA 写 Key。"""
    if not re.fullmatch(r"[A-Za-z0-9._-]{1,64}", adapter_id or ""):
        raise HTTPException(status_code=400, detail="adapter_id 非法")
    gw, key, write_key, principal, visibility = _lora_gateway()
    if not write_key:
        raise HTTPException(status_code=503,
                            detail="VoiceHub 未配置 VOICEHUB_LORA_WRITE_KEY")

    def _delete():
        headers = {"X-Api-Key": key} if key else {}
        headers["X-LoRA-Key"] = write_key
        headers["X-Principal"] = principal
        return requests.delete(gw + "/api/lora/" + adapter_id,
                               headers=headers, params={"model": model}, timeout=30,
                               verify=_gateway_tls_verify())

    try:
        r = await asyncio.to_thread(_delete)
    except Exception as e:  # noqa: BLE001
        raise HTTPException(status_code=503, detail=f"网关不可达：{e}")
    if r.status_code >= 400:
        raise HTTPException(status_code=r.status_code, detail=r.text[:500])
    _log_event("voice_config", f"删除 LoRA adapter：{adapter_id}")
    return r.json()


class LoraUnloadRequest(BaseModel):
    model: str = "voxcpm2"
    adapter_id: str = ""


@app.post("/api/tts/lora/unload")
async def tts_gateway_lora_unload(request: LoraUnloadRequest):
    """卸载网关 LoRA adapter，释放 worker 以便删除。"""
    adapter_id = (request.adapter_id or "").strip()
    if not re.fullmatch(r"[A-Za-z0-9._-]{1,64}", adapter_id):
        raise HTTPException(status_code=400, detail="adapter_id 非法")
    gw, key, write_key, principal, visibility = _lora_gateway()
    if not write_key:
        raise HTTPException(status_code=503,
                            detail="VoiceHub 未配置 VOICEHUB_LORA_WRITE_KEY")

    def _unload():
        headers = {"X-LoRA-Key": write_key, "X-Principal": principal}
        return requests.post(gw + "/api/lora/unload",
                             json={"model": request.model, "adapter_id": adapter_id},
                             headers=headers, timeout=900,
                             verify=_gateway_tls_verify())

    try:
        r = await asyncio.to_thread(_unload)
    except Exception as e:  # noqa: BLE001
        raise HTTPException(status_code=503, detail=f"网关不可达：{e}")
    if r.status_code >= 400:
        raise HTTPException(status_code=r.status_code, detail=r.text[:500])
    _log_event("voice_config", f"卸载 LoRA adapter：{adapter_id}")
    return r.json()


class TtsCompareRequest(BaseModel):
    model: str
    voice: str
    text: str
    instruct: str = ""
    language: Optional[str] = None
    # 对比页草稿：只覆盖本次合成，不写 voice_config.json
    voice_override: Optional[dict] = None


class TtsCompareDeleteRequest(BaseModel):
    urls: List[str] = []


class TtsCompareSaveVoiceRequest(BaseModel):
    url: str
    name: str
    description: str = ""
    sample_text: str = ""


class TtsCompareLibraryRequest(BaseModel):
    url: str
    name: str
    ref_text: str = ""
    description: str = ""
    model: str = ""
    voice: str = ""
    type: str = ""


@app.get("/api/tts/compare/options")
async def tts_compare_options():
    """对比页可选的音色列表（来自当前作品的 voice_config）。"""
    voice_config = _load_json_file(VOICE_CONFIG_PATH, {}) or {}
    voices = []
    for name, cfg in voice_config.items():
        if not isinstance(cfg, dict):
            continue
        voices.append({
            "name": name,
            "type": cfg.get("type") or "custom",
            "description": cfg.get("character_style") or cfg.get("description") or "",
            "design_description": cfg.get("description") or "",
            "alias_of": cfg.get("alias_of") or "",
            "duo_with": cfg.get("duo_with") or [],
            "voice": cfg.get("voice") or "",
            "ref_audio": cfg.get("ref_audio") or "",
            "ref_text": cfg.get("ref_text") or "",
            "character_style": cfg.get("character_style") or cfg.get("default_style") or "",
            "adapter_id": cfg.get("adapter_id") or "",
            "model": cfg.get("model") or cfg.get("tts_model") or "",
            "models": cfg.get("models") or [],
        })
    voices.sort(key=lambda v: v["name"])
    return {"voices": voices}


_COMPARE_OVERRIDE_KEYS = {
    "type", "voice", "ref_audio", "ref_text", "description",
    "adapter_id", "character_style",
}


def _compare_ref_audio_path(raw):
    """校验对比草稿的参考音频：必须存在，且在数据目录内。"""
    raw = str(raw or "").strip()
    if not raw:
        return None
    path = raw if os.path.isabs(raw) else os.path.join(ROOT_DIR, raw)
    path = os.path.realpath(path)
    roots = [os.path.realpath(ROOT_DIR), os.path.realpath(DATA_DIR)]
    if not any(path == root or path.startswith(root + os.sep) for root in roots):
        return None
    return path if os.path.isfile(path) else None


def _compare_voice_override(voice, base, override):
    """把对比页草稿合并到角色配置，并做类型必填校验。"""
    merged = dict(base or {})
    incoming = {k: override.get(k) for k in _COMPARE_OVERRIDE_KEYS
                if k in override and override.get(k) is not None}
    merged.update(incoming)
    voice_type = str(merged.get("type") or "custom").strip()
    if voice_type not in ("custom", "clone", "design", "builtin_lora", "lora"):
        raise HTTPException(status_code=400, detail=f"不支持的类型：{voice_type}")
    if voice_type == "clone":
        ref_path = _compare_ref_audio_path(merged.get("ref_audio"))
        if not ref_path:
            raise HTTPException(status_code=400, detail="克隆音色需要有效的参考音频")
        if not str(merged.get("ref_text") or "").strip():
            raise HTTPException(status_code=400, detail="克隆音色需要参考文本")
        merged["ref_audio"] = ref_path
        merged["ref_text"] = str(merged.get("ref_text") or "").strip()
    elif voice_type == "design":
        if not str(merged.get("description") or "").strip():
            raise HTTPException(status_code=400, detail="音色设计需要音色描述")
    elif voice_type in ("lora", "builtin_lora"):
        if not str(merged.get("adapter_id") or "").strip():
            raise HTTPException(status_code=400, detail="LoRA 音色需要 adapter_id")
    merged["type"] = voice_type
    return merged


@app.post("/api/tts/compare/speak")
async def tts_compare_speak(request: TtsCompareRequest):
    """对比页单条合成：指定模型 + 音色，返回可直接播放的 WAV 地址。"""
    text = (request.text or "").strip()
    if not text:
        raise HTTPException(status_code=400, detail="请填写合成文本")
    if len(text) > 2000:
        raise HTTPException(status_code=400, detail="对比文本请控制在 2000 字以内")
    voice = (request.voice or "").strip()
    model = (request.model or "").strip()
    if not model:
        raise HTTPException(status_code=400, detail="请选择模型")
    if not voice:
        raise HTTPException(status_code=400, detail="请选择音色")

    voice_config = _load_json_file(VOICE_CONFIG_PATH, {}) or {}
    base = voice_config.get(voice)
    if not base and not request.voice_override:
        raise HTTPException(status_code=400, detail=f"音色不存在：{voice}")
    voice_type = "custom"
    if request.voice_override:
        merged = _compare_voice_override(voice, base or {}, request.voice_override)
        voice_config = dict(voice_config)
        voice_config[voice] = merged
        voice_type = str(merged.get("type") or "custom")
    elif isinstance(base, dict):
        voice_type = str(base.get("type") or "custom")

    config = _load_json_file(CONFIG_PATH, {}) or {}
    tts_cfg = dict(config.get("tts") or {})
    tts_cfg["model"] = model
    if request.language:
        tts_cfg["language"] = request.language

    job_dir = os.path.join(TTS_COMPARE_DIR,
                           datetime.datetime.now().strftime("%Y%m%d-%H%M%S") + "-" + uuid.uuid4().hex[:6])
    os.makedirs(job_dir, exist_ok=True)
    safe = re.sub(r'[^\w\-]', '_', f"{model}_{voice}")[:80] or "compare"
    out_path = os.path.join(job_dir, safe + ".wav")

    def _run():
        engine = TTSEngine({"tts": tts_cfg})
        # 对比页按勾选的单个模型合成，不触发角色配置里的多模型混音
        return engine.generate_voice(text, request.instruct or "", voice,
                                     voice_config, out_path, models=[model])

    try:
        ok = await asyncio.to_thread(_run)
    except Exception as e:  # noqa: BLE001
        raise HTTPException(status_code=502, detail=f"合成失败：{e}")
    if not ok or not os.path.exists(out_path):
        raise HTTPException(status_code=502, detail="合成失败，网关未返回音频")

    duration = 0.0
    try:
        import soundfile as sf
        duration = round(sf.info(out_path).duration, 2)
    except Exception:
        pass
    rel = os.path.relpath(out_path, TTS_COMPARE_DIR).replace("\\", "/")
    _log_event("tts_compare", f"对比合成：{model} / {voice} / {duration}s")
    return {"ok": True, "url": "/tts_compare/" + rel,
            "model": model, "voice": voice, "duration": duration,
            "text": text, "type": voice_type}


@app.post("/api/tts/compare/delete")
async def tts_compare_delete(request: TtsCompareDeleteRequest):
    """删除对比生成的音频文件（只允许 tts_compare 目录内）。"""
    root = os.path.realpath(TTS_COMPARE_DIR)
    deleted = 0
    for url in request.urls or []:
        path = str(url or "").split("?", 1)[0]
        if not path.startswith("/tts_compare/"):
            continue
        rel = path[len("/tts_compare/"):]
        target = os.path.realpath(os.path.join(root, rel))
        if not target.startswith(root + os.sep):
            continue
        if os.path.isfile(target):
            try:
                os.remove(target)
                deleted += 1
            except OSError:
                pass
    for dirpath, _dirs, _files in os.walk(root, topdown=False):
        if os.path.realpath(dirpath) == root:
            continue
        try:
            if not os.listdir(dirpath):
                os.rmdir(dirpath)
        except OSError:
            pass
    _log_event("tts_compare", f"删除对比音频：{deleted} 个")
    return {"status": "ok", "deleted": deleted}


@app.post("/api/tts/compare/save_voice")
async def tts_compare_save_voice(request: TtsCompareSaveVoiceRequest):
    """把对比生成的音频复制为已保存音色（enrolled 到 designed_voices）。"""
    path = str(request.url or "").split("?", 1)[0]
    if not path.startswith("/tts_compare/"):
        raise HTTPException(status_code=400, detail="无效的对比音频地址")
    rel = path[len("/tts_compare/"):]
    root = os.path.realpath(TTS_COMPARE_DIR)
    source = os.path.realpath(os.path.join(root, rel))
    if not source.startswith(root + os.sep) or not os.path.isfile(source):
        raise HTTPException(status_code=404, detail="对比音频不存在")

    name = (request.name or "").strip()
    safe_name = _sanitize_name(name)
    if not safe_name:
        raise HTTPException(status_code=400, detail="无效的音色名称")
    voice_id = f"{safe_name}_{int(time.time() * 1000)}"
    dest_filename = f"{voice_id}.wav"
    dest_path = _safe_join(DESIGNED_VOICES_DIR, dest_filename)
    shutil.copy2(source, dest_path)

    manifest = _load_manifest(DESIGNED_VOICES_MANIFEST)
    manifest.append({
        "id": voice_id,
        "name": name,
        "description": request.description or "",
        "sample_text": request.sample_text or "",
        "filename": dest_filename,
    })
    _save_manifest(DESIGNED_VOICES_MANIFEST, manifest)
    _log_event("tts_compare", f"复制对比音频到已保存音色：{name}（{voice_id}）")
    return {"status": "saved", "voice_id": voice_id, "name": name}


@app.post("/api/tts/compare/save_library")
async def tts_compare_save_library(request: TtsCompareLibraryRequest):
    """把对比结果入到资源库音色（voice_library），入库时可命名。"""
    path = str(request.url or "").split("?", 1)[0]
    if not path.startswith("/tts_compare/"):
        raise HTTPException(status_code=400, detail="无效的对比音频地址")
    rel = path[len("/tts_compare/"):]
    root = os.path.realpath(TTS_COMPARE_DIR)
    source = os.path.realpath(os.path.join(root, rel))
    if not source.startswith(root + os.sep) or not os.path.isfile(source):
        raise HTTPException(status_code=404, detail="对比音频不存在")

    name = str(request.name or "").strip()
    if not name:
        raise HTTPException(status_code=400, detail="请填写入库音色名称")
    if len(name) > 80:
        raise HTTPException(status_code=400, detail="入库名称最多 80 字")
    ref_text = str(request.ref_text or "").strip()
    if not ref_text:
        raise HTTPException(status_code=400, detail="资源库音色需要参考文本，请先填写对比文本")

    check = _validate_voice_library_source(source, ref_text)
    if not check.get("clone_ready"):
        warnings = check.get("warnings") or []
        raise HTTPException(
            status_code=400,
            detail="不能入库：" + ("；".join(str(w) for w in warnings)
                                 or "音频不满足资源库克隆参考要求"),
        )

    with open(source, "rb") as f:
        raw = f.read()
    digest = hashlib.sha256(raw).hexdigest()
    ext = os.path.splitext(source)[1].lower() or ".wav"
    generated_dir = os.path.join(VOICE_LIBRARY_DIR, "generated")
    os.makedirs(generated_dir, exist_ok=True)
    rel_path = "generated/" + digest[:16] + ext
    dest = os.path.join(VOICE_LIBRARY_DIR, rel_path)

    tags = [t for t in (request.model, request.type, request.voice) if str(t).strip()]
    item = {
        "path": rel_path,
        "name": name,
        "site": "generated",
        "site_label": "本书生成",
        "gender": "",
        "age": "",
        "style": tags,
        "tags": tags,
        "language": "zh-CN",
        "license": "本书生成",
        "source_url": "",
        "author": "VoiceHub",
        "notes": f"语音合成对比：{request.model or '未知模型'} / {request.voice or '对比音色'}",
        "ref_text": ref_text,
        "duration": check.get("duration", 0),
        "sample_rate": check.get("sample_rate", 0),
        "channels": check.get("channels", 0),
        "sha256": digest,
        "created": time.time(),
    }

    duplicate = False
    with _VOICE_LIBRARY_LOCK:
        items = list(_load_voice_library_manifest().values())
        existing = next(
            (it for it in items
             if it.get("sha256") == digest and it.get("site") == "generated"),
            None,
        )
        if existing:
            for key in ("name", "ref_text", "style", "tags", "notes",
                        "duration", "sample_rate", "channels"):
                if item.get(key) not in (None, "", []):
                    existing[key] = item[key]
            _save_voice_library_manifest(items)
            rel_path = existing.get("path") or rel_path
            duplicate = True
        else:
            if not os.path.exists(dest):
                shutil.copy2(source, dest)
            items.append(item)
            _save_voice_library_manifest(items)

    _log_event("tts_compare",
               f"对比结果入库：{name}（{rel_path}，{request.model or '未知模型'}）")
    return {"status": "saved", "name": name, "path": rel_path,
            "duplicate": duplicate, "check": check}


@app.post("/api/llm/test")
async def llm_test(request: LLMProbeRequest):
    base, key = _llm_probe_values(request)
    model = (request.model_name or "").strip()
    if not model:
        raise HTTPException(status_code=400, detail="请填写模型名称")

    def _call():
        headers = {"Content-Type": "application/json"}
        if key:
            headers["Authorization"] = f"Bearer {key}"
        payload = {
            "model": model,
            "messages": [{"role": "user", "content": "ping"}],
            "max_tokens": 4,
            "temperature": 0,
        }
        t0 = time.time()
        r = requests.post(base + "/chat/completions", headers=headers,
                          json=payload, timeout=30)
        elapsed = int((time.time() - t0) * 1000)
        if r.status_code != 200:
            raise HTTPException(status_code=r.status_code,
                                detail=f"LLM 测试失败：{r.text[:300]}")
        data = r.json()
        reply = ""
        try:
            reply = data["choices"][0]["message"].get("content") or ""
        except (KeyError, IndexError, TypeError):
            pass
        return {"ok": True, "latency_ms": elapsed, "model": model,
                "reply": reply[:100]}

    try:
        result = await asyncio.to_thread(_call)
    except HTTPException as e:
        _log_event("config", f"测试 LLM：{model} 失败（{e.detail}）")
        raise
    except Exception as e:  # noqa: BLE001
        _log_event("config", f"测试 LLM：{model} 失败（{e}）")
        raise HTTPException(status_code=502, detail=f"连接 LLM 失败：{e}")
    _log_event("config", f"测试 LLM：{model} 成功，耗时 {result.get('latency_ms', 0)} ms")
    return result


class _HTMLTextExtractor(HTMLParser):
    """Strip HTML tags from EPUB content, preserving block-level structure."""
    BLOCK_TAGS = frozenset({
        'p', 'div', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
        'li', 'blockquote', 'br', 'hr', 'tr', 'section', 'article',
    })
    SKIP_TAGS = frozenset({'style', 'script'})

    def __init__(self):
        super().__init__()
        self.parts = []
        self._pending_newline = False
        self._skip_depth = 0

    def handle_starttag(self, tag, attrs):
        tag = tag.lower()
        if tag in self.SKIP_TAGS:
            self._skip_depth += 1
        elif tag in self.BLOCK_TAGS:
            self._pending_newline = True

    def handle_endtag(self, tag):
        if tag.lower() in self.SKIP_TAGS and self._skip_depth > 0:
            self._skip_depth -= 1

    def handle_data(self, data):
        if self._skip_depth > 0:
            return
        if self._pending_newline and self.parts:
            self.parts.append('\n')
            self._pending_newline = False
        self.parts.append(data)

    def get_text(self):
        return ''.join(self.parts)


def extract_epub_text(epub_path: str) -> str:
    """Extract plain text from an EPUB file, ordered by spine (reading order).

    Parses the EPUB ZIP structure directly using stdlib only:
    META-INF/container.xml -> .opf manifest+spine -> XHTML content files.
    """
    with zipfile.ZipFile(epub_path, 'r') as zf:
        # 1. Find the OPF file path from container.xml
        container_xml = zf.read('META-INF/container.xml')
        container = ET.fromstring(container_xml)
        ns = {'c': 'urn:oasis:names:tc:opendocument:xmlns:container'}
        rootfile_el = container.find('.//c:rootfile', ns)
        if rootfile_el is None:
            raise ValueError("Invalid EPUB: no rootfile found in container.xml")
        opf_path = rootfile_el.get('full-path')

        # 2. Parse the OPF to get manifest (id->href) and spine (reading order)
        opf_xml = zf.read(opf_path)
        opf = ET.fromstring(opf_xml)
        # Detect OPF namespace (varies between EPUB 2 and 3)
        opf_ns = opf.tag.split('}')[0] + '}' if '}' in opf.tag else ''

        # Build manifest: id -> href (resolve relative to OPF directory)
        opf_dir = opf_path.rsplit('/', 1)[0] + '/' if '/' in opf_path else ''
        manifest = {}
        for item in opf.findall(f'.//{opf_ns}item'):
            item_id = item.get('id')
            href = item.get('href')
            media_type = item.get('media-type', '')
            if item_id and href and 'html' in media_type:
                manifest[item_id] = opf_dir + href

        # Get spine order
        spine_ids = []
        for itemref in opf.findall(f'.//{opf_ns}itemref'):
            idref = itemref.get('idref')
            if idref:
                spine_ids.append(idref)

        # 3. Extract text from each spine item in order
        chapters = []
        for item_id in spine_ids:
            href = manifest.get(item_id)
            if href is None:
                continue
            try:
                html_bytes = zf.read(href)
            except KeyError:
                continue
            html_content = html_bytes.decode('utf-8', errors='replace')
            extractor = _HTMLTextExtractor()
            extractor.feed(html_content)
            text = extractor.get_text().strip()
            if text:
                chapters.append(text)

    return '\n\n'.join(chapters)


@app.post("/api/upload")
async def upload_file(file: UploadFile = File(...)):
    original = os.path.basename(file.filename or "upload.txt")
    ext = os.path.splitext(original)[1].lower()
    if ext not in (".txt", ".md", ".epub"):
        raise HTTPException(status_code=400,
                            detail="只支持 .txt / .md / .epub 文件")
    stem = _sanitize_name(os.path.splitext(original)[0])[:60] or "upload"
    safe_name = f"{stem}_{uuid.uuid4().hex[:8]}{ext}"
    file_path = _safe_join(UPLOADS_DIR, safe_name)
    async with aiofiles.open(file_path, 'wb') as out_file:
        content = await file.read()
        await out_file.write(content)

    # Convert EPUB to plain text
    if ext == ".epub":
        try:
            text = extract_epub_text(file_path)
        except Exception as e:
            os.remove(file_path)
            raise HTTPException(status_code=400, detail=f"Failed to process EPUB: {e}")
        if not text.strip():
            os.remove(file_path)
            raise HTTPException(status_code=400, detail="No readable text content found in EPUB.")
        txt_path = _safe_join(
            UPLOADS_DIR, os.path.splitext(safe_name)[0] + ".txt")
        with open(txt_path, 'w', encoding='utf-8') as f:
            f.write(text)
        file_path = txt_path

    # Save input path to state.json to be compatible with original scripts if needed
    state_path = os.path.join(ROOT_DIR, "state.json")
    state = {}
    if os.path.exists(state_path):
        with open(state_path, "r", encoding="utf-8") as f:
            try:
                state = json.load(f)
            except (json.JSONDecodeError, ValueError):
                pass

    state["input_file_path"] = file_path
    state["sources"] = [{
        "id": uuid.uuid4().hex[:8],
        "name": original,
        "path": file_path,
        "size": os.path.getsize(file_path),
        "order": 1,
    }]
    with open(state_path, "w", encoding="utf-8") as f:
        json.dump(state, f, indent=2, ensure_ascii=False)

    index = _novels_index()
    active = index.get("active")
    current = next((n for n in index["novels"] if n.get("id") == active), {})
    fields = {"source_file": os.path.basename(file_path)}
    if current.get("name") in ("", "默认小说", "未命名小说"):
        fields["name"] = os.path.splitext(original)[0][:100] or "未命名小说"
    _update_active_novel(**fields)
    _log_event("novel", f"上传源文件：{original} → {os.path.basename(file_path)}")
    return {"filename": os.path.basename(file_path), "path": file_path}

@app.post("/api/novels/{novel_id}/sources")
async def upload_novel_sources(novel_id: str, files: List[UploadFile] = File(...)):
    """给指定小说上传多个源文件（创建作品时使用，按上传顺序拼接）。"""
    index = _novels_index()
    novel = next((n for n in index["novels"] if n.get("id") == novel_id), None)
    if not novel:
        raise HTTPException(status_code=404, detail="小说不存在")
    ndir = _novel_dir(novel_id)
    updir = os.path.join(ndir, "uploads")
    os.makedirs(updir, exist_ok=True)
    state_path = os.path.join(ndir, "state.json")
    state = _load_json_file(state_path, {})
    if not isinstance(state, dict):
        state = {}
    sources = state.get("sources") if isinstance(state.get("sources"), list) else []
    if not sources and state.get("input_file_path"):
        sources = [{"id": uuid.uuid4().hex[:8],
                    "name": os.path.basename(state["input_file_path"]),
                    "path": state["input_file_path"],
                    "size": 0, "order": 1}]
    next_order = max([int(s.get("order") or 0) for s in sources] or [0]) + 1
    saved = []
    for upload in files:
        original = os.path.basename(upload.filename or "upload.txt")
        ext = os.path.splitext(original)[1].lower()
        if ext not in (".txt", ".md", ".epub"):
            raise HTTPException(status_code=400,
                                detail=f"只支持 .txt / .md / .epub 文件：{original}")
        stem = _sanitize_name(os.path.splitext(original)[0])[:60] or "upload"
        safe_name = f"{stem}_{uuid.uuid4().hex[:8]}{ext}"
        file_path = _safe_join(updir, safe_name)
        content = await upload.read()
        with open(file_path, "wb") as out:
            out.write(content)
        if ext == ".epub":
            try:
                text = extract_epub_text(file_path)
            except Exception as e:
                try:
                    os.remove(file_path)
                except OSError:
                    pass
                raise HTTPException(status_code=400,
                                    detail=f"EPUB 处理失败：{original}：{e}")
            if not text.strip():
                try:
                    os.remove(file_path)
                except OSError:
                    pass
                raise HTTPException(status_code=400,
                                    detail=f"EPUB 没有可读文本：{original}")
            txt_path = _safe_join(updir, os.path.splitext(safe_name)[0] + ".txt")
            with open(txt_path, "w", encoding="utf-8") as f:
                f.write(text)
            file_path = txt_path
        entry = {
            "id": uuid.uuid4().hex[:8],
            "name": original,
            "path": file_path,
            "size": os.path.getsize(file_path),
            "order": next_order,
        }
        next_order += 1
        saved.append(entry)
    sources.extend(saved)
    state["sources"] = sources
    state["input_file_path"] = sources[0]["path"]
    with open(state_path, "w", encoding="utf-8") as f:
        json.dump(state, f, indent=2, ensure_ascii=False)
    if sources:
        novel["source_file"] = os.path.basename(sources[0]["path"])
        novel["updated_at"] = datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S")
        if saved and novel.get("name") in ("", "默认小说", "未命名小说"):
            novel["name"] = os.path.splitext(saved[0]["name"])[0][:100] or novel["name"]
        _save_novels_index(index)
    _log_event("novel", f"上传源文件：{novel.get('name', novel_id)}（{len(saved)} 个）")
    return {"status": "ok", "sources": sources}


# ── 广播剧配乐：每本小说一段 BGM，循环混入合并音频 ──
BGM_EXTS = {".mp3", ".wav", ".m4a", ".ogg", ".flac"}
BGM_MAX_BYTES = 200 * 1024 * 1024
BGM_MEDIA_TYPES = {
    ".mp3": "audio/mpeg", ".wav": "audio/wav", ".m4a": "audio/mp4",
    ".ogg": "audio/ogg", ".flac": "audio/flac",
}
_BGM_MIX_LOCK = threading.Lock()


def _novel_record(novel_id: str):
    index = _novels_index()
    novel = next((n for n in index["novels"] if n.get("id") == novel_id), None)
    if not novel:
        raise HTTPException(status_code=404, detail="小说不存在")
    return index, novel, _novel_dir(novel_id)


def _find_bgm(novel_dir: str):
    try:
        names = sorted(os.listdir(novel_dir))
    except OSError:
        return None
    for name in names:
        stem, ext = os.path.splitext(name)
        if stem == "bgm" and ext.lower() in BGM_EXTS:
            return os.path.join(novel_dir, name)
    return None


@app.get("/api/novels/{novel_id}/bgm")
async def get_novel_bgm(novel_id: str):
    _index, _novel, ndir = _novel_record(novel_id)
    path = _find_bgm(ndir)
    if not path:
        return {"exists": False, "filename": "", "size": 0, "mtime": 0}
    stat = os.stat(path)
    return {
        "exists": True,
        "filename": os.path.basename(path),
        "size": stat.st_size,
        "mtime": int(stat.st_mtime),
        "mixed_exists": os.path.exists(os.path.join(ndir, "audiobook_bgm.mp3")),
    }


@app.post("/api/novels/{novel_id}/bgm")
async def upload_novel_bgm(novel_id: str, file: UploadFile = File(...)):
    _index, novel, ndir = _novel_record(novel_id)
    original = os.path.basename(file.filename or "bgm.mp3")
    ext = os.path.splitext(original)[1].lower()
    if ext not in BGM_EXTS:
        raise HTTPException(status_code=400,
                            detail="配乐只支持 mp3 / wav / m4a / ogg / flac")
    content = await file.read()
    if not content:
        raise HTTPException(status_code=400, detail="配乐文件为空")
    if len(content) > BGM_MAX_BYTES:
        raise HTTPException(status_code=400, detail="配乐文件不能超过 200MB")
    old = _find_bgm(ndir)
    if old:
        try:
            os.remove(old)
        except OSError:
            pass
    target = os.path.join(ndir, "bgm" + ext)
    with open(target, "wb") as out:
        out.write(content)
    for stale in ("audiobook_bgm.mp3",):
        try:
            os.remove(os.path.join(ndir, stale))
        except OSError:
            pass
    _log_event("novel", f"上传广播剧配乐：{novel.get('name', novel_id)}（{original}）")
    return {"status": "ok", "filename": os.path.basename(target),
            "size": len(content)}


@app.delete("/api/novels/{novel_id}/bgm")
async def delete_novel_bgm(novel_id: str):
    _index, _novel, ndir = _novel_record(novel_id)
    removed = []
    path = _find_bgm(ndir)
    for target in ([path] if path else []) + [os.path.join(ndir, "audiobook_bgm.mp3")]:
        try:
            os.remove(target)
            removed.append(os.path.basename(target))
        except OSError:
            pass
    return {"status": "ok", "removed": removed}


@app.get("/api/novels/{novel_id}/bgm/audio")
async def get_novel_bgm_audio(novel_id: str):
    _index, _novel, ndir = _novel_record(novel_id)
    path = _find_bgm(ndir)
    if not path:
        raise HTTPException(status_code=404, detail="尚未上传配乐")
    ext = os.path.splitext(path)[1].lower()
    return FileResponse(path, media_type=BGM_MEDIA_TYPES.get(ext, "application/octet-stream"))


@app.get("/api/novels/{novel_id}/bgm/mixed")
async def get_novel_bgm_mixed(novel_id: str):
    _index, _novel, ndir = _novel_record(novel_id)
    path = os.path.join(ndir, "audiobook_bgm.mp3")
    if not os.path.exists(path):
        raise HTTPException(status_code=404, detail="尚未生成配乐版音频")
    return FileResponse(path, filename="audiobook_bgm.mp3", media_type="audio/mpeg")


class BgmMixRequest(BaseModel):
    volume_db: float = -20.0
    loop: bool = True


@app.post("/api/novels/{novel_id}/bgm/mix")
async def mix_novel_bgm(novel_id: str, payload: BgmMixRequest):
    _index, novel, ndir = _novel_record(novel_id)
    bgm_path = _find_bgm(ndir)
    if not bgm_path:
        raise HTTPException(status_code=400, detail="请先上传配乐")
    voice_path = os.path.join(ndir, "cloned_audiobook.mp3")
    if not os.path.exists(voice_path):
        raise HTTPException(status_code=400, detail="还没有合并音频，请先在 STEP 06 合并")
    if not _BGM_MIX_LOCK.acquire(blocking=False):
        raise HTTPException(status_code=409, detail="配乐正在生成中，请稍候")
    try:
        db = max(-40.0, min(0.0, float(payload.volume_db)))
        gain = 10 ** (db / 20.0)
        out_path = os.path.join(ndir, "audiobook_bgm.mp3")
        cmd = ["ffmpeg", "-y", "-i", voice_path]
        if payload.loop:
            cmd += ["-stream_loop", "-1"]
        cmd += [
            "-i", bgm_path,
            "-filter_complex",
            f"[1:a]volume={gain:.6f}[bg];[0:a][bg]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[a]",
            "-map", "[a]", "-c:a", "libmp3lame", "-q:a", "2", out_path,
        ]
        proc = subprocess.run(cmd, capture_output=True, timeout=1800)
        if proc.returncode != 0:
            tail = (proc.stderr or b"").decode("utf-8", "ignore")[-400:]
            raise HTTPException(status_code=500, detail=f"配乐混合失败：{tail}")
        _log_event("novel", f"生成广播剧配乐版：{novel.get('name', novel_id)}（{db:.0f} dB）")
        return {"status": "ok", "url": f"/api/novels/{novel_id}/bgm/mixed",
                "volume_db": db, "loop": bool(payload.loop)}
    finally:
        _BGM_MIX_LOCK.release()


class ChapterParseRequest(BaseModel):
    keyword: str = "第*章"
    allow_single: bool = False
    include_chapter_title: Optional[bool] = None


class ChapterUpdateRequest(BaseModel):
    title: Optional[str] = None
    text: Optional[str] = None
    selected: Optional[bool] = None
    prompt_append: Optional[str] = None


class ChapterSelectionRequest(BaseModel):
    mode: str = "indices"  # all | none | indices | set
    indices: List[int] = []
    selected_indices: Optional[List[int]] = None
    parsed_only: bool = False


class StoryArcsUpdate(BaseModel):
    version: Optional[int] = 1
    narrator: Optional[Dict] = None
    arcs: List[Dict] = []
    chapter_prompts: Optional[Dict[str, str]] = None
    speaker_aliases: Optional[Dict[str, str]] = None


class ChapterPromptUpdate(BaseModel):
    prompt_append: str = ""
    selected: Optional[bool] = None


class ChapterDeleteRequest(BaseModel):
    indices: List[int] = []


class ChapterOptionsRequest(BaseModel):
    include_chapter_title: bool


class GenerateScriptRequest(BaseModel):
    single_speaker: bool = False
    speaker_name: str = "Narrator"
    instruct: str = "Neutral narration."
    chapters: Optional[List[int]] = None
    include_chapter_title: bool = False
    resume: bool = True
    scene_mode: Optional[bool] = None

@app.get("/api/chapters")
async def list_chapters():
    doc = _load_json_file(CHAPTERS_PATH, None)
    if not doc or not doc.get("chapters"):
        return {"status": "empty", "keyword": "第*章",
                "include_chapter_title": True, "source": "",
                "total": 0, "selected": 0, "total_chars": 0,
                "chapters": []}
    return _chapter_payload(doc)


@app.post("/api/chapters/parse")
async def parse_chapters(request: ChapterParseRequest):
    state = _load_json_file(os.path.join(ROOT_DIR, "state.json"), {})
    source = state.get("input_file_path") if isinstance(state, dict) else None
    names, text = _source_text()
    if not text.strip():
        raise HTTPException(status_code=400, detail="请先选择书籍文件")

    chapters = _split_chapters(text, request.keyword)
    source_label = names[0] if len(names) == 1 else f"{len(names)} 个源文件"
    if not chapters and not request.allow_single:
        _log_event("chapters", f"解析章节：未识别到章节（关键字「{request.keyword or '第*章'}」）")
        return {"status": "no_chapters", "keyword": request.keyword or "第*章",
                "source": source_label}
    if not chapters:
        body = text.strip()
        chapters = [{"index": 1, "title": "全文", "text": body,
                     "chars": len(body), "selected": True}]

    include_title = request.include_chapter_title
    if include_title is None:
        old = _load_json_file(CHAPTERS_PATH, {})
        if isinstance(old, dict) and old.get("chapters"):
            include_title = bool(old.get("include_chapter_title", False))
        else:
            include_title = True
    doc = {"keyword": request.keyword or "第*章", "source": source_label,
           "include_chapter_title": bool(include_title),
           "chapters": chapters}
    with _CHAPTERS_LOCK:
        atomic_json_write(doc, CHAPTERS_PATH)
        _save_chapter_progress({}, source)
        _clear_script_parts()
    total_chars = sum(ch.get("chars", 0) for ch in chapters)
    _log_event("chapters", f"解析章节：关键字「{doc['keyword']}」识别 {len(chapters)} 章，共 {total_chars} 字")
    return _chapter_payload(doc)


def _chapter_doc():
    doc = _load_json_file(CHAPTERS_PATH, None)
    if not doc or not doc.get("chapters"):
        raise HTTPException(status_code=404, detail="还没有章节列表，请先解析章节")
    return doc


def _remove_chapters_from_script(indices):
    """从已生成的 annotated_script.json 中移除指定章节的条目。"""
    if not os.path.exists(SCRIPT_PATH):
        return
    data = _load_json_file(SCRIPT_PATH, None)
    if not isinstance(data, list):
        return
    wanted = {str(i) for i in indices}
    filtered = [e for e in data
                if str(e.get("chapter")) not in wanted]
    if len(filtered) != len(data):
        atomic_json_write(filtered, SCRIPT_PATH)


@app.get("/api/chapters/{index}/text")
async def get_chapter_text(index: int):
    doc = _chapter_doc()
    prompt_append = arc_chapter_prompt(
        load_story_arcs(_active_story_arcs_path()), index)
    for ch in doc["chapters"]:
        if ch.get("index") == index:
            return {"index": index, "title": ch.get("title", ""),
                    "text": ch.get("text", ""), "chars": ch.get("chars", 0),
                    "selected": bool(ch.get("selected", True)),
                    "prompt_append": prompt_append}
    raise HTTPException(status_code=404, detail="章节不存在")


class SourceTextUpdate(BaseModel):
    text: str


@app.get("/api/source_text")
async def get_source_text():
    state = _load_json_file(os.path.join(ROOT_DIR, "state.json"), {})
    source = state.get("input_file_path") if isinstance(state, dict) else None
    names, text = _source_text()
    if not text.strip():
        raise HTTPException(status_code=400, detail="请先选择书籍文件")
    label = names[0] if len(names) == 1 else f"{len(names)} 个源文件"
    return {"path": source or "", "name": label,
            "chars": len(text), "text": text}


@app.put("/api/source_text")
async def update_source_text(request: SourceTextUpdate):
    state = _load_json_file(os.path.join(ROOT_DIR, "state.json"), {})
    source = state.get("input_file_path") if isinstance(state, dict) else None
    entries = _source_entries()
    if len(entries) > 1:
        raise HTTPException(status_code=400,
                            detail="当前小说有多个源文件，暂不支持整体编辑；请分别编辑或先合并源文件")
    if not source or not os.path.exists(source):
        raise HTTPException(status_code=400, detail="请先选择书籍文件")
    text = request.text or ""
    if not text.strip():
        raise HTTPException(status_code=400, detail="原文不能为空")
    backup = f"{source}.bak-{datetime.datetime.now().strftime('%Y%m%d-%H%M%S')}"
    try:
        shutil.copy2(source, backup)
    except OSError as e:
        logger.warning(f"备份源文件失败: {e}")
    with open(source, "w", encoding="utf-8") as f:
        f.write(text)
    _log_event("novel", f"编辑原文：{os.path.basename(source)}（{len(text)} 字）")
    return {"status": "saved", "chars": len(text),
            "backup": os.path.basename(backup)}


class ChunkStatusRequest(BaseModel):
    indices: List[int] = []
    status: str = "pending"


@app.post("/api/chunks/mark_status")
async def mark_chunks_status(request: ChunkStatusRequest):
    """批量把分段标记为 pending/generating，用于重新渲染时进度归零。"""
    if process_state["audio"].get("running"):
        raise HTTPException(status_code=400, detail="音频任务运行中，不能重置分段状态")
    status = "generating" if request.status == "generating" else "pending"
    chunks = project_manager.load_chunks()
    wanted = {int(i) for i in request.indices}
    changed = 0
    for i, chunk in enumerate(chunks):
        if i in wanted and not chunk.get("locked"):
            chunk["status"] = status
            chunk.pop("qc", None)
            changed += 1
    if changed:
        project_manager.save_chunks(chunks)
    return {"status": "ok", "changed": changed, "marked_status": status}


@app.post("/api/chunks/set_title_model")
async def set_title_model(request: TitleModelRequest):
    """把所有回名分段的模型设为指定值；正文分段不动。"""
    model = (request.model or "").strip()
    if not model:
        raise HTTPException(status_code=400, detail="模型不能为空")
    pattern = re.compile(r"^[。，]第[一二三四五六七八九十百零〇两0-9]+回[。.：:]")
    chunks = project_manager.load_chunks()
    updated = 0
    for chunk in chunks:
        text = (chunk.get("text") or "").strip()
        if not pattern.match(text):
            continue
        if (chunk.get("model") or "").strip() != model:
            chunk["model"] = model
            updated += 1
    if updated:
        project_manager.save_chunks(chunks)
    return {"status": "ok", "updated": updated, "model": model}


@app.put("/api/chapters/{index}")
async def update_chapter(index: int, request: ChapterUpdateRequest):
    doc = _chapter_doc()
    for ch in doc["chapters"]:
        if ch.get("index") != index:
            continue
        invalidate = False
        if request.prompt_append is not None:
            arcs_path = _active_story_arcs_path()
            arcs_doc = load_story_arcs(arcs_path)
            prompts = arcs_doc.get("chapter_prompts") or {}
            text = request.prompt_append.strip()
            current = (prompts.get(str(index)) or "").strip()
            if text != current:
                if text:
                    prompts[str(index)] = text
                else:
                    prompts.pop(str(index), None)
                arcs_doc["chapter_prompts"] = prompts
                save_story_arcs(arcs_path, arcs_doc)
                invalidate = True
        if request.title is not None:
            ch["title"] = request.title.strip()[:200]
            invalidate = True
        if request.text is not None:
            ch["text"] = request.text
            ch["chars"] = len(request.text)
            invalidate = True
        if request.selected is not None:
            ch["selected"] = bool(request.selected)
        if invalidate:
            part = os.path.join(SCRIPT_PARTS_DIR, f"chapter_{index:05d}.json")
            if os.path.exists(part):
                try:
                    os.remove(part)
                except OSError:
                    pass
            progress = _load_chapter_progress()
            progress.pop(str(index), None)
            _save_chapter_progress(progress, doc.get("source", ""))
            _remove_chapters_from_script([index])
        with _CHAPTERS_LOCK:
            atomic_json_write(doc, CHAPTERS_PATH)
        if invalidate:
            _log_event("chapters", f"编辑章节 #{index}：{ch.get('title', '')}（{ch.get('chars', 0)} 字）")
        elif request.selected is not None:
            _log_event("chapters", f"章节 #{index} 选择状态：{'选中' if ch.get('selected') else '未选'}")
        return _chapter_payload(doc)
    raise HTTPException(status_code=404, detail="章节不存在")


@app.post("/api/chapters/selection")
async def select_chapters(request: ChapterSelectionRequest):
    doc = _chapter_doc()
    if request.mode == "all":
        for ch in doc["chapters"]:
            ch["selected"] = bool(ch.get("text", "").strip()) \
                if request.parsed_only else True
    elif request.mode == "none":
        for ch in doc["chapters"]:
            ch["selected"] = False
    elif request.mode == "set":
        wanted = set(request.selected_indices or [])
        for ch in doc["chapters"]:
            ch["selected"] = ch.get("index") in wanted
    else:
        wanted = set(request.indices)
        for ch in doc["chapters"]:
            if ch.get("index") in wanted:
                ch["selected"] = True if request.selected is None \
                    else bool(request.selected)
    with _CHAPTERS_LOCK:
        atomic_json_write(doc, CHAPTERS_PATH)
    selected_count = sum(1 for ch in doc["chapters"] if ch.get("selected"))
    if request.mode == "all":
        scope = "仅解析成功" if request.parsed_only else "全部"
        _log_event("chapters", f"全选章节（{scope}）：已选 {selected_count}/{len(doc['chapters'])} 章")
    elif request.mode == "none":
        _log_event("chapters", "全不选章节")
    elif request.mode == "set":
        _log_event("chapters", f"设置章节选择：已选 {selected_count}/{len(doc['chapters'])} 章")
    else:
        changed = len(set(request.indices))
        state = "选中" if request.selected is None or request.selected else "未选"
        _log_event("chapters", f"更新章节选择：{changed} 章设为{state}")
    return _chapter_payload(doc)


@app.get("/api/story_arcs")
async def get_story_arcs():
    doc = load_story_arcs(_active_story_arcs_path())
    chapter_doc = _load_json_file(CHAPTERS_PATH, {}) or {}
    chapters = []
    arc_by_chapter = {}
    for ch in chapter_doc.get("chapters") or []:
        idx = ch.get("index")
        arc = arc_for_chapter(doc, idx)
        if arc:
            arc_by_chapter[str(idx)] = arc.get("id")
        chapters.append({
            "index": idx,
            "title": ch.get("title", ""),
            "selected": bool(ch.get("selected", True)),
            "arc_id": arc.get("id") if arc else "",
        })
    return {"doc": doc, "chapters": chapters, "arc_by_chapter": arc_by_chapter}


@app.put("/api/story_arcs")
async def update_story_arcs(request: StoryArcsUpdate):
    path = _active_story_arcs_path()
    existing = load_story_arcs(path)
    payload = {
        "version": request.version or 1,
        "narrator": request.narrator if request.narrator is not None else existing.get("narrator"),
        "arcs": request.arcs or [],
        "chapter_prompts": (request.chapter_prompts if request.chapter_prompts is not None
                            else existing.get("chapter_prompts") or {}),
        "speaker_aliases": (request.speaker_aliases if request.speaker_aliases is not None
                            else existing.get("speaker_aliases") or {}),
    }
    doc = save_story_arcs(path, payload)
    _log_event("story_arcs", f"保存故事单元：{len(doc.get('arcs') or [])} 个单元")
    return {"status": "ok", "doc": doc}


@app.put("/api/story_arcs/chapter/{index}")
async def update_chapter_prompt(index: int, request: ChapterPromptUpdate):
    path = _active_story_arcs_path()
    doc = load_story_arcs(path)
    prompts = doc.get("chapter_prompts") or {}
    text = (request.prompt_append or "").strip()
    if text:
        prompts[str(index)] = text
    else:
        prompts.pop(str(index), None)
    doc["chapter_prompts"] = prompts
    doc = save_story_arcs(path, doc)
    if os.path.exists(SCRIPT_PATH):
        _remove_chapters_from_script([index])
    part = os.path.join(SCRIPT_PARTS_DIR, f"chapter_{index:05d}.json")
    if os.path.exists(part):
        try:
            os.remove(part)
        except OSError:
            pass
    progress = _load_chapter_progress()
    progress.pop(str(index), None)
    source = (_load_json_file(CHAPTERS_PATH, {}) or {}).get("source", "")
    _save_chapter_progress(progress, source)
    _log_event("story_arcs", f"保存第 {index} 章提示词补充")
    return {"status": "ok", "doc": doc}


@app.get("/api/story_arcs/preview")
async def preview_story_arcs(chapter: int = 1):
    doc = load_story_arcs(_active_story_arcs_path())
    arc = arc_for_chapter(doc, chapter)
    chap_prompt = arc_chapter_prompt(doc, chapter)
    config = _load_json_file(CONFIG_PATH, {}) or {}
    prompts = config.get("prompts") or {}
    base_system = prompts.get("system_prompt") or ""
    base_user = prompts.get("user_prompt") or ""
    base_review = prompts.get("review_system_prompt") or ""
    base_persona = prompts.get("persona_system_prompt") or ""
    arcs = [arc] if arc else []
    return {
        "chapter": chapter,
        "arc": arc,
        "system": compose_arc_system(base_system, doc, arc, chap_prompt),
        "user": compose_arc_user(base_user, doc, arc, chap_prompt),
        "review_system": compose_arc_review(base_review, doc, [chapter]),
        "persona_system": compose_arc_persona(base_persona, doc, arcs),
        "narrator": doc.get("narrator") or {},
    }


@app.post("/api/story_arcs/template")
async def seed_story_arcs_template():
    path = _active_story_arcs_path()
    current = load_story_arcs(path)
    if current.get("arcs"):
        return {"status": "exists", "doc": current}
    template_path = os.path.join(BASE_DIR, "story_arc_templates", "yulin_wai_shi.json")
    if not os.path.exists(template_path):
        raise HTTPException(status_code=404, detail="模板不存在")
    template = _load_json_file(template_path, None)
    if not isinstance(template, dict):
        raise HTTPException(status_code=400, detail="模板格式错误")
    doc = save_story_arcs(path, template)
    _log_event("story_arcs", f"载入故事单元模板：{len(doc.get('arcs') or [])} 个单元")
    return {"status": "ok", "doc": doc}


@app.post("/api/chapters/delete")
async def delete_chapters(request: ChapterDeleteRequest):
    doc = _chapter_doc()
    wanted = set(request.indices)
    if not wanted:
        raise HTTPException(status_code=400, detail="未选择要删除的章节")
    doc["chapters"] = [ch for ch in doc["chapters"]
                       if ch.get("index") not in wanted]
    progress = _load_chapter_progress()
    for index in wanted:
        progress.pop(str(index), None)
        part = os.path.join(SCRIPT_PARTS_DIR, f"chapter_{index:05d}.json")
        if os.path.exists(part):
            try:
                os.remove(part)
            except OSError:
                pass
    with _CHAPTERS_LOCK:
        atomic_json_write(doc, CHAPTERS_PATH)
        _save_chapter_progress(progress, doc.get("source", ""))
    _remove_chapters_from_script(list(wanted))
    preview = "、".join(f"#{i}" for i in sorted(wanted)[:10])
    if len(wanted) > 10:
        preview += "…"
    _log_event("chapters", f"删除章节：{len(wanted)} 章（{preview}）")
    return _chapter_payload(doc)


@app.post("/api/chapters/options")
async def chapter_options(request: ChapterOptionsRequest):
    doc = _chapter_doc()
    doc["include_chapter_title"] = bool(request.include_chapter_title)
    with _CHAPTERS_LOCK:
        atomic_json_write(doc, CHAPTERS_PATH)
    _log_event("chapters", "章标题参与配音：" + ("开启" if request.include_chapter_title else "关闭"))
    return _chapter_payload(doc)


@app.post("/api/generate_script")
async def generate_script(background_tasks: BackgroundTasks, request: GenerateScriptRequest = GenerateScriptRequest()):
    if process_state["script"]["running"]:
        raise HTTPException(status_code=400, detail="Script generation already running")

    chapter_doc = _load_json_file(CHAPTERS_PATH, None)
    use_chapters = isinstance(chapter_doc, dict) and "chapters" in chapter_doc
    indices = []

    if use_chapters:
        if request.chapters is not None:
            indices = [int(i) for i in request.chapters]
        else:
            indices = [int(ch["index"]) for ch in chapter_doc["chapters"]
                       if ch.get("selected", True)]
        if not indices:
            raise HTTPException(status_code=400, detail="请至少选择一个章节")

        chapter_doc["include_chapter_title"] = bool(request.include_chapter_title)
        with _CHAPTERS_LOCK:
            atomic_json_write(chapter_doc, CHAPTERS_PATH)

        cmd = [sys.executable, "-u", "generate_script.py",
               "--chapters-file", CHAPTERS_PATH,
               "--progress-file", CHAPTER_PROGRESS_PATH,
               "--parts-dir", SCRIPT_PARTS_DIR,
               "--chapter-indices", ",".join(str(i) for i in indices)]
        arcs_path = _active_story_arcs_path()
        if os.path.exists(arcs_path):
            cmd += ["--story-arcs-file", arcs_path]
        use_scene = (request.scene_mode if request.scene_mode is not None
                     else _scene_mode_active())
        if use_scene:
            cmd += ["--scene-mode",
                    "--scenes-file", _active_scenes_path(),
                    "--scene-parts-dir", os.path.join(SCRIPT_PARTS_DIR, "scenes")]
        if request.include_chapter_title:
            cmd.append("--include-chapter-title")
        if not request.resume:
            cmd.append("--no-resume")
    else:
        state_path = os.path.join(ROOT_DIR, "state.json")
        if not os.path.exists(state_path):
            raise HTTPException(status_code=400, detail="No input file selected")
        with open(state_path, "r", encoding="utf-8") as f:
            state = json.load(f)
        input_file = state.get("input_file_path")
        if not input_file:
            raise HTTPException(status_code=400, detail="No input file found in state")

        cmd = [sys.executable, "-u", "generate_script.py", input_file]
        if request.single_speaker:
            cmd += [
                "--single-speaker",
                "--speaker-name", request.speaker_name or "Narrator",
                "--instruct", request.instruct or "Neutral narration.",
            ]
    background_tasks.add_task(run_process, cmd, "script")
    return {"status": "started", "chapters": len(indices) if use_chapters else 0}

@app.post("/api/review_script")
async def review_script(background_tasks: BackgroundTasks):
    if not os.path.exists(SCRIPT_PATH):
        raise HTTPException(status_code=400, detail="No annotated script found. Generate a script first.")

    if process_state["review"]["running"]:
        raise HTTPException(status_code=400, detail="Script review already running")

    background_tasks.add_task(
        run_process, _with_story_arcs([sys.executable, "-u", "review_script.py"]), "review")
    return {"status": "started"}

@app.post("/api/review_script_contextual")
async def review_script_contextual(request: ContextualReviewRequest, background_tasks: BackgroundTasks):
    if not os.path.exists(SCRIPT_PATH):
        raise HTTPException(status_code=400, detail="No annotated script found. Generate a script first.")

    if process_state["review"]["running"]:
        raise HTTPException(status_code=400, detail="Script review already running")

    window_size = max(1, min(int(request.window_size or 4), 12))
    total_entries = 0
    try:
        with open(SCRIPT_PATH, "r", encoding="utf-8") as f:
            total_entries = len(json.load(f))
    except (json.JSONDecodeError, ValueError, OSError):
        total_entries = 0

    review_batch_size = 25
    if os.path.exists(CONFIG_PATH):
        try:
            with open(CONFIG_PATH, "r", encoding="utf-8") as f:
                cfg = json.load(f)
                review_batch_size = max(1, int(cfg.get("generation", {}).get("review_batch_size", 25)))
        except (json.JSONDecodeError, ValueError, TypeError, OSError):
            review_batch_size = 25

    estimated_calls = ceil(total_entries / review_batch_size) if total_entries else 0
    background_tasks.add_task(
        run_process,
        _with_story_arcs([sys.executable, "-u", "review_script.py", "--context-window", str(window_size)]),
        "review"
    )
    return {
        "status": "started",
        "mode": "contextual",
        "window_size": window_size,
        "batch_size": review_batch_size,
        "total_entries": total_entries,
        "estimated_calls": estimated_calls,
    }

class ScriptEntryUpdate(BaseModel):
    speaker: Optional[str] = None
    text: Optional[str] = None
    instruct: Optional[str] = None
    chapter: Optional[int] = None
    chapter_title: Optional[str] = None
    scene_id: Optional[str] = None
    mode: Optional[str] = None
    rate: Optional[float] = None
    pause_after: Optional[int] = None


def _load_script_entries():
    if not os.path.exists(SCRIPT_PATH):
        raise HTTPException(status_code=404, detail="还没有解析结果")
    data = _load_json_file(SCRIPT_PATH, None)
    if not isinstance(data, list):
        raise HTTPException(status_code=400, detail="脚本格式错误")
    return data


@app.get("/api/annotated_script")
async def get_annotated_script():
    """Return the current working annotated_script.json."""
    return _load_script_entries()


@app.post("/api/script/assemble")
async def assemble_script_from_parts():
    """把已完成章节的 script_parts 按章节顺序拼装成 annotated_script.json。"""
    doc = _load_json_file(CHAPTERS_PATH, None)
    if not isinstance(doc, dict) or not doc.get("chapters"):
        raise HTTPException(status_code=400, detail="还没有章节列表")
    entries = []
    for ch in doc["chapters"]:
        try:
            idx = int(ch.get("index"))
        except (TypeError, ValueError):
            continue
        part = os.path.join(SCRIPT_PARTS_DIR, f"chapter_{idx:05d}.json")
        if os.path.exists(part):
            data = _load_json_file(part, [])
            if isinstance(data, list):
                entries.extend(data)
    if not entries:
        raise HTTPException(status_code=400, detail="还没有已完成的章节")
    atomic_json_write(entries, SCRIPT_PATH)
    _log_event("script_edit", f"组装标注脚本：{len(entries)} 条")
    return {"status": "ok", "entries": len(entries)}


@app.put("/api/annotated_script/{index}")
async def update_script_entry(index: int, request: ScriptEntryUpdate):
    data = _load_script_entries()
    if not (0 <= index < len(data)):
        raise HTTPException(status_code=404, detail="条目不存在")
    entry = data[index]
    if request.speaker is not None:
        entry["speaker"] = request.speaker.strip()
    if request.text is not None:
        entry["text"] = request.text
    if request.instruct is not None:
        entry["instruct"] = request.instruct
    if request.chapter is not None:
        entry["chapter"] = request.chapter
    if request.chapter_title is not None:
        entry["chapter_title"] = request.chapter_title
    if request.scene_id is not None:
        entry["scene_id"] = request.scene_id
    if request.mode is not None:
        entry["mode"] = request.mode
    if request.rate is not None:
        entry["rate"] = request.rate
    if request.pause_after is not None:
        entry["pause_after"] = request.pause_after
    atomic_json_write(data, SCRIPT_PATH)
    snippet = str(entry.get("text", ""))[:24]
    _log_event("script_edit", f"编辑脚本条目 #{index}：{entry.get('speaker', '')}「{snippet}」")
    return {"status": "ok", "index": index, "entry": entry, "chunks_stale": True}


@app.delete("/api/annotated_script/{index}")
async def delete_script_entry(index: int):
    data = _load_script_entries()
    if not (0 <= index < len(data)):
        raise HTTPException(status_code=404, detail="条目不存在")
    removed = data.pop(index)
    atomic_json_write(data, SCRIPT_PATH)
    _log_event("script_edit", f"删除脚本条目 #{index}：{removed.get('speaker', '')}")
    return {"status": "ok", "removed": removed, "total": len(data),
            "chunks_stale": True}


def _script_entry_payload(request: ScriptEntryUpdate) -> dict:
    entry = {
        "speaker": (request.speaker or "NARRATOR").strip() or "NARRATOR",
        "text": request.text or "",
        "instruct": request.instruct or "",
        "chapter": request.chapter,
        "chapter_title": request.chapter_title or "",
    }
    for key in ("scene_id", "mode", "rate", "pause_after"):
        value = getattr(request, key)
        if value is not None:
            entry[key] = value
    return entry


@app.post("/api/annotated_script/append")
async def append_script_entry(request: ScriptEntryUpdate):
    data = _load_script_entries()
    data.append(_script_entry_payload(request))
    atomic_json_write(data, SCRIPT_PATH)
    _log_event("script_edit", f"追加脚本条目：{data[-1].get('speaker', '')}")
    return {"status": "ok", "total": len(data), "chunks_stale": True}


@app.post("/api/annotated_script/{index}/insert")
async def insert_script_entry(index: int, request: ScriptEntryUpdate):
    data = _load_script_entries()
    if not (0 <= index < len(data)):
        raise HTTPException(status_code=404, detail="条目不存在")
    data.insert(index + 1, _script_entry_payload(request))
    atomic_json_write(data, SCRIPT_PATH)
    _log_event("script_edit", f"插入脚本条目 #{index + 1}：{data[index + 1].get('speaker', '')}")
    return {"status": "ok", "total": len(data), "chunks_stale": True}


@app.post("/api/chunks/rebuild")
async def rebuild_chunks():
    if process_state["audio"]["running"]:
        raise HTTPException(status_code=400, detail="音频任务运行中，无法重建分段")
    _chunks_real = os.path.realpath(CHUNKS_PATH) if os.path.islink(CHUNKS_PATH) else CHUNKS_PATH
    if os.path.exists(_chunks_real):
        os.remove(_chunks_real)
    chunks = project_manager.load_chunks()
    _log_event("script_edit", f"重建音频分段：{len(chunks)} 段")
    return {"status": "ok", "total": len(chunks)}


@app.get("/api/status/{task_name}")
async def get_status(task_name: str):
    if task_name not in process_state:
        raise HTTPException(status_code=404, detail="Task not found")
    state = dict(process_state[task_name])
    state.pop("process", None)
    state.pop("cancel_event", None)
    return state


@app.get("/api/logs")
async def get_all_logs():
    """统一日志入口：返回所有任务的运行状态与最近日志。"""
    out = {}
    for name, st in process_state.items():
        logs = list(st.get("logs") or [])
        if not logs:
            logs = _read_disk_logs(name)
        out[name] = {
            "running": bool(st.get("running")),
            "count": len(logs),
            "logs": logs[-800:],
        }
    return out


class PipelineStartRequest(BaseModel):
    novel_id: Optional[str] = None


@app.post("/api/pipeline/start")
async def pipeline_start(payload: PipelineStartRequest = PipelineStartRequest()):
    """一键转录：自动解析章节 → 脚本 → 音色 → 音频 → 按章合并。"""
    state = process_state["pipeline"]
    if state.get("running"):
        raise HTTPException(status_code=400, detail="一键转录已在运行")
    busy = [name for name, st in process_state.items()
            if name != "pipeline" and st.get("running")]
    if busy:
        raise HTTPException(status_code=400, detail=f"有任务正在运行：{', '.join(busy)}")
    active = active_novel_id()
    if not active:
        raise HTTPException(status_code=400, detail="没有打开的小说")
    if payload.novel_id and payload.novel_id != active:
        raise HTTPException(status_code=400, detail="请先打开要转录的小说")
    state["running"] = True
    state["cancel"] = False
    state["logs"] = TaskLog("pipeline")
    state["novel_id"] = active
    state["stage"] = "准备"
    state["error"] = ""
    threading.Thread(target=_pipeline_run, args=(active,), daemon=True).start()
    return {"status": "started", "novel_id": active}


class ClientLogEventRequest(BaseModel):
    task: str
    message: str


_CLIENT_LOG_TASKS = {
    "settings", "config", "chapters", "script_edit", "novel",
    "voice_config", "auth",
}


@app.post("/api/logs/event")
async def client_log_event(payload: ClientLogEventRequest):
    """前端关键操作写日志（主题/语言等纯客户端设置）。"""
    task = str(payload.task or "").strip()
    if task not in _CLIENT_LOG_TASKS:
        raise HTTPException(status_code=400, detail="不支持的事件类型")
    message = str(payload.message or "").strip()[:500]
    if not message:
        raise HTTPException(status_code=400, detail="日志内容为空")
    _log_event(task, message)
    return {"status": "ok"}


@app.post("/api/logs/{task_name}/stop")
async def stop_task(task_name: str):
    """停止某个任务：设置取消标志并终止子进程（如存在）。"""
    st = process_state.get(task_name)
    if st is None:
        raise HTTPException(status_code=404, detail="Task not found")
    if not st.get("running") and not (task_name == "audio" and st.get("starting")):
        return {"status": "not_running"}
    st["cancel"] = True
    st.setdefault("logs", []).append("收到停止请求，正在终止任务...")
    if task_name == "audio":
        event = _AUDIO_CANCEL.get("event")
        if event is not None:
            event.set()
        reset_count = _reset_generating_chunks()
        st.setdefault("logs", []).append(f"已重置 {reset_count} 个生成中分段")
    if task_name in ("script", "persona", "audio"):
        pipeline = process_state.get("pipeline")
        if pipeline and pipeline.get("running"):
            pipeline["cancel"] = True
            pipeline.setdefault("logs", []).append(
                f"子任务 {task_name} 被停止，一键转录中止")
    if task_name == "pipeline":
        for child_name in ("script", "persona", "audio"):
            child = process_state.get(child_name)
            if not child or not child.get("running"):
                continue
            child["cancel"] = True
            if child_name == "audio":
                child_event = _AUDIO_CANCEL.get("event")
                if child_event is not None:
                    child_event.set()
            child_proc = child.get("process")
            if child_proc is not None and getattr(child_proc, "poll", lambda: 0)() is None:
                try:
                    child_proc.terminate()
                except Exception:
                    pass
        return {"status": "stopping"}
    proc = st.get("process")
    terminated = False
    if proc is not None and getattr(proc, "poll", lambda: 0)() is None:
        try:
            proc.terminate()
            terminated = True
        except Exception:
            pass
    if proc is None and task_name not in (
            "audio", "preparer", "batch_preparer",
            "dataset_builder", "dataset_gen"):
        st["running"] = False
    if task_name == "script":
        progress = _load_chapter_progress()
        changed = False
        for item in progress.values():
            if isinstance(item, dict) and item.get("status") == "running":
                item["status"] = "cancelled"
                changed = True
        if changed:
            doc = _load_json_file(CHAPTERS_PATH, {}) or {}
            _save_chapter_progress(progress, doc.get("source", ""))
    busy = st.get("running") or st.get("starting")
    return {"status": "stopping" if (terminated or busy) else "stopped"}


@app.post("/api/logs/{task_name}/clear")
async def clear_task_logs(task_name: str):
    st = process_state.get(task_name)
    if st is None:
        raise HTTPException(status_code=404, detail="Task not found")
    if st.get("running"):
        raise HTTPException(status_code=400, detail="任务运行中，无法清空日志")
    st["logs"] = TaskLog(task_name)
    log_dir = _task_log_dir(task_name)
    if os.path.isdir(log_dir):
        shutil.rmtree(log_dir, ignore_errors=True)
    return {"status": "cleared"}

def _voice_config_complete(cfg):
    if not isinstance(cfg, dict) or not cfg:
        return False
    if cfg.get("persona_fallback") or cfg.get("persona_preview_failed"):
        return False
    text = str(cfg.get("character_style") or cfg.get("description") or "")
    if "has a clear, natural audiobook voice" in text:
        return False
    if (cfg.get("alias_of") or "").strip():
        return True
    vtype = cfg.get("type", "custom")
    if vtype == "clone":
        return bool(cfg.get("ref_audio") and cfg.get("ref_text"))
    if vtype == "design":
        return bool(cfg.get("description"))
    if vtype in ("lora", "builtin_lora"):
        return bool(cfg.get("adapter_id"))
    return bool(cfg.get("character_style") or cfg.get("default_style"))


@app.get("/api/voices")
async def get_voices(chapters: Optional[str] = None, names_only: bool = False):
    # Parse voices directly from the current script (no stale cache)
    voices_list = []
    all_names = []
    if os.path.exists(SCRIPT_PATH):
        try:
            with open(SCRIPT_PATH, "r", encoding="utf-8") as f:
                script_data = json.load(f)
            wanted = None
            if chapters:
                try:
                    wanted = {int(x) for x in chapters.split(",") if x.strip()}
                except ValueError:
                    wanted = None
            voices_set = set()
            for entry in script_data:
                speaker = (entry.get("speaker") or entry.get("type") or "").strip()
                if not speaker:
                    continue
                all_names.append(speaker)
                if wanted is not None:
                    try:
                        chapter_index = int(entry.get("chapter"))
                    except (TypeError, ValueError):
                        continue
                    if chapter_index not in wanted:
                        continue
                voices_set.add(speaker)
            voices_list = sorted(voices_set)
            all_names = sorted(set(all_names))
        except (json.JSONDecodeError, ValueError):
            pass

    voice_config = {}
    if os.path.exists(VOICE_CONFIG_PATH):
        try:
            with open(VOICE_CONFIG_PATH, "r", encoding="utf-8") as f:
                voice_config = json.load(f)
        except (json.JSONDecodeError, ValueError):
            voice_config = {}

    all_alias_targets = set()
    for cfg in voice_config.values():
        if not isinstance(cfg, dict):
            continue
        alias = cfg.get("alias_of") or cfg.get("alias")
        if isinstance(alias, str) and alias.strip() and alias.strip() != "":
            all_alias_targets.add(alias.strip())

    if names_only:
        return sorted(set(all_names) | all_alias_targets)
    if not voices_list:
        return []

    alias_targets = set()
    voice_set = set(voices_list)
    for voice_name in voices_list:
        cfg = voice_config.get(voice_name) or {}
        alias = cfg.get("alias_of") or cfg.get("alias")
        if isinstance(alias, str) and alias.strip() and alias.strip() not in voice_set:
            alias_targets.add(alias.strip())

    missing_speakers = {voice_name for voice_name in voices_list if not _voice_config_complete(voice_config.get(voice_name, {}))}
    result = []
    for voice_name in voices_list:
        config = voice_config.get(voice_name, {})
        result.append({
            "name": voice_name,
            "config": config,
            "persona_pending": voice_name in missing_speakers
        })
    for target in sorted(alias_targets):
        config = voice_config.get(target, {})
        result.append({
            "name": target,
            "config": config,
            "persona_pending": not _voice_config_complete(config),
            "synthetic": True,
            "alias_target": True,
        })
    return result


@app.post("/api/generate_personas")
async def generate_personas(background_tasks: BackgroundTasks, request: GeneratePersonasRequest = GeneratePersonasRequest()):
    """Generate LLM-derived voice persona descriptions and VoiceDesign previews.

    This runs `app/generate_personas.py` which:
    - reads `annotated_script.json`,
    - asks the configured LLM to produce a short `description` and `ref_text` for each character,
    - uses the VoiceDesign model to synthesize a preview and saves it,
    - updates `voice_config.json` with a clone-style reference for each character.
    """
    if process_state["persona"]["running"]:
        raise HTTPException(status_code=400, detail="Persona generation already running")

    process_state["persona"]["cancel"] = False

    # Unload TTS engine to free GPU for the subprocess
    if project_manager.engine is not None:
        logger.info("Unloading TTS engine for persona generation...")
        project_manager.engine = None
        gc.collect()

    command = [sys.executable, "-u", "generate_personas.py"]
    command = _with_story_arcs(command)
    if request.only_missing:
        command.append("--new-only")
    speakers = [str(s).strip() for s in (request.speakers or []) if str(s).strip()]
    sample_text = (request.sample_text or "").strip()[:500]
    if sample_text and len(speakers) == 1:
        try:
            voice_cfg = _load_json_file(VOICE_CONFIG_PATH, {}) or {}
            entry = voice_cfg.get(speakers[0], {}) or {}
            entry["design_sample_text"] = sample_text
            voice_cfg[speakers[0]] = entry
            atomic_json_write(voice_cfg, VOICE_CONFIG_PATH)
        except Exception as e:  # noqa: BLE001
            logger.warning("save design_sample_text failed: %s", e)
    if request.speakers:
        if speakers:
            command.extend(["--speakers", ",".join(speakers)])
    if sample_text and speakers:
        command.extend(["--sample-text", sample_text])
    if request.chapters is not None:
        wanted = sorted({int(c) for c in request.chapters})
        if not wanted:
            raise HTTPException(status_code=400, detail="请至少选择一个章节")
        command.extend(["--chapters", ",".join(str(c) for c in wanted)])
    if request.advanced:
        batch_size = max(1, min(int(request.batch_size or 40), 200))
        command.extend(["--advanced", "--batch-size", str(batch_size)])
    background_tasks.add_task(run_process, command, "persona")
    return {"status": "started", "advanced": request.advanced}


class VoiceDesignPreviewRequest(BaseModel):
    name: str = ""
    description: str = ""
    sample_text: str = ""
    model: Optional[str] = None
    models: Optional[List[str]] = None


class VoiceDesignDiscardRequest(BaseModel):
    audio_path: str = ""


class VoiceClonePreviewRequest(BaseModel):
    name: str = ""
    text: str = ""
    ref_audio: str = ""
    ref_text: str = ""
    model: Optional[str] = None
    models: Optional[List[str]] = None
    model_delay_ms: Optional[int] = None
    model_gain_db: Optional[float] = None


@app.post("/api/voice_design_preview")
async def voice_design_preview(request: VoiceDesignPreviewRequest):
    """只生成设计音色试听副本，不写 voice_config；多选模型时并发、每个模型单独试听。"""
    description = (request.description or "").strip()
    sample_text = (request.sample_text or "").strip()[:500]
    if not description:
        raise HTTPException(status_code=400, detail="请先填写音色描述")
    if not sample_text:
        raise HTTPException(status_code=400, detail="请先填写试听文本")
    if process_state["audio"].get("running") or process_state["audio"].get("starting"):
        raise HTTPException(status_code=400, detail="音频渲染中，暂不能生成音色试听")
    if process_state["persona"].get("running"):
        raise HTTPException(status_code=400, detail="角色音色生成中，请稍后")
    engine = project_manager.get_engine()
    if not engine:
        raise HTTPException(status_code=503, detail="TTS 引擎未就绪")
    raw_models = [str(m).strip() for m in (request.models or []) if str(m).strip()]
    if not raw_models:
        raw_models = [((request.model or "").strip() or None)]
    models = list(dict.fromkeys(raw_models))
    safe = (_sanitize_name(request.name or "voice") or "voice")[:40]
    stamp = int(time.time() * 1000)

    def synth_one(mid):
        mid_safe = (re.sub(r"[^A-Za-z0-9._-]+", "_", str(mid or "default"))[:32]
                    or "model")
        try:
            wav_path, sample_rate = engine.generate_voice_design(
                description, sample_text, None, -1, mid)
        except Exception as e:  # noqa: BLE001
            logger.error("voice design preview failed (%s): %s", mid, e)
            return {"model": mid or "", "ok": False,
                    "error": f"生成试听失败：{e}"}
        filename = f"preview_{safe}_{stamp}_{mid_safe}.wav"
        dest = _safe_join(DESIGNED_VOICES_DIR, filename)
        try:
            shutil.copy2(wav_path, dest)
        except OSError as e:
            return {"model": mid or "", "ok": False,
                    "error": f"保存试听失败：{e}"}
        try:
            src = os.path.realpath(wav_path)
            previews_dir = os.path.realpath(
                os.path.join(DESIGNED_VOICES_DIR, "previews"))
            if src.startswith(previews_dir + os.sep) and os.path.isfile(src):
                os.remove(src)
        except OSError:
            pass
        return {
            "model": mid or "",
            "ok": True,
            "audio_path": f"designed_voices/{filename}",
            "audio_url": f"/designed_voices/{filename}",
            "sample_rate": sample_rate,
        }

    if len(models) > 1 and getattr(engine, "mode", "") == "gateway":
        from concurrent.futures import ThreadPoolExecutor
        with ThreadPoolExecutor(max_workers=len(models)) as pool:
            items = list(pool.map(synth_one, models))
    else:
        items = [synth_one(m) for m in models]
    first = next((it for it in items if it.get("ok")), None)
    if first is None:
        raise HTTPException(
            status_code=500,
            detail=(items[0].get("error") if items else "生成试听失败"))
    _log_event("voice_config",
               f"生成设计音色试听：{request.name or 'voice'}"
               f"（{' + '.join(str(it.get('model') or '默认') for it in items)}）")
    return {
        "status": "ok",
        "audio_path": first["audio_path"],
        "audio_url": first["audio_url"],
        "ref_text": sample_text,
        "description": description,
        "sample_rate": first.get("sample_rate") or 0,
        "model": first.get("model") or "",
        "models": [it.get("model") for it in items if it.get("model")],
        "items": items,
    }


@app.post("/api/voice_design_preview/discard")
async def voice_design_preview_discard(request: VoiceDesignDiscardRequest):
    """丢弃未保存的设计试听副本；只允许删除 designed_voices 下的 preview_*.wav。"""
    name = os.path.basename((request.audio_path or "").strip())
    if not (name.startswith("preview_") or name.startswith("speak_preview_")) \
            or not name.endswith(".wav"):
        return {"status": "ignored"}
    root = os.path.realpath(DESIGNED_VOICES_DIR)
    path = os.path.realpath(os.path.join(root, name))
    try:
        if os.path.commonpath([root, path]) != root:
            raise HTTPException(status_code=400, detail="非法路径")
    except ValueError:
        raise HTTPException(status_code=400, detail="非法路径")
    if os.path.isfile(path):
        os.remove(path)
    return {"status": "discarded"}


@app.post("/api/voice_clone_preview")
async def voice_clone_preview(request: VoiceClonePreviewRequest):
    """用当前克隆音色朗读一段试听文本；只生成副本，不写 voice_config。"""
    text = (request.text or "").strip()
    ref_audio = (request.ref_audio or "").strip()
    ref_text = (request.ref_text or "").strip()
    if not text:
        raise HTTPException(status_code=400, detail="请输入试听文本")
    if len(text) > 200:
        raise HTTPException(status_code=400, detail="试听文本最多 200 字")
    if not ref_audio:
        raise HTTPException(status_code=400, detail="请先选择参考音频")
    if not ref_text:
        raise HTTPException(status_code=400, detail="请先填写参考文本")
    if process_state["audio"].get("running") or process_state["audio"].get("starting"):
        raise HTTPException(status_code=400, detail="音频渲染中，暂不能试听")
    if process_state["persona"].get("running"):
        raise HTTPException(status_code=400, detail="角色音色生成中，请稍后")
    root = os.path.realpath(ROOT_DIR)
    ref_path = ref_audio if os.path.isabs(ref_audio) else os.path.join(root, ref_audio)
    ref_path = os.path.realpath(ref_path)
    if not (ref_path == root or ref_path.startswith(root + os.sep)) \
            or not os.path.isfile(ref_path):
        raise HTTPException(status_code=400, detail="参考音频不存在")
    engine = project_manager.get_engine()
    if not engine:
        raise HTTPException(status_code=503, detail="TTS 引擎未就绪")
    tts_cfg = project_manager._load_tts_config()
    default_model = str(tts_cfg.get("model") or "").strip()
    models = [str(m).strip() for m in (request.models or []) if str(m).strip()]
    if not models:
        models = [((request.model or "").strip() or default_model)]
    # 去重并保持勾选顺序；第一个是主模型
    models = list(dict.fromkeys([m for m in models if m]))
    target_model = models[0] if models else default_model
    safe = (_sanitize_name(request.name or "voice") or "voice")[:40]
    speaker = f"__preview__{safe}"
    stamp = int(time.time() * 1000)
    tts_texts = {}
    for mid in models:
        try:
            pron = pronunciation_lib.apply_to_text(
                project_manager.data_dir, project_manager.novel_dir(), text, mid)
            if pron.get("applied"):
                tts_texts[mid] = pron.get("tts_text")
        except Exception as e:  # noqa: BLE001
            logger.warning("clone preview pronunciation skipped (%s): %s", mid, e)

    def synth_one(mid):
        mid_safe = (re.sub(r"[^A-Za-z0-9._-]+", "_", str(mid or "default"))[:32]
                    or "model")
        voice_data = {
            "type": "clone",
            "ref_audio": ref_audio,
            "ref_text": ref_text,
            "seed": "-1",
            "character_style": "",
            "models": [],
        }
        voice_config = {speaker: voice_data}
        filename = f"speak_preview_{safe}_{stamp}_{mid_safe}.wav"
        dest = _safe_join(DESIGNED_VOICES_DIR, filename)
        try:
            ok = engine.generate_voice(
                text, "", speaker, voice_config, dest,
                model=mid, tts_text=tts_texts.get(mid),
                models=[mid], tts_texts=None)
        except Exception as e:  # noqa: BLE001
            logger.warning("clone preview failed (%s): %s", mid, e)
            return {"model": mid or "", "ok": False,
                    "error": f"试听合成失败：{e}"}
        if not ok or not os.path.isfile(dest):
            return {"model": mid or "", "ok": False, "error": "试听合成失败"}
        return {
            "model": mid or "",
            "ok": True,
            "audio_path": f"designed_voices/{filename}",
            "audio_url": f"/designed_voices/{filename}",
        }

    if len(models) > 1 and getattr(engine, "mode", "") == "gateway":
        from concurrent.futures import ThreadPoolExecutor
        with ThreadPoolExecutor(max_workers=len(models)) as pool:
            items = list(pool.map(synth_one, models))
    else:
        items = [synth_one(m) for m in models]
    first = next((it for it in items if it.get("ok")), None)
    if first is None:
        raise HTTPException(
            status_code=500,
            detail=(items[0].get("error") if items else "试听合成失败"))
    _log_event("voice_config",
               f"克隆音色试听：{request.name or 'voice'}"
               f"（模型 {' + '.join(models)}，每个模型单独试听）")
    return {
        "status": "ok",
        "audio_path": first["audio_path"],
        "audio_url": first["audio_url"],
        "model": target_model,
        "models": models,
        "text": text,
        "items": items,
    }


@app.post("/api/cancel_persona")
async def cancel_persona():
    if not process_state["persona"]["running"]:
        return {"status": "idle"}

    process_state["persona"]["cancel"] = True
    process_state["persona"]["logs"].append("[CANCEL] Cancellation requested")

    proc = process_state["persona"].get("process")
    if proc and proc.poll() is None:
        try:
            proc.terminate()
        except Exception as e:
            logger.warning(f"Failed to terminate persona process cleanly: {e}")

    return {"status": "cancelling"}

@app.post("/api/save_voice_config")
async def save_voice_config(config_data: Dict[str, VoiceConfigItem]):
    # Read existing to preserve any fields not sent?
    # For now, we assume frontend sends full config or we just overwrite specific keys

    current_config = {}
    if os.path.exists(VOICE_CONFIG_PATH):
        with open(VOICE_CONFIG_PATH, "r", encoding="utf-8") as f:
            try:
                current_config = json.load(f)
            except (json.JSONDecodeError, ValueError):
                pass

    # Update current config with new data; keep fields the editor did not send
    for voice_name, config in config_data.items():
        incoming = config.model_dump(exclude_none=True)
        merged = dict(current_config.get(voice_name) or {})
        merged.update(incoming)
        current_config[voice_name] = merged

    atomic_json_write(current_config, VOICE_CONFIG_PATH)
    _log_event("voice_config", f"保存音色配置：{len(config_data)} 个角色")
    return {"status": "saved"}

@app.get("/api/audiobook")
async def get_audiobook():
    if not os.path.exists(AUDIOBOOK_PATH):
        raise HTTPException(status_code=404, detail="Audiobook not found")
    return FileResponse(AUDIOBOOK_PATH, filename="audiobook.mp3", media_type="audio/mpeg")

# --- Chunk Management Endpoints ---

@app.get("/api/chunks")
async def get_chunks():
    chunks = project_manager.load_chunks()
    # 附带角色级模型，供 STEP 05 模型列显示；不落盘
    try:
        cache = {}
        for chunk in chunks:
            speaker = str(chunk.get("speaker") or "")
            if speaker not in cache:
                models = project_manager.voice_models_for(chunk)
                cache[speaker] = (models[0] if models else "", models)
            chunk["voice_model"], chunk["voice_models"] = cache[speaker]
    except Exception as e:  # noqa: BLE001
        logger.warning("chunks voice_model enrichment failed: %s", e)
    return chunks

class ChunkRestoreRequest(BaseModel):
    chunk: dict
    at_index: int

@app.post("/api/chunks/restore")
async def restore_chunk(request: ChunkRestoreRequest):
    """Re-insert a previously deleted chunk at a specific index."""
    chunks = project_manager.restore_chunk(request.at_index, request.chunk)
    if chunks is None:
        raise HTTPException(status_code=400, detail="Failed to restore chunk")
    _log_event("script_edit", f"恢复分段到位置 #{request.at_index}：共 {len(chunks)} 段")
    return {"status": "ok", "total": len(chunks)}

@app.post("/api/chunks/{index}")
async def update_chunk(index: int, update: ChunkUpdate):
    data = update.model_dump(exclude_unset=True)
    logger.info(f"Updating chunk {index} with data: {data}")
    old_chunks = project_manager.load_chunks()
    old_chunk = old_chunks[index] if 0 <= index < len(old_chunks) else {}
    chunk = project_manager.update_chunk(index, data)
    if not chunk:
        raise HTTPException(status_code=404, detail="Chunk not found")
    if "model" in data:
        old_model = str(old_chunk.get("model") or "").strip()
        new_model = str(data.get("model") or "").strip()
        if old_model != new_model:
            _drop_chunk_audio(old_chunk.get("audio_path"))
            chunk = project_manager.update_chunk(
                index, {"status": "pending", "audio_path": None})
            project_manager._update_chunk_fields(
                index, qc=qc_lib.error_result(
                    "model_changed", len(str(chunk.get("text") or ""))))
            refreshed = _refresh_dict_mark_one(index)
            if refreshed is not None:
                chunk = refreshed
    logger.info(f"Chunk {index} updated, instruct is now: '{chunk.get('instruct', '')}'")
    _log_event("script_edit", f"编辑分段 #{index}：{chunk.get('speaker', '')}「{str(chunk.get('text', ''))[:24]}」")
    return chunk


def _drop_chunk_audio(audio_path):
    """删除分段旧音频；只允许 voicelines 目录内的文件名。"""
    if not audio_path:
        return
    name = os.path.basename(str(audio_path))
    path = os.path.realpath(os.path.join(project_manager.voicelines_dir, name))
    try:
        if os.path.commonpath([os.path.realpath(project_manager.voicelines_dir), path]) \
                == os.path.realpath(project_manager.voicelines_dir) and os.path.isfile(path):
            os.remove(path)
    except (OSError, ValueError):
        pass


def _qc_audio_path(chunk):
    audio_path = chunk.get("audio_path")
    if not audio_path:
        return None
    if os.path.isabs(audio_path):
        return audio_path
    return os.path.join(project_manager.root_dir, audio_path)


def _qc_effective_status(chunk):
    qc_status = (chunk.get("qc") or {}).get("status")
    if qc_status == "dismissed":
        return "dismissed"
    if chunk.get("status") == "error":
        return "bad"
    return qc_status or "unchecked"


def _qc_item(chunk, cfg):
    qc = dict(chunk.get("qc") or {})
    status = _qc_effective_status(chunk)
    if chunk.get("status") == "error":
        reasons = list(qc.get("reasons") or [])
        if "generation_failed" not in reasons:
            reasons.insert(0, "generation_failed")
        qc["reasons"] = reasons
    metrics = dict(qc.get("metrics") or {})
    chars = len(str(chunk.get("text") or "").strip())
    metrics.setdefault("chars", chars)
    metrics.setdefault("expected", round(qc_lib.expected_duration(chars, cfg), 3))
    qc["status"] = status
    qc["metrics"] = metrics
    audio_path = chunk.get("audio_path")
    return {
        "id": chunk.get("id"),
        "chapter": chunk.get("chapter"),
        "chapter_title": chunk.get("chapter_title") or "",
        "speaker": chunk.get("speaker") or "",
        "model": chunk.get("model") or "",
        "text": chunk.get("text") or "",
        "status": chunk.get("status") or "",
        "audio_path": audio_path or "",
        "audio_url": ("/" + audio_path) if audio_path else "",
        "qc": qc,
    }


@app.get("/api/qc/summary")
async def qc_summary():
    return qc_lib.summary(project_manager.load_chunks())


@app.get("/api/qc/list")
async def qc_list(include_approved: bool = False, chapter: Optional[int] = None,
                  status: Optional[str] = None):
    chunks = project_manager.load_chunks()
    cfg = project_manager._qc_config()
    wanted = None
    if status:
        wanted = {part.strip() for part in status.split(",") if part.strip()}
        if "all" in wanted:
            wanted = None
    else:
        wanted = {"bad", "warn", "error"}
    items = []
    for chunk in chunks:
        effective = _qc_effective_status(chunk)
        if effective == "approved" and not include_approved:
            continue
        if effective == "dismissed" and (wanted is None or "dismissed" not in wanted):
            continue
        if wanted is not None and effective not in wanted:
            if not (chunk.get("status") == "error" and "error" in wanted):
                continue
        if chapter is not None and chunk.get("chapter") != chapter:
            continue
        if effective in ("ok", "unchecked") and (wanted is None):
            # status=all 时也跳过正常/未检查，避免异常列表被正常段淹没
            continue
        items.append(_qc_item(chunk, cfg))
    items.sort(key=lambda item: (item.get("chapter") or 0, item.get("id") or 0))
    return {"items": items, "summary": qc_lib.summary(chunks)}


@app.post("/api/qc/approve")
async def qc_approve(request: QcIndicesRequest):
    chunks = project_manager.load_chunks()
    approved = 0
    skipped = 0
    for index in request.indices:
        if not (0 <= index < len(chunks)):
            skipped += 1
            continue
        chunk = chunks[index]
        if chunk.get("status") != "done" or (chunk.get("qc") or {}).get("status") == "dismissed":
            skipped += 1
            continue
        qc = dict(chunk.get("qc") or {})
        qc["status"] = "approved"
        qc["approved_at"] = datetime.datetime.now().isoformat(timespec="seconds")
        chunk["qc"] = qc
        approved += 1
    if approved:
        project_manager.save_chunks(chunks)
    return {"status": "ok", "approved": approved, "skipped": skipped}


@app.post("/api/qc/dismiss")
async def qc_dismiss(request: QcIndicesRequest):
    """只从异常列表里删掉记录，不改分段、不删音频。"""
    chunks = project_manager.load_chunks()
    dismissed = 0
    now = datetime.datetime.now().isoformat(timespec="seconds")
    for index in request.indices:
        if not (0 <= index < len(chunks)):
            continue
        qc = dict(chunks[index].get("qc") or {})
        qc["status"] = "dismissed"
        qc["dismissed_at"] = now
        chunks[index]["qc"] = qc
        dismissed += 1
    if dismissed:
        project_manager.save_chunks(chunks)
    return {"status": "ok", "dismissed": dismissed}


@app.post("/api/qc/recheck")
async def qc_recheck(request: QcIndicesRequest):
    chunks = project_manager.load_chunks()
    cfg = project_manager._qc_config()
    checked = 0
    for index in request.indices:
        if not (0 <= index < len(chunks)):
            continue
        chunk = chunks[index]
        result = qc_lib.check_chunk(chunk, _qc_audio_path(chunk), cfg)
        if result:
            chunk["qc"] = result
            checked += 1
    if checked:
        project_manager.save_chunks(chunks)
    return {"status": "ok", "checked": checked}


@app.post("/api/qc/delete_audio")
async def qc_delete_audio(request: QcIndicesRequest):
    chunks = project_manager.load_chunks()
    deleted = 0
    for index in request.indices:
        if not (0 <= index < len(chunks)):
            continue
        chunk = chunks[index]
        _drop_chunk_audio(chunk.get("audio_path"))
        chunk["status"] = "pending"
        chunk.pop("audio_path", None)
        chunk.pop("qc", None)
        deleted += 1
    if deleted:
        project_manager.save_chunks(chunks)
    return {"status": "ok", "deleted": deleted}


@app.post("/api/qc/update_text")
async def qc_update_text(request: QcTextRequest):
    chunks = project_manager.load_chunks()
    if not (0 <= request.id < len(chunks)):
        raise HTTPException(status_code=404, detail="分段不存在")
    text = str(request.text or "")
    if not text.strip():
        raise HTTPException(status_code=400, detail="文本不能为空")
    chunk = chunks[request.id]
    if str(chunk.get("text") or "") == text:
        return {"status": "ok", "changed": 0}
    _drop_chunk_audio(chunk.get("audio_path"))
    project_manager.update_chunk(request.id, {"text": text, "audio_path": None})
    project_manager._update_chunk_fields(
        request.id, qc=qc_lib.error_result("text_changed", len(text.strip())))
    _log_event("script_edit", f"质检页修改分段 #{request.id} 文本")
    return {"status": "ok", "changed": 1}


@app.post("/api/qc/scan")
async def qc_scan(request: QcScanRequest, background_tasks: BackgroundTasks):
    if process_state["audio"].get("running"):
        raise HTTPException(status_code=400, detail="音频生成中，稍后再体检")
    state = process_state["qc"]
    if state.get("running"):
        raise HTTPException(status_code=400, detail="质检已在运行")

    chunks = project_manager.load_chunks()
    indices = request.indices if request.indices is not None else list(range(len(chunks)))
    indices = [i for i in indices if 0 <= i < len(chunks)]
    force = bool(request.force)

    def task():
        state["running"] = True
        state["cancel"] = False
        state["logs"] = TaskLog("qc")
        state["logs"].append(f"开始质检：{len(indices)} 个分段")
        try:
            cfg = project_manager._qc_config()
            stats = {"ok": 0, "warn": 0, "bad": 0, "skipped": 0}
            for pos, index in enumerate(indices, 1):
                chunk = chunks[index]
                qc = chunk.get("qc") or {}
                if qc.get("status") in ("approved", "dismissed") and not force:
                    stats["skipped"] += 1
                    continue
                result = qc_lib.check_chunk(chunk, _qc_audio_path(chunk), cfg)
                if result is None:
                    stats["skipped"] += 1
                    continue
                chunk["qc"] = result
                stats[result["status"]] += 1
                if pos % 50 == 0:
                    # 每 50 段落盘一次：体检中断也不会丢掉已发现的异常。
                    project_manager.save_chunks(chunks)
                    state["logs"].append(
                        f"Progress: {pos}/{len(indices)}（{stats['ok']} ok, "
                        f"{stats['warn']} warn, {stats['bad']} bad）")
            project_manager.save_chunks(chunks)
            state["logs"].append(
                f"质检完成：{stats['ok']} 正常，{stats['warn']} 可疑，"
                f"{stats['bad']} 异常，跳过 {stats['skipped']}")
        except Exception as exc:  # noqa: BLE001
            logger.error(f"QC scan error: {exc}")
            state["logs"].append(f"质检失败：{exc}")
        finally:
            state["running"] = False

    background_tasks.add_task(task)
    return {"status": "started", "total": len(indices)}


class ChunkModelsRequest(BaseModel):
    updates: Dict[int, Optional[str]] = {}


@app.post("/api/chunks/models/bulk")
async def update_chunk_models(request: ChunkModelsRequest):
    chunks = project_manager.load_chunks()
    changed = 0
    for raw_index, model in (request.updates or {}).items():
        try:
            index = int(raw_index)
        except (TypeError, ValueError):
            continue
        if not (0 <= index < len(chunks)):
            continue
        old = chunks[index]
        old_model = str(old.get("model") or "").strip()
        new_model = str(model or "").strip()
        if old_model == new_model:
            continue
        _drop_chunk_audio(old.get("audio_path"))
        project_manager.update_chunk(index, {
            "model": new_model, "status": "pending", "audio_path": None})
        project_manager._update_chunk_fields(
            index, qc=qc_lib.error_result(
                "model_changed", len(str(old.get("text") or ""))))
        changed += 1
    _log_event("script_edit", f"保存分段模型设置：{changed} 段")
    return {"status": "ok", "changed": changed}


class ChapterChunksSaveRequest(BaseModel):
    chunks: List[dict] = []


@app.post("/api/chapters/{chapter}/chunks/save")
async def save_chapter_chunks(chapter: int, request: ChapterChunksSaveRequest):
    """保存 STEP 05 当前章节的草稿：新增/删除/文本/模型等一次性落库。"""
    all_chunks = project_manager.load_chunks()
    old = [c for c in all_chunks if c.get("chapter") == chapter]
    old_by_id = {c.get("id"): c for c in old}
    new_items = []
    kept_ids = set()

    def norm(value):
        return str(value or "").strip()

    for item in request.chunks or []:
        try:
            raw_id = int(item.get("id"))
        except (TypeError, ValueError):
            raw_id = None
        old_chunk = old_by_id.get(raw_id)
        speaker = str(item.get("speaker") or (old_chunk or {}).get("speaker") or "NARRATOR")
        text = str(item.get("text") or "")
        instruct = str(item.get("instruct") or "")
        model = norm(item.get("model"))
        locked = bool(item.get("locked", (old_chunk or {}).get("locked", False)))
        pause_after = item.get("pause_after")
        try:
            pause_after = int(pause_after) if pause_after not in (None, "") else None
        except (TypeError, ValueError):
            pause_after = None

        unchanged = bool(old_chunk) and (
            norm(old_chunk.get("speaker")) == norm(speaker)
            and norm(old_chunk.get("text")) == norm(text)
            and norm(old_chunk.get("instruct")) == norm(instruct)
            and norm(old_chunk.get("model")) == model
            and old_chunk.get("pause_after") == pause_after
        )
        if old_chunk and unchanged:
            status = old_chunk.get("status", "pending")
            audio_path = old_chunk.get("audio_path")
            qc = old_chunk.get("qc")
            dict_fields = {k: old_chunk[k] for k in _DICT_FIELDS if k in old_chunk}
            kept_ids.add(old_chunk.get("id"))
        else:
            if old_chunk:
                _drop_chunk_audio(old_chunk.get("audio_path"))
            status = "pending"
            audio_path = None
            qc = None
            dict_fields = {}

        entry = {
            "id": old_chunk.get("id") if old_chunk else None,
            "speaker": speaker,
            "text": text,
            "instruct": instruct,
            "model": model,
            "status": status,
            "audio_path": audio_path,
            "chapter": chapter,
            "chapter_title": item.get("chapter_title") or (old_chunk or {}).get("chapter_title", ""),
        }
        if qc:
            entry["qc"] = qc
        entry.update(dict_fields)
        if locked:
            entry["locked"] = True
        if pause_after is not None:
            entry["pause_after"] = pause_after
        new_items.append(entry)

    # 被删除的旧分段：清掉音频
    for c in old:
        if c.get("id") not in kept_ids:
            _drop_chunk_audio(c.get("audio_path"))

    # 用新列表替换该章；保持其他章节顺序
    result = []
    inserted = False
    for c in all_chunks:
        if c.get("chapter") == chapter:
            if not inserted:
                result.extend(new_items)
                inserted = True
            continue
        result.append(c)
    if not inserted:
        # 没有旧分段：按章节号插到合适位置
        pos = len(result)
        for i, c in enumerate(result):
            try:
                if int(c.get("chapter")) > chapter:
                    pos = i
                    break
            except (TypeError, ValueError):
                continue
        result[pos:pos] = new_items

    # 全量重建 ID：项目里很多接口把 id 当列表下标用，
    # 必须保持 id == 列表索引，否则会报 Invalid chunk index。
    for i, c in enumerate(result):
        c["id"] = i
    project_manager.save_chunks(result)
    if not process_state["audio"].get("running"):
        chapter_indices = [i for i, c in enumerate(result)
                           if c.get("chapter") == chapter]
        _refresh_dict_marks(chapter_indices)
    _log_event("script_edit", f"保存 STEP 05 章节草稿：第 {chapter} 章，共 {len(new_items)} 段")
    return {"status": "ok", "chapter": chapter, "saved": len(new_items),
            "deleted": max(0, len(old) - len(kept_ids))}


@app.post("/api/chapters/{chapter}/reset")
async def reset_chapter_audio(chapter: int):
    chunks = project_manager.load_chunks()
    count = 0
    for chunk in chunks:
        if chunk.get("chapter") != chapter:
            continue
        _drop_chunk_audio(chunk.get("audio_path"))
        chunk["status"] = "pending"
        chunk["audio_path"] = None
        chunk.pop("qc", None)
        count += 1
    if count:
        project_manager.save_chunks(chunks)
    _log_event("script_edit", f"重置本章分段音频：第 {chapter} 章，共 {count} 段")
    return {"status": "ok", "chapter": chapter, "reset": count}

@app.post("/api/chunks/{index}/insert")
async def insert_chunk(index: int):
    """Insert an empty chunk after the given index."""
    chunks = project_manager.insert_chunk(index)
    if chunks is None:
        raise HTTPException(status_code=404, detail="Invalid chunk index")
    _log_event("script_edit", f"插入分段 #{index + 1}：共 {len(chunks)} 段")
    return {"status": "ok", "total": len(chunks)}

@app.delete("/api/chunks/{index}")
async def delete_chunk(index: int):
    """Delete a chunk at the given index."""
    result = project_manager.delete_chunk(index)
    if result is None:
        raise HTTPException(status_code=400, detail="Cannot delete chunk (invalid index or last remaining chunk)")
    deleted, chunks = result
    _log_event("script_edit", f"删除分段 #{index}：共 {len(chunks)} 段")
    return {"status": "ok", "deleted": deleted, "total": len(chunks)}

@app.post("/api/chunks/{index}/generate")
async def generate_chunk_endpoint(index: int, background_tasks: BackgroundTasks,
                                  qc: bool = True):
    if process_state["qc"].get("running"):
        raise HTTPException(status_code=400, detail="音频质检运行中，请稍后")
    chunks = project_manager.load_chunks()
    if not (0 <= index < len(chunks)):
        raise HTTPException(status_code=404, detail="Invalid chunk index")
    if not chunks[index].get("text", "").strip():
        raise HTTPException(status_code=400, detail="Cannot generate audio for an empty line")

    project_manager.append_chunk_log(
        index, "提交", "已提交到 VoiceHub", reset=True, to_global=True)

    def task():
        project_manager.generate_chunk_audio(
            index, qc_enabled=qc, reset_log=False, log_to_global=True)

    background_tasks.add_task(task)
    return {"status": "started"}

class MergeAudioRequest(BaseModel):
    chapters: Optional[List[int]] = None
    include_intro: bool = False
    include_outro: bool = False
    per_chapter: bool = True
    chapter_gap_ms: int = 1000


@app.post("/api/merge")
async def merge_audio_endpoint(background_tasks: BackgroundTasks,
                               request: MergeAudioRequest = MergeAudioRequest()):
    if process_state["audio"]["running"] or process_state["audio"].get("starting"):
        raise HTTPException(status_code=400, detail="Audio generation already running")

    merge_started = time.time()

    def task():
        process_state["audio"]["running"] = True
        process_state["audio"]["logs"] = TaskLog("audio")
        process_state["audio"]["logs"].append("Starting merge...")
        try:
            last_merge_at = [None]

            def merge_progress(done, total, phase):
                now = time.time()
                seg = (now - last_merge_at[0]) if last_merge_at[0] else None
                last_merge_at[0] = now
                suffix = f" · 本段 {_fmt_progress_time(seg)}" if seg is not None else ""
                process_state["audio"]["logs"].append(
                    f"Progress: {done}/{total} {phase}{suffix}")

            success, result = project_manager.merge_audio(
                chapters=request.chapters,
                include_intro=request.include_intro,
                include_outro=request.include_outro,
                per_chapter=request.per_chapter,
                chapter_gap_ms=request.chapter_gap_ms,
                progress_callback=merge_progress,
            )
            if success:
                count = len(result.get("chapters", [])) if isinstance(result, dict) else 0
                process_state["audio"]["logs"].append(
                    f"Merge complete: {count} chapter file(s) + combined audiobook")
            else:
                process_state["audio"]["logs"].append(f"Merge failed: {result}")
        except Exception as e:
            process_state["audio"]["logs"].append(f"Merge error: {e}")
        finally:
            # 模型驻留/切换交给 70 的模型调度，VoiceHub 不主动卸载
            process_state["audio"]["running"] = False
            if process_state["audio"].pop("reset_engine_after", False):
                project_manager.engine = None

    background_tasks.add_task(task)
    return {"status": "started"}

@app.get("/api/merge/assets")
async def merge_assets_info():
    result = {}
    for kind in ("intro", "outro"):
        found = None
        for ext in (".mp3", ".wav", ".m4a", ".flac", ".ogg"):
            path = os.path.join(project_manager.merge_assets_dir, kind + ext)
            if os.path.exists(path):
                found = {"kind": kind, "filename": os.path.basename(path),
                         "size": os.path.getsize(path)}
                break
        result[kind] = found
    return result


@app.post("/api/merge/assets/{kind}")
async def upload_merge_asset(kind: str, file: UploadFile = File(...)):
    if kind not in ("intro", "outro"):
        raise HTTPException(status_code=400, detail="kind 只能是 intro 或 outro")
    ext = os.path.splitext(file.filename or "")[1].lower()
    if ext not in (".mp3", ".wav", ".m4a", ".flac", ".ogg"):
        raise HTTPException(status_code=400, detail="只支持 mp3/wav/m4a/flac/ogg")
    os.makedirs(project_manager.merge_assets_dir, exist_ok=True)
    for old in os.listdir(project_manager.merge_assets_dir):
        if old.startswith(kind + "."):
            try:
                os.remove(os.path.join(project_manager.merge_assets_dir, old))
            except OSError:
                pass
    dest = os.path.join(project_manager.merge_assets_dir, kind + ext)
    async with aiofiles.open(dest, "wb") as out:
        total = 0
        while chunk := await file.read(1024 * 1024):
            total += len(chunk)
            if total > 100 * 1024 * 1024:
                raise HTTPException(status_code=400, detail="片头/片尾不能超过 100MB")
            await out.write(chunk)
    _log_event("audio", f"上传{'片头' if kind == 'intro' else '片尾'}：{os.path.basename(dest)}（{total} 字节）")
    return {"kind": kind, "filename": os.path.basename(dest), "size": total}


@app.delete("/api/merge/assets/{kind}")
async def delete_merge_asset(kind: str):
    if kind not in ("intro", "outro"):
        raise HTTPException(status_code=400, detail="kind 只能是 intro 或 outro")
    for old in os.listdir(project_manager.merge_assets_dir):
        if old.startswith(kind + "."):
            try:
                os.remove(os.path.join(project_manager.merge_assets_dir, old))
            except OSError:
                pass
    _log_event("audio", f"删除{'片头' if kind == 'intro' else '片尾'}")
    return {"status": "deleted"}


@app.get("/api/merge/assets/{kind}/audio")
async def merge_asset_audio(kind: str):
    if kind not in ("intro", "outro"):
        raise HTTPException(status_code=400, detail="kind 只能是 intro 或 outro")
    for ext in (".mp3", ".wav", ".m4a", ".flac", ".ogg"):
        path = os.path.join(project_manager.merge_assets_dir, kind + ext)
        if os.path.exists(path):
            return FileResponse(path, filename=os.path.basename(path))
    raise HTTPException(status_code=404, detail="未上传")


class AuditionFilesRequest(BaseModel):
    files: List[str] = []


@app.get("/api/auditions")
async def list_auditions():
    """列出音色设计/章节名试听文件（designed_voices/audition_*.mp3）。"""
    folder = DESIGNED_VOICES_DIR
    items = []
    try:
        names = sorted(os.listdir(folder))
    except OSError:
        names = []
    for name in names:
        if not (name.startswith("audition_") and name.lower().endswith(".mp3")):
            continue
        path = os.path.join(folder, name)
        if not os.path.isfile(path):
            continue
        duration = None
        try:
            out = subprocess.check_output(
                ["ffprobe", "-v", "error", "-show_entries", "format=duration",
                 "-of", "default=nw=1:nk=1", path],
                stderr=subprocess.DEVNULL, timeout=10)
            duration = round(float(out.decode().strip() or 0), 2)
        except Exception:
            duration = None
        try:
            mtime = int(os.path.getmtime(path))
        except OSError:
            mtime = 0
        items.append({
            "filename": name,
            "url": "/designed_voices/" + name,
            "size": os.path.getsize(path),
            "duration": duration,
            "mtime": mtime,
        })
    items.sort(key=lambda item: item.get("mtime", 0), reverse=True)
    return {"files": items}


def _audition_path(name):
    base = os.path.basename(name or "")
    if not (base.startswith("audition_") and base.lower().endswith(".mp3")):
        raise HTTPException(status_code=400, detail="非法试听文件名")
    path = _safe_join(DESIGNED_VOICES_DIR, base)
    if not os.path.isfile(path):
        raise HTTPException(status_code=404, detail="试听文件不存在")
    return path


@app.post("/api/auditions/delete")
async def delete_auditions(request: AuditionFilesRequest):
    removed = 0
    for name in request.files or []:
        try:
            path = _audition_path(name)
            os.remove(path)
            removed += 1
        except HTTPException:
            continue
        except OSError:
            pass
    _log_event("media", f"删除试听文件：{removed} 个")
    return {"status": "ok", "deleted": removed}


@app.post("/api/auditions/download")
async def download_auditions(request: AuditionFilesRequest):
    if not request.files:
        raise HTTPException(status_code=400, detail="未选择试听文件")
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        for name in request.files:
            try:
                path = _audition_path(name)
            except HTTPException:
                continue
            zf.write(path, arcname=os.path.basename(path))
    data = buf.getvalue()
    if not data:
        raise HTTPException(status_code=404, detail="选中的试听文件不存在")
    return Response(content=data, media_type="application/zip",
                    headers={"Content-Disposition": 'attachment; filename="voicehub-auditions.zip"'})


class MergedAudioFilesRequest(BaseModel):
    files: List[str] = []


@app.post("/api/merged_audio/delete")
async def delete_merged_audio(request: MergedAudioFilesRequest):
    cdir = project_manager.chapter_audio_dir
    manifest_path = os.path.join(cdir, "manifest.json")
    try:
        manifest = json.load(open(manifest_path, encoding="utf-8"))
    except (OSError, ValueError):
        manifest = {}
    removed = 0
    keep = []
    wanted = {os.path.basename(f) for f in (request.files or []) if f}
    for item in (manifest.get("chapters") or []):
        filename = os.path.basename(item.get("filename") or "")
        if filename in wanted:
            path = _safe_join(cdir, filename)
            try:
                if os.path.isfile(path):
                    os.remove(path)
                    removed += 1
            except OSError:
                pass
        else:
            keep.append(item)
    manifest["chapters"] = keep
    atomic_json_write(manifest, manifest_path)
    if "cloned_audiobook.mp3" in wanted and os.path.exists(AUDIOBOOK_PATH):
        try:
            os.remove(AUDIOBOOK_PATH)
            removed += 1
        except OSError:
            pass
    _log_event("media", f"删除合并音频：{removed} 个")
    return {"status": "ok", "deleted": removed}


@app.post("/api/merged_audio/download")
async def download_merged_audio(request: MergedAudioFilesRequest):
    cdir = project_manager.chapter_audio_dir
    wanted = {os.path.basename(f) for f in (request.files or []) if f}
    if not wanted:
        raise HTTPException(status_code=400, detail="未选择音频")
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        for name in wanted:
            if name == "cloned_audiobook.mp3":
                path = AUDIOBOOK_PATH
            else:
                try:
                    path = _safe_join(cdir, name)
                except HTTPException:
                    continue
            if os.path.isfile(path):
                zf.write(path, arcname=name)
    data = buf.getvalue()
    if not data:
        raise HTTPException(status_code=404, detail="选中的音频不存在")
    return Response(content=data, media_type="application/zip",
                    headers={"Content-Disposition": 'attachment; filename="voicehub-audio.zip"'})


@app.get("/api/chapter_audio/manifest")
async def chapter_audio_manifest():
    path = os.path.join(project_manager.chapter_audio_dir, "manifest.json")
    if not os.path.exists(path):
        return {"output": None, "chapters": []}
    return _load_json_file(path, {"output": None, "chapters": []})


@app.get("/api/chapter_audio/{index}")
async def chapter_audio_file(index: int):
    cdir = project_manager.chapter_audio_dir
    path = os.path.join(cdir, f"chapter_{index:05d}.mp3")
    if not os.path.exists(path):
        manifest = _load_json_file(os.path.join(cdir, "manifest.json"), {}) or {}
        for item in manifest.get("chapters") or []:
            try:
                if int(item.get("chapter")) == index:
                    filename = os.path.basename(item.get("filename") or "")
                    candidate = os.path.join(cdir, filename) if filename else ""
                    if candidate and os.path.exists(candidate):
                        path = candidate
                    break
            except (TypeError, ValueError):
                continue
    if not os.path.exists(path):
        raise HTTPException(status_code=404, detail="章节音频不存在")
    return FileResponse(path, media_type="audio/mpeg",
                        filename=os.path.basename(path))


@app.post("/api/unload")
async def unload_models_endpoint():
    """Manually free cached TTS models from VRAM.

    音频渲染进行中不允许卸载，避免打断在途合成。
    """
    if process_state["audio"].get("running"):
        _log_event("config", "拒绝卸载 TTS 模型：音频渲染进行中")
        raise HTTPException(status_code=409, detail="音频渲染进行中，暂不卸载模型")
    engine = project_manager.engine
    if engine is None:
        return {"status": "noop", "unloaded": []}
    unloaded = engine.unload_models()
    _log_event("config", "手动卸载 TTS 模型" + (f"：{', '.join(unloaded)}" if unloaded else ""))
    return {"status": "ok", "unloaded": unloaded}

@app.post("/api/export_audacity")
async def export_audacity_endpoint(background_tasks: BackgroundTasks):
    if process_state["audacity_export"]["running"]:
        raise HTTPException(status_code=400, detail="Audacity export already running")

    def task():
        process_state["audacity_export"]["running"] = True
        process_state["audacity_export"]["logs"] = TaskLog("audacity_export")
        process_state["audacity_export"]["logs"].append("Starting Audacity export...")
        try:
            success, msg = project_manager.export_audacity()
            if success:
                process_state["audacity_export"]["logs"].append(f"Export complete: {msg}")
            else:
                process_state["audacity_export"]["logs"].append(f"Export failed: {msg}")
        except Exception as e:
            process_state["audacity_export"]["logs"].append(f"Export error: {e}")
        finally:
            process_state["audacity_export"]["running"] = False

    background_tasks.add_task(task)
    return {"status": "started"}

@app.get("/api/export_audacity")
async def get_audacity_export():
    zip_path = os.path.join(ROOT_DIR, "audacity_export.zip")
    if not os.path.exists(zip_path):
        raise HTTPException(status_code=404, detail="Audacity export not found. Generate it first.")
    return FileResponse(zip_path, filename="audacity_export.zip", media_type="application/zip")

class M4bExportRequest(BaseModel):
    per_chunk_chapters: bool = False
    title: str = ""
    author: str = ""
    narrator: str = ""
    year: str = ""
    description: str = ""

@app.post("/api/merge_m4b")
async def merge_m4b_endpoint(request: M4bExportRequest, background_tasks: BackgroundTasks):
    if process_state["m4b_export"]["running"]:
        raise HTTPException(status_code=400, detail="M4B export already running")

    def task():
        process_state["m4b_export"]["running"] = True
        process_state["m4b_export"]["logs"] = TaskLog("m4b_export")
        process_state["m4b_export"]["logs"].append("Starting M4B export...")
        try:
            meta = {
                "title": request.title,
                "author": request.author,
                "narrator": request.narrator,
                "year": request.year,
                "description": request.description,
                "cover_path": os.path.join(ROOT_DIR, "m4b_cover.jpg") if os.path.exists(os.path.join(ROOT_DIR, "m4b_cover.jpg")) else "",
            }
            success, msg = project_manager.merge_m4b(per_chunk_chapters=request.per_chunk_chapters, metadata=meta)
            if success:
                process_state["m4b_export"]["logs"].append(f"Export complete: {msg}")
            else:
                process_state["m4b_export"]["logs"].append(f"Export failed: {msg}")
        except Exception as e:
            process_state["m4b_export"]["logs"].append(f"Export error: {e}")
        finally:
            process_state["m4b_export"]["running"] = False

    background_tasks.add_task(task)
    return {"status": "started"}

@app.get("/api/audiobook_m4b")
async def get_audiobook_m4b():
    if not os.path.exists(M4B_PATH):
        raise HTTPException(status_code=404, detail="M4B audiobook not found. Export it first.")
    return FileResponse(M4B_PATH, filename="audiobook.m4b", media_type="audio/mp4")

@app.post("/api/m4b_cover")
async def upload_m4b_cover(file: UploadFile = File(...)):
    """Upload a cover image for M4B export."""
    if not file.content_type or not file.content_type.startswith("image/"):
        raise HTTPException(status_code=400, detail="File must be an image")
    cover_path = os.path.join(ROOT_DIR, "m4b_cover.jpg")
    content = await file.read()
    with open(cover_path, "wb") as f:
        f.write(content)
    _log_event("m4b_export", f"上传 M4B 封面：{file.filename or 'cover'}（{len(content)} 字节）")
    return {"status": "uploaded", "path": cover_path}

@app.delete("/api/m4b_cover")
async def delete_m4b_cover():
    """Remove the uploaded cover image."""
    cover_path = os.path.join(ROOT_DIR, "m4b_cover.jpg")
    if os.path.exists(cover_path):
        os.remove(cover_path)
    _log_event("m4b_export", "删除 M4B 封面")
    return {"status": "removed"}

def _fmt_progress_time(seconds):
    """把秒数格式化为 1小时2分 / 3分4秒 / 5秒。"""
    secs = int(max(0, seconds))
    hours = secs // 3600
    mins = (secs % 3600) // 60
    ss = secs % 60
    if hours:
        return f"{hours}小时{mins}分"
    if mins:
        return f"{mins}分{ss}秒"
    return f"{ss}秒"


def _reset_generating_chunks():
    """停止时立即把 generating 分段标回 pending，让界面马上停住。"""
    try:
        chunks = project_manager.load_chunks()
        if not chunks:
            return 0
        changed = 0
        for chunk in chunks:
            if chunk.get("status") == "generating":
                chunk["status"] = "pending"
                chunk.pop("qc", None)
                changed += 1
        if changed:
            project_manager.save_chunks(chunks)
        return changed
    except Exception as e:  # noqa: BLE001
        logger.warning("reset generating chunks failed: %s", e)
        return 0


@app.post("/api/generate_batch")
async def generate_batch_endpoint(request: BatchGenerateRequest, background_tasks: BackgroundTasks):
    """Generate multiple chunks in parallel using configured worker count."""
    if process_state["audio"]["running"] or process_state["audio"].get("starting"):
        raise HTTPException(status_code=400, detail="Audio generation already running")
    if process_state["qc"].get("running"):
        raise HTTPException(status_code=400, detail="音频质检运行中，请稍后")

    # Load worker count from config
    workers = 2
    if os.path.exists(CONFIG_PATH):
        try:
            with open(CONFIG_PATH, "r", encoding="utf-8") as f:
                cfg = json.load(f)
                workers = max(1, cfg.get("tts", {}).get("parallel_workers", 2))
        except (json.JSONDecodeError, ValueError):
            pass

    if request.workers:
        workers = max(1, min(int(request.workers), workers))

    indices = request.indices
    total = len(indices)

    last_progress_at = [None]

    def progress_callback(completed, failed, total):
        """Update logs with per-segment time (not cumulative)."""
        done = completed + failed
        now = time.time()
        seg = (now - last_progress_at[0]) if last_progress_at[0] else None
        last_progress_at[0] = now
        suffix = f" · 本段 {_fmt_progress_time(seg)}" if seg is not None else ""
        process_state["audio"]["logs"].append(
            f"Progress: {done}/{total} 渲染分段（{completed} done, {failed} failed）{suffix}"
        )

    cancel_event = threading.Event()
    _AUDIO_CANCEL["event"] = cancel_event
    process_state["audio"]["starting"] = True

    def cancel_check():
        # 每批独立的 Event：旧批次的在途线程不会被新批次 reset 后误判为未取消
        return cancel_event.is_set()

    def task():
        process_state["audio"]["starting"] = False
        process_state["audio"]["running"] = True
        process_state["audio"]["cancel"] = False
        _AUDIO_CANCEL["event"] = cancel_event
        process_state["audio"]["logs"] = TaskLog("audio")
        process_state["audio"]["logs"].append(
            f"Starting parallel generation of {total} chunks with {workers} workers...")
        try:
            if cancel_event.is_set():
                process_state["audio"]["logs"].append("[CANCEL] 启动前已请求停止")
                _reset_generating_chunks()
                return
            results = project_manager.generate_chunks_parallel(
                indices, workers, progress_callback, cancel_check=cancel_check,
                qc_enabled=bool(request.qc)
            )
            completed = len(results["completed"])
            failed = len(results["failed"])
            cancelled = results.get("cancelled", 0)
            msg = f"Batch generation complete: {completed} succeeded, {failed} failed"
            if cancelled:
                msg += f", {cancelled} cancelled"
            process_state["audio"]["logs"].append(msg)
            if results["failed"]:
                for idx, err in results["failed"]:
                    process_state["audio"]["logs"].append(f"  Chunk {idx} failed: {err}")
        except Exception as e:
            logger.error(f"Batch generation error: {e}")
            process_state["audio"]["logs"].append(f"Batch generation error: {e}")
        finally:
            process_state["audio"]["running"] = False
            process_state["audio"]["cancel"] = False
            process_state["audio"]["starting"] = False
            if _AUDIO_CANCEL.get("event") is cancel_event:
                _AUDIO_CANCEL["event"] = None
            if process_state["audio"].pop("reset_engine_after", False):
                project_manager.engine = None

    background_tasks.add_task(task)
    return {"status": "started", "workers": workers, "total_chunks": total}

@app.post("/api/generate_batch_fast")
async def generate_batch_fast_endpoint(request: BatchGenerateRequest, background_tasks: BackgroundTasks):
    """Generate multiple chunks using batch TTS API with single seed. Faster but less flexible.
    Requires custom Qwen3-TTS with /generate_batch endpoint."""
    if process_state["audio"]["running"] or process_state["audio"].get("starting"):
        raise HTTPException(status_code=400, detail="Audio generation already running")
    if process_state["qc"].get("running"):
        raise HTTPException(status_code=400, detail="音频质检运行中，请稍后")

    # Load batch_seed and batch_size from config
    batch_seed = -1
    batch_size = 4
    batch_group_by_type = False
    if os.path.exists(CONFIG_PATH):
        try:
            with open(CONFIG_PATH, "r", encoding="utf-8") as f:
                cfg = json.load(f)
                tts_cfg = cfg.get("tts", {})
                seed_val = tts_cfg.get("batch_seed")
                if seed_val is not None and seed_val != "":
                    batch_seed = int(seed_val)
                if tts_cfg.get("mode") == "imagehub":
                    batch_size = max(1, min(int(tts_cfg.get("imagehub_batch_items", 6) or 6), 12))
                else:
                    batch_size = max(1, tts_cfg.get("parallel_workers", 4))
                batch_group_by_type = tts_cfg.get("batch_group_by_type", False)
        except (json.JSONDecodeError, ValueError):
            pass

    if request.workers:
        batch_size = max(1, min(int(request.workers), batch_size))

    indices = request.indices
    total = len(indices)

    last_progress_at = [None]

    def progress_callback(completed, failed, total):
        done = completed + failed
        now = time.time()
        seg = (now - last_progress_at[0]) if last_progress_at[0] else None
        last_progress_at[0] = now
        suffix = f" · 本段 {_fmt_progress_time(seg)}" if seg is not None else ""
        process_state["audio"]["logs"].append(
            f"Progress: {done}/{total} 渲染分段（{completed} done, {failed} failed）{suffix}"
        )

    cancel_event = threading.Event()
    _AUDIO_CANCEL["event"] = cancel_event
    process_state["audio"]["starting"] = True

    def cancel_check():
        # 每批独立的 Event：旧批次的在途线程不会被新批次 reset 后误判为未取消
        return cancel_event.is_set()

    def task():
        process_state["audio"]["starting"] = False
        process_state["audio"]["running"] = True
        process_state["audio"]["cancel"] = False
        _AUDIO_CANCEL["event"] = cancel_event
        process_state["audio"]["logs"] = TaskLog("audio")
        process_state["audio"]["logs"].append(
            f"Starting batch generation of {total} chunks (batch_size={batch_size}, seed={batch_seed})...")
        try:
            if cancel_event.is_set():
                process_state["audio"]["logs"].append("[CANCEL] 启动前已请求停止")
                _reset_generating_chunks()
                return
            results = project_manager.generate_chunks_batch(
                indices, batch_seed, batch_size, progress_callback,
                batch_group_by_type=batch_group_by_type,
                cancel_check=cancel_check,
                qc_enabled=bool(request.qc),
            )
            completed = len(results["completed"])
            failed = len(results["failed"])
            cancelled = results.get("cancelled", 0)
            msg = f"Batch generation complete: {completed} succeeded, {failed} failed"
            if cancelled:
                msg += f", {cancelled} cancelled"
            process_state["audio"]["logs"].append(msg)
            if results["failed"]:
                for idx, err in results["failed"]:
                    process_state["audio"]["logs"].append(f"  Chunk {idx} failed: {err}")
        except Exception as e:
            logger.error(f"Batch generation error: {e}")
            process_state["audio"]["logs"].append(f"Batch generation error: {e}")
        finally:
            process_state["audio"]["running"] = False
            process_state["audio"]["cancel"] = False
            process_state["audio"]["starting"] = False
            if _AUDIO_CANCEL.get("event") is cancel_event:
                _AUDIO_CANCEL["event"] = None
            if process_state["audio"].pop("reset_engine_after", False):
                project_manager.engine = None

    background_tasks.add_task(task)
    return {"status": "started", "batch_seed": batch_seed, "batch_size": batch_size, "total_chunks": total}

_DICT_FIELDS = ("dict_hit", "dict_color", "dict_count", "dict_model",
                "dict_entries", "dict_checked_at", "dict_applied",
                "dict_skipped", "dict_source")


def _dict_marks_for(chunk, tts_cfg, index):
    """计算一个分段的字典标记；无命中返回 None。

    颜色只按“这一段实际使用的模型能否处理全部命中词条”判定：
    全部能处理 -> cyan，任一处理不了 -> orange。
    """
    text = str(chunk.get("text") or "")
    matches = pronunciation_lib.resolve_index(text, index) if text else []
    if not matches:
        return None
    models = project_manager.routing_models(chunk, tts_cfg, is_dict_hit=True)
    flags = [all(pronunciation_lib.match_applies(m, model) for model in models)
             for m in matches]
    applied = sum(1 for ok in flags if ok)
    skipped = [m.get("text") or "" for m, ok in zip(matches, flags) if not ok]
    color = "cyan" if applied == len(matches) else "orange"

    raw_model = str(chunk.get("model") or "").strip()
    title_model = str(tts_cfg.get("title_model") or "").strip()
    dict_model = str(tts_cfg.get("dict_model") or "").strip()
    if raw_model == MODEL_ALIAS_TITLE:
        source = "chunk_title"
    elif raw_model == MODEL_ALIAS_DICT:
        source = "chunk_dict"
    elif raw_model:
        source = "chunk"
    elif project_manager.is_title_chunk(chunk):
        source = "title" if title_model else "global"
    elif dict_model:
        source = "dict"
    else:
        source = "global"

    return {
        "dict_hit": True,
        "dict_color": color,
        "dict_count": len(matches),
        "dict_applied": applied,
        "dict_model": " + ".join(models),
        "dict_source": source,
        "dict_entries": [m.get("text") or "" for m in matches[:8]],
        "dict_skipped": skipped[:8],
        "dict_checked_at": datetime.datetime.now().isoformat(timespec="seconds"),
    }


def _refresh_dict_marks(indices=None):
    """重新判定字典命中与徽章颜色；indices 为空表示全书。"""
    chunks = project_manager.load_chunks()
    if not chunks:
        return {"total": 0, "hit_chunks": 0, "orange": 0, "cyan": 0, "no_hit": 0}
    tts_cfg = project_manager._load_tts_config()
    entries = pronunciation_lib.merged_entries(
        project_manager.data_dir, project_manager.novel_dir())
    index = pronunciation_lib.build_index(entries)
    target = set(indices) if indices is not None else None
    stats = {"total": len(chunks), "hit_chunks": 0, "orange": 0, "cyan": 0,
             "no_hit": 0}
    if target is not None:
        stats["total"] = sum(1 for i in target if 0 <= i < len(chunks))
    for i, chunk in enumerate(chunks):
        if target is not None and i not in target:
            continue
        marks = _dict_marks_for(chunk, tts_cfg, index)
        if marks is None:
            stats["no_hit"] += 1
            for key in _DICT_FIELDS:
                chunk.pop(key, None)
            continue
        chunk.update(marks)
        stats[marks["dict_color"]] += 1
        stats["hit_chunks"] += 1

    project_manager.save_chunks(chunks)
    return stats


def _refresh_dict_mark_one(index):
    """只重判一个分段，原子写回，避免整表读写覆盖并发状态。"""
    chunks = project_manager.load_chunks()
    if not (0 <= index < len(chunks)):
        return None
    tts_cfg = project_manager._load_tts_config()
    entries = pronunciation_lib.merged_entries(
        project_manager.data_dir, project_manager.novel_dir())
    idx = pronunciation_lib.build_index(entries)
    marks = _dict_marks_for(chunks[index], tts_cfg, idx)
    if marks is None:
        marks = {
            "dict_hit": False,
            "dict_color": None,
            "dict_count": 0,
            "dict_applied": 0,
            "dict_model": "",
            "dict_source": "",
            "dict_entries": [],
            "dict_skipped": [],
            "dict_checked_at": datetime.datetime.now().isoformat(timespec="seconds"),
        }
    return project_manager._update_chunk_fields(index, **marks)


@app.post("/api/pronunciation/check_all")
async def pronunciation_check_all():
    """全书字典检查：只标记，不生成音频。"""
    state = process_state["audio"]
    if state.get("running") or state.get("starting"):
        raise HTTPException(status_code=400, detail="音频任务运行中，请稍后")
    if process_state["qc"].get("running"):
        raise HTTPException(status_code=400, detail="音频质检运行中，请稍后")
    stats = _refresh_dict_marks()
    _log_event("audio", f"字典检查：命中 {stats['hit_chunks']} 段 "
                        f"(橙 {stats['orange']} / 青 {stats['cyan']})")
    return {"status": "ok", **stats}


@app.post("/api/generate_all")
async def generate_all_endpoint(request: GenerateAllRequest, background_tasks: BackgroundTasks):
    """全后台渲染：一次请求跑完所有选中章节/模型，前端只负责看进度和停止。"""
    state = process_state["audio"]
    if state.get("running") or state.get("starting"):
        raise HTTPException(status_code=400, detail="Audio generation already running")
    if process_state["qc"].get("running"):
        raise HTTPException(status_code=400, detail="音频质检运行中，请稍后")

    mode = (request.mode or "pending").strip().lower()
    if mode not in ("pending", "all"):
        raise HTTPException(status_code=400, detail="mode 必须是 pending 或 all")

    chunks = project_manager.load_chunks()
    if not chunks:
        raise HTTPException(status_code=400, detail="没有分段")
    wanted = {int(c) for c in (request.chapters or [])}
    indices = []
    for i, chunk in enumerate(chunks):
        text = str(chunk.get("text") or "").strip()
        if not text or chunk.get("locked"):
            continue
        if wanted and chunk.get("chapter") not in wanted:
            continue
        if mode == "pending" and chunk.get("status") == "done":
            continue
        indices.append(i)
    if not indices:
        return {"status": "nothing", "mode": mode, "total": 0}

    for i in indices:
        chunks[i]["status"] = "pending"
        chunks[i].pop("qc", None)
    project_manager.save_chunks(chunks)

    workers = 2
    if os.path.exists(CONFIG_PATH):
        try:
            with open(CONFIG_PATH, "r", encoding="utf-8") as f:
                cfg = json.load(f)
            workers = max(1, int((cfg.get("tts") or {}).get("parallel_workers", 2)))
        except (OSError, ValueError, TypeError):
            pass
    if request.workers:
        workers = max(1, min(int(request.workers), workers))

    total = len(indices)
    cancel_event = threading.Event()
    _AUDIO_CANCEL["event"] = cancel_event
    state["starting"] = True

    def cancel_check():
        return cancel_event.is_set()

    def task():
        state["starting"] = False
        state["running"] = True
        state["cancel"] = False
        state["logs"] = TaskLog("audio")
        state["logs"].append(
            f"Starting background render: mode={mode}, total={total}, workers={workers}")
        totals = {"completed": 0, "failed": 0, "cancelled": 0}
        try:
            current = project_manager.load_chunks()
            tts_cfg = project_manager._load_tts_config()
            # 方案 B：按类别 + 实际模型分组，段数少的组先跑；
            # 同段数按回名 → 字典 → 显式 → 全局。
            descriptors = project_manager.build_render_groups(
                current, tts_cfg, indices)
            state["logs"].append("模型组顺序：" + " → ".join(
                f"{g['label']}({g['size']})" for g in descriptors))

            def run_group(label, ids, model, is_global):
                state["logs"].append(f"[{label}] 开始 {len(ids)} 段")

                def progress(done, failed, total_, label=label):
                    state["logs"].append(
                        f"[{label}] {done + failed}/{total_}（{done} done, {failed} failed）")

                try:
                    if is_global:
                        res = project_manager.generate_chunks_batch(
                            ids, -1, workers, progress,
                            cancel_check=cancel_check,
                            qc_enabled=bool(request.qc))
                    else:
                        # 所有模型组统一使用配置的并发数（当前 6）；
                        # 网关只有 2 个 worker，多出的请求由网关排队。
                        res = project_manager.generate_chunks_parallel(
                            ids, workers, progress,
                            cancel_check=cancel_check,
                            qc_enabled=bool(request.qc))
                except Exception as e:  # noqa: BLE001
                    logger.error("background render group %s failed: %s", label, e)
                    state["logs"].append(f"[{label}] 错误：{e}")
                    res = {"completed": [], "failed": ids, "cancelled": 0}

                completed = len(res.get("completed") or [])
                failed = len(res.get("failed") or [])
                cancelled = int(res.get("cancelled") or 0)
                totals["completed"] += completed
                totals["failed"] += failed
                totals["cancelled"] += cancelled
                state["logs"].append(
                    f"[{label}] 完成：{completed} 成功, {failed} 失败, {cancelled} 取消")

            for group in descriptors:
                if cancel_check():
                    break
                if group["kind"] == "global":
                    for chapter in sorted(group["chapters"],
                                          key=lambda x: (x is None, x)):
                        if cancel_check():
                            break
                        label = (f"全局模型 · 第 {chapter} 章" if chapter is not None
                                 else "全局模型 · 未分章")
                        run_group(label, group["chapters"][chapter], None, True)
                else:
                    run_group(group["label"], group["ids"], group["model"], False)
                if cancel_check():
                    break

            state["logs"].append(
                "Background render complete: "
                f"{totals['completed']} succeeded, {totals['failed']} failed, "
                f"{totals['cancelled']} cancelled")
        except Exception as e:  # noqa: BLE001
            logger.error("background render error: %s", e)
            state["logs"].append(f"Background render error: {e}")
        finally:
            state["running"] = False
            state["cancel"] = False
            state["starting"] = False
            _reset_generating_chunks()
            if _AUDIO_CANCEL.get("event") is cancel_event:
                _AUDIO_CANCEL["event"] = None

    background_tasks.add_task(task)
    return {"status": "started", "mode": mode, "total": total, "workers": workers}


@app.post("/api/cancel_audio")
async def cancel_audio():
    """Cancel ongoing audio generation and reset in-progress chunks."""
    state = process_state["audio"]
    if state.get("running") or state.get("starting"):
        state["cancel"] = True
        event = _AUDIO_CANCEL.get("event")
        if event is not None:
            event.set()
        reset_count = _reset_generating_chunks()
        state["logs"].append(
            f"[CANCEL] Cancellation requested; {reset_count} generating chunks reset")
        return {"status": "cancelling", "reset_chunks": reset_count}

    reset_count = _reset_generating_chunks()
    return {"status": "not_running", "reset_chunks": reset_count}

## ── Saved Scripts ──────────────────────────────────────────────

def _safe_join(base: str, *parts) -> str:
    """把用户可控的相对路径限制在 base 目录内。"""
    base_real = os.path.realpath(base)
    path = os.path.realpath(os.path.join(base_real, *parts))
    if path != base_real and not path.startswith(base_real + os.sep):
        raise HTTPException(status_code=400, detail="非法路径")
    return path


def _safe_preparer_name(name: str) -> str:
    base = os.path.basename(name or "")
    if (not re.fullmatch(r"[A-Za-z0-9._-]{1,120}", base)
            or not re.search(r"[A-Za-z0-9]", base)):
        raise HTTPException(status_code=400, detail="非法文件名")
    return base


def _sanitize_name(name: str) -> str:
    """Make a string safe for use as a filename."""
    name = re.sub(r'[^\w\- ]', '', name).strip()
    name = re.sub(r'\s+', '_', name)
    return name.lower()


# ── 章节管理 ─────────────────────────────────────────────────

_CHAPTERS_LOCK = threading.Lock()


def _load_json_file(path, default):
    try:
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return default


def _read_text_auto(path):
    """UTF-8(含 BOM) → GB18030。"""
    for enc in ("utf-8-sig", "gb18030"):
        try:
            with open(path, "r", encoding=enc) as f:
                return f.read()
        except UnicodeDecodeError:
            continue
    with open(path, "r", encoding="utf-8", errors="replace") as f:
        return f.read()


def _chapter_keyword_regex(keyword):
    kw = (keyword or "第*章").strip() or "第*章"
    parts = []
    for ch in kw:
        parts.append(r"[^\n]{0,20}" if ch == "*" else re.escape(ch))
    return re.compile(r"^\s*" + "".join(parts))


def _split_chapters(text, keyword):
    """按关键字行首匹配切章；标题行不计入正文。"""
    rx = _chapter_keyword_regex(keyword)
    lines = text.splitlines()
    starts = []
    for i, line in enumerate(lines):
        s = line.strip()
        if not s or len(s) > 80:
            continue
        if rx.match(s):
            starts.append(i)
    if not starts:
        return []

    chapters = []
    preface = "\n".join(lines[:starts[0]]).strip()
    if preface:
        chapters.append({"title": "前言", "text": preface})
    for n, start in enumerate(starts):
        end = starts[n + 1] if n + 1 < len(starts) else len(lines)
        title = lines[start].strip()
        # 标题行可能带扫描/网站前缀（如“一鸣扫描，雪儿第二回…”）：从“第X回/章”开始截取
        m = re.search(r"第[一二三四五六七八九十百千万零〇两0-9]+[回章节]", title)
        if m and m.start() > 0:
            title = title[m.start():]
        # 只在“回/章”后紧跟文字时补空格，避免出现“第一回 ：”
        title = re.sub(r"^(第[一二三四五六七八九十百千万零〇两0-9]+[回章节])(?=[\u4e00-\u9fffA-Za-z0-9])", r"\1 ", title)
        body = "\n".join(lines[start + 1:end]).strip()
        chapters.append({"title": title, "text": body})

    # 丢弃“标题重复但正文为空”的伪章节（常见于排版重复标题行）
    cleaned = []
    for i, ch in enumerate(chapters):
        if not ch["text"].strip() and i + 1 < len(chapters):
            nxt = chapters[i + 1]["title"].strip()
            cur = ch["title"].strip()
            if nxt.startswith(cur) or cur.startswith(nxt):
                continue
        cleaned.append(ch)
    for i, ch in enumerate(cleaned, 1):
        ch["index"] = i
        ch["chars"] = len(ch["text"])
        ch["selected"] = True
    return cleaned


def _load_chapter_progress():
    data = _load_json_file(CHAPTER_PROGRESS_PATH, {})
    return data.get("chapters", {}) if isinstance(data, dict) else {}


def _save_chapter_progress(progress, source=""):
    atomic_json_write({"source": source, "chapters": progress},
                      CHAPTER_PROGRESS_PATH)


def _clear_script_parts():
    if not os.path.isdir(SCRIPT_PARTS_DIR):
        return
    for f in os.listdir(SCRIPT_PARTS_DIR):
        if f.endswith(".json"):
            try:
                os.remove(os.path.join(SCRIPT_PARTS_DIR, f))
            except OSError:
                pass


def _chapter_payload(doc):
    progress = _load_chapter_progress()
    chunk_stats = {}
    chunks = _load_json_file(CHUNKS_PATH, [])
    if isinstance(chunks, list):
        for chunk in chunks:
            chapter_index = chunk.get("chapter")
            if chapter_index is None:
                continue
            try:
                key = int(chapter_index)
            except (TypeError, ValueError):
                continue
            stat = chunk_stats.setdefault(key, {"total": 0, "done": 0, "failed": 0})
            stat["total"] += 1
            if chunk.get("status") == "done":
                stat["done"] += 1
            elif chunk.get("status") == "error":
                stat["failed"] += 1
    chapters = []
    for ch in doc.get("chapters", []):
        p = progress.get(str(ch.get("index")), {})
        stat = chunk_stats.get(ch["index"], {"total": 0, "done": 0, "failed": 0})
        chapters.append({
            "index": ch["index"],
            "title": ch.get("title", ""),
            "chars": ch.get("chars", len(ch.get("text", ""))),
            "selected": bool(ch.get("selected", True)),
            "status": p.get("status", "pending"),
            "entries": p.get("entries", 0),
            "error": p.get("error", ""),
            "chunk_total": stat["total"],
            "chunk_done": stat["done"],
            "chunk_failed": stat["failed"],
        })
    return {
        "status": "ok",
        "keyword": doc.get("keyword", "第*章"),
        "include_chapter_title": bool(doc.get("include_chapter_title", False)),
        "source": os.path.basename(doc.get("source", "")),
        "total": len(chapters),
        "selected": sum(1 for c in chapters if c["selected"]),
        "total_chars": sum(c["chars"] for c in chapters),
        "chapters": chapters,
    }


@app.get("/api/scripts")
async def list_saved_scripts():
    """List all saved scripts in the scripts/ directory."""
    scripts = []
    for f in os.listdir(SCRIPTS_DIR):
        if f.endswith(".json") and not f.endswith(".voice_config.json"):
            name = f[:-5]  # strip .json
            filepath = os.path.join(SCRIPTS_DIR, f)
            companion = os.path.join(SCRIPTS_DIR, f"{name}.voice_config.json")
            scripts.append({
                "name": name,
                "created": os.path.getmtime(filepath),
                "has_voice_config": os.path.exists(companion)
            })
    scripts.sort(key=lambda x: x["created"], reverse=True)
    return scripts

class ScriptSaveRequest(BaseModel):
    name: str

@app.post("/api/scripts/save")
async def save_script(request: ScriptSaveRequest):
    """Save the current annotated_script.json (and voice_config.json) under a name."""
    if not os.path.exists(SCRIPT_PATH):
        raise HTTPException(status_code=404, detail="No annotated script to save. Generate a script first.")

    safe_name = _sanitize_name(request.name)
    if not safe_name:
        raise HTTPException(status_code=400, detail="Invalid script name.")

    dest = os.path.join(SCRIPTS_DIR, f"{safe_name}.json")
    shutil.copy2(SCRIPT_PATH, dest)

    if os.path.exists(VOICE_CONFIG_PATH):
        shutil.copy2(VOICE_CONFIG_PATH, os.path.join(SCRIPTS_DIR, f"{safe_name}.voice_config.json"))

    logger.info(f"Script saved as '{safe_name}'")
    _log_event("script_edit", f"保存脚本：{safe_name}")
    return {"status": "saved", "name": safe_name}

class ScriptLoadRequest(BaseModel):
    name: str

@app.post("/api/scripts/load")
async def load_script(request: ScriptLoadRequest):
    """Load a saved script, replacing the current annotated_script.json and chunks."""
    if process_state["audio"]["running"]:
        raise HTTPException(status_code=409, detail="Cannot load a script while audio generation is running.")

    safe_name = _sanitize_name(request.name)
    if not safe_name:
        raise HTTPException(status_code=400, detail="Invalid script name")
    src = _safe_join(SCRIPTS_DIR, f"{safe_name}.json")
    if not os.path.exists(src):
        raise HTTPException(status_code=404, detail=f"Saved script '{request.name}' not found.")

    shutil.copy2(src, SCRIPT_PATH)

    companion = _safe_join(SCRIPTS_DIR, f"{safe_name}.voice_config.json")
    if os.path.exists(companion):
        shutil.copy2(companion, VOICE_CONFIG_PATH)

    # Delete chunks so they regenerate from the loaded script
    _chunks_real = os.path.realpath(CHUNKS_PATH) if os.path.islink(CHUNKS_PATH) else CHUNKS_PATH
    if os.path.exists(_chunks_real):
        os.remove(_chunks_real)

    logger.info(f"Script '{safe_name}' loaded")
    _log_event("script_edit", f"载入脚本：{safe_name}")
    return {"status": "loaded", "name": safe_name}

@app.delete("/api/scripts/{name}")
async def delete_script(name: str):
    """Delete a saved script."""
    safe_name = _sanitize_name(name)
    if not safe_name:
        raise HTTPException(status_code=400, detail="Invalid script name")
    filepath = _safe_join(SCRIPTS_DIR, f"{safe_name}.json")
    if not os.path.exists(filepath):
        raise HTTPException(status_code=404, detail=f"Saved script '{name}' not found.")

    os.remove(filepath)
    companion = _safe_join(SCRIPTS_DIR, f"{safe_name}.voice_config.json")
    if os.path.exists(companion):
        os.remove(companion)

    logger.info(f"Script '{safe_name}' deleted")
    _log_event("script_edit", f"删除已保存脚本：{safe_name}")
    return {"status": "deleted", "name": safe_name}

## ── Voice Designer ──────────────────────────────────────────────

DESIGNED_VOICES_MANIFEST = os.path.join(DESIGNED_VOICES_DIR, "manifest.json")

def _load_manifest(path):
    """Load a JSON manifest file, returning [] on missing or corrupt file."""
    if os.path.exists(path):
        try:
            with open(path, "r", encoding="utf-8") as f:
                return json.load(f)
        except (json.JSONDecodeError, ValueError):
            pass
    return []

def _save_manifest(path, manifest):
    """Write a JSON manifest file."""
    atomic_json_write(manifest, path)

@app.post("/api/voice_design/preview")
async def voice_design_preview(request: VoiceDesignPreviewRequest):
    """Generate a preview voice from a text description."""
    engine = project_manager.get_engine()
    if not engine:
        raise HTTPException(status_code=500, detail="Failed to initialize TTS engine")

    design_state = process_state["design"]
    design_state["running"] = True
    design_state["logs"].append("开始音色设计：" + (request.description or "")[:80])
    started = time.time()
    try:
        wav_path, sr = engine.generate_voice_design(
            description=request.description,
            sample_text=request.sample_text,
            language=request.language,
        )
        # Return relative URL for the static mount
        filename = os.path.basename(wav_path)
        design_state["logs"].append(
            f"音色设计完成，用时 {time.time() - started:.1f} 秒：{filename}")
        return {"status": "ok", "audio_url": f"/designed_voices/previews/{filename}"}
    except Exception as e:
        design_state["logs"].append(f"音色设计失败：{e}")
        logger.error(f"Voice design preview failed: {e}")
        raise HTTPException(status_code=500, detail=str(e))
    finally:
        design_state["running"] = False

@app.post("/api/voice_design/save")
async def voice_design_save(request: VoiceDesignSaveRequest):
    """Save a preview voice as a permanent designed voice."""
    previews_dir = os.path.join(DESIGNED_VOICES_DIR, "previews")
    preview_name = os.path.basename(request.preview_file or "")
    if not re.fullmatch(r"[A-Za-z0-9._-]+\.wav", preview_name):
        raise HTTPException(status_code=400, detail="Invalid preview file")
    preview_path = _safe_join(previews_dir, preview_name)

    if not os.path.exists(preview_path):
        raise HTTPException(status_code=404, detail="Preview file not found")

    safe_name = _sanitize_name(request.name)
    if not safe_name:
        raise HTTPException(status_code=400, detail="Invalid voice name")

    # Generate unique ID
    voice_id = f"{safe_name}_{int(time.time())}"
    dest_filename = f"{voice_id}.wav"
    dest_path = _safe_join(DESIGNED_VOICES_DIR, dest_filename)

    shutil.copy2(preview_path, dest_path)

    # Update manifest
    manifest = _load_manifest(DESIGNED_VOICES_MANIFEST)
    manifest.append({
        "id": voice_id,
        "name": request.name,
        "description": request.description,
        "sample_text": request.sample_text,
        "filename": dest_filename,
    })
    _save_manifest(DESIGNED_VOICES_MANIFEST, manifest)

    logger.info(f"Designed voice saved: '{request.name}' as {dest_filename}")
    _log_event("voice_config", f"保存设计音色：{request.name}（{voice_id}）")
    return {"status": "saved", "voice_id": voice_id}

@app.get("/api/voice_design/list")
async def voice_design_list():
    """List all saved designed voices."""
    return _load_manifest(DESIGNED_VOICES_MANIFEST)

@app.delete("/api/voice_design/{voice_id}")
async def voice_design_delete(voice_id: str):
    """Delete a saved designed voice."""
    manifest = _load_manifest(DESIGNED_VOICES_MANIFEST)
    entry = next((v for v in manifest if v["id"] == voice_id), None)
    if not entry:
        raise HTTPException(status_code=404, detail="Voice not found")

    # Delete WAV file
    filename = os.path.basename(entry.get("filename") or "")
    if not filename or filename != (entry.get("filename") or "") \
            or not filename.lower().endswith(".wav"):
        raise HTTPException(status_code=400, detail="Invalid voice filename")
    wav_path = _safe_join(DESIGNED_VOICES_DIR, filename)
    if os.path.exists(wav_path):
        os.remove(wav_path)

    # Remove from manifest
    manifest = [v for v in manifest if v["id"] != voice_id]
    _save_manifest(DESIGNED_VOICES_MANIFEST, manifest)

    logger.info(f"Designed voice deleted: {voice_id}")
    _log_event("voice_config", f"删除设计音色：{entry.get('name', voice_id)}（{voice_id}）")
    return {"status": "deleted", "voice_id": voice_id}

## ── Clone Voice Uploads ───────────────────────────────────────

CLONE_VOICES_MANIFEST = os.path.join(CLONE_VOICES_DIR, "manifest.json")
ALLOWED_AUDIO_EXTS = {".wav", ".mp3", ".flac", ".ogg"}

@app.get("/api/clone_voices/list")
async def clone_voices_list():
    """List all uploaded clone voices."""
    return _load_manifest(CLONE_VOICES_MANIFEST)

@app.post("/api/clone_voices/upload")
async def clone_voices_upload(file: UploadFile = File(...)):
    """Upload an audio file for voice cloning."""
    ext = os.path.splitext(file.filename)[1].lower()
    if ext not in ALLOWED_AUDIO_EXTS:
        raise HTTPException(status_code=400, detail=f"Unsupported format. Use: {', '.join(ALLOWED_AUDIO_EXTS)}")

    base_name = os.path.splitext(file.filename)[0]
    safe_name = _sanitize_name(base_name)
    if not safe_name:
        raise HTTPException(status_code=400, detail="Invalid filename")

    voice_id = f"{safe_name}_{int(time.time())}"
    dest_filename = f"{voice_id}{ext}"
    dest_path = _safe_join(CLONE_VOICES_DIR, dest_filename)

    async with aiofiles.open(dest_path, "wb") as out_file:
        content = await file.read()
        await out_file.write(content)

    manifest = _load_manifest(CLONE_VOICES_MANIFEST)
    manifest.append({
        "id": voice_id,
        "name": base_name,
        "filename": dest_filename,
    })
    _save_manifest(CLONE_VOICES_MANIFEST, manifest)

    logger.info(f"Clone voice uploaded: '{base_name}' as {dest_filename}")
    _log_event("voice_config", f"上传克隆音色：{base_name}（{voice_id}）")
    return {"status": "uploaded", "voice_id": voice_id, "filename": dest_filename}

@app.delete("/api/clone_voices/{voice_id}")
async def clone_voices_delete(voice_id: str):
    """Delete an uploaded clone voice."""
    manifest = _load_manifest(CLONE_VOICES_MANIFEST)
    entry = next((v for v in manifest if v["id"] == voice_id), None)
    if not entry:
        raise HTTPException(status_code=404, detail="Clone voice not found")

    filename = os.path.basename(entry.get("filename") or "")
    if not re.fullmatch(r"[A-Za-z0-9._-]+", filename):
        raise HTTPException(status_code=400, detail="Invalid voice filename")
    wav_path = _safe_join(CLONE_VOICES_DIR, filename)
    if os.path.exists(wav_path):
        os.remove(wav_path)

    manifest = [v for v in manifest if v["id"] != voice_id]
    _save_manifest(CLONE_VOICES_MANIFEST, manifest)

    logger.info(f"Clone voice deleted: {voice_id}")
    _log_event("voice_config", f"删除克隆音色：{entry.get('name', voice_id)}（{voice_id}）")
    return {"status": "deleted", "voice_id": voice_id}

## ── LoRA Training ──────────────────────────────────────────────

LORA_MODELS_MANIFEST = os.path.join(LORA_MODELS_DIR, "manifest.json")

def _load_builtin_lora_manifest():
    """Load built-in LoRA manifest from HF (with local fallback). Returns ALL entries with download status."""
    entries = fetch_builtin_manifest(BUILTIN_LORA_DIR)
    result = []
    for entry in entries:
        entry = dict(entry)  # avoid mutating cached list
        local_id = entry["id"] if entry["id"].startswith("builtin_") else f"builtin_{entry['id']}"
        downloaded = is_adapter_downloaded(local_id, BUILTIN_LORA_DIR)
        entry["id"] = local_id
        entry["builtin"] = True
        entry["downloaded"] = downloaded
        entry["adapter_path"] = f"builtin_lora/{local_id}" if downloaded else None
        result.append(entry)
    return result

@app.post("/api/lora/upload_dataset")
async def lora_upload_dataset(file: UploadFile = File(...)):
    """Upload a ZIP containing WAV files and metadata.jsonl."""
    if not file.filename.endswith(".zip"):
        raise HTTPException(status_code=400, detail="File must be a .zip archive")

    # Derive dataset name from ZIP filename
    dataset_name = re.sub(r'[^\w\- ]', '', os.path.splitext(file.filename)[0]).strip()
    dataset_name = re.sub(r'\s+', '_', dataset_name).lower()
    if not dataset_name:
        raise HTTPException(status_code=400, detail="Invalid dataset name from filename")

    dataset_dir = os.path.join(LORA_DATASETS_DIR, dataset_name)
    if os.path.exists(dataset_dir):
        raise HTTPException(status_code=400, detail=f"Dataset '{dataset_name}' already exists")

    # Save ZIP temporarily, then extract
    tmp_path = os.path.join(LORA_DATASETS_DIR, f"_tmp_{dataset_name}.zip")
    try:
        async with aiofiles.open(tmp_path, "wb") as out_file:
            content = await file.read()
            await out_file.write(content)

        os.makedirs(dataset_dir, exist_ok=True)
        with zipfile.ZipFile(tmp_path, "r") as zf:
            zf.extractall(dataset_dir)

        # Check for metadata.jsonl (may be inside a subdirectory)
        metadata_path = os.path.join(dataset_dir, "metadata.jsonl")
        if not os.path.exists(metadata_path):
            # Check one level deep
            for entry in os.listdir(dataset_dir):
                candidate = os.path.join(dataset_dir, entry, "metadata.jsonl")
                if os.path.isdir(os.path.join(dataset_dir, entry)) and os.path.exists(candidate):
                    # Move contents up
                    nested = os.path.join(dataset_dir, entry)
                    for item in os.listdir(nested):
                        shutil.move(os.path.join(nested, item), os.path.join(dataset_dir, item))
                    os.rmdir(nested)
                    metadata_path = os.path.join(dataset_dir, "metadata.jsonl")
                    break

        if not os.path.exists(metadata_path):
            shutil.rmtree(dataset_dir)
            raise HTTPException(status_code=400, detail="ZIP must contain metadata.jsonl")

        # Count samples
        sample_count = 0
        with open(metadata_path, "r", encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if line:
                    sample_count += 1

        logger.info(f"LoRA dataset uploaded: '{dataset_name}' ({sample_count} samples)")
        _log_event("lora_training", f"上传 LoRA 数据集：{dataset_name}（{sample_count} 条）")
        return {"status": "uploaded", "dataset_id": dataset_name, "sample_count": sample_count}

    finally:
        if os.path.exists(tmp_path):
            os.remove(tmp_path)

@app.post("/api/lora/generate_dataset")
async def lora_generate_dataset(request: LoraGenerateDatasetRequest, background_tasks: BackgroundTasks):
    """Generate a LoRA training dataset using Voice Designer.

    Generates multiple audio samples with the same voice description,
    saving them as a ready-to-train dataset.
    """
    if process_state["dataset_gen"]["running"]:
        raise HTTPException(status_code=400, detail="Dataset generation already running")

    # Build unified sample list from either format
    sample_list = []
    if request.samples:
        for s in request.samples:
            if s.text.strip():
                sample_list.append({"emotion": s.emotion.strip(), "text": s.text.strip()})
    elif request.texts:
        for t in request.texts:
            if t.strip():
                sample_list.append({"emotion": "", "text": t.strip()})

    if not sample_list:
        raise HTTPException(status_code=400, detail="Provide at least one sample text")

    safe_name = _sanitize_name(request.name)
    if not safe_name:
        raise HTTPException(status_code=400, detail="Invalid dataset name")

    dataset_dir = os.path.join(LORA_DATASETS_DIR, safe_name)
    if os.path.exists(dataset_dir):
        raise HTTPException(status_code=400, detail=f"Dataset '{safe_name}' already exists")

    total = len(sample_list)
    root_description = request.description.strip()

    def task():
        process_state["dataset_gen"]["running"] = True
        process_state["dataset_gen"]["logs"] = TaskLog("dataset_gen")
        process_state["dataset_gen"]["logs"].append(
            f"Generating {total} samples with VoiceDesign...")
        try:
            engine = project_manager.get_engine()
            if not engine:
                process_state["dataset_gen"]["logs"].append("Error: TTS engine not initialized")
                return

            os.makedirs(dataset_dir, exist_ok=True)
            metadata_lines = []
            completed = 0

            for i, sample in enumerate(sample_list):
                text = sample["text"]
                emotion = sample["emotion"]
                # Build full description: root + emotion if provided
                description = f"{root_description}, {emotion}" if emotion else root_description

                process_state["dataset_gen"]["logs"].append(
                    f"[{i+1}/{total}] {('[' + emotion + '] ' if emotion else '')}\"{ text[:60]}{'...' if len(text) > 60 else ''}\""
                )
                try:
                    wav_path, sr = engine.generate_voice_design(
                        description=description,
                        sample_text=text,
                        language=request.language,
                    )
                    # Copy to dataset dir with sequential name
                    dest_filename = f"sample_{i:03d}.wav"
                    dest_path = os.path.join(dataset_dir, dest_filename)
                    shutil.copy2(wav_path, dest_path)

                    # Save first successful sample as ref.wav for consistent speaker embedding
                    if completed == 0:
                        shutil.copy2(wav_path, os.path.join(dataset_dir, "ref.wav"))

                    metadata_lines.append(json.dumps({
                        "audio_filepath": dest_filename,
                        "text": text,
                        "ref_audio": "ref.wav",
                    }, ensure_ascii=False))
                    completed += 1
                    process_state["dataset_gen"]["logs"].append(
                        f"  Saved {dest_filename}"
                    )
                except Exception as e:
                    process_state["dataset_gen"]["logs"].append(
                        f"  Failed: {e}"
                    )

            # Write metadata.jsonl
            metadata_path = os.path.join(dataset_dir, "metadata.jsonl")
            with open(metadata_path, "w", encoding="utf-8") as f:
                f.write("\n".join(metadata_lines) + "\n")

            process_state["dataset_gen"]["logs"].append(
                f"Dataset '{safe_name}' complete: {completed}/{total} samples generated."
            )
            logger.info(f"LoRA dataset generated: '{safe_name}' ({completed} samples)")

        except Exception as e:
            process_state["dataset_gen"]["logs"].append(f"Error: {e}")
            logger.error(f"Dataset generation error: {e}")
            # Clean up partial dataset on failure
            if os.path.exists(dataset_dir):
                shutil.rmtree(dataset_dir)
        finally:
            process_state["dataset_gen"]["running"] = False

    background_tasks.add_task(task)
    return {"status": "started", "dataset_id": safe_name, "total": total}

@app.get("/api/lora/datasets")
async def lora_list_datasets():
    """List uploaded LoRA training datasets."""
    datasets = []
    if not os.path.exists(LORA_DATASETS_DIR):
        return datasets

    for name in sorted(os.listdir(LORA_DATASETS_DIR)):
        dataset_dir = os.path.join(LORA_DATASETS_DIR, name)
        if not os.path.isdir(dataset_dir):
            continue
        metadata_path = os.path.join(dataset_dir, "metadata.jsonl")
        sample_count = 0
        if os.path.exists(metadata_path):
            with open(metadata_path, "r", encoding="utf-8") as f:
                for line in f:
                    if line.strip():
                        sample_count += 1
        datasets.append({"dataset_id": name, "sample_count": sample_count})
    return datasets

@app.delete("/api/lora/datasets/{dataset_id}")
async def lora_delete_dataset(dataset_id: str):
    """Delete an uploaded dataset."""
    dataset_dir = os.path.join(LORA_DATASETS_DIR, dataset_id)
    if not os.path.isdir(dataset_dir):
        raise HTTPException(status_code=404, detail="Dataset not found")

    shutil.rmtree(dataset_dir)
    logger.info(f"LoRA dataset deleted: {dataset_id}")
    _log_event("lora_training", f"删除 LoRA 数据集：{dataset_id}")
    return {"status": "deleted", "dataset_id": dataset_id}

@app.post("/api/lora/train")
async def lora_start_training(request: LoraTrainingRequest, background_tasks: BackgroundTasks):
    """Start LoRA training as a subprocess."""
    if process_state["lora_training"]["running"]:
        raise HTTPException(status_code=400, detail="LoRA training already running")

    # Validate dataset exists
    dataset_dir = os.path.join(LORA_DATASETS_DIR, request.dataset_id)
    if not os.path.isdir(dataset_dir):
        raise HTTPException(status_code=400, detail=f"Dataset '{request.dataset_id}' not found")

    # Build output directory
    safe_name = _sanitize_name(request.name)
    if not safe_name:
        raise HTTPException(status_code=400, detail="Invalid adapter name")

    adapter_id = f"{safe_name}_{int(time.time())}"
    output_dir = os.path.join(LORA_MODELS_DIR, adapter_id)

    # Unload TTS engine to free GPU
    if project_manager.engine is not None:
        logger.info("Unloading TTS engine for LoRA training...")
        project_manager.engine = None
        gc.collect()

    # Build subprocess command
    command = [
        sys.executable, "-u", "train_lora.py",
        "--data_dir", dataset_dir,
        "--output_dir", output_dir,
        "--epochs", str(request.epochs),
        "--lr", str(request.lr),
        "--batch_size", str(request.batch_size),
        "--lora_r", str(request.lora_r),
        "--lora_alpha", str(request.lora_alpha),
        "--gradient_accumulation_steps", str(request.gradient_accumulation_steps),
        "--language", request.language,
    ]

    def on_training_complete():
        """After training subprocess finishes, update manifest if adapter was saved."""
        run_process(command, "lora_training")

        # Check if training produced an adapter
        if os.path.isdir(output_dir) and os.path.exists(os.path.join(output_dir, "training_meta.json")):
            try:
                with open(os.path.join(output_dir, "training_meta.json"), "r") as f:
                    meta = json.load(f)

                manifest = _load_manifest(LORA_MODELS_MANIFEST)
                manifest.append({
                    "id": adapter_id,
                    "name": request.name,
                    "dataset_id": request.dataset_id,
                    "epochs": meta.get("epochs", request.epochs),
                    "final_loss": meta.get("final_loss"),
                    "sample_count": meta.get("num_samples"),
                    "lora_r": meta.get("lora_r"),
                    "lr": meta.get("lr"),
                    "created": time.time(),
                })
                _save_manifest(LORA_MODELS_MANIFEST, manifest)
                logger.info(f"LoRA adapter registered: {adapter_id}")
            except Exception as e:
                logger.error(f"Failed to update LoRA manifest: {e}")

    background_tasks.add_task(on_training_complete)
    return {"status": "started", "adapter_id": adapter_id}

@app.get("/api/lora/models")
async def lora_list_models():
    """List all LoRA adapters (built-in + user-trained)."""
    builtin_models = await asyncio.to_thread(_load_builtin_lora_manifest)
    models = builtin_models + _load_manifest(LORA_MODELS_MANIFEST)
    for m in models:
        is_builtin = m.get("builtin", False)
        is_downloaded = m.get("downloaded", True)  # user-trained are always downloaded

        if not is_downloaded:
            m["preview_audio_url"] = None
            continue

        if is_builtin:
            adapter_dir = os.path.join(BUILTIN_LORA_DIR, m["id"])
            url_prefix = f"/builtin_lora/{m['id']}"
        else:
            adapter_dir = os.path.join(LORA_MODELS_DIR, m["id"])
            url_prefix = f"/lora_models/{m['id']}"
        preview_path = os.path.join(adapter_dir, "preview_sample.wav")
        m["preview_audio_url"] = f"{url_prefix}/preview_sample.wav" if os.path.exists(preview_path) else None
    return models

@app.delete("/api/lora/models/{adapter_id}")
async def lora_delete_model(adapter_id: str):
    """Delete a trained LoRA adapter. Built-in adapters cannot be deleted."""
    builtin = _load_builtin_lora_manifest()
    if any(m["id"] == adapter_id for m in builtin):
        raise HTTPException(status_code=403, detail="Built-in adapters cannot be deleted")
    manifest = _load_manifest(LORA_MODELS_MANIFEST)
    entry = next((m for m in manifest if m["id"] == adapter_id), None)
    if not entry:
        raise HTTPException(status_code=404, detail="Adapter not found")

    # Delete adapter directory
    adapter_dir = os.path.join(LORA_MODELS_DIR, adapter_id)
    if os.path.isdir(adapter_dir):
        shutil.rmtree(adapter_dir)

    # Remove from manifest
    manifest = [m for m in manifest if m["id"] != adapter_id]
    _save_manifest(LORA_MODELS_MANIFEST, manifest)

    logger.info(f"LoRA adapter deleted: {adapter_id}")
    _log_event("lora_training", f"删除 LoRA 音色适配器：{adapter_id}")
    return {"status": "deleted", "adapter_id": adapter_id}

@app.post("/api/lora/download/{adapter_id}")
async def lora_download_builtin(adapter_id: str):
    """Download a built-in LoRA adapter from HuggingFace."""
    manifest = fetch_builtin_manifest(BUILTIN_LORA_DIR)
    hf_name = adapter_id.replace("builtin_", "", 1)
    entry = next((e for e in manifest if e["id"] == hf_name or e["id"] == adapter_id), None)
    if not entry:
        raise HTTPException(status_code=404, detail=f"Unknown built-in adapter: {adapter_id}")

    if is_adapter_downloaded(adapter_id, BUILTIN_LORA_DIR):
        return {"status": "already_downloaded", "adapter_id": adapter_id}

    try:
        download_builtin_adapter(adapter_id, BUILTIN_LORA_DIR)
        logger.info(f"Built-in adapter downloaded: {adapter_id}")
        _log_event("lora_training", f"下载内置 LoRA 适配器：{adapter_id}")
        return {"status": "downloaded", "adapter_id": adapter_id}
    except Exception as e:
        logger.error(f"Download failed for {adapter_id}: {e}")
        raise HTTPException(status_code=500, detail=str(e))

@app.post("/api/lora/test")
async def lora_test_model(request: LoraTestRequest):
    """Generate test audio using a LoRA adapter (built-in or user-trained)."""
    # Check both manifests
    builtin = _load_builtin_lora_manifest()
    user_trained = _load_manifest(LORA_MODELS_MANIFEST)
    all_adapters = builtin + user_trained
    entry = next((m for m in all_adapters if m["id"] == request.adapter_id), None)
    if not entry:
        raise HTTPException(status_code=404, detail="Adapter not found")

    is_builtin = entry.get("builtin", False)
    if is_builtin:
        adapter_dir = os.path.join(BUILTIN_LORA_DIR, request.adapter_id)
        audio_url_prefix = f"/builtin_lora/{request.adapter_id}"
    else:
        adapter_dir = os.path.join(LORA_MODELS_DIR, request.adapter_id)
        audio_url_prefix = f"/lora_models/{request.adapter_id}"

    if not os.path.isdir(adapter_dir) and is_builtin:
        try:
            download_builtin_adapter(request.adapter_id, BUILTIN_LORA_DIR)
            adapter_dir = os.path.join(BUILTIN_LORA_DIR, request.adapter_id)
        except Exception as e:
            raise HTTPException(status_code=500, detail=f"Auto-download failed: {e}")
    elif not os.path.isdir(adapter_dir):
        raise HTTPException(status_code=404, detail="Adapter files not found")

    engine = project_manager.get_engine()
    if not engine:
        raise HTTPException(status_code=500, detail="Failed to initialize TTS engine")

    try:
        output_filename = f"test_{request.adapter_id}_{int(time.time())}.wav"
        output_path = os.path.join(adapter_dir, output_filename)

        voice_data = {
            "type": "lora",
            "adapter_id": request.adapter_id,
            "adapter_path": adapter_dir,
        }
        voice_config = {"_lora_test_": voice_data}
        engine.generate_voice(
            text=request.text,
            instruct_text=request.instruct or "",
            speaker="_lora_test_",
            voice_config=voice_config,
            output_path=output_path,
        )

        return {
            "status": "ok",
            "audio_url": f"{audio_url_prefix}/{output_filename}",
        }
    except Exception as e:
        logger.error(f"LoRA test generation failed: {e}")
        raise HTTPException(status_code=500, detail=str(e))

LORA_PREVIEW_TEXT = "The ancient library stood at the crossroads of two forgotten paths, its weathered stone walls covered in ivy that had been growing for centuries."

@app.post("/api/lora/preview/{adapter_id}")
async def lora_preview(adapter_id: str):
    """Generate or return cached preview audio for a LoRA adapter."""
    builtin = _load_builtin_lora_manifest()
    user_trained = _load_manifest(LORA_MODELS_MANIFEST)
    all_adapters = builtin + user_trained
    entry = next((m for m in all_adapters if m["id"] == adapter_id), None)
    if not entry:
        raise HTTPException(status_code=404, detail="Adapter not found")

    is_builtin = entry.get("builtin", False)
    if is_builtin:
        adapter_dir = os.path.join(BUILTIN_LORA_DIR, adapter_id)
        url_prefix = f"/builtin_lora/{adapter_id}"
    else:
        adapter_dir = os.path.join(LORA_MODELS_DIR, adapter_id)
        url_prefix = f"/lora_models/{adapter_id}"

    if not os.path.isdir(adapter_dir) and is_builtin:
        try:
            download_builtin_adapter(adapter_id, BUILTIN_LORA_DIR)
            adapter_dir = os.path.join(BUILTIN_LORA_DIR, adapter_id)
        except Exception as e:
            raise HTTPException(status_code=500, detail=f"Auto-download failed: {e}")
    elif not os.path.isdir(adapter_dir):
        raise HTTPException(status_code=404, detail="Adapter files not found")

    preview_path = os.path.join(adapter_dir, "preview_sample.wav")

    # Return cached if exists
    if os.path.exists(preview_path):
        return {"status": "cached", "audio_url": f"{url_prefix}/preview_sample.wav"}

    # Generate preview
    engine = project_manager.get_engine()
    if not engine:
        raise HTTPException(status_code=500, detail="Failed to initialize TTS engine")

    try:
        voice_data = {
            "type": "lora",
            "adapter_id": adapter_id,
            "adapter_path": adapter_dir,
        }
        voice_config = {"_lora_preview_": voice_data}
        engine.generate_voice(
            text=LORA_PREVIEW_TEXT,
            instruct_text="",
            speaker="_lora_preview_",
            voice_config=voice_config,
            output_path=preview_path,
        )
        return {"status": "generated", "audio_url": f"{url_prefix}/preview_sample.wav"}
    except Exception as e:
        logger.error(f"LoRA preview generation failed: {e}")
        raise HTTPException(status_code=500, detail=str(e))

## ── Dataset Builder ──────────────────────────────────────────

def _load_builder_state(name):
    """Load project state from dataset builder working directory."""
    safe_name = _sanitize_name(name)
    if not safe_name:
        return {"description": "", "global_seed": "", "samples": []}
    state_path = _safe_join(DATASET_BUILDER_DIR, safe_name, "state.json")
    if os.path.exists(state_path):
        try:
            with open(state_path, "r", encoding="utf-8") as f:
                state = json.load(f)
            # Ensure new fields exist for backward compat
            state.setdefault("description", "")
            state.setdefault("global_seed", "")
            state.setdefault("samples", [])
            return state
        except Exception:
            pass
    return {"description": "", "global_seed": "", "samples": []}

def _save_builder_state(name, state):
    """Save per-sample state to dataset builder working directory."""
    safe_name = _sanitize_name(name)
    if not safe_name:
        raise HTTPException(status_code=400, detail="Invalid dataset name")
    work_dir = _safe_join(DATASET_BUILDER_DIR, safe_name)
    os.makedirs(work_dir, exist_ok=True)
    with open(os.path.join(work_dir, "state.json"), "w", encoding="utf-8") as f:
        json.dump(state, f, indent=2, ensure_ascii=False)


# ── Dataset Builder：导入外部数据集 ─────────────────────────────

_IMPORT_AUDIO_EXTS = {".wav", ".mp3", ".flac", ".ogg", ".m4a", ".opus"}
_IMPORT_MAX_SCAN_ROWS = 200000
_EMOTION_CN = {
    "angry": "愤怒",
    "fearful": "恐惧",
    "happy": "开心",
    "neutral": "中性",
    "playfulness": "俏皮",
    "playful": "俏皮",
    "sad": "悲伤",
    "surprise": "惊讶",
    "surprised": "惊讶",
}


def _cn_emotion(value):
    raw = str(value or "").strip()
    return _EMOTION_CN.get(raw.lower(), raw)
_IMPORT_AUDIO_KEYS = ("audio_filepath", "audio_path", "audio", "wav", "wav_filename",
                      "file", "filename", "path", "file_name")
_IMPORT_TEXT_KEYS = ("text", "transcript", "sentence", "normalized_text",
                     "raw_text", "label", "content", "transcription")
_IMPORT_SPEAKER_KEYS = ("speaker", "speaker_id", "spk", "spk_id", "voice",
                        "client_id", "speaker_name")
_IMPORT_EMOTION_KEYS = ("emotion", "style", "mood", "tone")


def _dataset_import_roots():
    roots = [DATA_DIR, "/hostopt"]
    extra = os.environ.get("VOICEHUB_DATASET_IMPORT_ROOTS", "")
    roots.extend(p.strip() for p in extra.split(",") if p.strip())
    out = []
    for raw in roots:
        path = os.path.realpath(raw)
        if os.path.isdir(path) and path not in out:
            out.append(path)
    return out


def _resolve_import_root(raw):
    raw = str(raw or "").strip()
    if not raw:
        raise HTTPException(status_code=400, detail="请填写服务器上的数据集目录")
    path = raw if os.path.isabs(raw) else os.path.join(DATA_DIR, raw)
    path = os.path.realpath(path)
    roots = _dataset_import_roots()
    if not any(path == r or path.startswith(r + os.sep) for r in roots):
        raise HTTPException(
            status_code=400,
            detail="目录不在允许的导入范围；请放到数据目录，或配置 VOICEHUB_DATASET_IMPORT_ROOTS",
        )
    if not os.path.isdir(path):
        raise HTTPException(status_code=404, detail="数据集目录不存在")
    return path


def _import_pick(row, keys):
    if not isinstance(row, dict):
        return ""
    lowered = {str(k).strip().lower(): v for k, v in row.items()}
    for key in keys:
        value = lowered.get(key)
        if isinstance(value, dict):
            for sub in ("path", "file", "filename", "audio"):
                sub_val = value.get(sub)
                if sub_val is not None and str(sub_val).strip():
                    return str(sub_val).strip()
        if value is not None and str(value).strip():
            return str(value).strip()
    return ""


def _find_import_metadata(root, requested=None):
    if requested:
        path = requested if os.path.isabs(requested) else os.path.join(root, requested)
        path = os.path.realpath(path)
        if not (path.startswith(root + os.sep) and os.path.isfile(path)):
            raise HTTPException(status_code=400, detail="标注文件不存在或不在数据集目录内")
        return path
    names = ("metadata.jsonl", "metadata.csv", "metadata.json", "data.jsonl",
             "data.csv", "transcript.txt", "metadata.txt", "labels.csv")
    for name in names:
        path = os.path.join(root, name)
        if os.path.isfile(path):
            return path
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [d for d in dirnames if not d.startswith(".")]
        if os.path.realpath(dirpath) != root and dirpath.count(os.sep) - root.count(os.sep) >= 2:
            dirnames[:] = []
            continue
        for name in names:
            if name in filenames:
                return os.path.join(dirpath, name)
    raise HTTPException(status_code=400, detail="没有找到 metadata.jsonl / metadata.csv / transcript.txt")


def _parse_import_metadata(path):
    suffix = os.path.splitext(path)[1].lower()
    rows = []
    if suffix == ".jsonl":
        with open(path, "r", encoding="utf-8-sig") as f:
            for line in f:
                line = line.strip()
                if not line:
                    continue
                try:
                    item = json.loads(line)
                except ValueError:
                    continue
                if isinstance(item, list):
                    rows.extend(item)
                elif isinstance(item, dict):
                    rows.append(item)
                if len(rows) >= _IMPORT_MAX_SCAN_ROWS:
                    break
    elif suffix == ".json":
        with open(path, "r", encoding="utf-8-sig") as f:
            data = json.load(f)
        if isinstance(data, list):
            rows = data[:_IMPORT_MAX_SCAN_ROWS]
        elif isinstance(data, dict):
            for key in ("samples", "items", "data", "rows"):
                if isinstance(data.get(key), list):
                    rows = data[key][:_IMPORT_MAX_SCAN_ROWS]
                    break
    elif suffix == ".csv":
        with open(path, "r", encoding="utf-8-sig", newline="") as f:
            sample = f.read(8192)
            f.seek(0)
            delimiter = ","
            try:
                delimiter = csv.Sniffer().sniff(sample, delimiters=",|\t;").delimiter
            except csv.Error:
                pass
            reader = csv.reader(f, delimiter=delimiter)
            all_rows = []
            for raw in reader:
                if any(str(c).strip() for c in raw):
                    all_rows.append(raw)
                if len(all_rows) >= _IMPORT_MAX_SCAN_ROWS:
                    break
        if not all_rows:
            return rows
        header = [str(c).strip().lower() for c in all_rows[0]]
        has_header = (any(k in header for k in _IMPORT_AUDIO_KEYS)
                      and any(k in header for k in _IMPORT_TEXT_KEYS))
        if has_header:
            for raw in all_rows[1:]:
                rows.append({header[i]: raw[i] for i in range(min(len(header), len(raw)))})
        else:
            for raw in all_rows:
                if len(raw) < 2:
                    continue
                rows.append({"audio": raw[0], "text": raw[1]})
    elif suffix in (".txt", ".tsv"):
        with open(path, "r", encoding="utf-8-sig") as f:
            for line in f:
                line = line.rstrip("\r\n")
                if not line.strip() or line.lstrip().startswith("#"):
                    continue
                sep = "|" if "|" in line else ("\t" if "\t" in line else None)
                if not sep:
                    continue
                parts = [p.strip() for p in line.split(sep)]
                if len(parts) >= 2 and parts[0] and parts[1]:
                    rows.append({"audio": parts[0], "text": parts[1]})
                if len(rows) >= _IMPORT_MAX_SCAN_ROWS:
                    break
    else:
        raise HTTPException(status_code=400, detail=f"不支持的标注文件格式：{suffix}")
    return rows


def _resolve_import_audio(root, metadata_path, raw):
    raw = str(raw or "").strip()
    if not raw:
        return None
    candidates = []
    if os.path.isabs(raw):
        candidates.append(raw)
    else:
        candidates.append(os.path.join(root, raw))
        candidates.append(os.path.join(os.path.dirname(metadata_path), raw))
    for candidate in candidates:
        path = os.path.realpath(candidate)
        if not (path == root or path.startswith(root + os.sep)):
            continue
        if os.path.isfile(path) and os.path.splitext(path)[1].lower() in _IMPORT_AUDIO_EXTS:
            return path
    return None


def _collect_import_rows(root, metadata_path, speaker=None):
    raw_rows = _parse_import_metadata(metadata_path)
    rows = []
    skipped = 0
    for raw in raw_rows:
        if isinstance(raw, (list, tuple)):
            if len(raw) < 2:
                skipped += 1
                continue
            audio_raw, text = raw[0], raw[1]
            spk = ""
            emo = ""
        elif isinstance(raw, dict):
            audio_raw = _import_pick(raw, _IMPORT_AUDIO_KEYS)
            text = _import_pick(raw, _IMPORT_TEXT_KEYS)
            spk = _import_pick(raw, _IMPORT_SPEAKER_KEYS)
            emo = _import_pick(raw, _IMPORT_EMOTION_KEYS)
        else:
            skipped += 1
            continue
        if speaker and spk != speaker:
            continue
        audio_path = _resolve_import_audio(root, metadata_path, audio_raw)
        text = str(text or "").strip()
        if not audio_path or not text:
            skipped += 1
            continue
        rows.append({
            "audio_path": audio_path,
            "text": text,
            "speaker": spk,
            "emotion": _cn_emotion(emo),
        })
    return rows, skipped


def _convert_import_audio(src, dest):
    ext = os.path.splitext(src)[1].lower()
    if ext == ".wav":
        shutil.copy2(src, dest)
        return True
    try:
        proc = subprocess.run(
            ["ffmpeg", "-y", "-i", src, "-vn", "-ac", "1", dest],
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=120)
        return proc.returncode == 0 and os.path.isfile(dest) and os.path.getsize(dest) > 0
    except Exception as e:  # noqa: BLE001
        logger.warning("import audio convert failed: %s", e)
        return False

def _builder_gender(name, state):
    """从项目名/描述推断说话人性别；无法判断返回空。"""
    explicit = str((state or {}).get("gender") or "").strip().lower()
    if explicit in ("male", "female", "男", "女"):
        return "male" if explicit in ("male", "男") else "female"
    text = (str(name or "") + " " + str((state or {}).get("description") or "")).lower()
    if "female" in text or "女" in text:
        return "female"
    if "male" in text or "男" in text:
        return "male"
    return ""


@app.get("/api/dataset_builder/list")
async def dataset_builder_list():
    """List existing dataset builder projects."""
    projects = []
    if os.path.isdir(DATASET_BUILDER_DIR):
        for name in sorted(os.listdir(DATASET_BUILDER_DIR)):
            state_path = os.path.join(DATASET_BUILDER_DIR, name, "state.json")
            if os.path.isfile(state_path):
                state = _load_builder_state(name)
                samples = state.get("samples", [])
                projects.append({
                    "name": name,
                    "description": state.get("description", ""),
                    "gender": _builder_gender(name, state),
                    "sample_count": len(samples),
                    "done_count": sum(1 for s in samples if s.get("status") == "done"),
                })
    return projects

@app.post("/api/dataset_builder/create")
async def dataset_builder_create(request: DatasetBuilderCreateRequest):
    """Create a new dataset builder project."""
    safe_name = _sanitize_name(request.name)
    if not safe_name:
        raise HTTPException(status_code=400, detail="Invalid dataset name")
    work_dir = os.path.join(DATASET_BUILDER_DIR, safe_name)
    if os.path.exists(work_dir):
        raise HTTPException(status_code=400, detail=f"Project '{safe_name}' already exists")
    _save_builder_state(safe_name, {"description": "", "global_seed": "", "samples": []})
    _log_event("dataset_builder", f"创建数据集项目：{safe_name}")
    return {"name": safe_name}

@app.post("/api/dataset_builder/update_meta")
async def dataset_builder_update_meta(request: DatasetBuilderUpdateMetaRequest):
    """Update project description and global seed without touching samples."""
    safe_name = _sanitize_name(request.name)
    work_dir = os.path.join(DATASET_BUILDER_DIR, safe_name)
    if not os.path.exists(work_dir):
        raise HTTPException(status_code=404, detail="Project not found")
    state = _load_builder_state(safe_name)
    state["description"] = request.description
    state["global_seed"] = request.global_seed
    _save_builder_state(safe_name, state)
    return {"status": "ok"}

@app.post("/api/dataset_builder/update_rows")
async def dataset_builder_update_rows(request: DatasetBuilderUpdateRowsRequest):
    """Update row definitions, preserving existing generation status/audio."""
    safe_name = _sanitize_name(request.name)
    work_dir = os.path.join(DATASET_BUILDER_DIR, safe_name)
    if not os.path.exists(work_dir):
        raise HTTPException(status_code=404, detail="Project not found")
    state = _load_builder_state(safe_name)
    existing = state.get("samples", [])
    # Merge: keep status/audio_url from existing samples where text unchanged
    new_samples = []
    for i, row in enumerate(request.rows):
        sample = {
            "emotion": row.get("emotion", ""),
            "text": row.get("text", "").strip(),
            "seed": row.get("seed", ""),
            "status": "pending",
            "audio_url": None,
        }
        if i < len(existing):
            old = existing[i]
            # Preserve generation state if text unchanged (trimmed comparison)
            if old.get("text", "").strip() == sample["text"]:
                sample["status"] = old.get("status", "pending")
                sample["audio_url"] = old.get("audio_url")
                for key in ("source", "speaker", "description"):
                    if old.get(key) not in (None, ""):
                        sample[key] = old[key]
        new_samples.append(sample)
    state["samples"] = new_samples
    _save_builder_state(safe_name, state)
    return {"status": "ok", "sample_count": len(new_samples)}

@app.post("/api/dataset_builder/import_scan")
def dataset_builder_import_scan(request: DatasetImportScanRequest):
    """扫描外部数据集目录，返回可用行数、说话人和样例。"""
    safe_name = _sanitize_name(request.name)
    if not safe_name or not os.path.isdir(os.path.join(DATASET_BUILDER_DIR, safe_name)):
        raise HTTPException(status_code=404, detail="Dataset builder project not found")
    root = _resolve_import_root(request.root)
    metadata_path = _find_import_metadata(root, request.metadata_file)
    rows, skipped = _collect_import_rows(root, metadata_path,
                                         speaker=(request.speaker or "").strip() or None)
    speakers = sorted({r["speaker"] for r in rows if r.get("speaker")})
    emotions = sorted({r["emotion"] for r in rows if r.get("emotion")})
    try:
        limit = max(1, min(int(request.max_rows or 500), 5000))
    except (TypeError, ValueError):
        limit = 500
    return {
        "root": root,
        "metadata_file": os.path.relpath(metadata_path, root),
        "usable": len(rows),
        "limit": limit,
        "skipped": skipped,
        "speakers": speakers,
        "emotions": emotions,
        "samples": [
            {"text": r["text"][:80], "speaker": r["speaker"], "emotion": r["emotion"],
             "audio": os.path.relpath(r["audio_path"], root)}
            for r in rows[:5]
        ],
    }


@app.post("/api/dataset_builder/import_external")
def dataset_builder_import_external(request: DatasetImportRequest):
    """导入外部数据集：复制音频到项目，并把文本/说话人写入行状态。"""
    safe_name = _sanitize_name(request.name)
    if not safe_name:
        raise HTTPException(status_code=400, detail="Invalid dataset name")
    work_dir = _safe_join(DATASET_BUILDER_DIR, safe_name)
    if not os.path.isdir(work_dir):
        raise HTTPException(status_code=404, detail="Dataset builder project not found")
    root = _resolve_import_root(request.root)
    metadata_path = _find_import_metadata(root, request.metadata_file)
    rows, skipped = _collect_import_rows(root, metadata_path,
                                         speaker=(request.speaker or "").strip() or None)
    try:
        limit = max(1, min(int(request.max_rows or 500), 5000))
    except (TypeError, ValueError):
        limit = 500
    rows = rows[:limit]
    if not rows:
        raise HTTPException(status_code=400, detail="没有可导入的音频/文本对")

    state = _load_builder_state(safe_name)
    existing = list(state.get("samples") or [])
    if request.replace:
        existing = []
    # 文件名索引必须与 state 中的样本下标一致，保存训练集时按 sample_{i}.wav 查找
    start = len(existing)

    imported = 0
    errors = []
    new_samples = []
    for row in rows:
        sample_index = start + imported
        filename = f"sample_{sample_index:03d}.wav"
        dest = os.path.join(work_dir, filename)
        if not _convert_import_audio(row["audio_path"], dest):
            skipped += 1
            if len(errors) < 10:
                errors.append(f"{os.path.basename(row['audio_path'])}：音频转换失败")
            continue
        new_samples.append({
            "emotion": row.get("emotion") or "",
            "text": row["text"],
            "seed": "",
            "status": "done",
            "audio_url": f"/dataset_builder/{safe_name}/{filename}?t={int(time.time())}",
            "description": "",
            "source": "import",
            "speaker": row.get("speaker") or "",
        })
        imported += 1

    if imported == 0:
        raise HTTPException(status_code=400, detail="没有导入成功；请检查音频格式和标注文件")

    state["samples"] = existing + new_samples
    _save_builder_state(safe_name, state)

    if request.replace:
        keep = {f"sample_{i:03d}.wav" for i in range(len(state["samples"]))}
        for filename in os.listdir(work_dir):
            if re.match(r"sample_\d+\.wav$", filename) and filename not in keep:
                try:
                    os.remove(os.path.join(work_dir, filename))
                except OSError:
                    pass

    _log_event("dataset_builder",
               f"导入外部数据集：{safe_name}，{imported} 条，跳过 {skipped} 条")
    return {
        "status": "imported",
        "imported": imported,
        "skipped": skipped,
        "errors": errors,
        "sample_count": len(state["samples"]),
        "metadata_file": os.path.relpath(metadata_path, root),
    }


@app.post("/api/dataset_builder/generate_sample")
async def dataset_builder_generate_sample(request: DatasetSampleGenRequest):
    """Generate a single dataset sample using VoiceDesign."""
    engine = project_manager.get_engine()
    if not engine:
        raise HTTPException(status_code=500, detail="Failed to initialize TTS engine")

    safe_dataset = _sanitize_name(request.dataset_name)
    if not safe_dataset:
        raise HTTPException(status_code=400, detail="Invalid dataset name")
    work_dir = _safe_join(DATASET_BUILDER_DIR, safe_dataset)
    os.makedirs(work_dir, exist_ok=True)

    try:
        wav_path, sr = engine.generate_voice_design(
            description=request.description,
            sample_text=request.text,
            seed=request.seed,
        )

        dest_filename = f"sample_{request.sample_index:03d}.wav"
        dest_path = _safe_join(work_dir, dest_filename)
        shutil.copy2(wav_path, dest_path)

        # Update state (cache-bust URL so browser loads fresh audio on regen)
        cache_bust = int(time.time())
        audio_url = f"/dataset_builder/{safe_dataset}/{dest_filename}?t={cache_bust}"
        state = _load_builder_state(safe_dataset)
        samples = state.get("samples", [])
        # Ensure list is large enough
        while len(samples) <= request.sample_index:
            samples.append({"status": "pending"})
        existing_sample = samples[request.sample_index] if request.sample_index < len(samples) else {}
        samples[request.sample_index] = {
            **existing_sample,
            "status": "done",
            "audio_url": audio_url,
            "text": request.text.strip(),
            "description": request.description,
        }
        state["samples"] = samples
        _save_builder_state(safe_dataset, state)

        return {
            "status": "done",
            "sample_index": request.sample_index,
            "audio_url": audio_url,
        }
    except Exception as e:
        logger.error(f"Dataset builder sample generation failed: {e}")
        # Mark as error in state
        state = _load_builder_state(request.dataset_name)
        samples = state.get("samples", [])
        while len(samples) <= request.sample_index:
            samples.append({"status": "pending"})
        samples[request.sample_index] = {"status": "error", "error": str(e)}
        state["samples"] = samples
        _save_builder_state(request.dataset_name, state)
        raise HTTPException(status_code=500, detail=str(e))

@app.post("/api/dataset_builder/generate_batch")
async def dataset_builder_generate_batch(request: DatasetBatchGenRequest):
    """Batch generate dataset samples as a background task."""
    if process_state["dataset_builder"]["running"]:
        raise HTTPException(status_code=400, detail="Dataset generation already running")

    if not request.samples or len(request.samples) == 0:
        raise HTTPException(status_code=400, detail="No samples provided")

    safe_name = _sanitize_name(request.name)
    if not safe_name:
        raise HTTPException(status_code=400, detail="Invalid dataset name")

    work_dir = os.path.join(DATASET_BUILDER_DIR, safe_name)
    os.makedirs(work_dir, exist_ok=True)
    root_desc = request.description.strip()

    # Determine which indices to generate
    if request.indices is not None:
        to_generate = request.indices
    else:
        to_generate = list(range(len(request.samples)))

    total = len(to_generate)

    # Snapshot request data for the thread (request object may not survive)
    samples_snapshot = [(s.emotion.strip(), s.text.strip()) for s in request.samples]
    global_seed = request.global_seed
    per_seeds = request.seeds

    def task():
        process_state["dataset_builder"]["running"] = True
        process_state["dataset_builder"]["logs"] = TaskLog("dataset_builder")
        process_state["dataset_builder"]["cancel"] = False

        engine = project_manager.get_engine()
        if not engine:
            process_state["dataset_builder"]["logs"].append("[ERROR] Failed to initialize TTS engine")
            process_state["dataset_builder"]["running"] = False
            return

        state = _load_builder_state(safe_name)
        samples_state = state.get("samples", [])
        # Ensure list is large enough for all samples
        while len(samples_state) < len(samples_snapshot):
            samples_state.append({"status": "pending"})

        completed = 0
        for i, idx in enumerate(to_generate):
            if process_state["dataset_builder"]["cancel"]:
                process_state["dataset_builder"]["logs"].append(f"[CANCEL] Stopped at {completed}/{total}")
                break

            emotion, text = samples_snapshot[idx]
            description = f"{root_desc}, {emotion}" if emotion else root_desc

            # Mark as generating (preserve existing fields like emotion, seed)
            existing_s = samples_state[idx] if idx < len(samples_state) else {}
            samples_state[idx] = {**existing_s, "status": "generating", "text": text, "emotion": emotion, "description": description}
            state["samples"] = samples_state
            _save_builder_state(safe_name, state)

            process_state["dataset_builder"]["logs"].append(
                f"[{i+1}/{total}] {('[' + emotion + '] ' if emotion else '')}\"{text[:60]}{'...' if len(text) > 60 else ''}\""
            )

            try:
                # Resolve seed: per-line > global > random
                seed = -1
                if per_seeds and idx < len(per_seeds) and per_seeds[idx] >= 0:
                    seed = per_seeds[idx]
                elif global_seed >= 0:
                    seed = global_seed

                wav_path, sr = engine.generate_voice_design(
                    description=description,
                    sample_text=text,
                    seed=seed,
                )
                dest_filename = f"sample_{idx:03d}.wav"
                dest_path = os.path.join(work_dir, dest_filename)
                shutil.copy2(wav_path, dest_path)

                samples_state[idx] = {
                    **samples_state[idx],
                    "status": "done",
                    "audio_url": f"/dataset_builder/{safe_name}/{dest_filename}?t={int(time.time())}",
                    "text": text,
                    "emotion": emotion,
                    "description": description,
                }
                completed += 1
            except Exception as e:
                logger.error(f"Dataset builder sample {idx} failed: {e}")
                process_state["dataset_builder"]["logs"].append(f"  Error: {e}")
                samples_state[idx] = {**samples_state[idx], "status": "error", "error": str(e), "text": text, "emotion": emotion}

            state["samples"] = samples_state
            _save_builder_state(safe_name, state)

        process_state["dataset_builder"]["logs"].append(
            f"[DONE] Generated {completed}/{total} samples"
        )
        process_state["dataset_builder"]["running"] = False

    threading.Thread(target=task, daemon=True).start()
    return {"status": "started", "dataset_name": safe_name, "total": total}

@app.post("/api/dataset_builder/cancel")
async def dataset_builder_cancel():
    """Cancel ongoing batch dataset generation."""
    if process_state["dataset_builder"]["running"]:
        process_state["dataset_builder"]["cancel"] = True
        return {"status": "cancelling"}
    return {"status": "not_running"}

@app.get("/api/dataset_builder/status/{name}")
async def dataset_builder_status(name: str):
    """Get per-sample generation status for a dataset builder project."""
    state = _load_builder_state(name)
    return {
        "description": state.get("description", ""),
        "global_seed": state.get("global_seed", ""),
        "samples": state.get("samples", []),
        "running": process_state["dataset_builder"]["running"],
        "logs": process_state["dataset_builder"]["logs"],
    }

@app.post("/api/dataset_builder/save")
async def dataset_builder_save(request: DatasetSaveRequest):
    """Finalize dataset builder project as a training dataset."""
    safe_name = _sanitize_name(request.name)
    if not safe_name:
        raise HTTPException(status_code=400, detail="Invalid dataset name")

    work_dir = os.path.join(DATASET_BUILDER_DIR, safe_name)
    if not os.path.exists(work_dir):
        raise HTTPException(status_code=404, detail="Dataset builder project not found")

    state = _load_builder_state(safe_name)
    samples = state.get("samples", [])

    # Collect completed samples
    done_samples = [(i, s) for i, s in enumerate(samples) if s.get("status") == "done"]
    if not done_samples:
        raise HTTPException(status_code=400, detail="No completed samples to save")

    # Check ref_index is valid
    ref_idx = request.ref_index
    ref_sample = next((s for i, s in done_samples if i == ref_idx), None)
    if ref_sample is None:
        # Fall back to first completed sample
        ref_idx = done_samples[0][0]
        ref_sample = done_samples[0][1]

    # Create training dataset directory
    dataset_dir = os.path.join(LORA_DATASETS_DIR, safe_name)
    if os.path.exists(dataset_dir):
        raise HTTPException(status_code=400, detail=f"Dataset '{safe_name}' already exists in training datasets")

    os.makedirs(dataset_dir, exist_ok=True)

    try:
        metadata_lines = []
        for i, sample in done_samples:
            src_filename = f"sample_{i:03d}.wav"
            src_path = os.path.join(work_dir, src_filename)
            if not os.path.exists(src_path):
                continue

            dest_filename = f"sample_{i:03d}.wav"
            shutil.copy2(src_path, os.path.join(dataset_dir, dest_filename))

            metadata_lines.append(json.dumps({
                "audio_filepath": dest_filename,
                "text": sample.get("text", ""),
                "ref_audio": "ref.wav",
            }, ensure_ascii=False))

        # Copy ref sample and save its text for correct clone prompt alignment
        ref_src = os.path.join(work_dir, f"sample_{ref_idx:03d}.wav")
        if os.path.exists(ref_src):
            shutil.copy2(ref_src, os.path.join(dataset_dir, "ref.wav"))
        ref_text = ref_sample.get("text", "")
        with open(os.path.join(dataset_dir, "ref_text.txt"), "w", encoding="utf-8") as f:
            f.write(ref_text)

        # Write metadata
        with open(os.path.join(dataset_dir, "metadata.jsonl"), "w", encoding="utf-8") as f:
            f.write("\n".join(metadata_lines) + "\n")

        sample_count = len(metadata_lines)
        logger.info(f"Dataset saved: '{safe_name}' ({sample_count} samples, ref=sample_{ref_idx:03d})")
        _log_event("dataset_builder", f"保存训练数据集：{safe_name}（{sample_count} 条样本）")

        return {
            "status": "saved",
            "dataset_id": safe_name,
            "sample_count": sample_count,
        }
    except Exception as e:
        # Clean up on failure
        if os.path.exists(dataset_dir):
            shutil.rmtree(dataset_dir, ignore_errors=True)
        raise HTTPException(status_code=500, detail=str(e))

@app.delete("/api/dataset_builder/{name}")
async def dataset_builder_delete(name: str):
    """Discard a dataset builder working project."""
    safe_name = _sanitize_name(name)
    if not safe_name:
        raise HTTPException(status_code=400, detail="Invalid dataset name")
    work_dir = _safe_join(DATASET_BUILDER_DIR, safe_name)
    training_dir = _safe_join(LORA_DATASETS_DIR, safe_name)
    if not os.path.exists(work_dir) and not os.path.isdir(training_dir):
        raise HTTPException(status_code=404, detail="Dataset builder project not found")
    shutil.rmtree(work_dir, ignore_errors=True)
    deleted_training = False
    if os.path.isdir(training_dir):
        shutil.rmtree(training_dir, ignore_errors=True)
        deleted_training = True
    logger.info(
        f"Dataset builder project discarded: {safe_name} "
        f"(training dataset deleted={deleted_training})")
    _log_event("dataset_builder",
               f"删除数据集项目：{safe_name}"
               + ("，同时删除训练数据集文件" if deleted_training else ""))
    return {"status": "deleted", "name": safe_name,
            "deleted_builder": True, "deleted_training": deleted_training}

# ── Preparer ─────────────────────────────────────────────────────────────────

@app.get("/api/features")
async def feature_availability():
    """Report which optional features are usable in this install.

    The Preparer UI depends on app/alexandria_preparer.py being present;
    when it isn't, the frontend hides the tab so users don't upload audio
    only to hit a 503.
    """
    return {"preparer": os.path.exists(PREPARER_SCRIPT_PATH)}


@app.post("/api/preparer/start")
async def preparer_start(
    background_tasks: BackgroundTasks,
    config_json: str = Form(...),
    audio_file: UploadFile = File(...),
):
    """Upload audio and run the preparer to generate a voice training dataset."""
    if not os.path.exists(PREPARER_SCRIPT_PATH):
        raise HTTPException(
            status_code=503,
            detail="Preparer script not installed. Add app/alexandria_preparer.py to enable this feature.",
        )
    if process_state["preparer"]["running"]:
        raise HTTPException(status_code=400, detail="Preparer is already running.")

    try:
        config = PreparerConfig(**json.loads(config_json))
    except Exception as e:
        raise HTTPException(status_code=422, detail=f"Invalid config: {e}")

    has_space, free_gb = check_disk_space(DATA_DIR, 2.0)
    if not has_space:
        raise HTTPException(status_code=400, detail=f"Insufficient disk space ({free_gb} GB free, 2 GB required).")

    config.audio_filename = _safe_preparer_name(config.audio_filename)
    config.output_filename = _safe_preparer_name(config.output_filename)
    audio_path = _safe_join(UPLOADS_DIR, config.audio_filename)
    output_path = _safe_join(PREPARER_OUTPUT_DIR, config.output_filename)
    async with aiofiles.open(audio_path, "wb") as f:
        while chunk := await audio_file.read(1024 * 1024):
            await f.write(chunk)

    def _run():
        state = process_state["preparer"]
        state["running"] = True
        state["logs"] = TaskLog("preparer")
        state["cancel"] = False
        state["status"] = "running"
        state["output_file"] = None
        state["process"] = None
        try:
            cmd = [sys.executable, "-u", PREPARER_SCRIPT_PATH,
                   "--audio", audio_path,
                   "--output", output_path,
                   "--lang", config.lang,
                   "--min-confidence", str(config.min_confidence),
                   "--min-snr", str(config.min_snr)]

            rc = _stream_subprocess_to_logs(cmd, BASE_DIR, state)

            if state.get("cancel"):
                state["status"] = "cancelled"
                state["logs"].append("Preparer cancelled.")
            elif rc == 0:
                state["status"] = "done"
                state["output_file"] = config.output_filename
                state["logs"].append("Preparer completed successfully.")
            else:
                state["status"] = "failed"
                state["logs"].append(f"Preparer failed (exit code {rc}).")
        finally:
            # 无论成功/异常都复位，避免 running 卡死导致后续请求一直 400
            state["running"] = False
            state["process"] = None

    background_tasks.add_task(_run)
    return {"status": "started"}


@app.post("/api/preparer/cancel")
async def preparer_cancel():
    state = process_state["preparer"]
    if not state["running"]:
        raise HTTPException(status_code=400, detail="No preparer is currently running.")
    proc = state.get("process")
    if proc:
        try:
            proc.terminate()
        except OSError:
            pass
    state["cancel"] = True
    return {"status": "cancel_requested"}


@app.get("/api/preparer/list")
async def preparer_list_outputs():
    """List completed dataset ZIP files available for download."""
    files = []
    if not os.path.exists(PREPARER_OUTPUT_DIR):
        return {"files": files}
    for fname in sorted(os.listdir(PREPARER_OUTPUT_DIR)):
        if not fname.endswith(".zip"):
            continue
        fpath = os.path.join(PREPARER_OUTPUT_DIR, fname)
        files.append({
            "filename": fname,
            "size_mb": round(os.path.getsize(fpath) / (1024 * 1024), 1),
            "modified": os.path.getmtime(fpath),
        })
    return {"files": files}


@app.get("/api/preparer/download/{filename:path}")
async def preparer_download(filename: str):
    """Download a generated dataset ZIP."""
    root = os.path.realpath(PREPARER_OUTPUT_DIR)
    file_path = os.path.realpath(os.path.join(PREPARER_OUTPUT_DIR, filename))
    if not file_path.startswith(root + os.sep) and file_path != root:
        raise HTTPException(status_code=400, detail="Invalid filename.")
    if not os.path.exists(file_path):
        raise HTTPException(status_code=404, detail="File not found.")
    return FileResponse(file_path, media_type="application/zip", filename=os.path.basename(file_path))


@app.post("/api/preparer/batch/start")
async def preparer_batch_start(request: BatchPreparerRequest, background_tasks: BackgroundTasks):
    """Process multiple audio files sequentially through the preparer script."""
    if not os.path.exists(PREPARER_SCRIPT_PATH):
        raise HTTPException(
            status_code=503,
            detail="Preparer script not installed. Add app/alexandria_preparer.py to enable this feature.",
        )
    if process_state["batch_preparer"]["running"]:
        raise HTTPException(status_code=400, detail="Batch preparer is already running.")

    for t in request.tasks:
        t.audio_filename = _safe_preparer_name(t.audio_filename)
        t.output_filename = _safe_preparer_name(t.output_filename)

    has_space, free_gb = check_disk_space(DATA_DIR, 5.0)
    if not has_space:
        raise HTTPException(status_code=400, detail=f"Insufficient disk space ({free_gb} GB free, 5 GB recommended).")

    def _run():
        state = process_state["batch_preparer"]
        state["running"] = True
        state["cancel"] = False
        state["logs"] = TaskLog("batch_preparer")
        state["logs"].append(f"Starting batch of {len(request.tasks)} tasks...")
        state["tasks"] = [{"audio": t.audio_filename, "status": "pending"} for t in request.tasks]
        state["current_task_idx"] = -1
        try:
            for i, task in enumerate(request.tasks):
                if state["cancel"]:
                    state["logs"].append("Batch cancelled.")
                    break

                state["current_task_idx"] = i
                state["tasks"][i]["status"] = "running"

                audio_path = _safe_join(UPLOADS_DIR, task.audio_filename)
                if not os.path.exists(audio_path):
                    state["logs"].append(f"[{i+1}/{len(request.tasks)}] Skipping — audio not found: {task.audio_filename}")
                    state["tasks"][i]["status"] = "failed"
                    continue

                state["logs"].append(f"--- [{i+1}/{len(request.tasks)}] {task.audio_filename} ---")
                output_path = _safe_join(
                    PREPARER_OUTPUT_DIR, task.output_filename)

                cmd = [sys.executable, "-u", PREPARER_SCRIPT_PATH,
                       "--audio", audio_path,
                       "--output", output_path,
                       "--lang", request.lang,
                       "--min-confidence", str(request.min_confidence),
                       "--min-snr", str(request.min_snr)]

                rc = _stream_subprocess_to_logs(cmd, BASE_DIR, state, log_prefix=f"[{i+1}] ")

                if state.get("cancel"):
                    state["tasks"][i]["status"] = "cancelled"
                    break
                elif rc == 0:
                    state["tasks"][i]["status"] = "done"
                    state["logs"].append(f"[{i+1}] Done: {task.audio_filename}")
                else:
                    state["tasks"][i]["status"] = "failed"
                    state["logs"].append(f"[{i+1}] Failed (exit {rc}): {task.audio_filename}")
        finally:
            state["logs"].append("Batch processing finished.")
            state["running"] = False
            state["process"] = None

    background_tasks.add_task(_run)
    return {"status": "started", "task_count": len(request.tasks)}


@app.post("/api/preparer/batch/cancel")
async def preparer_batch_cancel():
    process_state["batch_preparer"]["cancel"] = True
    return {"status": "cancel_requested"}


if __name__ == "__main__":
    import uvicorn
    host = os.environ.get("ALEXANDRIA_HOST", "127.0.0.1")
    port = int(os.environ.get("ALEXANDRIA_PORT", "4200"))
    cert = os.environ.get("ALEXANDRIA_TLS_CERT")
    key = os.environ.get("ALEXANDRIA_TLS_KEY")
    kwargs = {"access_log": False}
    if cert and key:
        kwargs.update(ssl_certfile=cert, ssl_keyfile=key)
    uvicorn.run(app, host=host, port=port, **kwargs)
