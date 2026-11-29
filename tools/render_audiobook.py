#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""按合并标注 CSV 渲染有声剧：分轨配音 + 拼接。

用法：python3 render_audiobook.py <csv> <章节号 8|9> <输出wav> [路数]
音色映射：
  旁白   → custom/Serena（温暖柔和，替代偏尖锐的 Vivian）
  乔桑   → custom/Vivian
  心声   → custom/Vivian + 近耳吐槽指令
  系统   → design（电子合成音）
  宠兽   → design（动物叫声）
"""
import csv
import io
import json
import queue
import sys
import threading
import time
import urllib.request
import wave

TTS = "http://127.0.0.1:5570/api/tts/speak"
MAX_CHUNK = 700          # 单个请求最大字数

VOICE = {
    "旁白": {"variant": "custom", "speaker": "Serena", "instruct": None, "lane_ok": True},
    "乔桑": {"variant": "custom", "speaker": "Vivian", "instruct": None, "lane_ok": True},
    "心声": {"variant": "custom", "speaker": "Vivian",
             "instruct": "贴近麦克风的低声吐槽，带一点气声，语气克制不外放", "lane_ok": True},
    "系统": {"variant": "design",
             "instruct": "冷静的中性电子合成音，无情绪起伏，短促清晰", "lane_ok": False},
    "牙宝": {"variant": "design", "instruct": "短促的小狗吠叫声，不是人说话", "lane_ok": False},
    "胖家鸠": {"variant": "design", "instruct": "短促的鸟类鸣叫，不是人说话", "lane_ok": False},
    "漠尾狐": {"variant": "design", "instruct": "低沉的狐狸吼叫，不是人说话", "lane_ok": False},
}


def speak(text, cfg, lane=0):
    body = {"variant": cfg["variant"], "text": text, "language": "Chinese",
            "lane": lane if cfg.get("lane_ok") else 0}
    if cfg.get("speaker"):
        body["speaker"] = cfg["speaker"]
    if cfg.get("instruct"):
        body["instruct"] = cfg["instruct"]
    req = urllib.request.Request(TTS, data=json.dumps(body).encode(),
                                 headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=1800) as r:
        return r.read()


def wav_params(data):
    with wave.open(io.BytesIO(data)) as w:
        return (w.getnchannels(), w.getsampwidth(), w.getframerate()), \
               w.readframes(w.getnframes())


def concat(items):
    """items: [(wav_bytes, pause_ms_after)]"""
    params = None
    out = io.BytesIO()
    frames = []
    for data, pause in items:
        p, fr = wav_params(data)
        if params is None:
            params = p
        frames.append((fr, pause))
    ch, sw, sr = params
    with wave.open(out, "wb") as w:
        w.setnchannels(ch)
        w.setsampwidth(sw)
        w.setframerate(sr)
        for fr, pause in frames:
            w.writeframes(fr)
            if pause:
                w.writeframes(b"\x00" * int(sr * pause / 1000) * sw * ch)
    return out.getvalue()


def build_chunks(rows):
    """把连续同音色的行合成块，返回 [(track, text, pause_ms, nrows)]"""
    chunks = []
    cur_track, cur_text, cur_pause = None, "", 0
    for r in rows:
        track = r[2]
        if track not in VOICE:      # 章节标题/未知 → 当作旁白过渡，跳过
            continue
        text = r[1].strip()
        pause = int(r[6] or 220)
        if cur_track != track or len(cur_text) + len(text) > MAX_CHUNK:
            if cur_text:
                chunks.append((cur_track, cur_text, cur_pause, 0))
            cur_track, cur_text, cur_pause = track, text, pause
        else:
            sep = "" if cur_text.endswith(("。", "！", "？", "…")) else "，"
            cur_text += sep + text
            cur_pause = pause
    if cur_text:
        chunks.append((cur_track, cur_text, cur_pause, 0))
    return chunks


def main():
    csv_path, chap, out_path = sys.argv[1], int(sys.argv[2]), sys.argv[3]
    lanes = int(sys.argv[4]) if len(sys.argv) > 4 else 2

    rows = list(csv.reader(open(csv_path, encoding="utf-8-sig")))[1:]
    # 按章节切
    sections, cur, idx = {}, None, 0
    for r in rows:
        if r[2] == "章节标题":
            idx += 1
            cur = idx
            sections[cur] = []
            continue
        if cur is not None:
            sections[cur].append(r)
    if chap not in sections:
        print("没有找到第", chap, "个章节块"); sys.exit(1)
    part = sections[chap]

    chunks = build_chunks(part)
    total_chars = sum(len(c[1]) for c in chunks)
    print(f"章节块 {chap}：{len(part)} 行 → {len(chunks)} 个合成块，{total_chars} 字，{lanes} 路")

    results = [None] * len(chunks)
    q = queue.Queue()
    for i in range(len(chunks)):
        q.put(i)
    lock = threading.Lock()
    done = [0]
    t0 = time.time()

    def work(lane):
        while True:
            try:
                i = q.get_nowait()
            except queue.Empty:
                return
            track, text, pause, _ = chunks[i]
            cfg = VOICE[track]
            for attempt in range(3):
                try:
                    data = speak(text, cfg, lane if cfg.get("lane_ok") else 0)
                    results[i] = (data, pause)
                    break
                except Exception as e:  # noqa: BLE001
                    if attempt == 2:
                        print("块失败:", i, track, text[:20], e)
                    time.sleep(2)
            with lock:
                done[0] += 1
                if done[0] % 5 == 0 or done[0] == len(chunks):
                    print(f"  进度 {done[0]}/{len(chunks)} · {int(time.time()-t0)}s", flush=True)

    ths = [threading.Thread(target=work, args=(l,), daemon=True) for l in range(max(1, lanes))]
    for t in ths:
        t.start()
    for t in ths:
        t.join()

    ok = [x for x in results if x]
    if len(ok) != len(chunks):
        print(f"警告：{len(chunks)-len(ok)} 块未完成")
    wav = concat(ok)
    open(out_path, "wb").write(wav)
    dur = 0
    with wave.open(out_path) as w:
        dur = w.getnframes() / w.getframerate()
    print(f"完成：{out_path}  {len(wav)/1e6:.1f}MB  音频 {dur/60:.1f} 分钟  耗时 {int(time.time()-t0)}s")


if __name__ == "__main__":
    main()
