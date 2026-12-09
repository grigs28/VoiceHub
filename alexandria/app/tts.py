import os
import re
import json
import hashlib
import tempfile
import threading
import shutil
import time
import uuid
import zipfile
import requests
import numpy as np
import soundfile as sf
from pydub import AudioSegment

DEFAULT_PAUSE_MS = 500  # Pause between different speakers
SAME_SPEAKER_PAUSE_MS = 250  # Shorter pause for same speaker continuing


def sanitize_filename(name):
    """Make a string safe for use in filenames"""
    name = re.sub(r'[^\w\-]', '_', name)
    return name.lower()


def combine_audio_with_pauses(audio_segments, speakers, pause_ms=DEFAULT_PAUSE_MS,
                              same_speaker_pause_ms=SAME_SPEAKER_PAUSE_MS,
                              pause_overrides=None, gains=None):
    """Combine audio segments with pauses between them.

    Args:
        pause_overrides: Optional list aligned with audio_segments. Each entry is
            the pause (ms) to insert *after* that segment, or None to use the
            default speaker-change logic. The last entry is ignored.
        gains: Optional list of dB gains aligned with audio_segments. Applied
            before concatenation; positive gains are protected by a final
            peak-reduction pass.
    """
    if not audio_segments:
        return None

    if gains:
        # 先整体降 max(正增益) 做余量，再按相对增益调整；
        # 避免 pydub 在 +dB 时先削波、后面再限幅也救不回来。
        vals = [float(g or 0) for g in gains]
        headroom = max(0.0, max(vals) if vals else 0.0)
        audio_segments = [
            seg.apply_gain(v - headroom) for seg, v in zip(audio_segments, vals)
        ]

    combined = audio_segments[0]
    prev_speaker = speakers[0]

    for i, (segment, speaker) in enumerate(zip(audio_segments[1:], speakers[1:])):
        override = pause_overrides[i] if pause_overrides else None
        if override is not None:
            gap = AudioSegment.silent(duration=override)
        elif speaker == prev_speaker:
            gap = AudioSegment.silent(duration=same_speaker_pause_ms)
        else:
            gap = AudioSegment.silent(duration=pause_ms)
        combined += gap + segment
        prev_speaker = speaker

    # 正增益可能削波：整体回调到 -0.3 dBFS 以下，保持相对音量不变
    if gains and any(float(g or 0) > 0 for g in gains):
        try:
            max_db = combined.max_dBFS
            if max_db is not None and max_db > -0.3:
                combined = combined.apply_gain(-0.3 - max_db)
        except Exception:
            pass

    return combined


def compute_timeline(chunks_with_audio, pause_ms=DEFAULT_PAUSE_MS,
                     same_speaker_pause_ms=SAME_SPEAKER_PAUSE_MS):
    """Compute a timeline of (chunk, segment, abs_start_ms) tuples.

    Args:
        chunks_with_audio: list of (chunk_dict, AudioSegment) tuples.
            Each chunk_dict may have an optional 'pause_after' key (int ms)
            that overrides the default pause inserted after that chunk.
        pause_ms: Default pause between different speakers.
        same_speaker_pause_ms: Default pause when same speaker continues.

    Returns:
        list of (chunk_dict, AudioSegment, abs_start_ms) tuples.
    """
    timeline = []
    cursor_ms = 0
    prev_speaker = None
    prev_chunk = None

    for chunk, segment in chunks_with_audio:
        if prev_speaker is not None:
            override = prev_chunk.get("pause_after")
            if override is not None:
                gap = int(override)
            elif chunk["speaker"] == prev_speaker:
                gap = same_speaker_pause_ms
            else:
                gap = pause_ms
            cursor_ms += gap

        timeline.append((chunk, segment, cursor_ms))
        cursor_ms += len(segment)
        prev_speaker = chunk["speaker"]
        prev_chunk = chunk

    return timeline


