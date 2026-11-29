# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## 项目概况

VoiceHub（书声）：中文网文 → 多角色有声剧的自动生产平台。**仓库目前处于调研 + 原型 + 改造基线阶段**：

- `docs/` — 需求、分轨方案对比、Alexandria 调研、提示词方案、踩坑、性能实测
- `tools/` — 三个针对样例书的原型脚本（只依赖 Python 3 标准库）
- `samples/` — 第 8-9 章标注 CSV
- `alexandria/` — 上游 Alexandria Audiobook（MIT）源码副本，作为 VoiceHub Web 改造基线；保留上游结构，不直接改上游 README/LICENSE

## 环境与部署（2026-11-29 确认）

| 环境 | 位置 | 职责 |
|---|---|---|
| 开发 | 本目录 `/opt/VoiceHub` | 改 Alexandria、UI、提示词、Docker 构建；不部署生产 |
| 生产 Web | `192.168.0.50` | 只跑 web/控制面，端口 `5555` + HTTPS；不装模型、不占 GPU |
| 模型调度中心 | `192.168.0.70` | ImageHub 生产 `/opt/vLLM/imagehub`，对外 `https://192.168.0.70:5569`；负责 GPU0/1 双路 TTS |

- 50 生产：容器 `voicehub-web:1.0.1`，数据 `/opt/voicehub/data`，TLS `/opt/voicehub/tls`，env `/opt/voicehub/voicehub.env`；Alexandria `tts.mode=imagehub`
- 70 生产：ImageHub `1.8.0`，TTS 2 worker `5570/5571`（GPU0/1），与图像模型互斥；50 专用 API Key 名 `voicehub-50`
- 联调：50 → 70 的单条 Custom、4 条 batch、Design→Clone 均通过；测试后 70 已恢复 `loaded=qwen`
- 50 的 LLM/DeepSeek Key 在 `data/config.json`，`/api/config` 返回 `***`；ImageHub URL/Key 只在 env，不进浏览器
- 50 不装 torch：LoRA/训练需走 70；批量 ≤1500 字/块，3000 字按 batch=1

README 规划的 `app/`（FastAPI 服务）、`prompts/`（提示词）**尚未创建**。没有构建系统、依赖清单、测试与 lint 配置；不要假设存在 `npm test` / `pytest` 之类的入口。

## 常用命令

```bash
# 规则分轨：读外部源 txt，写回外部目录（路径硬编码，见“环境依赖”）
python3 tools/gen_annotation.py

# DeepSeek 对照标注
DEEPSEEK_KEY=sk-... python3 tools/deepseek_annotate.py

# 渲染 WAV：<csv> <章节块序号> <输出wav> [并行路数]
python3 tools/render_audiobook.py \
  samples/御兽从零分开始_第8-9章_有声剧_合并标注.csv 1 /tmp/ch8.wav 2
python3 tools/render_audiobook.py \
  samples/御兽从零分开始_第8-9章_有声剧_合并标注.csv 2 /tmp/ch9.wav 2
```

**注意**：渲染脚本第 2 个参数是 CSV 里的**章节块序号（从 1 开始）**，不是真实章号——样例含第 8、9 章，因此取值是 `1` / `2`。脚本 docstring 里的 `<章节号 8|9>` 是错的。

没有测试命令。验证改动的方式：运行脚本，核对 CSV 行数/轨道分布，或检查输出 WAV 的时长与大小。

## 数据管线

```
源 txt (GB18030) → 标注 CSV → 按轨合并成块 → 逐块调 TTS → 按行序拼接 + 插静音 → WAV
```

### 标注 CSV（核心数据契约）

表头固定 7 列：

```
行号,文本,轨,情绪,声线参数,音效prompt,停顿时长ms
```

- 编码 UTF-8 **带 BOM**（`utf-8-sig`），CRLF 换行
- 轨取值：`旁白 / 乔桑 / 心声 / 牙宝 / 胖家鸠 / 漠尾狐 / 系统 / 章节标题`
- 下游按列下标取值（`r[1]` 文本、`r[2]` 轨、`r[6]` 停顿），改列序会破坏渲染

### 分轨（`tools/gen_annotation.py`）

纯正则：拆分 `“…”` 对白；引号内默认归乔桑，短拟声按前缀归宠兽；`【…】` → 系统；心理活动 → 心声；丢弃“乔桑道/她说”归属语；`第N章` 单独成行。

已知局限（`docs/02` 有实测量化）：**配角台词会误归乔桑**、情绪判断粗糙。最终方案是改为 LLM 标注 + 复查 pass（`docs/04`），不是继续加正则。

### 渲染（`tools/render_audiobook.py`）

- 章节切分：每个 `章节标题` 行开启新块；`章节标题` 轨本身**不配音**，直接跳过
- 合并：连续同轨行合并成一个请求，单请求上限 `MAX_CHUNK = 700` 字；相邻片段按标点决定是否补逗号
- 音色映射是硬编码的：旁白 → custom/Serena，乔桑 → custom/Vivian，心声 → Vivian + 近耳气声 instruct，系统/宠兽 → design + 动物或电子音 instruct；只有旁白/乔桑/心声带 `lane_ok`，其余强制 `lane=0`（design 模型单实例）
- 调用 `POST http://127.0.0.1:5570/api/tts/speak`，body `{variant,text,language,lane,speaker,instruct}`，返回 WAV 字节
- 并行：每个线程绑定一个 lane；结果按原下标回填，因此拼接顺序稳定；每块重试 3 次，失败块被跳过并告警
- 拼接时要求各块 WAV 参数一致，以第一块为准；静音按 CSV 的 `停顿时长ms` 补齐

## 架构决策（实现时不要推翻，除非有实测数据）

- **四轨模型**是相对 Alexandria 的核心差异：旁白 / 角色 / 心声 / 系统 / 宠兽 / 配角，见 `docs/04`。提示词必须禁止英文人名、禁止出现现有 IP 名（宝可梦等），只输出 JSON
- 吸收 Alexandria 的“LLM 标注 + 复查 pass + 每条 instruct”流程，但用中文网文轨道模型重写提示词
- **2 路并行（每卡 1 路）** 是性价比最优点，实测 1.8×；4 路无额外收益，3 路因负载不均更慢（`docs/06`）
- TTS 与 ImageHub 共用 GPU0/1 且**互斥**，需沿用 ImageHub 的 arbiter 门控
- 长任务要每段落库、断点续跑；音色 persona 要锁定（`save_voice_config`），不要每章重生成
- TTS 只会念人话，动物叫声最终需接 SFX 库；当前拟声字方案只是过渡

## 环境依赖（脚本硬编码，属于一次性原型）

- 源文本：`/opt/vLLM/ImageHub/upload/御兽从零分开始.txt`（GB18030，第 1006–1198 行为第 8-9 章）
- 标注输出也写到 `/opt/vLLM/ImageHub/upload/`
- TTS 服务需在本机 `127.0.0.1:5570` 运行，否则渲染无法进行
- `tools/deepseek_annotate.py` 必需环境变量 `DEEPSEEK_KEY`
- 模型地址 `https://api.deepseek.com/v1/chat/completions`，`max_tokens=60000`（推理会占 token，调小会截断）

这些脚本绑定一本样例书的路径和章节行号。做通用功能应在 `app/` 下新写，不要指望直接复用或“顺手重构”这三个脚本。

## 修改约定

- 文档、注释、提示词一律用中文
- 改动项目时同步更新 `NOTICE`（第三方归属与致谢）
- 仓库没有 `.gitignore`，生成的 WAV/中间产物不要混进提交
