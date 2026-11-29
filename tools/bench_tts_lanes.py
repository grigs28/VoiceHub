#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""TTS 多路吞吐 spike（一次性测试脚本，不是生产调度器）。

在 70 的 qwen-tts 环境运行：
  /opt/conda3/envs/qwen-tts/bin/python tools/bench_tts_lanes.py \
      --lanes 2,4,6 --rounds 1 --mode both \
      --sample samples/bench_200x6.json \
      --output /tmp/tts_lanes.json

两种测法：
  workers: 2/4/6 个独立 worker 进程；4/6 路只加载 CustomVoice（放得下）
  batch:   固定 2 个 worker（GPU0/1），每个 worker 一次生成 1/2/3 条，
           用 Qwen3-TTS 的 list 批量接口模拟 2/4/6 个逻辑并发；
           可以配合 --all-variants 测完整 TTS 状态（每卡约 12.4GB）

运行前必须保证 GPU0/1 没有图像模型或 TTS 服务占用（脚本会检查显存并退出）。
生产路径必须由 ImageHub 的 arbiter 完成：等当前任务结束 -> 卸载 -> 加载 TTS。
"""
import argparse
import json
import multiprocessing as mp
import os
import statistics
import subprocess
import sys
import threading
import time
from pathlib import Path

INSTRUCT = "平静叙述"


def _cpu_times():
    with open("/proc/stat") as f:
        parts = f.readline().split()
    vals = [int(x) for x in parts[1:]]
    idle = vals[3] + (vals[4] if len(vals) > 4 else 0)
    return idle, sum(vals)


def _gpu_used_mb():
    try:
        out = subprocess.run(
            ["nvidia-smi", "--query-gpu=index,memory.used",
             "--format=csv,noheader,nounits"],
            capture_output=True, text=True, timeout=10).stdout
    except Exception:
        return {}
    used = {}
    for line in out.strip().splitlines():
        if not line.strip():
            continue
        idx, mem = [x.strip() for x in line.split(",")[:2]]
        used[int(idx)] = int(float(mem))
    return used


class GpuSampler(threading.Thread):
    def __init__(self):
        super().__init__(daemon=True)
        self.stop = threading.Event()
        self.max_mem = {}
        self.max_util = {}

    def run(self):
        while not self.stop.is_set():
            try:
                out = subprocess.run(
                    ["nvidia-smi",
                     "--query-gpu=index,memory.used,utilization.gpu",
                     "--format=csv,noheader,nounits"],
                    capture_output=True, text=True, timeout=5).stdout
                for line in out.strip().splitlines():
                    if not line.strip():
                        continue
                    idx, mem, util = [x.strip() for x in line.split(",")[:3]]
                    idx = int(idx)
                    self.max_mem[idx] = max(self.max_mem.get(idx, 0), int(float(mem)))
                    self.max_util[idx] = max(self.max_util.get(idx, 0), int(float(util)))
            except Exception:
                pass
            time.sleep(0.5)


def _load_models(model_dir, all_variants, torch):
    from qwen_tts import Qwen3TTSModel
    custom = Qwen3TTSModel.from_pretrained(
        model_dir, device_map="cuda:0", dtype=torch.bfloat16)
    extra = {}
    if all_variants:
        base = os.path.dirname(model_dir)
        extra["design"] = Qwen3TTSModel.from_pretrained(
            os.path.join(base, "VoiceDesign"),
            device_map="cuda:0", dtype=torch.bfloat16)
        extra["clone"] = Qwen3TTSModel.from_pretrained(
            os.path.join(base, "Base"),
            device_map="cuda:0", dtype=torch.bfloat16)
    return custom, extra


def _generate_single(model, text, speaker, language, max_new_tokens):
    return model.generate_custom_voice(
        text=text, language=language, speaker=speaker,
        instruct=INSTRUCT, non_streaming_mode=True,
        max_new_tokens=max_new_tokens)


def _generate_batch(model, texts, speaker, language, max_new_tokens):
    n = len(texts)
    return model.generate_custom_voice(
        text=list(texts),
        language=[language] * n,
        speaker=[speaker] * n,
        instruct=[INSTRUCT] * n,
        non_streaming_mode=True,
        max_new_tokens=max_new_tokens)


def _audio_duration(wav, sr):
    import numpy as np
    if isinstance(wav, (list, tuple)):
        if not wav:
            return 0.0
        audio = wav[0] if len(wav) == 1 else np.concatenate(wav)
    else:
        audio = wav
    return len(audio) / sr


def _worker(gpu, batches, model_dir, all_variants, speaker, language,
            max_new_tokens, torch_threads, barrier, ready_q, result_q):
    """每个 worker 绑定一张物理 GPU；在 spawn 子进程里才导入 torch。"""
    os.environ["CUDA_VISIBLE_DEVICES"] = str(gpu)
    os.environ.setdefault("OMP_NUM_THREADS", str(torch_threads))
    os.environ.setdefault("MKL_NUM_THREADS", str(torch_threads))
    try:
        import torch

        torch.set_num_threads(torch_threads)
        try:
            torch.set_num_interop_threads(1)
        except Exception:
            pass

        t_load = time.time()
        custom, _extra = _load_models(model_dir, all_variants, torch)
        load_s = time.time() - t_load

        # 预热：不计入测量
        _generate_single(custom, "你好，这是预热。", speaker, language, 64)
        torch.cuda.synchronize()

        mem_after_load = torch.cuda.memory_allocated() / 1024**3
        reserved = torch.cuda.memory_reserved() / 1024**3
        ready_q.put({"gpu": gpu, "load_s": round(load_s, 1),
                     "mem_gb": round(mem_after_load, 2),
                     "reserved_gb": round(reserved, 2), "error": None})
        barrier.wait(timeout=300)

        rows = []
        for round_idx, batch in enumerate(batches):
            torch.cuda.synchronize()
            t0 = time.time()
            if len(batch) == 1:
                wavs, sr = _generate_single(
                    custom, batch[0], speaker, language, max_new_tokens)
                wav_list = [wavs]
            else:
                wavs, sr = _generate_batch(
                    custom, batch, speaker, language, max_new_tokens)
                wav_list = list(wavs) if isinstance(wavs, (list, tuple)) else [wavs]
            torch.cuda.synchronize()
            gen_s = time.time() - t0
            durations = [_audio_duration(w, sr) for w in wav_list]
            rows.append({"round": round_idx, "batch": len(batch),
                         "chars": sum(len(t) for t in batch),
                         "gen_s": round(gen_s, 2),
                         "audio_s": round(sum(durations), 2),
                         "rtf": round(sum(durations) / gen_s, 3) if gen_s else 0})

        result_q.put({"gpu": gpu, "load_s": round(load_s, 1),
                      "mem_gb": round(mem_after_load, 2),
                      "reserved_gb": round(reserved, 2), "rows": rows,
                      "error": None})
    except Exception as e:  # noqa: BLE001 - spike 要暴露真实错误
        import traceback
        tb = traceback.format_exc()
        try:
            ready_q.put({"gpu": gpu, "error": f"{e}\n{tb}"})
        except Exception:
            pass
        try:
            barrier.wait(timeout=5)
        except Exception:
            pass
        try:
            result_q.put({"gpu": gpu, "error": f"{e}\n{tb}", "rows": []})
        except Exception:
            pass


def _run_one(lanes, mode, texts, args):
    if mode == "workers":
        worker_count = lanes
        gpus = [i % 2 for i in range(worker_count)]
        batches_per_worker = [[[texts[i % len(texts)]]] * args.rounds
                              for i in range(worker_count)]
        # 上面生成的是 round 列表，每个元素是单条 batch
    else:  # batch：固定 2 个 worker，每个 worker 一次处理 lanes/2 条
        if lanes % 2:
            return {"lanes": lanes, "mode": mode, "error": "batch 模式 lanes 必须是偶数"}
        worker_count = 2
        gpus = [0, 1]
        per_worker = lanes // 2
        batches_per_worker = []
        for w in range(worker_count):
            start = w * per_worker
            batch = texts[start:start + per_worker]
            while len(batch) < per_worker:
                batch.append(texts[len(batch) % len(texts)])
            batches_per_worker.append([list(batch) for _ in range(args.rounds)])

    ctx = mp.get_context("spawn")
    ready_q, result_q = ctx.Queue(), ctx.Queue()
    barrier = ctx.Barrier(worker_count + 1)
    procs = []
    for i in range(worker_count):
        p = ctx.Process(target=_worker, args=(
            gpus[i], batches_per_worker[i], args.model_dir, args.all_variants,
            args.speaker, args.language, args.max_new_tokens,
            args.torch_threads, barrier, ready_q, result_q))
        p.start()
        procs.append(p)

    ready, errors = [], []
    for _ in range(worker_count):
        msg = ready_q.get(timeout=args.load_timeout)
        ready.append(msg)
        if msg.get("error"):
            errors.append(msg["error"])
    if errors:
        for p in procs:
            p.terminate()
        try:
            barrier.abort()
        except Exception:
            pass
        return {"lanes": lanes, "mode": mode, "gpus": gpus,
                "error": errors[0].splitlines()[0], "details": errors[0],
                "workers": ready}

    sampler = GpuSampler()
    sampler.start()
    idle0, total0 = _cpu_times()
    t0 = time.time()
    barrier.wait(timeout=300)
    results = [result_q.get(timeout=args.run_timeout) for _ in range(worker_count)]
    wall = time.time() - t0
    idle1, total1 = _cpu_times()
    sampler.stop.set()
    sampler.join(timeout=2)
    for p in procs:
        p.join(timeout=10)
        if p.is_alive():
            p.terminate()

    cpu_pct = 0.0
    if total1 > total0:
        cpu_pct = (1.0 - (idle1 - idle0) / (total1 - total0)) * 100.0
    rows = [r for res in results for r in (res.get("rows") or [])]
    total_audio = sum(r["audio_s"] for r in rows)
    total_gen = sum(r["gen_s"] for r in rows)
    result_errors = [res["error"] for res in results if res.get("error")]
    return {
        "lanes": lanes, "mode": mode, "gpus": gpus,
        "workers": [{k: v for k, v in r.items() if k != "rows"} for r in ready],
        "wall_s": round(wall, 2),
        "requests": sum(r["batch"] for r in rows),
        "audio_s": round(total_audio, 2),
        "sum_gen_s": round(total_gen, 2),
        "rtf": round(total_audio / wall, 3) if wall else 0,
        "audio_per_wall": round(total_audio / wall, 3) if wall else 0,
        "mean_latency_s": round(statistics.mean([r["gen_s"] for r in rows]), 2)
        if rows else 0,
        "cpu_pct": round(cpu_pct, 1),
        "gpu_max_mem_mb": sampler.max_mem,
        "gpu_max_util_pct": sampler.max_util,
        "per_worker": [{k: v for k, v in res.items() if k != "rows"}
                       for res in results],
        "rows": rows,
        "error": result_errors[0] if result_errors else None,
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--lanes", default="2,4,6")
    ap.add_argument("--mode", choices=["workers", "batch", "both"], default="both")
    ap.add_argument("--rounds", type=int, default=1)
    ap.add_argument("--sample", default="samples/bench_200x6.json")
    ap.add_argument("--model-dir", default="/opt/models/Qwen3-TTS/CustomVoice")
    ap.add_argument("--speaker", default="Serena")
    ap.add_argument("--language", default="Chinese")
    ap.add_argument("--max-new-tokens", type=int, default=2048)
    ap.add_argument("--torch-threads", type=int, default=1)
    ap.add_argument("--all-variants", action="store_true",
                    help="每个 worker 也加载 Design/Clone；workers 模式仅 2 路，batch 模式固定 2 worker")
    ap.add_argument("--memory-limit-mb", type=int, default=3000,
                    help="GPU0/1 已用显存超过此值时拒绝开测")
    ap.add_argument("--allow-busy", action="store_true")
    ap.add_argument("--load-timeout", type=int, default=900)
    ap.add_argument("--run-timeout", type=int, default=3600)
    ap.add_argument("--output", default="/tmp/tts_lanes.json")
    args = ap.parse_args()

    texts = json.loads(Path(args.sample).read_text(encoding="utf-8"))
    if not texts:
        sys.exit("样本为空")
    print(f"样本: {args.sample}，{len(texts)} 段，长度 {[len(x) for x in texts]}")

    used = _gpu_used_mb()
    busy = {i: used.get(i, 0) for i in (0, 1) if used.get(i, 0) > args.memory_limit_mb}
    if busy and not args.allow_busy:
        print("GPU0/1 仍有显存占用，拒绝开测：", busy)
        print("请先等图像/TTS 任务结束并卸载（生产必须走 ImageHub 的排队/互斥）。")
        print("确认可以强测时加 --allow-busy。")
        sys.exit(2)
    print("GPU 已用显存(MB):", {i: used.get(i) for i in (0, 1)})

    modes = ["workers", "batch"] if args.mode == "both" else [args.mode]
    out = []
    for mode in modes:
        for lane_count in [int(x) for x in args.lanes.split(",") if x.strip()]:
            if mode == "workers" and args.all_variants and lane_count > 2:
                print(f"跳过 workers/{lane_count} 路：--all-variants 每 worker 约 12.4GB")
                continue
            print(f"\n===== {mode} / {lane_count} 路 =====")
            res = _run_one(lane_count, mode, texts, args)
            out.append(res)
            if res.get("error"):
                print("部分/全部失败:", res["error"].splitlines()[0])
            if res.get("rows"):
                print(f"wall={res['wall_s']}s audio={res['audio_s']}s "
                      f"RTF={res['rtf']} CPU={res['cpu_pct']}% "
                      f"GPU util={res['gpu_max_util_pct']} mem={res['gpu_max_mem_mb']}MB")
            elif not res.get("error"):
                print("无结果")
            time.sleep(5)  # 释放显存

    Path(args.output).write_text(
        json.dumps(out, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print("\n结果写入:", args.output)


if __name__ == "__main__":
    main()