class TTSEngine:
    """TTS engine supporting local (qwen-tts) and external (Gradio) backends.

    Mode is determined by config["tts"]["mode"]:
      - "local": Loads Qwen3TTSModel directly. No external server needed.
      - "external": Connects via Gradio client to a running TTS server.

    Models and clients are lazily initialized on first use.
    """

    def __init__(self, config):
        tts_config = config.get("tts", {})
        self._timeout_cfg = max(0, int(tts_config.get("timeout_sec") or 0))
        self._mode = tts_config.get("mode", "external")
        self._url = tts_config.get("url", "http://127.0.0.1:7860")
        self._device = tts_config.get("device", "auto")
        self._compile_codec_enabled = tts_config.get("compile_codec", False)

        # ImageHub 远程模式（50 调 70）：URL/key 只从环境变量读，不进浏览器配置
        self._imagehub_url = os.environ.get(
            "VOICEHUB_IMAGEHUB_URL", "https://192.168.0.70:5569").rstrip("/")
        self._imagehub_key = os.environ.get("VOICEHUB_IMAGEHUB_KEY", "")
        self._imagehub_verify = self._parse_verify(
            os.environ.get("VOICEHUB_IMAGEHUB_VERIFY", ""))
        self._imagehub_voice_ids = {}   # ref wav sha256 -> voice_id
        self._imagehub_timeout = self._timeout_cfg or int(
            os.environ.get("VOICEHUB_IMAGEHUB_TIMEOUT", "7200"))
        self._imagehub_max_tokens = int(
            os.environ.get("VOICEHUB_IMAGEHUB_MAX_TOKENS", "12000"))
        self._imagehub_max_items = int(
            os.environ.get("VOICEHUB_IMAGEHUB_MAX_ITEMS", "3"))

        # 多模型网关（CosyVoice3 / IndexTTS2 / MOSS）：70:5576
        self._gateway_url = (
            tts_config.get("gateway_url")
            or os.environ.get("VOICEHUB_TTS_GATEWAY_URL", "http://192.168.0.70:5576")
        ).rstrip("/")
        self._gateway_key = (
            tts_config.get("gateway_key")
            or os.environ.get("VOICEHUB_TTS_GATEWAY_KEY", "")
        ).strip()
        self._gateway_model = (tts_config.get("model") or "cosyvoice3").strip()
        self._design_model = (tts_config.get("design_model") or "").strip()
        self._persona_batch_size = max(1, int(tts_config.get("persona_batch_size", 10) or 10))
        self._gateway_verify = self._parse_verify(
            os.environ.get("VOICEHUB_TTS_GATEWAY_VERIFY", ""))
        self._gateway_loaded = None
        self._gateway_voice_ids = {}
        self._gateway_timeout = self._timeout_cfg or int(
            os.environ.get("VOICEHUB_TTS_GATEWAY_TIMEOUT", "7200"))
        # 网关并发：同时最多发起多少个 /api/speak 请求（不超过目标模型 worker 数）
        self._parallel_workers = max(1, int(tts_config.get("parallel_workers", 1) or 1))
        self._gateway_lock = threading.Lock()
        self._gateway_voice_lock = threading.Lock()

        # Language setting (passed to Qwen3-TTS)
        self._language = tts_config.get("language", "English")

        # Sub-batching config
        self._sub_batch_enabled = tts_config.get("sub_batch_enabled", True)
        self._sub_batch_min_size = max(1, tts_config.get("sub_batch_min_size", 4))
        self._sub_batch_ratio = max(1.0, float(tts_config.get("sub_batch_ratio", 5)))
        self._sub_batch_max_items = int(tts_config.get("sub_batch_max_items", 0))  # 0 = auto

        # Lazy-loaded backends (guarded by _model_lock to prevent concurrent loads)
        self._model_lock = threading.Lock()
        self._local_custom_model = None
        self._local_clone_model = None
        self._local_design_model = None
        self._local_lora_model = None
        self._warmup_needed = True  # cleared after first batch warmup
        self._lora_adapter_path = None  # track which adapter is currently loaded
        self._gradio_client = None

        # Clone prompt cache: speaker_name -> (ref_audio_path, reusable voice_clone_prompt)
        self._clone_prompt_cache = {}
        # LoRA clone prompt cache: adapter_path -> reusable voice_clone_prompt
        self._lora_prompt_cache = {}

    @property
    def mode(self):
        return self._mode

    @staticmethod
    def _parse_verify(v):
        v = (v or "").strip()
        if v.lower() in ("0", "false", "no", "off"):
            return False
        return v or True

    @staticmethod
    def _concat_audio(wav):
        """Concatenate audio array(s) into a single numpy array."""
        if isinstance(wav, list):
            return np.concatenate(wav) if len(wav) > 1 else wav[0]
        return wav

    @staticmethod
    def _clear_gpu_cache():
        """Free GPU memory: garbage-collect Python objects, then clear CUDA cache."""
        import gc
        gc.collect()
        import torch
        torch.cuda.empty_cache()

    @staticmethod
    def _reset_compile_cache():
        """Reset torch.compile dynamo state to prevent guard accumulation.

        torch.compile(dynamic=True) accumulates shape guards across calls.
        With varying batch sizes and sequence lengths, the guard list grows
        and CPU-side guard evaluation becomes a bottleneck, causing
        progressive throughput degradation.  Resetting clears all in-memory
        guards; the next call pays a one-time recompilation cost (fast due
        to inductor disk cache) but prevents the slowdown from compounding.

        Only applied on ROCm (AMD GPUs). On NVIDIA, max-autotune mode
        re-benchmarks all kernel variants after each reset, and the
        benchmarking cost scales with tensor size — causing worse slowdown
        than the guard accumulation it prevents.
        """
        import torch
        if not (hasattr(torch.version, "hip") and torch.version.hip):
            return  # skip on NVIDIA/CPU — recompilation cost outweighs benefit
        torch._dynamo.reset()

    def _estimate_max_batch_size(self, model, clone_prompt_tokens=0,
                                ref_text_chars=0, max_text_chars=0,
                                max_new_tokens=2048):
        """Estimate how many sequences fit in free VRAM based on KV cache math.

        Uses the talker's architecture (num_layers, num_kv_heads, head_dim) to
        calculate KV cache bytes per token, then estimates total tokens per
        sequence from clone prompt size + text length + max generation length.

        Returns max batch size (>= 1).  Falls back to a large default on CPU
        or if the model config is inaccessible.
        """
        import torch
        if not torch.cuda.is_available():
            return 9999

        try:
            config = model.model.talker.config
            num_layers = config.num_hidden_layers
            num_kv_heads = config.num_key_value_heads
            head_dim = config.hidden_size // config.num_attention_heads
        except AttributeError:
            return 9999  # can't read config, skip estimation

        dtype_bytes = 2  # bf16
        kv_per_token = num_layers * 2 * num_kv_heads * head_dim * dtype_bytes

        # Total tokens per sequence (worst case: padded to longest + full generation)
        overhead = 10  # role tokens + prefix + special tokens
        ref_text_tokens = ref_text_chars // 3 if ref_text_chars else 0
        text_tokens = max_text_chars // 3 if max_text_chars else 0
        total_tokens = overhead + clone_prompt_tokens + ref_text_tokens + text_tokens + max_new_tokens

        # Overhead factor covers prefill activations, codec, allocator fragmentation
        OVERHEAD_FACTOR = 2.0
        mem_per_seq = total_tokens * kv_per_token * OVERHEAD_FACTOR

        # Available = driver-level free + PyTorch reserved-but-unallocated
        free_driver, _ = torch.cuda.mem_get_info()
        reserved_unused = torch.cuda.memory_reserved() - torch.cuda.memory_allocated()
        free_total = free_driver + reserved_unused

        budget = int(free_total * 0.8)
        max_batch = max(1, budget // mem_per_seq)

        print(f"VRAM estimate: {free_total / 1e9:.1f}GB free, "
              f"{total_tokens} tok/seq ({clone_prompt_tokens} prompt + "
              f"{ref_text_tokens + text_tokens} text + {max_new_tokens} gen), "
              f"{mem_per_seq / 1e6:.0f}MB/seq -> max_batch={max_batch}")

        return max_batch

    def _build_sub_batches(self, texts, max_items=None):
        """Split sorted-by-length texts into sub-batches.

        Splits on three criteria (checked in order):
        1. VRAM item limit: when max_items is set (from _estimate_max_batch_size)
        2. Length ratio: when longest/shortest > sub_batch_ratio
        3. Minimum size: ratio splits only happen after sub_batch_min_size items

        Returns list of (start, end) index tuples.
        """
        if not self._sub_batch_enabled or len(texts) <= 1:
            return [(0, len(texts))]

        # Manual cap overrides VRAM estimate when set (take the stricter of the two)
        if self._sub_batch_max_items > 0:
            max_items = min(max_items, self._sub_batch_max_items) if max_items else self._sub_batch_max_items

        sub_batches = []
        batch_start = 0

        for i in range(1, len(texts)):
            shortest = max(len(texts[batch_start]), 1)
            should_split = False

            # VRAM-estimated item limit (highest priority — based on actual
            # free GPU memory and per-sequence KV cache cost)
            if max_items is not None and (i - batch_start) >= max_items:
                should_split = True
            # Ratio split: large length disparity wastes padding —
            # only split after min_size items to preserve parallelism
            elif (i - batch_start) >= self._sub_batch_min_size:
                if len(texts[i]) > self._sub_batch_ratio * shortest:
                    should_split = True

            if should_split:
                sub_batches.append((batch_start, i))
                batch_start = i

        sub_batches.append((batch_start, len(texts)))
        return sub_batches

    # ── Lazy initialization ──────────────────────────────────────

    def _warmup_model(self, model):
        """Run a short warmup generation to pre-tune MIOpen/GPU solvers.

        First generation after model load is ~2x slower due to MIOpen autotuning.
        This warmup pays that cost upfront so real generations run at full speed.
        """
        import time
        t0 = time.time()
        try:
            model.generate_custom_voice(
                text="The ancient library stood at the crossroads of two forgotten paths, its weathered stone walls covered in ivy that had been growing for centuries.",
                language=self._language,
                speaker="serena",
                instruct="neutral",
                non_streaming_mode=True,
                max_new_tokens=2048,
            )
            print(f"Warmup done in {time.time()-t0:.1f}s")
        except Exception as e:
            print(f"Warmup failed (non-fatal): {e}")

    def _resolve_device(self):
        """Resolve 'auto' device to the best available."""
        if self._device != "auto":
            return self._device

        try:
            import torch
            if torch.cuda.is_available():
                return "cuda"
            if hasattr(torch.backends, "mps") and torch.backends.mps.is_available():
                return "mps"
        except ImportError:
            pass
        return "cpu"


    def _enable_rocm_optimizations(self):
        """Apply ROCm-specific optimizations. No-op on NVIDIA/CPU.

        1. FLASH_ATTENTION_TRITON_AMD_ENABLE: Lets qwen_tts whisper encoder
           use native flash attention via Triton AMD backend.
        2. MIOPEN_FIND_MODE=2: Forces MIOpen to use fast-find instead of
           exhaustive search, avoiding workspace allocation failures that
           cause fallback to slow GEMM algorithms.
        3. MIOPEN_LOG_LEVEL=4: Suppress noisy MIOpen workspace warnings.
        4. triton_key shim: Bridges pytorch-triton-rocm's get_cache_key()
           to the triton_key() that PyTorch's inductor expects.
        """
        try:
            import torch
            if not (hasattr(torch.version, "hip") and torch.version.hip):
                return  # not ROCm
        except ImportError:
            return

        # MIOpen: use fast-find to avoid workspace allocation failures
        os.environ.setdefault("MIOPEN_FIND_MODE", "2")
        # Suppress MIOpen workspace warnings
        os.environ.setdefault("MIOPEN_LOG_LEVEL", "4")

        # Flash attention via Triton AMD backend
        os.environ.setdefault("FLASH_ATTENTION_TRITON_AMD_ENABLE", "TRUE")

        # Fix triton_key compatibility for torch.compile on ROCm
        try:
            from triton.compiler import compiler as triton_compiler
            if not hasattr(triton_compiler, "triton_key"):
                import triton
                triton_compiler.triton_key = lambda: f"pytorch-triton-rocm-{triton.__version__}"
        except ImportError:
            pass

        # Correct under-reported GPU properties on consumer RDNA2/3.
        # ROCm reports half the CU count and warp size 32 instead of 64,
        # causing PyTorch to under-schedule work on RX 6000/7000 GPUs.
        self._patch_rdna_device_properties(torch)


    @staticmethod
    def _patch_rdna_device_properties(torch):
        """Monkey-patch torch.cuda.get_device_properties to report correct
        CU count and wavefront size for consumer RDNA2/3 GPUs.

        ROCm exposes these GPUs with half CU count and warp_size=32
        (matching the CDNA/MI convention). The actual hardware has the
        full CU count and native wavefront64. Under-reporting causes
        PyTorch to generate smaller kernel launches.

        Based on AMD-GPU-BOOST (github.com/Painter3000/AMD-GPU-BOOST).
        """
        if hasattr(torch.cuda, '_rdna_props_patched'):
            return

        # Known RDNA GPU corrections: {name_substring: (true_CUs, true_warp)}
        _rdna_corrections = {
            "7900 XTX": (96, 64),
            "7900 XT":  (84, 64),
            "7900 GRE": (80, 64),
            "7800 XT":  (60, 64),
            "7700 XT":  (54, 64),
            "7600":     (32, 64),
            "6950 XT":  (80, 64),
            "6900 XT":  (80, 64),
            "6800 XT":  (72, 64),
            "6800":     (60, 64),
            "6750 XT":  (40, 64),
            "6700 XT":  (40, 64),
            "6700":     (36, 64),
            "6650 XT":  (32, 64),
            "6600 XT":  (32, 64),
            "6600":     (28, 64),
        }

        original_fn = torch.cuda.get_device_properties
        _cache = {}

        def _patched_get_device_properties(device=None):
            if device is None:
                device = torch.cuda.current_device()
            key = int(device) if not isinstance(device, int) else device

            if key in _cache:
                return _cache[key]

            props = original_fn(device)

            # Find matching correction
            correction = None
            for substr, vals in _rdna_corrections.items():
                if substr in props.name:
                    correction = vals
                    break

            if correction:
                from types import SimpleNamespace
                true_cus, true_warp = correction
                patched = SimpleNamespace()
                for attr in dir(props):
                    if not attr.startswith('_'):
                        try:
                            setattr(patched, attr, getattr(props, attr))
                        except (AttributeError, RuntimeError):
                            pass
                patched.multi_processor_count = true_cus
                patched.warp_size = true_warp
                old_threads = props.multi_processor_count * props.warp_size
                new_threads = true_cus * true_warp
                print(f"  [RDNA fix] {props.name}: CUs {props.multi_processor_count}->{true_cus}, "
                      f"warp {props.warp_size}->{true_warp}, "
                      f"threads {old_threads}->{new_threads}")
                _cache[key] = patched
                return patched

            _cache[key] = props
            return props

        torch.cuda.get_device_properties = _patched_get_device_properties
        torch.cuda._rdna_props_patched = True

    def _compile_codec(self, model):
        """Apply torch.compile to the audio codec for faster decoding.

        The codec decoder has 136 attention modules and many small ops that
        benefit enormously from compilation.  Profiling shows the codec is
        47% of single-gen time and 85% of batch time uncompiled.  With
        torch.compile (dynamic=True, max-autotune), batch throughput
        improves from ~1.3x to ~4.3x real-time and single generation
        drops from ~14s to ~9s.

        max-autotune mode benchmarks GPU kernels to pick the fastest and
        handles varying batch sizes gracefully (unlike reduce-overhead
        which uses CUDA graphs that break on shape changes).
        """
        import torch
        try:
            codec = model.model.speech_tokenizer.model
            model.model.speech_tokenizer.model = torch.compile(
                codec, mode="max-autotune", dynamic=True,
            )
            print("Codec compiled with torch.compile (dynamic=True).")
        except Exception as e:
            print(f"Codec compilation skipped (non-fatal): {e}")

    @staticmethod
    def _resolve_local_model_path(model_id):
        """Check if a HuggingFace model is cached locally and return its snapshot path.

        Uses try_to_load_from_cache to find the local snapshot directory.
        Returns the local path string if cached, or None if not cached.
        """
        from huggingface_hub import try_to_load_from_cache
        result = try_to_load_from_cache(model_id, "config.json")
        if isinstance(result, str):
            # result is the full path to config.json inside the snapshot dir
            return os.path.dirname(result)
        return None

    @staticmethod
    def _load_model(model_cls, model_id, load_kwargs):
        """Load a model, preferring local cache to avoid network issues.

        Checks if the model snapshot exists in the HF cache and loads from
        the local directory path directly, bypassing all HF Hub network calls.
        Falls back to normal download on first install when cache is empty.
        If loading from local cache fails (e.g. incomplete snapshot), retries
        with the model ID so HF Hub can download any missing files.
        """
        local_path = TTSEngine._resolve_local_model_path(model_id)
        if local_path:
            print(f"  Loading from local cache: {local_path}")
            try:
                return model_cls.from_pretrained(local_path, **load_kwargs)
            except Exception as e:
                import traceback
                print(f"  Warning: Failed to load from local cache: {e}")
                traceback.print_exc()
                print(f"  Retrying with model ID (may download missing files)...")
                return model_cls.from_pretrained(model_id, **load_kwargs)
        else:
            print(f"  Model not cached locally, downloading {model_id}...")
            return model_cls.from_pretrained(model_id, **load_kwargs)

    def _init_local_custom(self):
        """Load Qwen3-TTS CustomVoice model on demand."""
        if self._local_custom_model is not None:
            return self._local_custom_model

        with self._model_lock:
            if self._local_custom_model is not None:
                return self._local_custom_model

            self._enable_rocm_optimizations()

            import torch
            from qwen_tts import Qwen3TTSModel

            device = self._resolve_device()
            dtype = torch.bfloat16 if "cuda" in device else torch.float32

            print(f"Loading Qwen3-TTS CustomVoice model on {device} ({dtype})...")
            load_kwargs = {"dtype": dtype}
            if device != "cpu":
                load_kwargs["device_map"] = device
            self._local_custom_model = self._load_model(
                Qwen3TTSModel, "Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice", load_kwargs,
            )
            if self._compile_codec_enabled:
                self._compile_codec(self._local_custom_model)
            print("CustomVoice model loaded.")
            return self._local_custom_model

    def _init_local_clone(self):
        """Load Qwen3-TTS Base model (for voice cloning) on demand."""
        if self._local_clone_model is not None:
            return self._local_clone_model

        with self._model_lock:
            if self._local_clone_model is not None:
                return self._local_clone_model

            self._enable_rocm_optimizations()

            import torch
            from qwen_tts import Qwen3TTSModel

            device = self._resolve_device()
            dtype = torch.bfloat16 if "cuda" in device else torch.float32

            print(f"Loading Qwen3-TTS Base model (voice cloning) on {device} ({dtype})...")
            load_kwargs = {"dtype": dtype}
            if device != "cpu":
                load_kwargs["device_map"] = device
            self._local_clone_model = self._load_model(
                Qwen3TTSModel, "Qwen/Qwen3-TTS-12Hz-1.7B-Base", load_kwargs,
            )
            if self._compile_codec_enabled:
                self._compile_codec(self._local_clone_model)
            print("Base model (voice cloning) loaded.")
            return self._local_clone_model

    def _init_local_design(self):
        """Load Qwen3-TTS VoiceDesign model on demand."""
        if self._local_design_model is not None:
            return self._local_design_model

        with self._model_lock:
            if self._local_design_model is not None:
                return self._local_design_model

            self._enable_rocm_optimizations()

            import torch
            from qwen_tts import Qwen3TTSModel

            device = self._resolve_device()
            dtype = torch.bfloat16 if "cuda" in device else torch.float32

            print(f"Loading Qwen3-TTS VoiceDesign model on {device} ({dtype})...")
            load_kwargs = {"dtype": dtype}
            if device != "cpu":
                load_kwargs["device_map"] = device
            self._local_design_model = self._load_model(
                Qwen3TTSModel, "Qwen/Qwen3-TTS-12Hz-1.7B-VoiceDesign", load_kwargs,
            )
            if self._compile_codec_enabled:
                self._compile_codec(self._local_design_model)
            print("VoiceDesign model loaded.")
            return self._local_design_model

    def _init_local_lora(self, adapter_path):
        """Load Qwen3-TTS Base model with a LoRA adapter on demand.

        Caches the model; if a different adapter is requested the old one
        is unloaded first to free VRAM.
        """
        if self._local_lora_model is not None and self._lora_adapter_path == adapter_path:
            return self._local_lora_model

        with self._model_lock:
            if self._local_lora_model is not None and self._lora_adapter_path == adapter_path:
                return self._local_lora_model

            # Unload previous adapter if switching
            if self._local_lora_model is not None:
                print(f"Unloading previous LoRA adapter ({self._lora_adapter_path})...")
                del self._local_lora_model
                self._local_lora_model = None
                self._lora_adapter_path = None
                self._lora_prompt_cache.clear()
                self._clear_gpu_cache()

            self._enable_rocm_optimizations()

            import torch
            from qwen_tts import Qwen3TTSModel
            from peft import PeftModel

            device = self._resolve_device()
            dtype = torch.bfloat16 if "cuda" in device else torch.float32

            print(f"Loading Qwen3-TTS Base model + LoRA adapter on {device} ({dtype})...")
            load_kwargs = {"dtype": dtype}
            if device != "cpu":
                load_kwargs["device_map"] = device

            model = self._load_model(
                Qwen3TTSModel, "Qwen/Qwen3-TTS-12Hz-1.7B-Base", load_kwargs,
            )

            # Wrap the talker with the LoRA adapter
            model.model.talker = PeftModel.from_pretrained(
                model.model.talker,
                adapter_path,
            )
            model.model.talker.eval()

            if self._compile_codec_enabled:
                self._compile_codec(model)

            self._local_lora_model = model
            self._lora_adapter_path = adapter_path
            print(f"LoRA adapter loaded from {adapter_path}")
            return model

    def unload_models(self):
        """Free all cached local TTS models and clear GPU cache.

        Called after a full conversion finishes (or via /api/unload) so
        Qwen3-TTS base/clone/design/LoRA weights don't sit in VRAM
        indefinitely. Next TTS call re-loads on demand.
        """
        with self._model_lock:
            unloaded = []
            for attr in ("_local_custom_model", "_local_clone_model",
                         "_local_design_model", "_local_lora_model"):
                if getattr(self, attr) is not None:
                    setattr(self, attr, None)
                    unloaded.append(attr)
            self._lora_adapter_path = None
            self._lora_prompt_cache.clear()
            self._clone_prompt_cache.clear()
            self._warmup_needed = True
            if unloaded:
                print(f"Unloaded TTS models: {', '.join(unloaded)}")
                self._clear_gpu_cache()
            return unloaded

    def _init_external(self):
        """Create Gradio client on demand."""
        if self._gradio_client is not None:
            return self._gradio_client

        from gradio_client import Client

        print(f"Connecting to TTS server at {self._url}...")
        self._gradio_client = Client(self._url)
        print("Connected to external TTS server.")
        return self._gradio_client

    # ── ImageHub remote backend (50 web -> 70 model scheduler) ───

    @staticmethod
    def _imagehub_detail(resp):
        try:
            return resp.json().get("detail") or resp.text[:300]
        except Exception:
            return resp.text[:300]

    def _imagehub_post(self, path, payload=None, timeout=1800, stream=False):
        data = dict(payload or {})
        data["apikey"] = self._imagehub_key
        return requests.post(
            self._imagehub_url + path, json=data, timeout=timeout,
            verify=self._imagehub_verify, stream=stream)

    def _imagehub_get(self, path, timeout=60):
        return requests.get(
            self._imagehub_url + path,
            params={"apikey": self._imagehub_key},
            timeout=timeout, verify=self._imagehub_verify)

    @staticmethod
    def _imagehub_ref_path(ref_audio):
        if not ref_audio:
            return None
        if os.path.isabs(ref_audio):
            return ref_audio
        root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
        return os.path.join(root, ref_audio)

    @staticmethod
    def _sha256_file(path):
        h = hashlib.sha256()
        with open(path, "rb") as f:
            for chunk in iter(lambda: f.read(1024 * 1024), b""):
                h.update(chunk)
        return h.hexdigest()

    def _imagehub_register_clone(self, speaker, voice_data):
        ref = self._imagehub_ref_path(voice_data.get("ref_audio"))
        if not ref or not os.path.isfile(ref):
            raise RuntimeError(f"克隆音色 '{speaker}' 缺少参考音频")
        ref_text = (voice_data.get("ref_text") or "").strip()
        if not ref_text:
            raise RuntimeError(f"克隆音色 '{speaker}' 缺少 ref_text")
        key = self._sha256_file(ref)
        cached = self._imagehub_voice_ids.get(key)
        if cached:
            return cached
        with open(ref, "rb") as f:
            r = requests.post(
                self._imagehub_url + "/api/tts/voices/clone",
                data={"apikey": self._imagehub_key, "ref_text": ref_text,
                      "name": speaker},
                files={"ref_audio": (os.path.basename(ref), f, "audio/wav")},
                timeout=300, verify=self._imagehub_verify)
        if r.status_code != 200:
            raise RuntimeError(
                f"注册克隆音色失败: {r.status_code} {self._imagehub_detail(r)}")
        voice_id = (r.json() or {}).get("id")
        if not voice_id:
            raise RuntimeError("注册克隆音色失败: 未返回 voice_id")
        self._imagehub_voice_ids[key] = voice_id
        return voice_id

    def _imagehub_batch_call(self, items):
        payload = {"items": items,
                   "max_batch_tokens": self._imagehub_max_tokens,
                   "max_batch_items": self._imagehub_max_items}
        r = self._imagehub_post("/api/tts/batch", payload,
                                timeout=self._imagehub_timeout, stream=True)
        if r.status_code != 200:
            detail = self._imagehub_detail(r)
            r.close()
            raise RuntimeError(
                f"ImageHub 批量合成失败: {r.status_code} {detail}")
        fd, zpath = tempfile.mkstemp(prefix="voicehub-batch-", suffix=".zip")
        try:
            with os.fdopen(fd, "wb") as f:
                for chunk in r.iter_content(1024 * 1024):
                    if chunk:
                        f.write(chunk)
        finally:
            r.close()
        outdir = tempfile.mkdtemp(prefix="voicehub-batch-")
        try:
            with zipfile.ZipFile(zpath) as z:
                z.extractall(outdir)
            with open(os.path.join(outdir, "manifest.json"),
                      encoding="utf-8") as f:
                manifest = json.load(f)
            return outdir, {str(x.get("id")): x
                            for x in manifest.get("items", [])}
        finally:
            try:
                os.remove(zpath)
            except OSError:
                pass

    @staticmethod
    def _copy_batch_audio(outdir, filename, output_path):
        name = os.path.basename(filename)
        src = os.path.join(outdir, "audio", name)
        if not os.path.isfile(src):
            src = os.path.join(outdir, name)
        shutil.copy2(src, output_path)

    def _imagehub_generate_custom(self, text, instruct_text, speaker,
                                  voice_config, output_path):
        voice_data = voice_config.get(speaker) or {}
        voice = voice_data.get("voice") or "Serena"
        instruct = (instruct_text or voice_data.get("default_style")
                    or voice_data.get("character_style") or "平静叙述").strip()
        r = self._imagehub_post("/api/tts/speak", {
            "variant": "custom", "text": text, "language": self._language,
            "speaker": voice, "instruct": instruct})
        if r.status_code != 200:
            print(f"ImageHub custom 失败: {r.status_code} "
                  f"{self._imagehub_detail(r)}")
            return False
        with open(output_path, "wb") as f:
            f.write(r.content)
        return True

    def _imagehub_generate_clone(self, text, speaker, voice_config,
                                 output_path, instruct_text=""):
        voice_data = voice_config.get(speaker) or {}
        voice_id = self._imagehub_register_clone(speaker, voice_data)
        item = {"id": "single", "variant": "clone", "text": text,
                "language": self._language, "voice_id": voice_id}
        style = (instruct_text or "").strip()
        if style:
            item["instruct"] = style
        outdir, items = self._imagehub_batch_call([item])
        try:
            info = items.get("single") or {}
            if info.get("error") or not info.get("file"):
                print(f"ImageHub clone 失败: {info.get('error')}")
                return False
            self._copy_batch_audio(outdir, info["file"], output_path)
            return True
        finally:
            shutil.rmtree(outdir, ignore_errors=True)

    def _imagehub_generate_design(self, description, sample_text,
                                  language=None, seed=-1):
        lang = language or self._language
        # 走 /api/tts/speak：ImageHub 未指定 lane 时会在两个 worker 间轮询，
        # 这样并行的角色音色生成可以同时用到 GPU0/1。
        r = self._imagehub_post("/api/tts/speak", {
            "variant": "design", "text": sample_text, "language": lang,
            "speaker": None, "instruct": description})
        if r.status_code != 200:
            raise RuntimeError(
                f"ImageHub 设计音色失败: {r.status_code} "
                f"{self._imagehub_detail(r)}")
        previews_dir = os.path.join(
            os.path.dirname(os.path.dirname(__file__)),
            "designed_voices", "previews")
        os.makedirs(previews_dir, exist_ok=True)
        filename = f"preview_{int(time.time() * 1000)}_{uuid.uuid4().hex[:6]}.wav"
        path = os.path.join(previews_dir, filename)
        with open(path, "wb") as f:
            f.write(r.content)
        try:
            sr = int(sf.info(path).samplerate)
        except Exception:
            sr = 24000
        return path, sr

    def _imagehub_batch(self, chunks, voice_config, output_dir, batch_seed=-1):
        results = {"completed": [], "failed": []}
        os.makedirs(output_dir, exist_ok=True)
        items = []
        for chunk in chunks:
            idx = chunk["index"]
            speaker = chunk.get("speaker")
            voice_data = voice_config.get(speaker, {})
            vtype = voice_data.get("type", "custom")
            item = {"id": str(idx), "text": chunk.get("text", ""),
                    "language": self._language}
            if vtype in ("lora", "builtin_lora"):
                results["failed"].append(
                    (idx, "LoRA 音色请在 70 的训练服务中使用"))
                continue
            if vtype == "clone":
                try:
                    item["variant"] = "clone"
                    item["voice_id"] = self._imagehub_register_clone(
                        speaker, voice_data)
                    style = (chunk.get("instruct") or "").strip()
                    if style:
                        item["instruct"] = style
                except Exception as e:  # noqa: BLE001
                    results["failed"].append((idx, str(e)))
                    continue
            elif vtype == "design":
                desc = voice_data.get("description") or "自然清晰的声音"
                instruct = (chunk.get("instruct") or "").strip()
                item["variant"] = "design"
                item["instruct"] = (f"{desc}, {instruct}" if instruct
                                    else desc)
            else:
                instruct = (chunk.get("instruct") or
                            voice_data.get("default_style") or
                            voice_data.get("character_style") or
                            "平静叙述").strip()
                item["variant"] = "custom"
                item["speaker"] = voice_data.get("voice") or "Serena"
                item["instruct"] = instruct
            items.append(item)
        if not items:
            return results
        try:
            outdir, manifest = self._imagehub_batch_call(items)
        except Exception as e:  # noqa: BLE001
            for item in items:
                results["failed"].append((int(item["id"]), str(e)))
            return results
        try:
            for item in items:
                idx = int(item["id"])
                info = manifest.get(item["id"]) or {}
                if info.get("error") or not info.get("file"):
                    results["failed"].append(
                        (idx, info.get("error") or "批量合成失败"))
                    continue
                try:
                    self._copy_batch_audio(
                        outdir, info["file"],
                        os.path.join(output_dir, f"temp_batch_{idx}.wav"))
                    results["completed"].append(idx)
                except Exception as e:  # noqa: BLE001
                    results["failed"].append((idx, str(e)))
        finally:
            shutil.rmtree(outdir, ignore_errors=True)
        return results

    # ── Clone prompt cache (local mode) ──────────────────────────

    def _get_clone_prompt(self, speaker, voice_config):
        """Get or create a cached voice clone prompt for a speaker."""
        voice_data = voice_config.get(speaker, {})
        ref_audio_path = voice_data.get("ref_audio")
        ref_text = voice_data.get("ref_text")

        if not ref_audio_path or not ref_text:
            raise ValueError(f"Clone voice for '{speaker}' missing ref_audio or ref_text")
        # Resolve relative paths against project root (parent of app/)
        if not os.path.isabs(ref_audio_path):
            root_dir = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
            ref_audio_path = os.path.join(root_dir, ref_audio_path)
        if not os.path.exists(ref_audio_path):
            raise FileNotFoundError(f"Reference audio not found for '{speaker}': {ref_audio_path}")

        # Check cache — invalidate if ref_audio changed
        if speaker in self._clone_prompt_cache:
            cached_path, cached_prompt = self._clone_prompt_cache[speaker]
            if cached_path == ref_audio_path:
                return cached_prompt
            print(f"Voice changed for '{speaker}', rebuilding clone prompt...")

        model = self._init_local_clone()

        # Load reference audio as numpy array
        audio_array, sample_rate = sf.read(ref_audio_path)
        # Ensure mono
        if audio_array.ndim > 1:
            audio_array = audio_array.mean(axis=1)

        print(f"Creating clone prompt for '{speaker}'...")
        prompt = model.create_voice_clone_prompt(
            ref_audio=(audio_array, sample_rate),
            ref_text=ref_text,
        )
        self._clone_prompt_cache[speaker] = (ref_audio_path, prompt)
        print(f"Clone prompt cached for '{speaker}'.")
        return prompt

    # ── Core generation methods ──────────────────────────────────

    def generate_custom_voice(self, text, instruct_text, speaker, voice_config, output_path,
                              model=None, tts_text=None):
        """Generate audio using CustomVoice model. Returns True on success."""
        if self._mode == "gateway":
            try:
                return self._gateway_speak(
                    text, instruct_text, speaker, voice_config.get(speaker, {}), output_path,
                    model=model, tts_text=tts_text)
            except Exception as e:
                print(f"Gateway custom 失败: {e}")
                return False
        if self._mode == "imagehub":
            return self._imagehub_generate_custom(
                text, instruct_text, speaker, voice_config, output_path)
        if self._mode == "local":
            return self._local_generate_custom(text, instruct_text, speaker, voice_config, output_path)
        else:
            return self._external_generate_custom(text, instruct_text, speaker, voice_config, output_path)

    def generate_clone_voice(self, text, speaker, voice_config, output_path,
                             instruct_text="", model=None, tts_text=None):
        """Generate audio using voice cloning. Returns True on success."""
        if self._mode == "gateway":
            try:
                return self._gateway_speak(
                    text, instruct_text, speaker, voice_config.get(speaker, {}), output_path,
                    model=model, tts_text=tts_text)
            except Exception as e:
                print(f"Gateway clone 失败: {e}")
                return False
        if self._mode == "imagehub":
            return self._imagehub_generate_clone(
                text, speaker, voice_config, output_path, instruct_text)
        if self._mode == "local":
            return self._local_generate_clone(
                text, speaker, voice_config, output_path, instruct_text)
        else:
            return self._external_generate_clone(
                text, speaker, voice_config, output_path, instruct_text)

    # ── 多模型网关（70:5576）─────────────────────────────────────

    def _gateway_post(self, path, payload=None, timeout=None, files=None):
        headers = {"X-Api-Key": self._gateway_key} if getattr(self, "_gateway_key", "") else {}
        return requests.post(
            self._gateway_url + path,
            headers=headers,
            json=payload if files is None else None,
            data=payload if files is not None else None,
            files=files,
            timeout=timeout or self._gateway_timeout,
            verify=self._gateway_verify,
        )

    def _gateway_language(self, language=None):
        lang = (language or self._language or "auto").strip().lower()
        if lang in ("auto", "detect"):
            return "auto"
        if lang in ("chinese", "zh", "中文"):
            return "chinese"
        return lang

    def _gateway_ensure_model(self, model=None):
        target = (model or self._gateway_model or "").strip() or self._gateway_model
        with self._gateway_lock:
            if self._gateway_loaded == target:
                return target
            print(f"TTS gateway: loading model {target} ...")
            r = self._gateway_post("/api/load", {"model": target},
                                   timeout=900)
            if r.status_code != 200:
                raise RuntimeError(f"网关加载模型失败: {r.status_code} {r.text[:300]}")
            self._gateway_loaded = target
            return target

    def _gateway_register_clone(self, speaker, voice_data, model=None):
        ref = self._imagehub_ref_path(voice_data.get("ref_audio"))
        ref_text = (voice_data.get("ref_text") or "").strip()
        if not ref:
            raise RuntimeError(f"克隆音色 '{speaker}' 缺少参考音频")
        if not ref_text:
            raise RuntimeError(f"克隆音色 '{speaker}' 缺少 ref_text")
        import hashlib
        with open(ref, "rb") as f:
            raw = f.read()
        target = (model or self._gateway_model).strip() or self._gateway_model
        # 同一参考音在不同模型下要分别注册，voice_id 不能跨模型复用
        text_digest = hashlib.sha256(ref_text.encode("utf-8")).hexdigest()[:16]
        key = f"clone:{target}:{hashlib.sha256(raw).hexdigest()}:{text_digest}"
        with self._gateway_voice_lock:
            cached = self._gateway_voice_ids.get(key)
            if cached:
                return cached
            self._gateway_ensure_model(target)
            files = {"file": (os.path.basename(ref), raw, "audio/wav")}
            r = self._gateway_post(
                "/api/voices/clone",
                {"model": target, "name": speaker, "ref_text": ref_text},
                files=files, timeout=300)
            if r.status_code != 200:
                raise RuntimeError(f"网关注册克隆音色失败: {r.status_code} {r.text[:300]}")
            voice_id = (r.json() or {}).get("id")
            if not voice_id:
                raise RuntimeError("网关没有返回 voice_id")
            self._gateway_voice_ids[key] = voice_id
            return voice_id

    def _gateway_speak(self, text, instruct_text, speaker, voice_data, output_path, model=None,
                       tts_text=None):
        target = (model or self._gateway_model).strip() or self._gateway_model
        self._gateway_ensure_model(target)
        payload = {
            "model": target,
            "text": text,
            "language": self._gateway_language(),
        }
        adapter_id = str(voice_data.get("adapter_id") or "").strip()
        if adapter_id and target in ("voxcpm2", "qwen3-tts"):
            payload["adapter_id"] = adapter_id
        # VoiceHub 已按模型生成好的发音文本，网关原样透传（tts_text 优先级最高）
        if tts_text and tts_text != text:
            payload["tts_text"] = {target: tts_text}
        instruct = (instruct_text or voice_data.get("default_style") or "").strip()
        # Breeze 的 voice_id + instruct 是 direction（改情绪/语速），不是纯克隆。
        # 克隆音色默认不把 character_style 当 direction 发，避免音色/语速漂移；
        # 需要 direction 时用分段 instruct 或 default_style。
        if not instruct and not (target == "breeze-tts"
                                 and voice_data.get("type") == "clone"):
            instruct = (voice_data.get("character_style") or "").strip()
        if voice_data.get("type") in ("lora", "builtin_lora"):
            # LoRA adapter 与 voice_id / instruct 互斥（尤其 Qwen3-TTS），
            # 音色完全由 adapter 决定。
            instruct = ""
        if voice_data.get("type") == "clone" and target == "qwen3-tts":
            # Qwen3-TTS 克隆的 voice_id 与 instruct（VoiceDesign）互斥；
            # 克隆只保留参考音色，不发送角色风格/instruct。
            instruct = ""
        if voice_data.get("type") == "clone":
            payload["voice_id"] = self._gateway_register_clone(speaker, voice_data, model=target)
        elif voice_data.get("type") == "design":
            payload["voice_id"] = self._gateway_register_design(speaker, voice_data, model=target)
        # CosyVoice3 worker 当前带 instruct 会 500（ImageHub 侧问题，待协调）；
        # VoiceHub 先不发 instruct，避免整章渲染失败。
        if instruct and target != "cosyvoice3":
            payload["instruct"] = instruct
        # 瞬时错误重试 3 次：503 显存不足/服务重启、500、超时。
        # 400/401/403/404 属于参数或音色问题，重试没有意义。
        last_error = "网关合成失败"
        response = None
        for attempt in range(4):
            try:
                response = self._gateway_post("/api/speak", payload)
            except requests.RequestException as exc:
                last_error = f"网关连接失败: {exc}"
                if attempt >= 3:
                    raise RuntimeError(last_error) from exc
                delay = (3, 8, 15)[attempt]
                print(f"Gateway speak retry {attempt + 1}/3 after {last_error}; "
                      f"waiting {delay}s")
                time.sleep(delay)
                continue

            if response.status_code == 200:
                break

            detail = response.text[:300]
            last_error = f"网关合成失败: {response.status_code} {detail}"
            if response.status_code in (400, 401, 403, 404):
                raise RuntimeError(last_error)
            if response.status_code not in (429, 500, 502, 503, 504):
                raise RuntimeError(last_error)
            if attempt >= 3:
                raise RuntimeError(last_error)

            if response.status_code == 503:
                delays = (8, 15, 30)
            elif response.status_code == 429:
                delays = (5, 10, 20)
            else:
                delays = (3, 8, 15)
            delay = delays[attempt]
            print(f"Gateway speak retry {attempt + 1}/3 after {response.status_code}; "
                  f"waiting {delay}s")
            time.sleep(delay)

        if response is None or response.status_code != 200:
            raise RuntimeError(last_error)
        with open(output_path, "wb") as f:
            f.write(response.content)
        return True

    def _gateway_register_design(self, speaker, voice_data, model=None):
        target = (model or self._gateway_model).strip() or self._gateway_model
        key = "design:" + target + ":" + speaker + ":" + (voice_data.get("description") or "")
        with self._gateway_voice_lock:
            cached = self._gateway_voice_ids.get(key)
            if cached:
                return cached
            self._gateway_ensure_model(target)
            description = (voice_data.get("description") or "").strip()
            if not description:
                raise RuntimeError(f"设计音色 '{speaker}' 缺少描述")
            r = self._gateway_post("/api/voices/design", {
                "model": target,
                "description": description,
                "text": voice_data.get("ref_text") or "你好。",
                "name": speaker,
            }, timeout=self._gateway_timeout)
            if r.status_code != 200:
                raise RuntimeError(f"网关设计音色失败: {r.status_code} {r.text[:300]}")
            voice_id = (r.json() or {}).get("id")
            if not voice_id:
                raise RuntimeError("网关没有返回设计音色 ID")
            self._gateway_voice_ids[key] = voice_id
            return voice_id

    def _gateway_batch(self, chunks, voice_config, output_dir, batch_seed=-1):
        results = {"completed": [], "failed": []}

        def speak_one(chunk):
            idx = chunk.get("index")
            speaker = chunk.get("speaker")
            text = chunk.get("text") or ""
            if not str(text).strip():
                return None
            out = os.path.join(output_dir, f"temp_batch_{idx}.wav")
            try:
                self._gateway_speak(
                    text, chunk.get("instruct", ""), speaker,
                    voice_config.get(speaker, {}), out)
                return (True, idx)
            except Exception as e:  # noqa: BLE001
                return (False, idx, str(e))

        jobs = [c for c in chunks if str(c.get("text") or "").strip()]
        workers = min(self._parallel_workers, len(jobs))
        if workers > 1:
            from concurrent.futures import ThreadPoolExecutor, as_completed
            with ThreadPoolExecutor(max_workers=workers) as pool:
                futures = [pool.submit(speak_one, c) for c in jobs]
                outcomes = [f.result() for f in as_completed(futures)]
        else:
            outcomes = [speak_one(c) for c in jobs]

        for outcome in outcomes:
            if outcome is None:
                continue
            if outcome[0]:
                results["completed"].append(outcome[1])
            else:
                idx, err = outcome[1], outcome[2]
                print(f"Gateway chunk {idx} failed: {err}")
                results["failed"].append((idx, err))
        return results

    def _resolve_gateway_voice_id(self, voice_id, ref_text):
        """把 ImageHub 设计的音色注册成网关可用的 voice_id。"""
        if not str(voice_id or "").startswith("imagehub:"):
            return voice_id
        src = str(voice_id).split(":", 1)[1]
        r = self._imagehub_get(
            f"/api/tts/clone_voices/{src}/audio", timeout=120)
        if r.status_code != 200:
            raise RuntimeError(
                f"读取 ImageHub 设计音色失败: {r.status_code} "
                f"{self._imagehub_detail(r)}")
        files = {"file": ("ref.wav", r.content, "audio/wav")}
        rr = self._gateway_post("/api/voices/clone", {
            "model": self._gateway_model,
            "name": "qwen_" + src,
            "ref_text": ref_text or "",
        }, files=files, timeout=300)
        if rr.status_code != 200:
            raise RuntimeError(
                f"网关注册 Qwen 设计音色失败: {rr.status_code} {rr.text[:300]}")
        gid = (rr.json() or {}).get("id")
        if not gid:
            raise RuntimeError("网关没有返回注册后的 voice_id")
        return gid

    def design_voice(self, description, sample_text, name=""):
        """只做设计，返回可复用的 voice_id（两阶段角色生成的第一阶段）。"""
        design_model = self._design_model or self._gateway_model
        if self._mode == "gateway":
            if design_model != self._gateway_model:
                r = self._gateway_post("/api/load", {"model": design_model},
                                       timeout=900)
                if r.status_code != 200:
                    raise RuntimeError(
                        f"网关加载设计模型失败: {r.status_code} {r.text[:300]}")
            r = self._gateway_post("/api/voices/design", {
                "model": design_model,
                "description": description,
                "text": sample_text,
                "name": name,
            }, timeout=self._gateway_timeout)
            if r.status_code != 200:
                raise RuntimeError(f"网关设计音色失败: {r.status_code} {r.text[:300]}")
            voice_id = (r.json() or {}).get("id")
            if not voice_id:
                raise RuntimeError("网关没有返回设计音色 ID")
            return voice_id
        if self._mode == "imagehub":
            r = self._imagehub_post("/api/tts/voices/design", {
                "description": description,
                "sample_text": sample_text,
                "name": name,
            }, timeout=self._imagehub_timeout)
            if r.status_code != 200:
                raise RuntimeError(
                    f"ImageHub 设计音色失败: {r.status_code} "
                    f"{self._imagehub_detail(r)}")
            voice_id = (r.json() or {}).get("id")
            if not voice_id:
                raise RuntimeError("ImageHub 没有返回设计音色 ID")
            return voice_id
        raise RuntimeError("当前 TTS 模式不支持两阶段音色设计")

    def unload_design_model(self):
        """设计模型由 70 的模型调度管理，VoiceHub 不主动卸载。"""
        return

    def speak_voice(self, voice_id, text, language=None):
        """用已有 voice_id 合成（两阶段角色生成的第二阶段）。"""
        if self._mode == "gateway":
            voice_id = self._resolve_gateway_voice_id(voice_id, text)
            r = self._gateway_post("/api/speak", {
                "model": self._gateway_model,
                "text": text,
                "language": self._gateway_language(language),
                "voice_id": voice_id,
            })
            if r.status_code != 200:
                raise RuntimeError(f"网关试听合成失败: {r.status_code} {r.text[:300]}")
            return r.content
        raise RuntimeError("当前 TTS 模式不支持两阶段音色预览")

    def _gateway_generate_design(self, description, sample_text, language=None, seed=-1, model=None):
        design_model = (model or self._design_model or self._gateway_model).strip() or self._gateway_model
        if design_model == self._gateway_model:
            self._gateway_ensure_model(design_model)
        else:
            self._gateway_ensure_model(design_model)
        r = self._gateway_post("/api/voices/design", {
            "model": design_model,
            "description": description,
            "text": sample_text,
        }, timeout=self._gateway_timeout)
        if r.status_code != 200:
            raise RuntimeError(f"网关设计音色失败: {r.status_code} {r.text[:300]}")
        voice_id = (r.json() or {}).get("id")
        if not voice_id:
            raise RuntimeError("网关没有返回设计音色 ID")
        voice_id = self._resolve_gateway_voice_id(voice_id, sample_text)
        r = self._gateway_post("/api/speak", {
            "model": design_model,
            "text": sample_text,
            "language": self._gateway_language(language),
            "voice_id": voice_id,
        })
        if r.status_code != 200:
            raise RuntimeError(f"网关试听合成失败: {r.status_code} {r.text[:300]}")
        import time
        previews_dir = os.path.join(
            os.path.dirname(os.path.dirname(__file__)), "designed_voices", "previews")
        os.makedirs(previews_dir, exist_ok=True)
        path = os.path.join(previews_dir, f"preview_{int(time.time() * 1000)}.wav")
        with open(path, "wb") as f:
            f.write(r.content)
        try:
            sr = int(r.headers.get("X-Sample-Rate") or 24000)
        except ValueError:
            sr = 24000
        return path, sr

    @staticmethod
    def _normalize_models(models):
        if not isinstance(models, (list, tuple)):
            return []
        out = []
        for m in models:
            mid = str(m or "").strip()
            if mid and mid not in out:
                out.append(mid)
        return out

    def generate_voice(self, text, instruct_text, speaker, voice_config, output_path,
                       model=None, tts_text=None, models=None, tts_texts=None):
        """Generate audio using the appropriate method based on voice type config.

        models 为角色配置的模型列表；第一个是主模型，其余会各合成一遍并混音。
        tts_texts 为 {model: tts_text}，用于多模型分别应用发音词典。
        """
        voice_data = voice_config.get(speaker)
        if not voice_data:
            print(f"Warning: No voice configuration for '{speaker}'. Skipping.")
            return False

        if models is None:
            model_list = self._normalize_models(voice_data.get("models"))
        else:
            model_list = self._normalize_models(models)
        if not model_list and model:
            model_list = [str(model).strip()]
        voice_type = voice_data.get("type", "custom")

        # 多模型混音：LoRA 的 adapter 与模型绑定，不做混音。
        if len(model_list) > 1 and voice_type not in ("lora", "builtin_lora"):
            return self.generate_multi_model_voice(
                text, instruct_text, speaker, voice_config, output_path,
                model_list, tts_texts=tts_texts)

        target_model = model_list[0] if model_list else model
        target_text = tts_text
        if isinstance(tts_texts, dict) and target_model:
            target_text = tts_texts.get(target_model, tts_text)

        duo = voice_data.get("duo_with")
        if isinstance(duo, list) and len(duo) >= 2:
            members = [m for m in duo if m and m != speaker and voice_config.get(m)]
            if len(members) >= 2:
                return self.generate_duo_voice(
                    text, instruct_text, speaker, voice_config, output_path, members,
                    model=target_model, tts_text=target_text,
                    models=[target_model] if target_model else None,
                    tts_texts=tts_texts)

        if voice_type == "clone":
            return self.generate_clone_voice(
                text, speaker, voice_config, output_path, instruct_text,
                model=target_model, tts_text=target_text)
        elif voice_type in ("lora", "builtin_lora"):
            return self.generate_lora_voice(text, instruct_text, voice_data, output_path,
                                            model=target_model, tts_text=target_text)
        elif voice_type == "design":
            return self.generate_design_voice(text, instruct_text, voice_data, output_path,
                                              model=target_model, tts_text=target_text)
        else:
            return self.generate_custom_voice(text, instruct_text, speaker, voice_config,
                                              output_path, model=target_model,
                                              tts_text=target_text)

    def _mix_audio(self, segments, output_path):
        """把若干 AudioSegment 对齐后叠加；只有一条时直接导出。"""
        if not segments:
            return False
        if len(segments) == 1:
            segments[0].export(output_path, format="wav")
            return True
        rate = segments[0].frame_rate
        channels = segments[0].channels
        segments = [s.set_frame_rate(rate).set_channels(channels) for s in segments]
        length = max(len(s) for s in segments)
        mix = AudioSegment.silent(duration=length, frame_rate=rate).set_channels(channels)
        for seg in segments:
            if len(seg) < length:
                seg = seg + AudioSegment.silent(duration=length - len(seg))
            mix = mix.overlay(seg)
        mix.export(output_path, format="wav")
        return True

    def generate_multi_model_voice(self, text, instruct_text, speaker, voice_config,
                                   output_path, models, tts_texts=None):
        """同一句话用多个模型各合成一遍，再按延迟/音量叠加成一条。"""
        voice_data = voice_config.get(speaker) or {}
        try:
            delay_ms = max(0, min(int(voice_data.get("model_delay_ms", 100)), 500))
        except (TypeError, ValueError):
            delay_ms = 100
        try:
            gain_db = float(voice_data.get("model_gain_db", -1.5))
        except (TypeError, ValueError):
            gain_db = -1.5

        segments = []
        temps = []
        try:
            for i, mid in enumerate(models):
                tmp = f"{output_path}.model{i}.wav"
                temps.append(tmp)
                mid_text = (tts_texts.get(mid) if isinstance(tts_texts, dict)
                            else None)
                ok = self.generate_voice(
                    text, instruct_text, speaker, voice_config, tmp,
                    model=mid, tts_text=mid_text,
                    models=[mid], tts_texts=None)
                if not ok or not os.path.exists(tmp):
                    print(f"Multi-model: '{speaker}' model '{mid}' failed, skipping")
                    continue
                seg = AudioSegment.from_file(tmp)
                if segments and delay_ms:
                    seg = AudioSegment.silent(duration=delay_ms) + seg
                if segments and gain_db:
                    seg = seg.apply_gain(gain_db)
                segments.append(seg)
            if not segments:
                return False
            return self._mix_audio(segments, output_path)
        except Exception as e:
            print(f"Multi-model generation failed for '{speaker}': {e}")
            return False
        finally:
            for tmp in temps:
                try:
                    os.remove(tmp)
                except OSError:
                    pass

    def generate_duo_voice(self, text, instruct_text, speaker, voice_config,
                           output_path, members, model=None, tts_text=None,
                           models=None, tts_texts=None):
        """双人合说：分别用每个成员的音色渲染，再按延迟/音量混成一条。"""
        voice_data = voice_config.get(speaker) or {}
        try:
            delay_ms = max(0, min(int(voice_data.get("duo_delay_ms", 100)), 500))
        except (TypeError, ValueError):
            delay_ms = 100
        try:
            gain_db = float(voice_data.get("duo_gain_db", -1.5))
        except (TypeError, ValueError):
            gain_db = -1.5

        segments = []
        temps = []
        try:
            for i, member in enumerate(members):
                tmp = f"{output_path}.duo{i}.wav"
                temps.append(tmp)
                member_text = tts_text
                if isinstance(tts_texts, dict) and model:
                    member_text = tts_texts.get(model, tts_text)
                ok = self.generate_voice(
                    text, instruct_text, member, voice_config, tmp,
                    model=model, tts_text=member_text,
                    models=models, tts_texts=tts_texts)
                if not ok or not os.path.exists(tmp):
                    print(f"Duo: member '{member}' failed, skipping")
                    continue
                seg = AudioSegment.from_file(tmp)
                if segments and delay_ms:
                    seg = AudioSegment.silent(duration=delay_ms) + seg
                if segments and gain_db:
                    seg = seg.apply_gain(gain_db)
                segments.append(seg)
            if not segments:
                return False
            return self._mix_audio(segments, output_path)
        except Exception as e:
            print(f"Duo generation failed for '{speaker}': {e}")
            return False
        finally:
            for tmp in temps:
                try:
                    os.remove(tmp)
                except OSError:
                    pass

    # ── Voice design generation ──────────────────────────────────

    def generate_voice_design(self, description, sample_text, language=None, seed=-1, model=None):
        """Generate a voice from a text description using the VoiceDesign model.

        Args:
            description: Natural language description of the desired voice
            sample_text: Text to synthesize with the designed voice
            language: Language code (defaults to engine's configured language)
            seed: Random seed (-1 for random, >= 0 for reproducible)

        Returns:
            (wav_path, sample_rate) on success

        Raises:
            RuntimeError: If generation fails
        """
        if self._mode == "gateway":
            return self._gateway_generate_design(
                description, sample_text, language=language, seed=seed, model=model)
        if self._mode == "imagehub":
            return self._imagehub_generate_design(
                description, sample_text, language=language, seed=seed)

        import time
        import tempfile
        import torch

        lang = language or self._language
        print(f"VoiceDesign: generating preview for description='{description[:80]}...'"
              f"{f', seed={seed}' if seed >= 0 else ''}")

        model = self._init_local_design()

        if seed >= 0:
            torch.manual_seed(seed)

        t_start = time.time()
        wavs, sr = model.generate_voice_design(
            text=sample_text,
            instruct=description,
            language=lang,
            non_streaming_mode=True,
            max_new_tokens=2048,
        )
        gen_time = time.time() - t_start

        if wavs is None or len(wavs) == 0:
            raise RuntimeError("VoiceDesign model returned no audio")

        audio = np.concatenate(wavs) if len(wavs) > 1 else wavs[0]
        duration = len(audio) / sr
        print(f"VoiceDesign: done in {gen_time:.1f}s -> {duration:.1f}s audio")

        # Save to previews directory
        previews_dir = os.path.join(os.path.dirname(os.path.dirname(__file__)), "designed_voices", "previews")
        os.makedirs(previews_dir, exist_ok=True)

        filename = f"preview_{int(time.time() * 1000)}.wav"
        wav_path = os.path.join(previews_dir, filename)
        self._save_wav(audio, sr, wav_path)

        return wav_path, sr

    def generate_design_voice(self, text, instruct_text, voice_data, output_path, model=None,
                              tts_text=None):
        """Generate audio using VoiceDesign model with combined description + instruct.

        The voice_data 'description' field provides the base voice identity,
        and the per-line instruct_text is appended for delivery/emotion direction.
        """
        import shutil

        base_desc = (voice_data.get("description") or "").strip()
        instruct = (instruct_text or "").strip()

        if base_desc and instruct:
            description = f"{base_desc}, {instruct}"
        elif base_desc:
            description = base_desc
        elif instruct:
            description = instruct
        else:
            print("Warning: Design voice has no description or instruct. Using generic.")
            description = "A clear, natural speaking voice"

        wav_path, sr = self.generate_voice_design(description=description, sample_text=text,
                                                  model=model)
        shutil.copy2(wav_path, output_path)
        return True

    # ── LoRA voice generation ────────────────────────────────────

    def generate_lora_voice(self, text, instruct_text, voice_data, output_path,
                            model=None, tts_text=None):
        """Generate audio using a LoRA-finetuned Base model.

        gateway 模式：走 VoxCPM2 原生 adapter（adapter_id）。
        local 模式：PEFT adapter 目录 + ref_sample.wav + training_meta.json。
        """
        if self._mode == "gateway":
            adapter_id = str(voice_data.get("adapter_id") or "").strip()
            if not adapter_id:
                print("Error: LoRA voice missing adapter_id")
                return False
            target = (model or voice_data.get("model") or "").strip()
            if target not in ("voxcpm2", "qwen3-tts"):
                target = "voxcpm2"
            return self._gateway_speak(text, instruct_text, "__lora__", voice_data,
                                       output_path, model=target, tts_text=tts_text)
        if self._mode == "imagehub":
            print("LoRA 音色需要网关 VoxCPM2 adapter；ImageHub 本机接口不支持。")
            return False
        try:
            import torch
            import time

            adapter_path = voice_data.get("adapter_path")
            if not adapter_path:
                print(f"Error: No adapter_path in voice_data")
                return False

            # Resolve relative paths against project root
            if not os.path.isabs(adapter_path):
                root_dir = os.path.dirname(os.path.dirname(__file__))
                adapter_path = os.path.join(root_dir, adapter_path)

            if not os.path.isdir(adapter_path):
                # Auto-download built-in adapters from HF
                adapter_id = os.path.basename(adapter_path)
                if adapter_id.startswith("builtin_"):
                    print(f"Adapter {adapter_id} not downloaded, attempting auto-download...")
                    try:
                        from hf_utils import download_builtin_adapter
                        builtin_dir = os.path.dirname(adapter_path)
                        download_builtin_adapter(adapter_id, builtin_dir)
                    except Exception as e:
                        print(f"Error: Auto-download failed for {adapter_id}: {e}")
                        return False
                else:
                    print(f"Error: LoRA adapter path not found: {adapter_path}")
                    return False

            # Load reference audio and text from adapter directory
            ref_wav_path = os.path.join(adapter_path, "ref_sample.wav")
            meta_path = os.path.join(adapter_path, "training_meta.json")

            if not os.path.exists(ref_wav_path):
                print(f"Error: ref_sample.wav not found in {adapter_path}")
                return False
            if not os.path.exists(meta_path):
                print(f"Error: training_meta.json not found in {adapter_path}")
                return False

            with open(meta_path, "r", encoding="utf-8") as f:
                meta = json.load(f)
            ref_text = meta.get("ref_sample_text", "")
            if not ref_text:
                print(f"Error: ref_sample_text missing from training_meta.json")
                return False

            print(f"TTS [local lora] generating for adapter={os.path.basename(adapter_path)}, "
                  f"text='{text[:50]}...'")

            model = self._init_local_lora(adapter_path)

            # Build or reuse voice clone prompt for this adapter
            if adapter_path not in self._lora_prompt_cache:
                audio_array, sample_rate = sf.read(ref_wav_path)
                if audio_array.ndim > 1:
                    audio_array = audio_array.mean(axis=1)
                print(f"Creating clone prompt for LoRA adapter...")
                prompt = model.create_voice_clone_prompt(
                    ref_audio=(audio_array, sample_rate),
                    ref_text=ref_text,
                    x_vector_only_mode=True,
                )
                self._lora_prompt_cache[adapter_path] = prompt
                print(f"Clone prompt cached for LoRA adapter.")

            prompt = self._lora_prompt_cache[adapter_path]

            # Build instruct_ids so the Base model can follow style prompts
            gen_extra = {}
            instruct = instruct_text or ""
            character_style = voice_data.get("character_style", "") or voice_data.get("default_style", "")
            if character_style:
                instruct = f"{instruct} {character_style}".strip()
            if instruct:
                instruct_formatted = f"<|im_start|>user\n{instruct}<|im_end|>\n"
                gen_extra["instruct_ids"] = model._tokenize_texts([instruct_formatted])

            t_start = time.time()
            wavs, sr = model.generate_voice_clone(
                text=text,
                voice_clone_prompt=prompt,
                non_streaming_mode=True,
                max_new_tokens=2048,
                **gen_extra,
            )
            gen_time = time.time() - t_start

            if wavs is None or len(wavs) == 0:
                print(f"Error: No audio generated for: '{text[:50]}...'")
                return False

            audio = np.concatenate(wavs) if len(wavs) > 1 else wavs[0]
            duration = len(audio) / sr
            rtf = duration / gen_time if gen_time > 0 else 0
            print(f"TTS [local lora] done: {gen_time:.1f}s -> {duration:.1f}s audio ({rtf:.2f}x real-time)")
            self._save_wav(audio, sr, output_path)
            return True

        except Exception as e:
            import traceback
            print(f"Error generating LoRA voice: {e}")
            traceback.print_exc()
            return False

    # ── Batch generation ─────────────────────────────────────────

    def generate_batch(self, chunks, voice_config, output_dir, batch_seed=-1):
        """Generate multiple audio files.

        Local mode: uses native list-based batch API for custom voices.
        External mode: sequential individual calls.

        Args:
            chunks: List of dicts with 'text', 'instruct', 'speaker', 'index' keys
            voice_config: Voice configuration dict
            output_dir: Directory to save output files
            batch_seed: Single seed for all generations (-1 for random)

        Returns:
            dict with 'completed' (list of indices) and 'failed' (list of (index, error) tuples)
        """
        results = {"completed": [], "failed": []}

        if not chunks:
            return results

        if self._mode == "gateway":
            return self._gateway_batch(
                chunks, voice_config, output_dir, batch_seed)
        if self._mode == "imagehub":
            return self._imagehub_batch(
                chunks, voice_config, output_dir, batch_seed)

        # Reset torch.compile state to prevent progressive slowdown
        # from dynamo guard accumulation across batches
        if self._compile_codec_enabled:
            self._reset_compile_cache()

        # Separate chunks by voice type
        custom_chunks = []
        clone_chunks = []
        lora_chunks = []
        design_chunks = []

        for chunk in chunks:
            speaker = chunk.get("speaker")
            voice_data = voice_config.get(speaker, {})
            voice_type = voice_data.get("type", "custom")

            if voice_type == "clone":
                clone_chunks.append(chunk)
            elif voice_type in ("lora", "builtin_lora"):
                lora_chunks.append(chunk)
            elif voice_type == "design":
                design_chunks.append(chunk)
            else:
                custom_chunks.append(chunk)

        # Process custom voice chunks
        if custom_chunks:
            if self._mode == "local":
                batch_results = self._local_batch_custom(custom_chunks, voice_config, output_dir, batch_seed)
            else:
                batch_results = self._sequential_custom(custom_chunks, voice_config, output_dir, batch_seed)
            results["completed"].extend(batch_results["completed"])
            results["failed"].extend(batch_results["failed"])
            self._clear_gpu_cache()

        # Process clone voice chunks (batched by speaker in local mode)
        if clone_chunks:
            if self._mode == "local":
                batch_results = self._local_batch_clone(clone_chunks, voice_config, output_dir)
            else:
                batch_results = {"completed": [], "failed": []}
                for chunk in clone_chunks:
                    idx = chunk["index"]
                    output_path = os.path.join(output_dir, f"temp_batch_{idx}.wav")
                    try:
                        success = self.generate_clone_voice(
                            chunk["text"], chunk["speaker"], voice_config,
                            output_path, chunk.get("instruct", "")
                        )
                        if success:
                            batch_results["completed"].append(idx)
                        else:
                            batch_results["failed"].append((idx, "Clone voice generation failed"))
                    except Exception as e:
                        batch_results["failed"].append((idx, str(e)))
            results["completed"].extend(batch_results["completed"])
            results["failed"].extend(batch_results["failed"])
            self._clear_gpu_cache()

        # Process LoRA voice chunks (batched by adapter in local mode)
        if lora_chunks:
            if self._mode == "local":
                batch_results = self._local_batch_lora(lora_chunks, voice_config, output_dir)
            else:
                batch_results = {"completed": [], "failed": []}
                for chunk in lora_chunks:
                    idx = chunk["index"]
                    output_path = os.path.join(output_dir, f"temp_batch_{idx}.wav")
                    speaker = chunk.get("speaker")
                    voice_data = voice_config.get(speaker, {})
                    try:
                        success = self.generate_lora_voice(
                            text=chunk["text"],
                            instruct_text=chunk.get("instruct", ""),
                            voice_data=voice_data,
                            output_path=output_path,
                        )
                        if success:
                            batch_results["completed"].append(idx)
                        else:
                            batch_results["failed"].append((idx, "LoRA voice generation failed"))
                    except Exception as e:
                        batch_results["failed"].append((idx, str(e)))
            results["completed"].extend(batch_results["completed"])
            results["failed"].extend(batch_results["failed"])
            self._clear_gpu_cache()

        # Process design voice chunks (sequential — each line has unique description)
        if design_chunks:
            for chunk in design_chunks:
                idx = chunk["index"]
                output_path = os.path.join(output_dir, f"temp_batch_{idx}.wav")
                speaker = chunk.get("speaker")
                voice_data = voice_config.get(speaker, {})
                try:
                    success = self.generate_design_voice(
                        text=chunk["text"],
                        instruct_text=chunk.get("instruct", ""),
                        voice_data=voice_data,
                        output_path=output_path,
                    )
                    if success:
                        results["completed"].append(idx)
                    else:
                        results["failed"].append((idx, "Design voice generation failed"))
                except Exception as e:
                    results["failed"].append((idx, str(e)))

        return results

    # ── Connection test ──────────────────────────────────────────

    # ── Local backend methods ────────────────────────────────────

    def _local_generate_custom(self, text, instruct_text, speaker, voice_config, output_path):
        """Generate custom voice audio using local Qwen3-TTS model."""
        try:
            import torch

            voice_data = voice_config.get(speaker)
            if not voice_data:
                print(f"Warning: No voice configuration for '{speaker}'. Skipping.")
                return False

            voice = voice_data.get("voice", "Ryan")
            default_style = voice_data.get("default_style", "")
            seed = int(voice_data.get("seed", -1))

            instruct = instruct_text if instruct_text else (default_style if default_style else "neutral")

            import time

            print(f"TTS [local] generating with instruct='{instruct}' for text='{text[:50]}...'")

            model = self._init_local_custom()

            if seed >= 0:
                torch.manual_seed(seed)

            t_start = time.time()
            wavs, sr = model.generate_custom_voice(
                text=text,
                language=self._language,
                speaker=voice,
                instruct=instruct,
                non_streaming_mode=True,
                max_new_tokens=2048,
            )
            gen_time = time.time() - t_start

            if wavs is None or len(wavs) == 0:
                print(f"Error: No audio generated for: '{text[:50]}...'")
                return False

            # wavs is a list of numpy arrays; concatenate them
            audio = np.concatenate(wavs) if len(wavs) > 1 else wavs[0]
            duration = len(audio) / sr
            rtf = duration / gen_time if gen_time > 0 else 0
            print(f"TTS [local] done: {gen_time:.1f}s -> {duration:.1f}s audio ({rtf:.2f}x real-time)")
            self._save_wav(audio, sr, output_path)
            return True

        except Exception as e:
            import traceback
            print(f"Error generating custom voice for '{speaker}': {e}")
            traceback.print_exc()
            return False

    def _local_generate_clone(self, text, speaker, voice_config, output_path,
                              instruct_text=""):
        """Generate voice-cloned audio using local Qwen3-TTS Base model."""
        try:
            import torch

            voice_data = voice_config.get(speaker)
            if not voice_data:
                print(f"Warning: No voice configuration for '{speaker}'. Skipping.")
                return False

            seed = int(voice_data.get("seed", -1))

            import time

            print(f"TTS [local clone] generating for speaker='{speaker}', text='{text[:50]}...'")

            prompt = self._get_clone_prompt(speaker, voice_config)
            model = self._init_local_clone()

            if seed >= 0:
                torch.manual_seed(seed)

            gen_extra = {}
            style = (instruct_text or "").strip()
            if style:
                instruct_formatted = f"<|im_start|>user\n{style}<|im_end|>\n"
                gen_extra["instruct_ids"] = model._tokenize_texts(
                    [instruct_formatted])

            t_start = time.time()
            wavs, sr = model.generate_voice_clone(
                text=text,
                voice_clone_prompt=prompt,
                non_streaming_mode=True,
                max_new_tokens=2048,
                **gen_extra,
            )
            gen_time = time.time() - t_start

            if wavs is None or len(wavs) == 0:
                print(f"Error: No audio generated for: '{text[:50]}...'")
                return False

            audio = np.concatenate(wavs) if len(wavs) > 1 else wavs[0]
            duration = len(audio) / sr
            rtf = duration / gen_time if gen_time > 0 else 0
            print(f"TTS [local clone] done: {gen_time:.1f}s -> {duration:.1f}s audio ({rtf:.2f}x real-time)")
            self._save_wav(audio, sr, output_path)
            return True

        except Exception as e:
            import traceback
            print(f"Error generating clone voice for '{speaker}': {e}")
            traceback.print_exc()
            return False

    def _local_batch_custom(self, chunks, voice_config, output_dir, batch_seed=-1):
        """Batch generate custom voice using native list API with sub-batching.

        Autoregressive batch generation runs for as long as the longest sequence.
        Shorter sequences waste compute on padding. To minimize this, chunks are
        sorted by text length and split into sub-batches when the length ratio
        exceeds the configured threshold. Sub-batching can be disabled entirely
        via config, in which case everything runs as one batch.
        """
        import torch
        import time

        results = {"completed": [], "failed": []}

        texts = []
        speakers = []
        instructs = []
        indices = []

        for chunk in chunks:
            idx = chunk["index"]
            text = chunk.get("text", "")
            instruct_text = chunk.get("instruct", "")
            speaker_name = chunk.get("speaker", "")

            voice_data = voice_config.get(speaker_name, {})
            voice = voice_data.get("voice", "Ryan")
            character_style = voice_data.get("character_style", "") or voice_data.get("default_style", "")

            instruct = instruct_text if instruct_text else "neutral"
            if character_style:
                instruct = f"{instruct} {character_style}"

            texts.append(text)
            speakers.append(voice)
            instructs.append(instruct)
            indices.append(idx)

        total_text_chars = sum(len(t) for t in texts)

        # Sort by text length to group similar-length chunks together.
        # This reduces wasted padding during autoregressive generation
        # (the LLM runs until ALL sequences finish, so short chunks
        # waste compute waiting for long ones).
        sort_order = sorted(range(len(texts)), key=lambda i: len(texts[i]))
        texts = [texts[i] for i in sort_order]
        speakers = [speakers[i] for i in sort_order]
        instructs = [instructs[i] for i in sort_order]
        indices = [indices[i] for i in sort_order]

        model = self._init_local_custom()

        # Warmup on first batch to pre-tune MIOpen/GPU solvers
        if self._warmup_needed:
            print("Running batch warmup generation...")
            self._warmup_model(model)
            self._warmup_needed = False

        # Clear stale GPU cache from any prior generation to avoid
        # fragmented VRAM blocking large batch allocations (ROCm especially).
        self._clear_gpu_cache()


        max_items = self._estimate_max_batch_size(
            model, max_text_chars=len(texts[-1]),
        )
        sub_batches = self._build_sub_batches(texts, max_items=max_items)

        print(f"Batch [local]: generating {len(texts)} chunks ({total_text_chars} chars) "
              f"in {len(sub_batches)} sub-batch(es)...")

        t_total_start = time.time()
        total_audio_duration = 0.0

        for sb_idx, (start, end) in enumerate(sub_batches):
            sb_texts = texts[start:end]
            sb_speakers = speakers[start:end]
            sb_instructs = instructs[start:end]
            sb_indices = indices[start:end]
            sb_chars = sum(len(t) for t in sb_texts)

            print(f"  Sub-batch {sb_idx+1}/{len(sub_batches)}: {len(sb_texts)} chunks "
                  f"({sb_chars} chars, {len(sb_texts[0])}-{len(sb_texts[-1])} chars/chunk)")

            try:
                if batch_seed >= 0:
                    torch.manual_seed(batch_seed)

                t_start = time.time()
                wavs_list, sr = model.generate_custom_voice(
                    text=sb_texts,
                    language=[self._language] * len(sb_texts),
                    speaker=sb_speakers,
                    instruct=sb_instructs,
                    non_streaming_mode=True,
                    max_new_tokens=2048,
                )
                gen_time = time.time() - t_start

                if wavs_list is None:
                    for idx in sb_indices:
                        results["failed"].append((idx, "Batch returned None"))
                    continue

                sb_audio_duration = 0.0
                for i, (wav, idx) in enumerate(zip(wavs_list, sb_indices)):
                    try:
                        output_path = os.path.join(output_dir, f"temp_batch_{idx}.wav")
                        audio = self._concat_audio(wav)
                        self._save_wav(audio, sr, output_path)
                        results["completed"].append(idx)
                        duration = len(audio) / sr
                        sb_audio_duration += duration
                        print(f"    Chunk {idx} saved: {os.path.getsize(output_path)} bytes ({duration:.1f}s audio)")
                    except Exception as e:
                        print(f"    Error saving chunk {idx}: {e}")
                        results["failed"].append((idx, str(e)))

                total_audio_duration += sb_audio_duration
                sb_rtf = sb_audio_duration / gen_time if gen_time > 0 else 0
                print(f"  Sub-batch {sb_idx+1} done: {gen_time:.1f}s -> {sb_audio_duration:.1f}s audio ({sb_rtf:.2f}x RT)")

            except Exception as e:
                print(f"  Sub-batch {sb_idx+1} failed: {e}")
                for idx in sb_indices:
                    results["failed"].append((idx, f"Batch error: {e}"))

            # Free GPU memory between sub-batches to prevent VRAM exhaustion
            self._clear_gpu_cache()

        total_time = time.time() - t_total_start
        rtf = total_audio_duration / total_time if total_time > 0 else 0
        print(f"Batch total: {total_time:.1f}s -> {total_audio_duration:.1f}s audio ({rtf:.2f}x real-time)")



        return results

    def _local_batch_clone(self, chunks, voice_config, output_dir):
        """Batch generate clone voices, grouped by speaker.

        Chunks sharing the same speaker (same reference audio) are batched
        together through generate_voice_clone(text=[list], ...).
        Sub-batching by text length is applied within each speaker group.
        """
        import torch
        import time

        results = {"completed": [], "failed": []}

        # Group chunks by speaker
        speaker_groups = {}
        for chunk in chunks:
            speaker = chunk.get("speaker", "")
            speaker_groups.setdefault(speaker, []).append(chunk)

        model = self._init_local_clone()

        # Warmup on first batch to pre-tune MIOpen/GPU solvers
        # Uses CustomVoice model (not Base) since warmup just needs to
        # exercise MIOpen/GPU solvers and wake the GPU from deep sleep.
        if self._warmup_needed:
            warmup_model = self._init_local_custom()
            print("Running batch warmup generation...")
            self._warmup_model(warmup_model)
            self._warmup_needed = False

        self._clear_gpu_cache()


        t_total_start = time.time()
        total_audio_duration = 0.0

        for speaker, group in speaker_groups.items():
            try:
                prompt = self._get_clone_prompt(speaker, voice_config)
            except Exception as e:
                print(f"  Error building clone prompt for '{speaker}': {e}")
                for chunk in group:
                    results["failed"].append((chunk["index"], str(e)))
                continue

            texts = [c["text"] for c in group]
            indices = [c["index"] for c in group]
            instructs = [(c.get("instruct") or "").strip() for c in group]

            # Sort by text length for sub-batching efficiency
            sort_order = sorted(range(len(texts)), key=lambda i: len(texts[i]))
            texts = [texts[i] for i in sort_order]
            indices = [indices[i] for i in sort_order]
            instructs = [instructs[i] for i in sort_order]

            # Estimate max batch size from VRAM + clone prompt overhead
            clone_tokens = prompt[0].ref_code.shape[0] if prompt[0].ref_code is not None else 0
            ref_text_chars = len(prompt[0].ref_text) if prompt[0].ref_text else 0
            max_items = self._estimate_max_batch_size(
                model, clone_tokens, ref_text_chars, len(texts[-1]),
            )
            sub_batches = self._build_sub_batches(texts, max_items=max_items)

            print(f"Batch [clone] speaker='{speaker}': {len(texts)} chunks "
                  f"in {len(sub_batches)} sub-batch(es)")

            for sb_idx, (start, end) in enumerate(sub_batches):
                sb_texts = texts[start:end]
                sb_indices = indices[start:end]
                sb_instructs = instructs[start:end]

                print(f"  Sub-batch {sb_idx+1}/{len(sub_batches)}: {len(sb_texts)} chunks "
                      f"({len(sb_texts[0])}-{len(sb_texts[-1])} chars/chunk)")

                try:
                    gen_extra = {}
                    prompt_styles = [s for s in sb_instructs if s]
                    if prompt_styles:
                        gen_extra["instruct_ids"] = [
                            model._tokenize_texts(
                                [f"<|im_start|>user\n{s}<|im_end|>\n"])[0]
                            if s else None
                            for s in sb_instructs
                        ]
                    t_start = time.time()
                    wavs_list, sr = model.generate_voice_clone(
                        text=sb_texts,
                        voice_clone_prompt=prompt,
                        non_streaming_mode=True,
                        max_new_tokens=2048,
                        **gen_extra,
                    )
                    gen_time = time.time() - t_start

                    if wavs_list is None:
                        for idx in sb_indices:
                            results["failed"].append((idx, "Batch returned None"))
                        continue

                    sb_audio_duration = 0.0
                    for wav, idx in zip(wavs_list, sb_indices):
                        try:
                            output_path = os.path.join(output_dir, f"temp_batch_{idx}.wav")
                            audio = self._concat_audio(wav)
                            self._save_wav(audio, sr, output_path)
                            results["completed"].append(idx)
                            duration = len(audio) / sr
                            sb_audio_duration += duration
                        except Exception as e:
                            print(f"    Error saving chunk {idx}: {e}")
                            results["failed"].append((idx, str(e)))

                    total_audio_duration += sb_audio_duration
                    sb_rtf = sb_audio_duration / gen_time if gen_time > 0 else 0
                    print(f"  Sub-batch {sb_idx+1} done: {gen_time:.1f}s -> {sb_audio_duration:.1f}s audio ({sb_rtf:.2f}x RT)")

                except Exception as e:
                    print(f"  Sub-batch {sb_idx+1} failed: {e}")
                    for idx in sb_indices:
                        results["failed"].append((idx, f"Batch error: {e}"))

                self._clear_gpu_cache()

        total_time = time.time() - t_total_start
        rtf = total_audio_duration / total_time if total_time > 0 else 0
        print(f"Batch [clone] total: {total_time:.1f}s -> {total_audio_duration:.1f}s audio ({rtf:.2f}x real-time)")



        return results

    def _local_batch_lora(self, chunks, voice_config, output_dir):
        """Batch generate LoRA voices, grouped by adapter.

        Chunks sharing the same adapter are batched together through
        generate_voice_clone(text=[list], instruct_ids=[list], ...).
        Sub-batching by text length is applied within each adapter group.
        """
        import torch
        import time

        results = {"completed": [], "failed": []}
        root_dir = os.path.dirname(os.path.dirname(__file__))

        # Group chunks by adapter_path (resolved to absolute)
        adapter_groups = {}  # adapter_path -> (voice_data, [chunks])
        for chunk in chunks:
            speaker = chunk.get("speaker", "")
            voice_data = voice_config.get(speaker, {})
            adapter_path = voice_data.get("adapter_path", "")

            if not adapter_path:
                results["failed"].append((chunk["index"], "No adapter_path"))
                continue

            if not os.path.isabs(adapter_path):
                adapter_path = os.path.join(root_dir, adapter_path)

            if adapter_path not in adapter_groups:
                adapter_groups[adapter_path] = (voice_data, [])
            adapter_groups[adapter_path][1].append(chunk)

        self._clear_gpu_cache()


        # Warmup on first batch to pre-tune MIOpen/GPU solvers
        # Uses CustomVoice model (not Base) since warmup just needs to
        # exercise MIOpen/GPU solvers and wake the GPU from deep sleep.
        if self._warmup_needed:
            warmup_model = self._init_local_custom()
            print("Running batch warmup generation...")
            self._warmup_model(warmup_model)
            self._warmup_needed = False

        t_total_start = time.time()
        total_audio_duration = 0.0

        for adapter_path, (voice_data, group) in adapter_groups.items():
            if not os.path.isdir(adapter_path):
                print(f"  Error: adapter path not found: {adapter_path}")
                for chunk in group:
                    results["failed"].append((chunk["index"], f"Adapter not found: {adapter_path}"))
                continue

            # Load adapter and build/get clone prompt
            try:
                ref_wav_path = os.path.join(adapter_path, "ref_sample.wav")
                meta_path = os.path.join(adapter_path, "training_meta.json")
                if not os.path.exists(ref_wav_path) or not os.path.exists(meta_path):
                    raise FileNotFoundError(f"Missing ref_sample.wav or training_meta.json in {adapter_path}")

                with open(meta_path, "r", encoding="utf-8") as f:
                    meta = json.load(f)
                ref_text = meta.get("ref_sample_text", "")
                if not ref_text:
                    raise ValueError("ref_sample_text missing from training_meta.json")

                model = self._init_local_lora(adapter_path)

                if adapter_path not in self._lora_prompt_cache:
                    audio_array, sample_rate = sf.read(ref_wav_path)
                    if audio_array.ndim > 1:
                        audio_array = audio_array.mean(axis=1)
                    print(f"Creating clone prompt for LoRA adapter...")
                    prompt = model.create_voice_clone_prompt(
                        ref_audio=(audio_array, sample_rate),
                        ref_text=ref_text,
                        x_vector_only_mode=True,
                    )
                    self._lora_prompt_cache[adapter_path] = prompt
                    print(f"Clone prompt cached for LoRA adapter.")

                prompt = self._lora_prompt_cache[adapter_path]
            except Exception as e:
                print(f"  Error loading LoRA adapter {os.path.basename(adapter_path)}: {e}")
                for chunk in group:
                    results["failed"].append((chunk["index"], str(e)))
                continue

            character_style = voice_data.get("character_style", "") or voice_data.get("default_style", "")

            texts = [c["text"] for c in group]
            instructs_raw = [c.get("instruct", "") for c in group]
            indices = [c["index"] for c in group]

            # Sort by text length
            sort_order = sorted(range(len(texts)), key=lambda i: len(texts[i]))
            texts = [texts[i] for i in sort_order]
            instructs_raw = [instructs_raw[i] for i in sort_order]
            indices = [indices[i] for i in sort_order]

            # Estimate max batch size from VRAM + clone prompt overhead
            clone_tokens = prompt[0].ref_code.shape[0] if prompt[0].ref_code is not None else 0
            ref_text_chars = len(prompt[0].ref_text) if prompt[0].ref_text else 0
            max_items = self._estimate_max_batch_size(
                model, clone_tokens, ref_text_chars, len(texts[-1]),
            )
            sub_batches = self._build_sub_batches(texts, max_items=max_items)

            print(f"Batch [lora] adapter='{os.path.basename(adapter_path)}': {len(texts)} chunks "
                  f"in {len(sub_batches)} sub-batch(es)")

            for sb_idx, (start, end) in enumerate(sub_batches):
                sb_texts = texts[start:end]
                sb_instructs = instructs_raw[start:end]
                sb_indices = indices[start:end]

                print(f"  Sub-batch {sb_idx+1}/{len(sub_batches)}: {len(sb_texts)} chunks "
                      f"({len(sb_texts[0])}-{len(sb_texts[-1])} chars/chunk)")

                try:
                    # Build instruct_ids list for this sub-batch
                    instruct_ids = []
                    for inst in sb_instructs:
                        instruct = inst or ""
                        if character_style:
                            instruct = f"{instruct} {character_style}".strip()
                        if instruct:
                            instruct_formatted = f"<|im_start|>user\n{instruct}<|im_end|>\n"
                            instruct_ids.append(model._tokenize_texts([instruct_formatted])[0])
                        else:
                            instruct_ids.append(None)

                    gen_extra = {}
                    if any(iid is not None for iid in instruct_ids):
                        gen_extra["instruct_ids"] = instruct_ids

                    t_start = time.time()
                    wavs_list, sr = model.generate_voice_clone(
                        text=sb_texts,
                        voice_clone_prompt=prompt,
                        non_streaming_mode=True,
                        max_new_tokens=2048,
                        **gen_extra,
                    )
                    gen_time = time.time() - t_start

                    if wavs_list is None:
                        for idx in sb_indices:
                            results["failed"].append((idx, "Batch returned None"))
                        continue

                    sb_audio_duration = 0.0
                    for wav, idx in zip(wavs_list, sb_indices):
                        try:
                            output_path = os.path.join(output_dir, f"temp_batch_{idx}.wav")
                            audio = self._concat_audio(wav)
                            self._save_wav(audio, sr, output_path)
                            results["completed"].append(idx)
                            duration = len(audio) / sr
                            sb_audio_duration += duration
                        except Exception as e:
                            print(f"    Error saving chunk {idx}: {e}")
                            results["failed"].append((idx, str(e)))

                    total_audio_duration += sb_audio_duration
                    sb_rtf = sb_audio_duration / gen_time if gen_time > 0 else 0
                    print(f"  Sub-batch {sb_idx+1} done: {gen_time:.1f}s -> {sb_audio_duration:.1f}s audio ({sb_rtf:.2f}x RT)")

                except Exception as e:
                    print(f"  Sub-batch {sb_idx+1} failed: {e}")
                    for idx in sb_indices:
                        results["failed"].append((idx, f"Batch error: {e}"))

                self._clear_gpu_cache()

        total_time = time.time() - t_total_start
        rtf = total_audio_duration / total_time if total_time > 0 else 0
        print(f"Batch [lora] total: {total_time:.1f}s -> {total_audio_duration:.1f}s audio ({rtf:.2f}x real-time)")



        return results

    # ── External backend methods ─────────────────────────────────

    def _external_generate_custom(self, text, instruct_text, speaker, voice_config, output_path):
        """Generate custom voice audio via external Gradio server."""
        try:
            voice_data = voice_config.get(speaker)
            if not voice_data:
                print(f"Warning: No voice configuration for '{speaker}'. Skipping.")
                return False

            voice = voice_data.get("voice", "Ryan")
            default_style = voice_data.get("default_style", "")
            seed = int(voice_data.get("seed", -1))

            instruct = instruct_text if instruct_text else (default_style if default_style else "neutral")

            print(f"TTS [external] generating with instruct='{instruct}' for text='{text[:50]}...'")

            client = self._init_external()

            result = client.predict(
                text=text,
                language=self._language,
                speaker=voice,
                instruct=instruct,
                model_size="1.7B",
                seed=seed,
                api_name="/generate_custom_voice"
            )

            generated_audio_filepath = result[0]
            if not generated_audio_filepath or not os.path.exists(generated_audio_filepath):
                print(f"Error: No audio file generated for: '{text[:50]}...'")
                return False

            if os.path.getsize(generated_audio_filepath) == 0:
                print(f"Error: Generated audio file is empty for: '{text[:50]}...'")
                return False

            shutil.copy(generated_audio_filepath, output_path)
            return True

        except Exception as e:
            import traceback
            print(f"Error generating custom voice for '{speaker}': {e}")
            traceback.print_exc()
            return False

    def _external_generate_clone(self, text, speaker, voice_config, output_path,
                                 instruct_text=""):
        """Generate voice-cloned audio via external Gradio server."""
        try:
            from gradio_client import handle_file

            voice_data = voice_config.get(speaker)
            if not voice_data:
                print(f"Warning: No voice configuration for '{speaker}'. Skipping.")
                return False

            ref_audio = voice_data.get("ref_audio")
            ref_text = voice_data.get("ref_text")
            seed = int(voice_data.get("seed", -1))

            if not ref_audio or not ref_text:
                print(f"Warning: Clone voice for '{speaker}' missing ref_audio or ref_text. Skipping.")
                return False

            # Resolve relative paths against project root
            if not os.path.isabs(ref_audio):
                root_dir = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
                ref_audio = os.path.join(root_dir, ref_audio)

            if not os.path.exists(ref_audio):
                print(f"Warning: Reference audio not found for '{speaker}': {ref_audio}")
                return False

            client = self._init_external()

            result = client.predict(
                handle_file(ref_audio),
                ref_text,
                text,
                self._language,
                False,       # use_xvector_only
                "1.7B",
                200,         # max_chunk_chars
                0,           # chunk_gap
                seed,
                api_name="/generate_voice_clone"
            )

            generated_audio_filepath = result[0]
            if not generated_audio_filepath or not os.path.exists(generated_audio_filepath):
                print(f"Error: No audio file generated for: '{text[:50]}...'")
                return False

            if os.path.getsize(generated_audio_filepath) == 0:
                print(f"Error: Generated audio file is empty for: '{text[:50]}...'")
                return False

            shutil.copy(generated_audio_filepath, output_path)
            return True

        except Exception as e:
            import traceback
            print(f"Error generating clone voice for '{speaker}': {e}")
            traceback.print_exc()
            return False

    def _sequential_custom(self, chunks, voice_config, output_dir, batch_seed=-1):
        """Sequential custom voice generation for external mode (no native batch)."""
        results = {"completed": [], "failed": []}

        for chunk in chunks:
            idx = chunk["index"]
            output_path = os.path.join(output_dir, f"temp_batch_{idx}.wav")
            try:
                success = self.generate_custom_voice(
                    chunk.get("text", ""),
                    chunk.get("instruct", ""),
                    chunk.get("speaker", ""),
                    voice_config,
                    output_path,
                )
                if success:
                    results["completed"].append(idx)
                    print(f"Batch chunk {idx} saved: {os.path.getsize(output_path)} bytes")
                else:
                    results["failed"].append((idx, "Custom voice generation failed"))
            except Exception as e:
                results["failed"].append((idx, str(e)))

        return results

    # ── Utility ──────────────────────────────────────────────────

    @staticmethod
    def _save_wav(audio_array, sample_rate, output_path):
        """Save a numpy audio array as a WAV file."""
        # Ensure numpy array
        if not isinstance(audio_array, np.ndarray):
            audio_array = np.array(audio_array)
        # Flatten if needed
        if audio_array.ndim > 1:
            audio_array = audio_array.flatten()
        sf.write(output_path, audio_array, sample_rate)
