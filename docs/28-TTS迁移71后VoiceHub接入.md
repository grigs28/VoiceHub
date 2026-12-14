# TTS 迁移 71 后 VoiceHub 接入

日期：2026-12-14  
依据：`/opt/vLLM/ImageHub/docs/TTS多模型API调用说明.md`（最后更新 2026-12-14）

## 一、入口

```text
BASE = https://192.168.0.50:8443/api/tts/gw
X-Api-Key: ih-...
```

- VoiceHub 现有路径拼接不变：`/api/models`、`/api/speak`、`/api/voices/clone`、`/api/voices/design`
- `/api/speak` 自动加载模型，**不要**调 `/api/load`、`/api/unload`
- 71 的 `5576` 只监听回环；`70:5576` 已下线

## 二、按文档执行的调用规则

1. 先 `GET /api/models`，只选 `configured > 0` 的模型；以实时返回为准，不把某个模型的临时 503 当永久配置。
2. `POST /api/speak` 必须带 `model` + `text`。
3. 按 `capabilities` 传字段：preset → `speaker`；clone → `voice_id`；design/style → `instruct`。
4. qwen3-tts 的 `voice_id` 与 `instruct` 互斥；克隆时 VoiceHub 已强制清空 instruct。
5. 克隆注册的 `ref_text`：qwen3-tts 必填；VoiceHub 对所有克隆角色都要求 `ref_text`，满足要求。
6. 响应是 `audio/wav` 字节流；`X-Elapsed` 不含中心等待、排队和模型加载时间。
7. 错误体可能是 `{"detail":"..."}` 或 `{"error":"...","message":"..."}`，两种都要兼容。
8. 409 = 模型未配置并发/冲突；503 = 加载失败；429 = 队列满；504 = 排队或推理超时。
9. LoRA 写操作只认内部 `X-Lora-Key`，中心会剥离该头，**VoiceHub 不能经中心上传/卸载 adapter**；只能使用服务端已预置的 adapter。
10. `/api/voices` 只返回当前运行 worker 的音色库；删除音色未开放（404）。

## 三、生产配置

`/app/data/config.json`（→ `/mnt/HDD/voicehub/novels/儒林外史_b9b34e/config.json`）：

```json
{
  "gateway_url": "https://192.168.0.50:8443/api/tts/gw",
  "gateway_key": "<ImageHub API Key>",
  "model": "breeze-tts",
  "title_model": "indextts2",
  "dict_model": "indextts2",
  "design_model": "breeze-tts"
}
```

`/opt/voicehub/voicehub.env`：

```text
VOICEHUB_TTS_GATEWAY_URL=https://192.168.0.50:8443/api/tts/gw
VOICEHUB_TTS_GATEWAY_KEY=<ImageHub API Key>
VOICEHUB_TTS_GATEWAY_VERIFY=/tls/tproxy-ca.crt
```

- 中心 `8443` 由 nginx 提供，CN=`192.168.0.50`，TProxy Root CA 签发；
  CA 在 `/opt/voicehub/tls/tproxy-ca.crt`，容器内 `/tls/tproxy-ca.crt`。
- 备份：`config.json.bak-20261213-030730`、`voicehub.env.bak-20261213-030730`、
  `config.json.bak-models-20261214-142312`。

## 四、实测（2026-12-14）

网关直连（71 回环）：

| 模型 | 请求 | 结果 |
|---|---|---|
| breeze-tts | 无 voice_id/instruct | 400「需要 voice_id 或 instruct」 |
| breeze-tts | `instruct` 设计 | 200，49KB |
| indextts2 | text | 200，50KB |
| cosyvoice3 | text | 200，38KB |
| qwen3-tts | speaker | 200 |

VoiceHub `TTSEngine` + 生产克隆音色（NARRATOR）：

| 模型 | 结果 |
|---|---|
| breeze-tts | ok，5.6s，88KB |
| indextts2 | ok，43.8s，115KB |

生产接口整链路：

| 分段 | 模型 | 结果 |
|---|---|---|
| 第 0 段 | qwen3-tts（临时测试） | done，`voicelines/voiceline_0001_narrator.mp3` |
| 第 1 段 | breeze-tts（恢复后） | done，`voicelines/voiceline_0002_narrator.mp3` |

批量测试（2026-12-14 15:30，6 段 / 4 workers）：

```text
第 2–5 段   breeze-tts     4 段全部成功，约 36s
第 19–20 段 indextts2      字典命中；切模型后分别 93s、44s
总计                        174s，6 成功 / 0 失败
```

71 上 breeze / indextts2 / cosyvoice3 已可用；文档已把“只有 Qwen”改为“以 `/api/models` 实时为准”。

## 五、注意

- 71 单卡 GPU0，同一时间只驻留一个模型；切换模型有加载时间。请求结束后中心租约会被释放，BFF 的 `_tts_stop()` 只停 Qwen 托管 worker，**不会卸载 tts_multi 网关里的 breeze/indextts2/cosyvoice worker**；同一模型连续批次会复用 resident，不必然每次冷加载，切模型才会（实测 indextts2 切换后单段约 93s/44s）。
- 已知风险（Aster 侧待修，不影响本批渲染）：租约释放后中心可能把 GPU 记为空闲，而网关模型仍驻留占用显存，OCR 等域有抢卡可能。正确方向是“网关卸载成功后再 release”或“租约保持到卸载完成”，不是单纯加空闲宽限。
- VoiceHub 代码默认值仍是 `http://192.168.0.70:5576`（`app.py`、`static/js/app.js`、`static/index.html`），生产由 `/app/data/config.json` 与 `VOICEHUB_TTS_GATEWAY_URL` 覆盖为 `50:8443/api/tts/gw`，不影响运行；属 VoiceHub 侧代码清理项，不是 Aster 的要求。
- VoiceHub `parallel_workers=8`，qwen 只有 1 个 worker、网关并发 2；按实际模型调整，`docs/27` 的预计时间需重新校准。
- 当前分段状态（2026-12-14 已重置）：8359 段，`532` 个此前因模型加载失败留下的 `error` 已全部改为 `pending`（未锁定段，同时清除旧 QC 标记），现状 **8357 pending + 2 done**。备份：`/mnt/HDD/voicehub/novels/儒林外史_b9b34e/chunks.json.bak-reset-error-20261214-152152`。重置在无渲染任务时直接原子写回 JSON，未重启容器；重新渲染可覆盖全部未完成段。
- 文本最长 862 字；qwen 上限 2000、voxcpm2 5000，breeze/indextts2 无此约束。
