# Alexandria 调研与部署记录

> 参考实现：[Finrandojin/alexandria-audiobook](https://github.com/Finrandojin/alexandria-audiobook)（MIT，~1k star）
> 本机部署：2026-11-29，`/opt/vLLM/alexandria`，端口 **4200**，GPU0

---

## 1. 它是什么

基于 **Qwen3-TTS** 的多角色有声书生成器：
上传 txt/md/epub → LLM 标注成 `[{speaker, text, instruct}]` →（可选复查）→ 多角色 TTS → 合并导出。

## 2. 能力清单（实测）

| 能力 | 接口 | 实测 |
|---|---|---|
| LLM 分轨 | `POST /api/generate_script` | ✅ 4,403 字 → 133 条（DeepSeek 分 2 块，约 6 分钟） |
| 复查 | `POST /api/review_script` | ✅ 去归属语/拆合并 |
| 音色自动设计 | `POST /api/generate_personas` | ✅ 6 个角色全部设计（LLM 写描述 → VoiceDesign） |
| 批量渲染 | `POST /api/generate_batch` | ✅ 40 条 2 workers，约 8 分钟 |
| 逐条音频 | `voicelines/voiceline_XXXX_<speaker>.mp3` | ✅ |
| M4B / 多轨导出 | `/api/merge_m4b`、`/api/export_audacity` | 未测 |
| 合并 | `POST /api/merge` | ⚠️ 返回 started 但未产出文件（用 ffmpeg 手工合并） |

## 3. 部署要点（本机）

```bash
# 镜像（Docker Hub 预构建，10GB）
docker pull k8bit/alexandria-audiobook:latest

# 关键：本地已有 Qwen3-TTS 三个变体，做成离线 HF 缓存（硬链接，0 下载）
#   /opt/models/Qwen3-TTS/{Base,CustomVoice,VoiceDesign}
#   → /opt/vLLM/alexandria/hf_cache/hub/models--Qwen--Qwen3-TTS-12Hz-1.7B-<V>/
#        refs/main = <40位sha>, snapshots/<sha>/<文件硬链接>

docker run -d --name alexandria --gpus '"device=0"' --ipc=host -p 4200:4200 \
  -e ALEXANDRIA_CONFIG_PATH=/alexandria/config/config.json \
  -e HF_HUB_OFFLINE=1 \
  -v /opt/vLLM/alexandria/data/output:/alexandria/voicelines \
  -v /opt/vLLM/alexandria/hf_cache:/root/.cache/huggingface \
  k8bit/alexandria-audiobook:latest
```

## 4. 发现的缺陷（都要在 VoiceHub 里修掉）

| # | 问题 | 现象 | 修法 |
|---|---|---|---|
| 1 | **配置路径不一致** | Web 存到 `/alexandria/config/config.json`，但 `generate_script.py` 读 `/alexandria/app/config.json` → 用默认 LLM（localhost:11434）连不上 | 统一读 `ALEXANDRIA_CONFIG_PATH` |
| 2 | **`generation` 为 null 崩溃** | 配置里 `"generation": null` → `AttributeError: 'NoneType'` | 读配置时给默认 dict |
| 3 | **max_tokens 截断** | 默认 4096，DeepSeek 先输出推理 → JSON 被截断，整块失败 | 提到 32000；或让 LLM 少推理 |
| 4 | **离线缓存要硬链接** | 用符号链接 → 容器内悬空 → "couldn't find them in cached files" | 硬链接（同一文件系统，0 空间占用） |
| 5 | **容器内状态不持久** | `annotated_script.json`、`voice_config.json` 在 `/alexandria/`，未挂载 → 重启全丢 | 挂载或落库 |
| 6 | **音色描述跑偏** | 主角描述出现 "Pokémon-style"（违反设定） | 提示词里明确禁止；用中文描述 |
| 7 | **merge 不出文件** | `/api/merge` 返回 started，`voicelines/` 无合并产物 | 查 ffmpeg 调用；或自己做 |

## 5. 值得吸收的设计

1. **两段式提示词**：`system_prompt` 定输出格式 + `user_prompt` 带上下文；每块带**角色表 + 前 3 条**保证连贯
2. **复查 pass**：专门的第二阶段提示词做"剥归属语 / 拆错分 / 合并过度切分"
3. **instruct 表演指令**：每条都带，直接驱动 TTS 情绪
4. **音色设计流程**：角色 → LLM 生成音色描述 → VoiceDesign 合成
5. **导出三件套**：MP3 / 章节化 M4B / Audacity 多轨 ZIP

## 6. 结论

**Alexandria 是优秀的"骨架"，但中文网文适配不足**：
- 轨道模型是"人"，没有"旁白/心声/系统/宠兽"的概念
- 提示词面向英文小说

VoiceHub 的做法：**借鉴它的流程与提示词结构，用我们的四轨模型重写提示词**（见 `04`）。
