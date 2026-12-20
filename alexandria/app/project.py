import os
import json
import shutil
import subprocess
import threading
import zipfile
import io
import re
import time
import logging
from utils import atomic_json_write
from tts import (
    TTSEngine,
    combine_audio_with_pauses,
    compute_timeline,
    sanitize_filename,
    DEFAULT_PAUSE_MS,
    SAME_SPEAKER_PAUSE_MS
)
from pydub import AudioSegment
from tts_queue import QueueRunner
from media_library import qc as qc_lib
import pronunciation as pronunciation_lib

MAX_CHUNK_CHARS = 500

_TITLE_RE = re.compile(r"^[。，]第[一二三四五六七八九十百零〇两0-9]+回[。.：:]")
_DICT_FIELDS = ("dict_hit", "dict_color", "dict_count", "dict_model",
                "dict_entries", "dict_checked_at", "dict_applied",
                "dict_skipped", "dict_source")

def get_speaker(entry):
    """Get speaker from entry, checking both 'speaker' and 'type' fields."""
    return entry.get("speaker") or entry.get("type") or ""


def _is_structural_text(text):
    """Check if text is a title, chapter heading, dedication, or other structural fragment."""
    stripped = text.strip()
    if not stripped:
        return True
    # Very short and not a full sentence (no sentence-ending punctuation)
    if len(stripped) < 80 and not stripped[-1] in '.!?':
        return True
    return False


def _make_chunk(speaker, text, instruct, pause_after=None,
                chapter=None, chapter_title=None):
    """Build a chunk dict, omitting pause_after when None for clean JSON."""
    chunk = {"speaker": speaker, "text": text, "instruct": instruct}
    if chapter is not None:
        chunk["chapter"] = chapter
        chunk["chapter_title"] = chapter_title or ""
    if pause_after is not None:
        chunk["pause_after"] = pause_after
    return chunk


def group_into_chunks(script_entries, max_chars=MAX_CHUNK_CHARS):
    """Group consecutive entries by same speaker into chunks up to max_chars.

    Never merge across chapter boundaries; chapter metadata is kept on chunks.
    """
    if not script_entries:
        return []

    chunks = []
    first = script_entries[0]
    current_chapter = first.get("chapter")
    current_chapter_title = first.get("chapter_title")
    current_speaker = get_speaker(first)
    current_text = first.get("text", "")
    current_instruct = first.get("instruct", "")
    current_pause_after = first.get("pause_after")

    def flush():
        nonlocal current_text, current_pause_after
        chunks.append(_make_chunk(current_speaker, current_text, current_instruct,
                                  current_pause_after, current_chapter,
                                  current_chapter_title))
        current_text = ""
        current_pause_after = None

    for entry in script_entries[1:]:
        speaker = get_speaker(entry)
        text = entry.get("text", "")
        instruct = entry.get("instruct", "")
        chapter = entry.get("chapter")
        chapter_title = entry.get("chapter_title")

        chapter_changed = (chapter is not None and current_chapter is not None
                           and chapter != current_chapter)
        if chapter_changed:
            flush()
            current_chapter = chapter
            current_chapter_title = chapter_title
            current_speaker = speaker
            current_text = text
            current_instruct = instruct
            current_pause_after = entry.get("pause_after")
            continue

        # Don't merge structural text (titles, chapter headings, dedications)
        if (speaker == current_speaker and instruct == current_instruct
                and not _is_structural_text(current_text)
                and not _is_structural_text(text)):
            combined = current_text + " " + text
            if len(combined) <= max_chars:
                current_text = combined
                current_pause_after = entry.get("pause_after", current_pause_after)
            else:
                flush()
                current_text = text
                current_instruct = instruct
                current_pause_after = entry.get("pause_after")
        else:
            flush()
            current_speaker = speaker
            current_text = text
            current_instruct = instruct
            current_pause_after = entry.get("pause_after")

    if current_text:
        flush()

    return chunks

logger = logging.getLogger(__name__)

# 分段模型的类别别名：让某一段显式使用回名模型/字典模型
MODEL_ALIAS_TITLE = "__title__"
MODEL_ALIAS_DICT = "__dict__"

# 模型能力（与网关/前端一致）：全局模型优先时用来判断它是否支持角色音色类型
_NARRATOR_LABELS = frozenset({"NARRATOR", "NARRATION", "NARRATIVE", "旁白"})

_MODEL_VOICE_CAPS = {
    "qwen3-tts": {"preset": True, "clone": True, "design": True},
    "cosyvoice3": {"preset": False, "clone": True, "design": True},
    "indextts2": {"preset": False, "clone": True, "design": False},
    "indextts2-5": {"preset": False, "clone": True, "design": False},
    "breeze-tts": {"preset": False, "clone": True, "design": True},
    "fish-s2-pro": {"preset": False, "clone": True, "design": False},
    "gpt-sovits": {"preset": False, "clone": True, "design": False},
    "voxcpm2": {"preset": False, "clone": True, "design": True},
    "moss": {"preset": False, "clone": True, "design": False},
    "moss-vg": {"preset": False, "clone": True, "design": True},
    "moss15": {"preset": False, "clone": True, "design": False},
    "moss15-8b": {"preset": False, "clone": True, "design": False},
    "moss15-q8": {"preset": False, "clone": True, "design": False},
    "moss15-q6": {"preset": False, "clone": True, "design": False},
    "moss15-q4": {"preset": False, "clone": True, "design": False},
}


