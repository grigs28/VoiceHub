# TTS 迁移 71 后 VoiceHub 接入

日期：2026-12-13（更新）  
依据：`/opt/vLLM/ImageHub/docs/TTS多模型API调用说明.md`（最后更新 2026-12-13）

## 一、入口

TTS 域在 71，但 VoiceHub 不直连 71，统一走中心透传：

```text
BASE = https://192.168.0.50:8443/api/tts/gw
```

- 鉴权：`X-Api-Key: ih-...`
- VoiceHub 现有路径拼接不变：`/api/models`、`/api/speak`、`/api/voices/clone`、`/api/voices/design`
- `/api/speak` 自动加载模型，**不要**调 `/api/load`
- 71 的 `5576` 只监听回环；`70:5576` 已下线

## 二、生产配置（2026-12-13 已应用）

`/app/data/config.json`（→ `/mnt/HDD/voicehub/novels/儒林外史_b9b34e/config.json`）：

```json
{
  "gateway_url": "https://192.168.0.50:8443/api/tts/gw",
  "gateway_key": "<ImageHub API Key>",
  "model": "qwen3-tts",
  "title_model": "qwen3-tts",
  "dict_model": "qwen3-tts",
  "design_model": "qwen3-tts"
}
```

`/opt/voicehub/voicehub.env`：

```text
VOICEHUB_TTS_GATEWAY_URL=https://192.168.0.50:8443/api/tts/gw
VOICEHUB_TTS_GATEWAY_KEY=<ImageHub API Key>
VOICEHUB_TTS_GATEWAY_VERIFY=/tls/tproxy-ca.crt
```

- 证书：中心 `8443` 由 nginx 提供，CN=`192.168.0.50`，由 TProxy Root CA 签发；
  CA 已复制到 `/opt/voicehub/tls/tproxy-ca.crt`，容器内路径 `/tls/tproxy-ca.crt`；
- 容器用 `--env-file` 重建后生效；`voicehub-web:0.3.25`；
- 备份：`config.json.bak-20261213-030730`、`voicehub.env.bak-20261213-030730`。

## 三、实测

| 项 | 结果 |
|---|---|
| `GET /api/tts/gw/api/models` | 200 |
| `POST .../api/speak` `qwen3-tts` | 200，16.5s，88KB |
| `POST .../api/speak` `breeze-tts` | 503「加载失败（显存不足或服务异常）」 |
| `POST .../api/speak` `indextts2` | 503 同上 |
| `POST .../api/speak` `cosyvoice3` | 503 同上 |
| VoiceHub `TTSEngine` 克隆 + 合成（NARRATOR） | ok，21.0s，115KB |

71 当前只有 **qwen3-tts** 能真正合成，其余模型加载失败。所以生产四个模型字段临时全部改为 `qwen3-tts`。

等 ImageHub 修好 71 的其它模型后，按备份改回：

```text
model = breeze-tts
title_model = indextts2
dict_model = indextts2
design_model = breeze-tts
```

## 四、注意

- 71 单卡 GPU0；qwen3-tts 1 个 worker，网关并发 2。VoiceHub `parallel_workers=8` 会在网关排队，
  `docs/27` 的分段/整体预计会偏乐观，需要按实际速率重新校准。
- 71 BFF 的 TTS 租约在空闲后停 worker，下一次请求约 8 秒冷加载；由服务端调优，VoiceHub 不预热。
- 71 的 TTS 表由中心抽屉托管；不要直接改 71 本机 `settings.json`，中心标 `managed` 后会被覆盖。
- 发音控制：继续用 `tts_text`，与网关 §3.4.1 一致。

## 五、待办

| 项 | 归属 |
|---|---|
| 修 71 上 breeze/indextts2/cosyvoice3 等模型加载 | ImageHub |
| 修好后把生产模型字段改回 breeze/indextts2 | VoiceHub |
| 可选：把仓库里的默认 `70:5576`、UI 文案改成新入口 | VoiceHub |
