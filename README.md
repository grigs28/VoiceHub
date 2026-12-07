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
| 并行渲染 | ✅ 2 worker + batch，6 路 RTF 4.39–4.58（200/3000 字，见 `docs/07`） |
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
- `docs/07-TTS多路实测-2026-11-29.md` — 2/4/6 路 batch 与多 worker 实测
- `docs/08-50部署与70联调.md` — 50 web 部署、70 ImageHub 1.8.0、50→70 联调结果
- `docs/16-资源库音色.md` — 资源库“音色”tab、manifest 格式与站点分类
- `docs/17-音量平衡.md` — 角色/分段两级 LUFS 自动平衡与调节条

## 目录规划

```
/opt/VoiceHub/
├── docs/            # 研究文档
├── alexandria/      # Alexandria 源码副本（Web 改造基线）
├── app/             # 服务端（规划中，参考 Alexandria 结构）
├── prompts/         # 分轨/复查/音色 提示词
├── tools/           # 脚本：标注、渲染、基准测试
└── samples/         # 样例（标注 CSV、200 字测试样本、基准结果）
```

## 许可证与致谢

分轨/音色/导出等设计参考 [Finrandojin/alexandria-audiobook](https://github.com/Finrandojin/alexandria-audiobook)（MIT），
TTS 引擎为 [Qwen3-TTS](https://huggingface.co/Qwen)（Apache-2.0）。