class ProjectManager:
    def __init__(self, root_dir):
        self.root_dir = root_dir
        self.script_path = os.path.join(root_dir, "annotated_script.json")
        self.chunks_path = os.path.join(root_dir, "chunks.json")
        self.voicelines_dir = os.path.join(root_dir, "voicelines")
        self.voice_config_path = os.path.join(root_dir, "voice_config.json")
        self.config_path = os.environ.get("ALEXANDRIA_CONFIG_PATH") or os.path.join(root_dir, "app", "config.json")

        # Ensure voicelines dir exists
        os.makedirs(self.voicelines_dir, exist_ok=True)

        self.engine = None
        self._chunks_lock = threading.Lock()  # Thread-safe file writes
        self._chunk_logs = {}                 # 分段运行日志（内存，不落盘）
        self._chunk_logs_lock = threading.Lock()
        self.chunk_log_sink = None            # 可选：把分段日志同步到全局运行日志
        self.data_dir = os.path.dirname(self.config_path)
        self.merge_assets_dir = os.path.join(self.data_dir, "merge_assets")
        self.chapter_audio_dir = os.path.join(self.data_dir, "chapter_audio")
        os.makedirs(self.merge_assets_dir, exist_ok=True)
        os.makedirs(self.chapter_audio_dir, exist_ok=True)

    def set_chunk_log_sink(self, sink):
        self.chunk_log_sink = sink

    def append_chunk_log(self, index, event, message="", model="", reset=False,
                         to_global=False):
        """记录分段生成日志（内存，最多保留最近 10 条）。"""
        entry = {
            "time": time.strftime("%H:%M:%S"),
            "event": str(event or ""),
            "message": str(message or ""),
            "model": str(model or ""),
        }
        with self._chunk_logs_lock:
            logs = [] if reset else list(self._chunk_logs.get(index) or [])
            logs.append(entry)
            self._chunk_logs[index] = logs[-10:]
        sink = self.chunk_log_sink
        if to_global and callable(sink):
            try:
                sink(index, dict(entry))
            except Exception:
                pass

    def chunk_logs(self, index):
        with self._chunk_logs_lock:
            return list(self._chunk_logs.get(index) or [])

    def clear_chunk_logs(self, indices=None):
        with self._chunk_logs_lock:
            if indices is None:
                self._chunk_logs.clear()
            else:
                for index in indices:
                    self._chunk_logs.pop(index, None)

    def novel_dir(self):
        """当前作品目录；root_dir 下的数据文件可能是切换作品的符号链接。"""
        try:
            return os.path.dirname(os.path.realpath(self.chunks_path))
        except OSError:
            return self.root_dir

    def is_title_chunk(self, chunk):
        return bool(_TITLE_RE.match(str((chunk or {}).get("text") or "").strip()))

    def is_narrator_chunk(self, chunk):
        """是否为旁白角色（NARRATOR/NARRATION/NARRATIVE/旁白，跟随别名）。"""
        speaker = str((chunk or {}).get("speaker") or "").strip()
        if not speaker:
            return False
        cfg = self._load_voice_config_cached()
        canonical = self._resolve_alias(speaker, cfg) or speaker
        return (speaker.upper() in _NARRATOR_LABELS
                or str(canonical).strip().upper() in _NARRATOR_LABELS)

    def _load_voice_config_cached(self):
        """读取 voice_config.json，按 mtime 缓存，供逐段路由使用。"""
        try:
            mtime = os.path.getmtime(self.voice_config_path)
        except OSError:
            return {}
        cache = getattr(self, "_voice_cfg_cache", None)
        if cache and cache[0] == mtime:
            return cache[1]
        try:
            with open(self.voice_config_path, "r", encoding="utf-8") as f:
                data = json.load(f)
        except (OSError, ValueError):
            data = {}
        if not isinstance(data, dict):
            data = {}
        self._voice_cfg_cache = (mtime, data)
        return data

    def voice_models_for(self, chunk):
        """角色级 TTS 模型列表；第一个是主模型，其余参与混音。

        兼容旧配置：没有 models 时回退到 model / tts_model。
        LoRA 的 adapter 与模型绑定，仍只取第一个模型。
        """
        speaker = str((chunk or {}).get("speaker") or "").strip()
        if not speaker:
            return []
        cfg = self._load_voice_config_cached()
        canonical = self._resolve_alias(speaker, cfg)
        entry = cfg.get(canonical) or cfg.get(speaker) or {}
        if not isinstance(entry, dict):
            return []
        voice_type = str(entry.get("type") or "")
        raw_models = entry.get("models")
        models = []
        if isinstance(raw_models, list):
            models = [str(m).strip() for m in raw_models if str(m).strip()]
        models = list(dict.fromkeys(models))
        if voice_type in ("lora", "builtin_lora"):
            # 网关 LoRA：VoxCPM2 原生 adapter 或 Qwen3-TTS PEFT adapter
            model = (models[0] if models else
                     str(entry.get("model") or entry.get("tts_model") or "").strip())
            return [model if model in ("voxcpm2", "qwen3-tts") else "voxcpm2"]
        if models:
            return models
        model = str(entry.get("model") or entry.get("tts_model") or "").strip()
        return [model] if model else []

    def _role_voice_entry(self, chunk):
        """返回分段说话人（跟随别名后）的音色配置。"""
        speaker = str((chunk or {}).get("speaker") or "").strip()
        if not speaker:
            return {}
        cfg = self._load_voice_config_cached()
        canonical = self._resolve_alias(speaker, cfg)
        entry = cfg.get(canonical) or cfg.get(speaker) or {}
        return entry if isinstance(entry, dict) else {}

    @staticmethod
    def _model_supports_voice_type(model, voice_type):
        if not model:
            return False
        caps = _MODEL_VOICE_CAPS.get(str(model).strip())
        if caps is None:
            # 未知模型：克隆默认视为支持；预置/设计保守回退角色模型
            return voice_type not in ("custom", "preset", "design")
        if voice_type in ("custom", "preset"):
            return bool(caps.get("preset"))
        if voice_type == "design":
            return bool(caps.get("design"))
        return bool(caps.get("clone", True))

    def voice_model_for(self, chunk):
        """角色级 TTS 主模型；跟随别名到最终角色。"""
        models = self.voice_models_for(chunk)
        return models[0] if models else ""

    def routing_models(self, chunk, tts_cfg=None, is_dict_hit=None):
        """按分段选择选模型列表：显式 > 回名/字典类别 > 全局 > 角色模型（特殊兜底）。

        显式选择包括具体模型，以及两个类别别名：
        - __title__：本段使用回名模型
        - __dict__：本段使用字典模型

        旁白分段：除章回（回名）和字典命中外，一律使用旁白模型，
        即使本段显式指定了具体模型也走旁白模型；未配置旁白模型时
        退回普通路由。非旁白分段：显式 > 回名/字典 > 全局/角色兜底。

        普通克隆/预置/设计优先使用全局 TTS 模型；仅当角色类型需要特殊模型
        （LoRA 与 adapter 绑定、全局模型不支持预置/设计）时回退到角色音色里
        配置的模型/models。
        """
        cfg = tts_cfg if isinstance(tts_cfg, dict) else self._load_tts_config()
        title_model = str(cfg.get("title_model") or "").strip()
        dict_model = str(cfg.get("dict_model") or "").strip()
        default = str(cfg.get("model") or "cosyvoice3").strip()
        chunk_model = str((chunk or {}).get("model") or "").strip()
        if chunk_model == MODEL_ALIAS_TITLE:
            return [title_model or default]
        if chunk_model == MODEL_ALIAS_DICT:
            return [dict_model or default]
        hit = (chunk or {}).get("dict_hit") if is_dict_hit is None else is_dict_hit
        narrator_model = str(cfg.get("narrator_model") or "").strip()
        if narrator_model and self.is_narrator_chunk(chunk):
            if self.is_title_chunk(chunk):
                return [title_model or default]
            if hit:
                return [dict_model or default]
            return [narrator_model]
        if chunk_model:
            return [chunk_model]
        if self.is_title_chunk(chunk):
            return [title_model or default]
        if hit:
            return [dict_model or default]
        entry = self._role_voice_entry(chunk)
        voice_type = str(entry.get("type") or "clone")
        role_models = self.voice_models_for(chunk)
        if voice_type in ("lora", "builtin_lora"):
            # LoRA adapter 与模型绑定，不能被全局模型覆盖
            return role_models or ([default] if default else [])
        if default and self._model_supports_voice_type(default, voice_type):
            # 全局模型优先：角色音色（参考音频/描述）保留，只换合成模型
            return [default]
        if role_models:
            # 特殊兜底：全局模型不支持该音色类型时回退角色模型
            return role_models
        return [default] if default else []

    def routing_model(self, chunk, tts_cfg=None, is_dict_hit=None):
        """主模型（单个），供徽章、分组和旧调用点使用。"""
        models = self.routing_models(chunk, tts_cfg, is_dict_hit)
        return models[0] if models else ""

    def effective_model(self, chunk, tts_cfg=None):
        return self.routing_model(chunk, tts_cfg)

    def build_render_groups(self, chunks, tts_cfg, indices):
        """按类别 + 实际模型分组，段数少的组先跑。

        返回按 (段数, 类别优先级, 模型名) 升序排列的组描述列表：
        - kind='parallel'：回名 / 字典 / 旁白 / 其他显式模型，交给并行生成
        - kind='global'：全局模型，按章节拆成 chapters，交给批量生成
        类别优先级：回名 0、字典 1、旁白 2、显式/角色 3、全局 4。
        """
        groups = {}
        default_chapters = {}
        default_model = str((tts_cfg or {}).get("model") or "").strip()
        for i in indices:
            if not (0 <= i < len(chunks or [])):
                continue
            chunk = chunks[i]
            if chunk.get("locked") or not str(chunk.get("text") or "").strip():
                continue
            models = self.routing_models(chunk, tts_cfg)
            model = models[0] if models else ""
            model_key = " + ".join(models)
            chunk_model = str(chunk.get("model") or "").strip()
            default_list = [default_model] if default_model else []
            narrator_model = str((tts_cfg or {}).get("narrator_model") or "").strip()
            is_narrator = bool(narrator_model) and self.is_narrator_chunk(chunk)
            if chunk_model == MODEL_ALIAS_TITLE or (
                    (not chunk_model or is_narrator) and self.is_title_chunk(chunk)):
                category, rank = "回名", 0
            elif chunk_model == MODEL_ALIAS_DICT or (
                    (not chunk_model or is_narrator) and chunk.get("dict_hit")):
                category, rank = "字典", 1
            elif is_narrator:
                # 旁白模型优先于本段显式模型；与全局同模型时仍归全局批处理
                if narrator_model != default_model:
                    category, rank = "旁白", 2
                else:
                    category, rank = "全局", 4
            elif chunk_model:
                category, rank = "显式", 3
            elif models and models != default_list:
                category, rank = "角色", 3
            else:
                category, rank = "全局", 4
            if category == "全局":
                default_chapters.setdefault(chunk.get("chapter"), []).append(i)
                continue
            key = (category, model_key)
            entry = groups.get(key)
            if entry is None:
                entry = {"category": category, "rank": rank,
                         "model": model_key, "ids": []}
                groups[key] = entry
            entry["ids"].append(i)

        descriptors = []
        for entry in groups.values():
            category = entry["category"]
            model = entry["model"]
            label = (f"{category}模型 {model}"
                     if category in ("回名", "字典", "旁白", "角色")
                     else f"显式模型 {model}")
            descriptors.append({
                "label": label, "ids": entry["ids"], "model": model,
                "rank": entry["rank"], "size": len(entry["ids"]),
                "kind": "parallel", "chapters": None,
            })
        if default_chapters:
            descriptors.append({
                "label": "全局模型", "ids": [], "model": None, "rank": 4,
                "size": sum(len(v) for v in default_chapters.values()),
                "kind": "global", "chapters": default_chapters,
            })
        descriptors.sort(key=lambda g: (g["size"], g["rank"], g["model"] or ""))
        return descriptors

    def clear_dict_marks(self):
        chunks = self.load_chunks()
        changed = 0
        for chunk in chunks:
            removed = False
            for key in _DICT_FIELDS:
                if key in chunk:
                    chunk.pop(key, None)
                    removed = True
            if removed:
                changed += 1
        if changed:
            self.save_chunks(chunks)
        return changed

    def get_engine(self):
        if self.engine:
            return self.engine

        # Load config
        config = {}
        if os.path.exists(self.config_path):
            try:
                with open(self.config_path, "r", encoding="utf-8") as f:
                    config = json.load(f)
            except Exception:
                pass

        try:
            self.engine = TTSEngine(config)
            print(f"TTS engine initialized (mode={self.engine.mode})")
            return self.engine
        except Exception as e:
            print(f"Failed to initialize TTS engine: {e}")
            return None

    def _load_tts_config(self):
        """Load TTS config section from config.json for pause defaults."""
        try:
            with open(self.config_path, "r", encoding="utf-8") as f:
                return json.load(f).get("tts", {})
        except Exception:
            return {}

    def _qc_config(self):
        """QC 默认值 + 全局配置 + 当前作品 config.json 覆盖。"""
        return qc_lib.load_config(self.config_path, self.root_dir)

    def load_chunks(self):
        if os.path.exists(self.chunks_path):
            try:
                with open(self.chunks_path, "r", encoding="utf-8") as f:
                    existing = json.load(f)
                needs_chapter_rebuild = (
                    existing and not any("chapter" in c for c in existing)
                    and os.path.exists(self.script_path))
                if not needs_chapter_rebuild:
                    return existing
                try:
                    with open(self.script_path, "r", encoding="utf-8") as f:
                        script_check = json.load(f)
                    if not any("chapter" in e for e in script_check):
                        return existing
                except (json.JSONDecodeError, ValueError):
                    return existing
                print("Chunks have no chapter metadata; rebuilding from script")
            except (json.JSONDecodeError, ValueError) as e:
                print(f"WARNING: chunks.json is corrupted ({e}). Regenerating from script...")
                _real = os.path.realpath(self.chunks_path) if os.path.islink(self.chunks_path) else self.chunks_path
                os.remove(_real)

        # If no chunks (or corrupted), generate from script
        if os.path.exists(self.script_path):
            try:
                with open(self.script_path, "r", encoding="utf-8") as f:
                    script = json.load(f)
            except (json.JSONDecodeError, ValueError) as e:
                print(f"WARNING: annotated_script.json is also corrupted ({e}). Starting with empty chunks.")
                return []

            chunks = group_into_chunks(script)

            # Initialize chunk status
            for i, chunk in enumerate(chunks):
                chunk["id"] = i
                chunk["status"] = "pending" # pending, generating, done, error
                chunk["audio_path"] = None

            self.save_chunks(chunks)
            return chunks

        return []

    def _resolve_alias(self, speaker, voice_config):
        """Resolve speaker aliases by following `alias_of` chain in voice_config.

        Prevent infinite loops by limiting chain length.
        Returns the canonical speaker name (string).
        """
        if not speaker:
            return speaker
        name = speaker
        seen = set()
        for _ in range(8):
            if name in seen:
                logger.warning(f"Alias cycle detected for speaker '{speaker}': chain visited {seen}")
                break
            seen.add(name)
            entry = voice_config.get(name, {})
            alias = entry.get('alias_of') or entry.get('alias')
            if not alias:
                break
            # If alias is empty or same, stop
            if not isinstance(alias, str) or alias.strip() == '' or alias == name:
                break
            # Continue resolution
            name = alias
        return name

    def save_chunks(self, chunks):
        with self._chunks_lock:
            atomic_json_write(chunks, self.chunks_path)

    def _update_chunk_fields(self, index, **fields):
        """Atomically update fields on a single chunk (thread-safe read-modify-write).

        Unlike load_chunks() + modify + save_chunks(), this holds the lock for the
        entire read-modify-write cycle, preventing concurrent threads from
        overwriting each other's updates.
        """
        with self._chunks_lock:
            if not os.path.exists(self.chunks_path):
                return None
            with open(self.chunks_path, "r", encoding="utf-8") as f:
                chunks = json.load(f)
            if not (0 <= index < len(chunks)):
                return None
            chunks[index].update(fields)
            atomic_json_write(chunks, self.chunks_path)
            return chunks[index]

    def insert_chunk(self, after_index):
        """Insert an empty chunk after the given index. Returns the new chunk list."""
        with self._chunks_lock:
            if not os.path.exists(self.chunks_path):
                return None
            with open(self.chunks_path, "r", encoding="utf-8") as f:
                chunks = json.load(f)
            if not (0 <= after_index < len(chunks)):
                return None

            # Copy speaker from the row we're splitting from
            source = chunks[after_index]
            new_chunk = {
                "id": after_index + 1,
                "speaker": source.get("speaker", "NARRATOR"),
                "text": "",
                "instruct": "",
                "status": "pending",
                "audio_path": None
            }
            if source.get("chapter") is not None:
                new_chunk["chapter"] = source.get("chapter")
                new_chunk["chapter_title"] = source.get("chapter_title", "")
            chunks.insert(after_index + 1, new_chunk)

            # Re-number all IDs
            for i, chunk in enumerate(chunks):
                chunk["id"] = i

            atomic_json_write(chunks, self.chunks_path)
            return chunks

    def delete_chunk(self, index):
        """Delete a chunk at the given index. Returns (deleted_chunk, updated_chunks) or None."""
        with self._chunks_lock:
            if not os.path.exists(self.chunks_path):
                return None
            with open(self.chunks_path, "r", encoding="utf-8") as f:
                chunks = json.load(f)
            if not (0 <= index < len(chunks)):
                return None
            if len(chunks) <= 1:
                return None  # don't allow deleting the last chunk

            deleted = chunks.pop(index)

            # Re-number all IDs
            for i, chunk in enumerate(chunks):
                chunk["id"] = i

            atomic_json_write(chunks, self.chunks_path)
            return deleted, chunks

    def restore_chunk(self, at_index, chunk_data):
        """Re-insert a chunk at a specific index. Returns the updated chunk list."""
        with self._chunks_lock:
            if not os.path.exists(self.chunks_path):
                return None
            with open(self.chunks_path, "r", encoding="utf-8") as f:
                chunks = json.load(f)

            at_index = max(0, min(at_index, len(chunks)))
            chunks.insert(at_index, chunk_data)

            # Re-number all IDs
            for i, chunk in enumerate(chunks):
                chunk["id"] = i

            atomic_json_write(chunks, self.chunks_path)
            return chunks

    def update_chunk(self, index, data):
        chunks = self.load_chunks()
        if 0 <= index < len(chunks):
            chunk = chunks[index]
            # Update fields
            if "text" in data: chunk["text"] = data["text"]
            if "instruct" in data: chunk["instruct"] = data["instruct"]
            if "speaker" in data: chunk["speaker"] = data["speaker"]

            # 分段级模型覆盖；空值表示跟随全局模型
            if "model" in data:
                model = str(data.get("model") or "").strip()
                if model:
                    chunk["model"] = model
                else:
                    chunk.pop("model", None)
                chunk["status"] = "pending"
                chunk.pop("qc", None)
                # 模型变更不清字典标记；由接口按新模型重判颜色

            # 内部状态更新（重置/重新生成）
            if "status" in data and data["status"]:
                chunk["status"] = data["status"]
            if "audio_path" in data:
                if data["audio_path"]:
                    chunk["audio_path"] = data["audio_path"]
                else:
                    chunk.pop("audio_path", None)
                    chunk.pop("qc", None)

            # 锁定：批量重新生成时跳过该分段
            if "locked" in data:
                if data["locked"]:
                    chunk["locked"] = True
                else:
                    chunk.pop("locked", None)

            # pause_after: set or clear (None removes the key)
            if "pause_after" in data:
                if data["pause_after"] is not None:
                    chunk["pause_after"] = max(0, int(data["pause_after"]))
                else:
                    chunk.pop("pause_after", None)

            # If text/instruct/speaker changed, reset status and QC (but keep old audio until regen)
            if "text" in data or "instruct" in data or "speaker" in data:
                chunk["status"] = "pending"
                chunk.pop("qc", None)
                for key in _DICT_FIELDS:
                    chunk.pop(key, None)

            self.save_chunks(chunks)
            return chunk
        return None

    def generate_chunk_audio(self, index, qc_enabled=True, cancel_check=None,
                             reset_log=True, log_to_global=False):
        chunks = self.load_chunks()
        if not (0 <= index < len(chunks)):
            return False, "Invalid chunk index"

        def log(event, message="", model="", reset=False):
            try:
                self.append_chunk_log(index, event, message, model=model,
                                      reset=reset, to_global=log_to_global)
            except Exception:
                pass

        def cancelled():
            return bool(cancel_check and cancel_check())

        def mark_cancelled():
            self._update_chunk_fields(index, status="pending", qc=None)

        if cancelled():
            mark_cancelled()
            return False, "cancelled"

        chunk = chunks[index]
        self._update_chunk_fields(index, status="generating", qc=None)
        if cancelled():
            mark_cancelled()
            return False, "cancelled"

        try:
            engine = self.get_engine()
            if not engine:
                if cancelled():
                    mark_cancelled()
                    return False, "cancelled"
                msg = "TTS engine not initialized"
                self._update_chunk_fields(
                    index, status="error",
                    qc=qc_lib.error_result("generation_failed", len(chunk.get("text") or ""), msg))
                return False, msg

            # Load voice config
            voice_config = {}
            if os.path.exists(self.voice_config_path):
                with open(self.voice_config_path, "r", encoding="utf-8") as f:
                    voice_config = json.load(f)

            speaker = chunk["speaker"]
            # Resolve aliases to canonical speaker used for TTS
            canonical_speaker = self._resolve_alias(speaker, voice_config)
            if canonical_speaker != speaker:
                print(f"Resolving alias: '{speaker}' -> '{canonical_speaker}'")
            speaker_to_use = canonical_speaker
            text = chunk["text"]
            instruct = chunk.get("instruct", "")

            print(f"Generating chunk {index}: speaker={speaker}, instruct='{instruct}', text='{text[:50]}...'")

            # Generate to temp file (unique per chunk for parallel processing)
            temp_path = os.path.join(self.root_dir, f"temp_chunk_{index}.wav")

            # Per-chunk model override (empty = use the global configured model)
            model_override = (chunk.get("model") or "").strip() or None
            if model_override:
                print(f"Chunk {index}: model override = {model_override}")

            # 发音词典：多模型时每个模型各生成一份 tts_text；网关卡只做透传/转换
            tts_cfg = self._load_tts_config()
            target_models = self.routing_models(chunk, tts_cfg)
            target_model = target_models[0] if target_models else ""
            log("开始", "后台开始执行", model=" + ".join(target_models),
                reset=reset_log)
            tts_texts = {}
            try:
                for mid in target_models:
                    pron = pronunciation_lib.apply_to_text(
                        self.data_dir, self.novel_dir(), text, mid)
                    if pron.get("applied"):
                        tts_texts[mid] = pron.get("tts_text")
                        print(f"Chunk {index}: pronunciation {mid} "
                              f"mode={pron.get('mode')} hits={pron.get('applied')} "
                              f"tts_text={str(tts_texts[mid])[:80]}")
            except Exception as e:  # noqa: BLE001
                print(f"Chunk {index}: pronunciation skipped: {e}")

            # Pass canonical speaker to the TTS engine so it uses the aliased config
            log("网关", "提交 TTS 网关", model=" + ".join(target_models))
            success = engine.generate_voice(
                text, instruct, speaker_to_use, voice_config, temp_path,
                model=target_model, tts_text=tts_texts.get(target_model),
                models=target_models, tts_texts=tts_texts or None)

            # 停止渲染后，在途请求可能刚返回；丢弃结果，不写音频/状态
            if cancelled():
                try:
                    if os.path.exists(temp_path):
                        os.remove(temp_path)
                except OSError:
                    pass
                mark_cancelled()
                log("取消", "渲染已取消，音频丢弃")
                print(f"Chunk {index}: cancelled after TTS response; audio discarded")
                return False, "cancelled"

            if success:
                # Check file size
                if not os.path.exists(temp_path) or os.path.getsize(temp_path) == 0:
                     msg = "Generated audio file is missing or empty"
                     log("失败", msg)
                     self._update_chunk_fields(
                         index, status="error",
                         qc=qc_lib.error_result("generation_failed", len(text), msg))
                     return False, msg

                print(f"Generated WAV size: {os.path.getsize(temp_path)} bytes")

                # Try to convert to mp3, fallback to wav if ffmpeg missing
                filename_base = f"voiceline_{index+1:04d}_{sanitize_filename(speaker_to_use)}"
                audio_path = None

                try:
                    segment = AudioSegment.from_wav(temp_path)

                    if len(segment) == 0:
                         msg = "Generated audio has 0 duration"
                         log("失败", msg)
                         self._update_chunk_fields(
                             index, status="error",
                             qc=qc_lib.error_result("generation_failed", len(text), msg))
                         return False, msg

                    mp3_filename = f"{filename_base}.mp3"
                    mp3_filepath = os.path.join(self.voicelines_dir, mp3_filename)

                    # This might fail if ffmpeg is missing or lacks MP3 encoder
                    segment.export(mp3_filepath, format="mp3")

                    # Validate: conda ffmpeg often lacks libmp3lame, producing
                    # a tiny (~428 byte) header-only file without raising an error
                    mp3_size = os.path.getsize(mp3_filepath) if os.path.exists(mp3_filepath) else 0
                    if mp3_size < 1024:
                        print(f"MP3 export produced invalid file ({mp3_size} bytes) — ffmpeg likely lacks MP3 encoder (libmp3lame). Falling back to WAV.")
                        os.remove(mp3_filepath)
                        raise RuntimeError("MP3 export produced invalid file")

                    audio_path = f"voicelines/{mp3_filename}"

                except Exception as e:
                    if "invalid file" not in str(e).lower():
                        print(f"MP3 conversion failed (ffmpeg missing?): {e}")
                    # Fallback: copy WAV
                    wav_filename = f"{filename_base}.wav"
                    wav_filepath = os.path.join(self.voicelines_dir, wav_filename)
                    shutil.copy(temp_path, wav_filepath)

                    audio_path = f"voicelines/{wav_filename}"

                qc_result = None
                if qc_enabled:
                    try:
                        qc_result = qc_lib.check_chunk(
                            {**chunk, "status": "done"},
                            os.path.join(self.root_dir, audio_path),
                            self._qc_config())
                    except Exception as qc_err:  # noqa: BLE001
                        print(f"QC check failed for chunk {index}: {qc_err}")
                self._update_chunk_fields(index, status="done", audio_path=audio_path,
                                          qc=qc_result)
                log("完成", audio_path)

                # Cleanup with retry (may be locked by pydub/ffmpeg on Windows)
                if os.path.exists(temp_path):
                    for attempt in range(3):
                        try:
                            os.remove(temp_path)
                            break
                        except OSError:
                            if attempt < 2:
                                time.sleep(0.1 * (attempt + 1))
                            else:
                                print(f"Warning: Could not delete temp file {temp_path}")

                return True, audio_path
            else:
                if cancelled():
                    mark_cancelled()
                    return False, "cancelled"
                msg = "Generation failed"
                log("失败", msg)
                self._update_chunk_fields(
                    index, status="error",
                    qc=qc_lib.error_result("generation_failed", len(text), msg))
                return False, msg

        except Exception as e:
            if cancelled():
                try:
                    mark_cancelled()
                except Exception:
                    pass
                return False, "cancelled"
            try:
                self._update_chunk_fields(
                    index, status="error",
                    qc=qc_lib.error_result(
                        "generation_failed", len(chunk.get("text") or ""), str(e)))
            except Exception as update_err:
                print(f"Warning: Failed to update chunk {index} status to error: {update_err}")
            log("失败", str(e))
            return False, str(e)

    def _load_pause_defaults(self):
        """Return (pause_between_speakers_ms, pause_same_speaker_ms) from config."""
        tts_cfg = self._load_tts_config()
        return (
            tts_cfg.get("pause_between_speakers_ms", DEFAULT_PAUSE_MS),
            tts_cfg.get("pause_same_speaker_ms", SAME_SPEAKER_PAUSE_MS),
        )

    def _load_chunks_with_audio(self):
        """Load chunks and pair each with its AudioSegment. Returns list of (chunk, segment)."""
        chunks = self.load_chunks()
        result = []
        for chunk in chunks:
            path = chunk.get("audio_path")
            if not path:
                continue
            full_path = os.path.join(self.root_dir, path)
            if not os.path.exists(full_path):
                continue
            try:
                segment = AudioSegment.from_file(full_path)
                result.append((chunk, segment))
            except Exception as e:
                print(f"Error loading audio segment {path}: {e}")
        return result

    def _chunk_segment(self, chunk):
        path = chunk.get("audio_path")
        if not path:
            return None
        full_path = os.path.join(self.root_dir, path)
        if not os.path.exists(full_path):
            return None
        try:
            return AudioSegment.from_file(full_path)
        except Exception as e:
            print(f"Error loading audio segment {path}: {e}")
            return None

    def _merge_chunk_group(self, items):
        """Merge [(chunk, segment)] in order using the configured pauses."""
        pause_ms, same_speaker_pause_ms = self._load_pause_defaults()
        timeline = compute_timeline(items, pause_ms, same_speaker_pause_ms)
        if not timeline:
            return None
        audio_segments = [seg for _, seg, _ in timeline]
        speakers = [chunk["speaker"] for chunk, _, _ in timeline]
        pause_overrides = [chunk.get("pause_after") for chunk, _, _ in timeline]
        voice_cfg = {}
        try:
            with open(self.voice_config_path, "r", encoding="utf-8") as f:
                voice_cfg = json.load(f)
        except (OSError, ValueError):
            voice_cfg = {}
        gains = []
        for chunk, _, _ in timeline:
            speaker = chunk.get("speaker") or "NARRATOR"
            canonical = self._resolve_alias(speaker, voice_cfg)
            cfg = voice_cfg.get(canonical) or {}
            try:
                base = float(cfg.get("gain_db") or 0)
            except (TypeError, ValueError):
                base = 0.0
            try:
                extra = float(chunk.get("auto_gain_db") or 0)
            except (TypeError, ValueError):
                extra = 0.0
            gains.append(base + extra)
        return combine_audio_with_pauses(
            audio_segments, speakers, pause_ms, same_speaker_pause_ms,
            pause_overrides, gains=gains)

    def _load_merge_asset(self, kind):
        for ext in (".mp3", ".wav", ".m4a", ".flac", ".ogg"):
            path = os.path.join(self.merge_assets_dir, kind + ext)
            if os.path.exists(path):
                try:
                    return AudioSegment.from_file(path), path
                except Exception as e:
                    print(f"Error loading {kind} asset: {e}")
                    return None, None
        return None, None

    def _concat_chapter_mp3s(self, chapters, gap_ms, output_path):
        """用 ffmpeg concat 拼接逐章 MP3；避免超长整本触发 WAV 4GB 限制。"""
        import tempfile
        with tempfile.TemporaryDirectory() as td:
            silence = None
            if gap_ms and int(gap_ms) > 0:
                silence = os.path.join(td, "silence.mp3")
                subprocess.run([
                    "ffmpeg", "-y", "-v", "error", "-f", "lavfi",
                    "-i", "anullsrc=r=48000:cl=stereo",
                    "-t", str(int(gap_ms) / 1000.0), "-q:a", "9", silence
                ], check=True)
            lines = []
            for i, item in enumerate(chapters):
                if i and silence:
                    lines.append(f"file {silence}")
                lines.append("file " + os.path.join(
                    self.chapter_audio_dir, item["filename"]))
            list_path = os.path.join(td, "concat.txt")
            with open(list_path, "w", encoding="utf-8") as f:
                f.write("\n".join(lines) + "\n")
            subprocess.run([
                "ffmpeg", "-y", "-v", "error", "-f", "concat", "-safe", "0",
                "-i", list_path, "-c", "copy", output_path
            ], check=True)

    def _export_combined_pydub(self, chapter_segments, chapter_gap_ms,
                               include_intro, include_outro, output_path):
        combined = None
        for key, audio in chapter_segments:
            if combined is None:
                combined = audio
            else:
                if chapter_gap_ms and chapter_gap_ms > 0:
                    combined += AudioSegment.silent(
                        duration=int(chapter_gap_ms),
                        frame_rate=combined.frame_rate)
                combined += audio
        if combined is None:
            raise RuntimeError("没有可合并的音频")
        if include_intro:
            intro, _ = self._load_merge_asset("intro")
            if intro is not None:
                combined = self._fit_audio(intro, combined) + combined
        if include_outro:
            outro, _ = self._load_merge_asset("outro")
            if outro is not None:
                combined = combined + self._fit_audio(outro, combined)
        combined.export(output_path, format="mp3")

    @staticmethod
    def _fit_audio(segment, reference):
        if segment is None or reference is None:
            return segment
        return (segment.set_frame_rate(reference.frame_rate)
                .set_channels(reference.channels)
                .set_sample_width(reference.sample_width))

    @staticmethod
    def _chapter_audio_filename(title, index):
        title = (title or "").strip()
        if title.startswith("前言"):
            return "前言.mp3"
        m = re.match(r"^(第[一二三四五六七八九十百千万零〇两0-9]+回)", title)
        if m:
            return m.group(1) + ".mp3"
        safe = re.sub(r'[\\/:*?"<>|]', "_", title)[:40].strip()
        return (safe or f"chapter_{index}") + ".mp3"

    def merge_audio(self, chapters=None, include_intro=False,
                    include_outro=False, per_chapter=True,
                    chapter_gap_ms=1000, progress_callback=None):
        """Merge rendered chunks, optionally per chapter with intro/outro.

        Returns (success, result) where result is a message string or dict.
        """
        chunks = self.load_chunks()
        wanted = None
        if chapters is not None:
            wanted = {int(x) for x in chapters}
            chunks = [c for c in chunks
                      if c.get("chapter") is not None
                      and int(c.get("chapter")) in wanted]
            if not chunks:
                return False, "没有选中章节的音频分段"

        chapter_order = []
        grouped = {}
        for chunk in chunks:
            key = chunk.get("chapter")
            if key not in grouped:
                grouped[key] = []
                chapter_order.append(key)
            grouped[key].append(chunk)

        total_chunks = len(chunks)
        chapter_count = len(chapter_order)
        total_work = max(1, total_chunks + chapter_count + 1)
        done_work = 0
        last_logged = 0
        log_step = max(1, total_work // 50)

        def tick(phase):
            nonlocal done_work, last_logged
            done_work += 1
            if progress_callback and (done_work == total_work or done_work - last_logged >= log_step):
                last_logged = done_work
                try:
                    progress_callback(done_work, total_work, phase)
                except Exception:
                    pass

        # Load audio; chapters with missing segments cannot be merged
        prepared = {}
        incomplete = []
        loaded_chunks = 0
        for key in chapter_order:
            items = []
            missing = False
            for chunk in grouped[key]:
                segment = self._chunk_segment(chunk)
                loaded_chunks += 1
                if segment is None:
                    missing = True
                else:
                    items.append((chunk, segment))
                tick(f"读取分段 {loaded_chunks}/{total_chunks}")
            if missing:
                incomplete.append(key)
            prepared[key] = items

        if wanted is not None and incomplete:
            names = ", ".join(str(k) for k in incomplete if k is not None)
            return False, f"以下章节还有未渲染的分段：{names}"

        merged_chapters = []
        chapter_segments = []
        for chapter_index, key in enumerate(chapter_order, start=1):
            items = prepared.get(key) or []
            if not items or key in incomplete:
                tick(f"合并章节 {chapter_index}/{chapter_count}")
                continue
            audio = self._merge_chunk_group(items)
            if audio is None:
                tick(f"合并章节 {chapter_index}/{chapter_count}")
                continue
            chapter_segments.append((key, audio))
            tick(f"合并章节 {chapter_index}/{chapter_count}")
            if per_chapter:
                title = next((c.get("chapter_title") for c in grouped[key]
                              if c.get("chapter_title")), "") or f"chapter_{key}"
                idx = key if key is not None else 0
                filename = self._chapter_audio_filename(title, idx)
                path = os.path.join(self.chapter_audio_dir, filename)
                audio.export(path, format="mp3")
                merged_chapters.append({
                    "chapter": idx, "title": title,
                    "filename": filename, "duration_sec": round(len(audio) / 1000, 2),
                })

        if not chapter_segments:
            return False, "没有可合并的音频"

        output_filename = "cloned_audiobook.mp3"
        output_path = os.path.join(self.root_dir, output_filename)
        tick("写出整本")

        if per_chapter and not include_intro and not include_outro and merged_chapters:
            # 逐章 MP3 已生成；用 ffmpeg concat 直接拼整本，避免 pydub
            # 在内存里拼 6 小时音频触发 WAV 4GB 上限。
            try:
                self._concat_chapter_mp3s(merged_chapters, chapter_gap_ms, output_path)
            except Exception as e:
                print(f"FFmpeg concat failed: {e}; falling back to pydub")
                self._export_combined_pydub(chapter_segments, chapter_gap_ms,
                                            include_intro, include_outro, output_path)
        else:
            self._export_combined_pydub(chapter_segments, chapter_gap_ms,
                                        include_intro, include_outro, output_path)

        manifest_path = os.path.join(self.chapter_audio_dir, "manifest.json")
        try:
            old_manifest = json.load(open(manifest_path, encoding="utf-8"))
        except (OSError, ValueError):
            old_manifest = {}
        chapter_map = {}
        for item in (old_manifest.get("chapters") or []):
            try:
                chapter_map[int(item.get("chapter"))] = item
            except (TypeError, ValueError):
                pass
        for item in merged_chapters:
            chapter_map[int(item.get("chapter"))] = item
        manifest = {
            "output": output_filename,
            "chapters": [chapter_map[k] for k in sorted(chapter_map)],
            "skipped_chapters": sorted({k for k in incomplete if k is not None}),
            "per_chapter": bool(per_chapter),
            "include_intro": bool(include_intro),
            "include_outro": bool(include_outro),
            "chapter_gap_ms": int(chapter_gap_ms),
        }
        atomic_json_write(manifest, manifest_path)
        return True, manifest

    def export_audacity(self):
        """Export project as an Audacity-compatible zip with per-speaker WAV tracks,
        a LOF file for auto-import, and a labels file for chunk annotations."""
        chunks_with_audio = self._load_chunks_with_audio()
        if not chunks_with_audio:
            return False, "No audio segments found"

        # Phase 1 — Compute timeline
        pause_ms, same_speaker_pause_ms = self._load_pause_defaults()
        timeline = compute_timeline(chunks_with_audio, pause_ms, same_speaker_pause_ms)

        if not timeline:
            return False, "No audio segments found"

        # Total duration = last chunk's start + its length
        last_chunk, last_seg, last_start = timeline[-1]
        total_duration_ms = last_start + len(last_seg)

        # Phase 2 — Build per-speaker WAV tracks
        speakers_ordered = []
        seen = set()
        for chunk, segment, start_ms in timeline:
            if chunk["speaker"] not in seen:
                speakers_ordered.append(chunk["speaker"])
                seen.add(chunk["speaker"])

        speaker_tracks = {}
        for speaker in speakers_ordered:
            track_cursor = 0
            track = AudioSegment.empty()

            for chunk, segment, start_ms in timeline:
                if chunk["speaker"] != speaker:
                    continue
                # Insert silence gap from current track position to this chunk's start
                gap = start_ms - track_cursor
                if gap > 0:
                    track += AudioSegment.silent(duration=gap)
                track += segment
                track_cursor = start_ms + len(segment)

            # Pad to total duration so all tracks are equal length
            remaining = total_duration_ms - track_cursor
            if remaining > 0:
                track += AudioSegment.silent(duration=remaining)

            speaker_tracks[speaker] = track

        # Phase 3 — Build LOF and labels content
        lof_lines = []
        for speaker in speakers_ordered:
            safe_name = sanitize_filename(speaker)
            lof_lines.append(f'file "{safe_name}.wav"')
        lof_content = "\n".join(lof_lines) + "\n"

        label_lines = []
        for chunk, segment, start_ms in timeline:
            start_sec = start_ms / 1000.0
            end_sec = (start_ms + len(segment)) / 1000.0
            text_preview = chunk.get("text", "")[:80]
            label = f"[{chunk['speaker']}] {text_preview}"
            label_lines.append(f"{start_sec:.6f}\t{end_sec:.6f}\t{label}")
        labels_content = "\n".join(label_lines) + "\n"

        # Phase 4 — Zip everything
        zip_path = os.path.join(self.root_dir, "audacity_export.zip")
        with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED) as zf:
            zf.writestr("project.lof", lof_content)
            zf.writestr("labels.txt", labels_content)

            for speaker in speakers_ordered:
                safe_name = sanitize_filename(speaker)
                wav_buffer = io.BytesIO()
                speaker_tracks[speaker].export(wav_buffer, format="wav")
                zf.writestr(f"{safe_name}.wav", wav_buffer.getvalue())

        return True, zip_path

    def merge_m4b(self, per_chunk_chapters=False, metadata=None):
        """Merge audio chunks into an M4B audiobook with chapter markers.

        Args:
            per_chunk_chapters: If True, each chunk is a chapter. If False,
                detect chapter headings and group chunks into sections.
            metadata: Optional dict with keys: title, author, narrator, year,
                description, cover_path (absolute path to cover image).

        Returns:
            tuple: (success: bool, message: str)
        """
        metadata = metadata or {}
        chunks_with_audio = self._load_chunks_with_audio()
        if not chunks_with_audio:
            return False, "No audio segments found"

        # Phase 1 — Compute timeline
        pause_ms, same_speaker_pause_ms = self._load_pause_defaults()
        timeline = compute_timeline(chunks_with_audio, pause_ms, same_speaker_pause_ms)

        if not timeline:
            return False, "No audio segments found"

        # Phase 2 — Build chapters
        chapters = self._build_m4b_chapters(timeline, per_chunk_chapters)
        print(f"  M4B: {len(chapters)} chapters")

        # Phase 3 — Combine audio and export to temp WAV
        audio_segments = [seg for _, seg, _ in timeline]
        speakers = [chunk["speaker"] for chunk, _, _ in timeline]
        pause_overrides = [chunk.get("pause_after") for chunk, _, _ in timeline]
        voice_cfg = {}
        try:
            with open(self.voice_config_path, "r", encoding="utf-8") as f:
                voice_cfg = json.load(f)
        except (OSError, ValueError):
            voice_cfg = {}
        gains = []
        for chunk, _, _ in timeline:
            canonical = self._resolve_alias(chunk.get("speaker") or "NARRATOR", voice_cfg)
            cfg = voice_cfg.get(canonical) or {}
            try:
                base = float(cfg.get("gain_db") or 0)
            except (TypeError, ValueError):
                base = 0.0
            try:
                extra = float(chunk.get("auto_gain_db") or 0)
            except (TypeError, ValueError):
                extra = 0.0
            gains.append(base + extra)
        final_audio = combine_audio_with_pauses(
            audio_segments, speakers, pause_ms, same_speaker_pause_ms, pause_overrides,
            gains=gains
        )

        temp_wav = os.path.join(self.root_dir, "temp_m4b_combined.wav")
        meta_path = os.path.join(self.root_dir, "temp_m4b_meta.txt")
        output_path = os.path.join(self.root_dir, "audiobook.m4b")

        try:
            final_audio.export(temp_wav, format="wav")

            # Phase 4 — Write FFmpeg metadata file with book metadata
            meta_lines = [";FFMETADATA1"]
            meta_lines.append(f"title={self._escape_ffmeta(metadata.get('title') or 'Audiobook')}")
            meta_lines.append(f"artist={self._escape_ffmeta(metadata.get('author') or '')}")
            meta_lines.append(f"album_artist={self._escape_ffmeta(metadata.get('narrator') or '')}")
            meta_lines.append(f"date={self._escape_ffmeta(metadata.get('year') or '')}")
            meta_lines.append(f"comment={self._escape_ffmeta(metadata.get('description') or '')}")
            meta_lines.append("genre=Audiobook")
            meta_lines.append("")
            for title, start_ms, end_ms in chapters:
                safe_title = self._escape_ffmeta(title)
                meta_lines.append("[CHAPTER]")
                meta_lines.append("TIMEBASE=1/1000")
                meta_lines.append(f"START={start_ms}")
                meta_lines.append(f"END={end_ms}")
                meta_lines.append(f"title={safe_title}")
                meta_lines.append("")

            with open(meta_path, "w", encoding="utf-8") as f:
                f.write("\n".join(meta_lines))

            # Phase 5 — FFmpeg: WAV + chapters → M4B (AAC)
            cover_path = metadata.get("cover_path") or ""
            has_cover = cover_path and os.path.exists(cover_path)

            cmd = ["ffmpeg", "-y", "-i", temp_wav]
            if has_cover:
                cmd += ["-i", cover_path]
            cmd += ["-i", meta_path, "-map_metadata", "2" if has_cover else "1"]
            # Map audio stream
            cmd += ["-map", "0:a"]
            if has_cover:
                # Map cover as attached picture
                cmd += ["-map", "1:v", "-c:v", "copy", "-disposition:v:0", "attached_pic"]
            cmd += [
                "-c:a", "aac",
                "-b:a", "128k",
                "-movflags", "+faststart",
                output_path
            ]
            result = subprocess.run(cmd, capture_output=True, text=True, timeout=600)
            if result.returncode != 0:
                print(f"FFmpeg stderr: {result.stderr[-500:]}")
                return False, f"FFmpeg failed (exit {result.returncode})"

        finally:
            for tmp in [temp_wav, meta_path]:
                if os.path.exists(tmp):
                    try:
                        os.remove(tmp)
                    except OSError:
                        pass

        return True, "audiobook.m4b"

    @staticmethod
    def _escape_ffmeta(text):
        """Escape special characters for FFmpeg metadata format."""
        text = text.replace("\\", "\\\\")
        text = text.replace("=", "\\=")
        text = text.replace(";", "\\;")
        text = text.replace("#", "\\#")
        text = text.replace("\n", " ")
        return text

    # Regex for detecting chapter/section headings in chunk text
    _HEADING_RE = re.compile(
        r'^(chapter|part|book|volume|prologue|epilogue|introduction|conclusion|act|section)\b',
        re.IGNORECASE
    )

    def _build_m4b_chapters(self, timeline, per_chunk_chapters):
        """Build chapter list from timeline entries.

        Returns:
            list of (title, start_ms, end_ms) tuples
        """
        if per_chunk_chapters:
            chapters = []
            for chunk, segment, start_ms in timeline:
                end_ms = start_ms + len(segment)
                text_preview = chunk.get("text", "")[:80]
                title = f"[{chunk['speaker']}] {text_preview}"
                chapters.append((title, start_ms, end_ms))
            return chapters

        # Smart grouping: detect chapter headings
        heading_indices = []
        for i, (chunk, segment, start_ms) in enumerate(timeline):
            text = chunk.get("text", "").strip()
            # Short structural text (likely a heading) or starts with heading keyword
            if self._HEADING_RE.match(text):
                heading_indices.append(i)
            elif len(text) < 80 and '"' not in text and text and self._HEADING_RE.search(text):
                heading_indices.append(i)

        # If no headings detected, fall back to per-chunk
        if not heading_indices:
            print("  M4B: No chapter headings detected, falling back to per-chunk chapters")
            return self._build_m4b_chapters(timeline, per_chunk_chapters=True)

        chapters = []

        # Pre-heading chunks → "Introduction"
        if heading_indices[0] > 0:
            start_ms = timeline[0][2]
            last_before = heading_indices[0] - 1
            end_ms = timeline[last_before][2] + len(timeline[last_before][1])
            chapters.append(("Introduction", start_ms, end_ms))

        # Each heading starts a chapter that runs until the next heading
        for idx, head_i in enumerate(heading_indices):
            title = timeline[head_i][0].get("text", "").strip()
            # Truncate long titles
            if len(title) > 120:
                title = title[:117] + "..."

            start_ms = timeline[head_i][2]

            # End = start of next heading, or end of last chunk
            if idx + 1 < len(heading_indices):
                next_head_i = heading_indices[idx + 1]
                last_in_group = next_head_i - 1
            else:
                last_in_group = len(timeline) - 1

            end_ms = timeline[last_in_group][2] + len(timeline[last_in_group][1])
            chapters.append((title, start_ms, end_ms))

        return chapters

    def generate_chunks_parallel(self, indices, max_workers=2, progress_callback=None,
                                  cancel_check=None, qc_enabled=True):
        """Generate multiple chunks in parallel using ThreadPoolExecutor.

        Uses individual TTS API calls with per-speaker voice settings.

        Args:
            indices: List of chunk indices to generate
            max_workers: Number of concurrent TTS workers
            progress_callback: Optional callback(completed, failed, total) for progress updates
            cancel_check: Optional callable returning True when cancellation is requested

        Returns:
            dict with 'completed', 'failed', and 'cancelled' keys
        """
        results = {"completed": [], "failed": [], "cancelled": 0}

        # Filter out empty-text and locked chunks
        chunks = self.load_chunks()
        if chunks:
            before = len(indices)
            indices = [i for i in indices if 0 <= i < len(chunks)
                       and chunks[i].get("text", "").strip()
                       and not chunks[i].get("locked")]
            if len(indices) != before:
                print(f"Skipped {before - len(indices)} locked/empty chunks")

        total = len(indices)

        if total == 0:
            return results

        print(f"Starting parallel generation of {total} chunks with {max_workers} workers...")

        # 与全量渲染一致：按类别 + 实际模型归组，段数少的组先跑；
        # 网关同一时间只驻留一个模型，同组内并行、组间串行。
        tts_cfg = self._load_tts_config()
        descriptors = self.build_render_groups(chunks, tts_cfg, indices)
        if descriptors:
            print("Model group order: " + " -> ".join(
                f"{g['label']}({g['size']})" for g in descriptors))

        cancelled = False
        for group_desc in descriptors:
            if cancelled:
                break
            if group_desc.get("kind") == "global":
                group_ids = [i for ch in (group_desc.get("chapters") or {}).values()
                             for i in ch]
                group_label = group_desc.get("label") or "全局模型"
            else:
                group_ids = list(group_desc.get("ids") or [])
                group_label = (group_desc.get("label")
                               or group_desc.get("model") or "")
            if not group_ids:
                continue
            print(f"Model group '{group_label}': {len(group_ids)} chunks")

            def task(idx):
                ok, err = self.generate_chunk_audio(idx, qc_enabled, cancel_check)
                return (idx, bool(ok), err or "")

            def on_result(res):
                idx, ok, err = res
                if ok:
                    results["completed"].append(idx)
                    print(f"Chunk {idx} completed: {err}")
                elif err == "cancelled":
                    # 在途请求被丢弃；最终按 indices 里未完成的数量计入 cancelled
                    print(f"Chunk {idx} cancelled")
                else:
                    results["failed"].append((idx, err))
                    print(f"Chunk {idx} failed: {err}")
                if progress_callback and err != "cancelled":
                    progress_callback(len(results["completed"]),
                                      len(results["failed"]), total)

            # 滚动队列：取消时主循环 0.2s 内返回，不等在途 TTS 请求；
            # 在途线程是 daemon，返回后由 generate_chunk_audio 自行丢弃结果。
            QueueRunner(group_ids, task, concurrency=max_workers).run(
                cancel_check=cancel_check, on_result=on_result)

            if cancel_check and cancel_check():
                cancelled = True
                print("[CANCEL] Cancellation requested — stopping parallel generation")
                break

        # Reset remaining "generating" chunks to "pending"
        if cancelled:
            done_indices = set(results["completed"]) | {idx for idx, _ in results["failed"]}
            chunks = self.load_chunks()
            if chunks:
                for idx in indices:
                    if (idx not in done_indices and 0 <= idx < len(chunks)
                            and chunks[idx].get("status") == "generating"):
                        chunks[idx]["status"] = "pending"
                self.save_chunks(chunks)
            results["cancelled"] = max(0, total - len(done_indices))

        print(f"Parallel generation complete: {len(results['completed'])} succeeded, "
              f"{len(results['failed'])} failed, {results['cancelled']} cancelled")
        return results

    def _group_indices_by_voice_type(self, indices, chunks, voice_config):
        """Reorder indices so chunks with the same voice type are contiguous.

        Grouping key matches how tts.py routes batches:
        - "custom" for custom voices (all batched together)
        - "clone:{speaker}" for clone voices (batched per speaker)
        - "lora:{adapter}" for LoRA voices (batched per adapter)
        - "design" for voice design (always sequential)

        Within each group, original order is preserved.
        """
        from collections import OrderedDict
        groups = OrderedDict()

        for idx in indices:
            if not (0 <= idx < len(chunks)):
                groups.setdefault("custom", []).append(idx)
                continue
            speaker = chunks[idx].get("speaker", "")
            # Resolve alias before grouping so alias groups collate with their canonical speaker
            canonical = self._resolve_alias(speaker, voice_config)
            voice_data = voice_config.get(canonical, {})
            voice_type = voice_data.get("type", "clone")

            if voice_type == "clone":
                key = f"clone:{canonical}"
            elif voice_type in ("lora", "builtin_lora"):
                adapter_id = voice_data.get("adapter_id", "")
                key = f"lora:{adapter_id}"
            elif voice_type == "design":
                key = "design"
            else:
                key = "custom"

            groups.setdefault(key, []).append(idx)

        reordered = []
        for key, group_indices in groups.items():
            print(f"  Voice group '{key}': {len(group_indices)} chunks")
            reordered.extend(group_indices)

        return reordered

    def _generate_chunks_queue(self, indices, concurrency, progress_callback=None,
                               cancel_check=None, qc_enabled=True):
        """滚动队列渲染：固定并发，完成一条立刻补位。"""
        results = {"completed": [], "failed": [], "cancelled": 0}
        total = len(indices)
        if total == 0:
            return results

        def task(index):
            ok, err = self.generate_chunk_audio(index, qc_enabled=qc_enabled,
                                                cancel_check=cancel_check)
            return (index, bool(ok), err or "")

        def on_result(result):
            index, ok, err = result
            if ok:
                results["completed"].append(index)
            elif err == "cancelled":
                # 在途请求被丢弃；最终按 indices 里未完成的数量计入 cancelled
                pass
            else:
                results["failed"].append((index, err))
            if progress_callback and err != "cancelled":
                progress_callback(len(results["completed"]),
                                  len(results["failed"]), total)

        QueueRunner(indices, task, concurrency=concurrency).run(
            cancel_check=cancel_check, on_result=on_result)

        if cancel_check and cancel_check():
            done = set(results["completed"]) | {i for i, _ in results["failed"]}
            chunks = self.load_chunks()
            changed = 0
            if chunks:
                for idx in indices:
                    if (idx not in done and 0 <= idx < len(chunks)
                            and chunks[idx].get("status") == "generating"):
                        chunks[idx]["status"] = "pending"
                        changed += 1
                if changed:
                    self.save_chunks(chunks)
            results["cancelled"] = total - len(done)
        return results

    def generate_chunks_batch(self, indices, batch_seed=-1, batch_size=4, progress_callback=None,
                               batch_group_by_type=False, cancel_check=None, qc_enabled=True):
        """Generate multiple chunks using batch TTS API with a single seed.

        Args:
            indices: List of chunk indices to generate
            batch_seed: Single seed for all generations (-1 for random)
            batch_size: Number of chunks per batch request
            progress_callback: Optional callback(completed, failed, total) for progress updates
            batch_group_by_type: Group indices by voice type before batching for
                GPU efficiency. When False, indices are batched in sequential order.
            cancel_check: Optional callable returning True when cancellation is requested

        Returns:
            dict with 'completed', 'failed', and 'cancelled' keys
        """
        results = {"completed": [], "failed": [], "cancelled": 0}

        # Load chunks and voice config
        chunks = self.load_chunks()

        # Filter out empty-text and locked chunks
        if chunks:
            before = len(indices)
            indices = [i for i in indices if 0 <= i < len(chunks)
                       and chunks[i].get("text", "").strip()
                       and not chunks[i].get("locked")]
            if len(indices) != before:
                print(f"Skipped {before - len(indices)} locked/empty chunks")

        total = len(indices)

        if total == 0:
            return results

        # 有分段实际模型不同于全局模型（回名/字典/手动覆盖）：
        # 批处理无法按模型拆批，退回按模型分组的并行生成。
        tts_cfg = self._load_tts_config()
        default_model = str(tts_cfg.get("model") or "cosyvoice3").strip()
        if chunks and any(self.routing_models(chunks[i], tts_cfg) != [default_model]
                          for i in indices if 0 <= i < len(chunks)):
            print("Effective model overrides present; using grouped parallel generation")
            return self.generate_chunks_parallel(
                indices, max_workers=max(1, int(batch_size or 4)),
                progress_callback=progress_callback, cancel_check=cancel_check,
                qc_enabled=qc_enabled)

        print(f"Starting batch generation of {total} chunks (batch_size={batch_size}, seed={batch_seed}, "
              f"group_by_type={batch_group_by_type})...")
        voice_config = {}
        if os.path.exists(self.voice_config_path):
            with open(self.voice_config_path, "r", encoding="utf-8") as f:
                voice_config = json.load(f)

        # Get TTS engine
        engine = self.get_engine()
        if not engine:
            for idx in indices:
                results["failed"].append((idx, "TTS engine not initialized"))
                if 0 <= idx < len(chunks):
                    chunks[idx]["status"] = "error"
                    chunks[idx]["qc"] = qc_lib.error_result(
                        "generation_failed",
                        len(str(chunks[idx].get("text") or "")),
                        "TTS engine not initialized")
            self.save_chunks(chunks)
            return results

        # Mark all chunks as generating
        for idx in indices:
            if 0 <= idx < len(chunks):
                chunks[idx]["status"] = "generating"
                chunks[idx]["qc"] = None
        self.save_chunks(chunks)

        # 网关模式使用滚动队列：固定并发，完成一条立刻补位，避免批次屏障
        if engine.mode == "gateway":
            return self._generate_chunks_queue(
                indices, batch_size, progress_callback, cancel_check,
                qc_enabled=qc_enabled)

        # Optionally reorder indices so same voice-type chunks are contiguous.
        # This produces larger homogeneous batches (e.g. all custom voices
        # together) instead of fragmenting each batch across voice types.
        if batch_group_by_type:
            indices = self._group_indices_by_voice_type(indices, chunks, voice_config)

        # Split indices into batches
        batches = [indices[i:i + batch_size] for i in range(0, len(indices), batch_size)]
        print(f"Processing {len(batches)} batches...")

        cancelled = False
        for batch_num, batch_indices in enumerate(batches):
            if cancel_check and cancel_check():
                cancelled = True
                print(f"[CANCEL] Cancellation requested before batch {batch_num + 1}")
                break

            print(f"Batch {batch_num + 1}/{len(batches)}: {len(batch_indices)} chunks")

            # Build batch request data
            batch_chunks = []
            for idx in batch_indices:
                if 0 <= idx < len(chunks):
                    chunk = chunks[idx]
                    # Resolve aliases so batch uses canonical speaker config
                    speaker = chunk.get("speaker", "")
                    canonical = self._resolve_alias(speaker, voice_config)
                    batch_chunks.append({
                        "index": idx,
                        "text": chunk.get("text", ""),
                        "instruct": chunk.get("instruct", ""),
                        "speaker": canonical
                    })

            # Call batch TTS with single seed
            batch_results = engine.generate_batch(batch_chunks, voice_config, self.root_dir, batch_seed)
            if (not batch_results.get("completed")
                    and not batch_results.get("failed")):
                results.setdefault("errors", []).append(
                    f"批次 {batch_num + 1} 没有返回任何结果，已中止")
                print(f"Batch {batch_num + 1}: empty result, aborting")
                break

            # Process completed chunks - convert to MP3 and update status
            chunks = self.load_chunks()  # Reload for each batch
            if not chunks:
                results.setdefault("errors", []).append(
                    "分段列表在渲染过程中变为空，已中止")
                print("Chunks became empty during batch generation, aborting")
                break

            for idx in batch_results["completed"]:
                if not (0 <= idx < len(chunks)):
                    print(f"Chunk {idx} skipped: index out of range (chunks changed during generation?)")
                    results["failed"].append((idx, "Index out of range after reload"))
                    continue

                temp_path = os.path.join(self.root_dir, f"temp_batch_{idx}.wav")

                if not os.path.exists(temp_path):
                    msg = "Temp audio file not found"
                    results["failed"].append((idx, msg))
                    chunks[idx]["status"] = "error"
                    chunks[idx]["qc"] = qc_lib.error_result(
                        "generation_failed", len(str(chunks[idx].get("text") or "")), msg)
                    continue

                try:
                    chunk = chunks[idx]
                    speaker = chunk.get("speaker", "unknown")
                    filename_base = f"voiceline_{idx+1:04d}_{sanitize_filename(speaker)}"

                    try:
                        segment = AudioSegment.from_file(temp_path)
                        if len(segment) == 0:
                            msg = "Audio has 0 duration"
                            results["failed"].append((idx, msg))
                            chunks[idx]["status"] = "error"
                            chunks[idx]["qc"] = qc_lib.error_result(
                                "generation_failed",
                                len(str(chunks[idx].get("text") or "")), msg)
                            continue

                        mp3_filename = f"{filename_base}.mp3"
                        mp3_filepath = os.path.join(self.voicelines_dir, mp3_filename)
                        segment.export(mp3_filepath, format="mp3")

                        # Validate: conda ffmpeg often lacks libmp3lame, producing
                        # a tiny (~428 byte) header-only file without raising an error
                        mp3_size = os.path.getsize(mp3_filepath) if os.path.exists(mp3_filepath) else 0
                        if mp3_size < 1024:
                            print(f"MP3 export produced invalid file ({mp3_size} bytes) for chunk {idx} — ffmpeg likely lacks MP3 encoder (libmp3lame). Falling back to WAV.")
                            os.remove(mp3_filepath)
                            raise RuntimeError("MP3 export produced invalid file")

                        chunks[idx]["audio_path"] = f"voicelines/{mp3_filename}"

                    except Exception as e:
                        if "invalid file" not in str(e).lower():
                            print(f"MP3 conversion failed for chunk {idx}: {e}")
                        wav_filename = f"{filename_base}.wav"
                        wav_filepath = os.path.join(self.voicelines_dir, wav_filename)
                        shutil.copy(temp_path, wav_filepath)
                        chunks[idx]["audio_path"] = f"voicelines/{wav_filename}"

                    if qc_enabled:
                        try:
                            chunks[idx]["qc"] = qc_lib.check_chunk(
                                {**chunk, "status": "done"},
                                os.path.join(self.root_dir, chunks[idx]["audio_path"]),
                                self._qc_config())
                        except Exception as qc_err:  # noqa: BLE001
                            print(f"QC check failed for chunk {idx}: {qc_err}")
                    else:
                        chunks[idx]["qc"] = None
                    chunks[idx]["status"] = "done"
                    results["completed"].append(idx)
                    print(f"Chunk {idx} completed: {chunks[idx]['audio_path']}")

                    if os.path.exists(temp_path):
                        for attempt in range(3):
                            try:
                                os.remove(temp_path)
                                break
                            except OSError:
                                if attempt < 2:
                                    time.sleep(0.1 * (attempt + 1))
                                else:
                                    print(f"Warning: Could not delete temp file {temp_path}")

                except Exception as e:
                    print(f"Error processing chunk {idx}: {e}")
                    results["failed"].append((idx, str(e)))
                    chunks[idx]["status"] = "error"
                    chunks[idx]["qc"] = qc_lib.error_result(
                        "generation_failed",
                        len(str(chunks[idx].get("text") or "")), str(e))

            for idx, error in batch_results["failed"]:
                if 0 <= idx < len(chunks):
                    chunks[idx]["status"] = "error"
                    chunks[idx]["qc"] = qc_lib.error_result(
                        "generation_failed",
                        len(str(chunks[idx].get("text") or "")), str(error))
                results["failed"].append((idx, error))

            self.save_chunks(chunks)

            if progress_callback:
                progress_callback(len(results["completed"]), len(results["failed"]), total)

        # Reset remaining "generating" chunks to "pending" on cancel or completion
        done_indices = set(results["completed"]) | {idx for idx, _ in results["failed"]}
        chunks = self.load_chunks()
        if chunks:
            for idx in indices:
                if idx not in done_indices and 0 <= idx < len(chunks) and chunks[idx].get("status") == "generating":
                    chunks[idx]["status"] = "pending"
                    results["cancelled"] += 1
            if results["cancelled"]:
                self.save_chunks(chunks)

        print(f"Batch generation complete: {len(results['completed'])} succeeded, "
              f"{len(results['failed'])} failed, {results['cancelled']} cancelled")
        return results
