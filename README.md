# VoiceHub（书声）

中文网文 → 多角色有声剧的自动生产平台。

- **输入**：一本 `txt`（第N章结构）或已有分章文本
- **处理**：LLM 自动分轨（旁白 / 主角 / 心声 / 系统 / 宠兽）→ 逐段 TTS → 拼接
- **输出**：整章音频、章节化 M4B、Audacity 多轨工程

## 现状（2026-11-29）

| 模块 | 状态 |
|---|---|
| 分轨标注 | ✅ 规则脚本 + DeepSeek 对照，见 `docs/02` |
| TTS 引擎 | ✅ Qwen3-TTS 1.7B（CustomVoice / VoiceDesign / Base），GPU0/1 |
| 并行渲染 | ✅ 2 路并行（每卡 1 路），实测 1.8× |
| 章节批量 | ✅ ImageHub 内已有队列（见 `docs/06`） |
| 参考实现 | ✅ Alexandria 已在本机跑通（见 `docs/03`） |
| 提示词本地化 | ⏳ 待做（见 `docs/04`） |

## 文档

- `docs/01-需求分析.md` — 目标、角色、功能矩阵、技术选型
- `docs/02-分轨方案与实测对比.md` — 我们的规则 vs DeepSeek vs Alexandria
- `docs/03-Alexandria调研与部署.md` — 参考实现的部署、能力、缺陷
- `docs/04-提示词本地化方案.md` — 四轨模型 + 中文网文提示词设计
- `docs/05-踩坑记录.md` — Docker/HF/TTS/GPU 一路踩过的坑
- `docs/06-性能实测.md` — 并发、耗时、显存、成本

## 目录规划

```
/opt/VoiceHub/
├── docs/            # 研究文档
├── app/             # 服务端（规划中，参考 Alexandria 结构）
├── prompts/         # 分轨/复查/音色 提示词
├── tools/           # 脚本：标注、渲染、合并
└── samples/         # 样例（第8-9章标注 CSV）
```

## 许可证与致谢

分轨/音色/导出等设计参考 [Finrandojin/alexandria-audiobook](https://github.com/Finrandojin/alexandria-audiobook)（MIT），
TTS 引擎为 [Qwen3-TTS](https://huggingface.co/Qwen)（Apache-2.0）。
