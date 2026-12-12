# TTS 迁移 71 后 VoiceHub 接入缺口

日期：2026-12-13  
参考：`/opt/vLLM/ImageHub/docs/TTS多模型API调用说明.md`、`TTS上71部署-2026-12-12.md`

## 一、结论

TTS 域已于 2026-12-12 从 70 迁到 71，网关只监听 `127.0.0.1:5576`。  
VoiceHub 生产仍配置 `http://192.168.0.70:5576`，**网关模式当前不可用**：

```text
50 容器 → http://192.168.0.70:5576/health → No route to host
50 容器 → https://192.168.0.70:5569/api/version → Connection refused
50 容器 → https://192.168.0.50:8443/api/tts/models → 401（中心路由存在）
```

文档给出的跨机入口是中心：

```text
https://192.168.0.50:8443/api/tts/*
  → 71:5578 Agent /agent/proxy/5569
  → 71 BFF 127.0.0.1:5569
  → 71 tts-multi 127.0.0.1:5576
```

但该入口目前只覆盖 ImageHub 自己的 TTS 页面，**没有 VoiceHub 需要的「按模型裸合成」接口**。

## 二、VoiceHub 实际调用的网关接口

| 用途 | VoiceHub 调用 | 中心是否有对应 |
|---|---|---|
| 模型列表 | `GET /api/models`（取 `capabilities`） | 无 `/api/tts/models` |
| 合成 | `POST /api/speak`（`model`、`voice_id`、`tts_text`、`adapter_id`、`emo_*`） | `/api/tts/speak` 只接受 qwen 的 `variant/speaker/instruct`，无 `model` |
| 克隆注册（按模型） | `POST /api/voices/clone`（multipart，带 `model`） | `/api/tts/voices/clone` 保存到 BFF 本地音色库，不接受 `model`，不返回网关 `voice_id` |
| 设计音色 | `POST /api/voices/design`（返回网关 `voice_id`） | `/api/tts/voices/design` 会落本地音色库，语义不同 |
| 发音能力 | `GET /api/pronunciation/capabilities` | 无 |
| LoRA | `GET/POST/DELETE /api/lora*` | 无 |
| 队列/状态 | `GET /api/queue`、`/api/status/detail` | `/api/tts/status` 不是同一份数据 |

结论：中心的 `/api/tts/*` 是 **BFF 业务接口**，不是网关透传；VoiceHub 需要的字段和返回形态都不同。

## 三、建议方案（推荐 A）

### A. ImageHub 在 71 BFF 增加网关透传（推荐）

在节点 BFF 增加一组原样透传，统一走 `_gw_post` / `_gw_get`，并纳入 TTS 租约：

```text
ANY /api/tts/gw/{path}
  → 127.0.0.1:5576/{path}
  → 返回状态码、Content-Type、WAV 字节、X-Audio-Seconds 等响应头
```

需要覆盖的网关路径：

```text
GET  /api/tts/gw/api/models
POST /api/tts/gw/api/speak
POST /api/tts/gw/api/voices/clone
POST /api/tts/gw/api/voices/design
GET  /api/tts/gw/api/voices
GET  /api/tts/gw/api/pronunciation/capabilities
GET  /api/tts/gw/api/queue
GET  /api/tts/gw/api/status/detail
GET  /api/tts/gw/api/lora
POST /api/tts/gw/api/lora/preload
POST /api/tts/gw/api/lora/unload
```

要求：

1. 透传不改请求体、不改响应体，尤其是 WAV 二进制和 `X-Pronunciation-*`、`X-LoRA-*`、`X-RTF` 响应头；
2. 每次请求申请 TTS 租约（`_tts_lease_acquire` / `_tts_lease_put`），与现有 `/api/tts/speak` 一致；
3. 中心侧继续按域路由 `/api/tts/*` → 71；
4. 鉴权沿用 ImageHub API Key（中心先校验，BFF 再校验）。

上线后 VoiceHub 只改配置：

```text
tts.gateway_url = https://192.168.0.50:8443/api/tts/gw
```

VoiceHub 现有路径拼接（`/api/speak`、`/api/models`…）完全不用改。

### B. 临时方案：走 71 Agent 代理 5576

```text
gateway_url = http://192.168.0.71:5578/agent/proxy/5576
```

- 需要 Agent 令牌；
- **不经过 TTS 租约**，绕过中心账本；
- 与 ImageHub `CLAUDE.md` 的「不能经代理直调模型服务端口」冲突；
- 只适合临时验证，不建议长期使用。

### C. 不使用

把 VoiceHub 迁到 71、或把 5576 开放到 `0.0.0.0`，都不符合现行部署规则。

## 四、迁移到 71 后的额外影响

### 1. 单卡

71 只有 GPU0，`tts_models[*].gpus=[0]`。VoiceHub 渲染并发和 ETA 会明显低于 70 双卡时期，`docs/27` 的 `整体预计` 会偏乐观，需要按实际速率重新校准。

### 2. 租约会让空闲 worker 停机

71 BFF 的 TTS 租约在最后一个请求结束时停 worker、释放 GPU。  
连续渲染时 8 路并发可以维持租约；但队列一旦出现空档，下一次请求会带约 8 秒冷加载。

如果 VoiceHub 渲染出现「每隔一批慢 8 秒」，优先在 ImageHub 侧给租约加空闲宽限（例如 30~60 秒），不要在 VoiceHub 侧做预热。

### 3. VoiceHub 仍不参与调度

`/api/speak` 在模型未加载时会自动拉起并加载（`TTS多模型API调用说明.md` §3.0.1），VoiceHub **不需要也不应该**调用 `/api/load`。与 `0.3.24` 的改动一致。

### 4. 发音控制

网关已提供：

```text
GET /api/pronunciation/capabilities
POST /api/speak { tts_text: {model: "..."} }
POST /api/speak { pronunciations: [...] }
```

VoiceHub 当前使用 `tts_text`，与文档推荐一致，无需改成 `pronunciations`。

### 5. 71 TTS 表由中心抽屉管理，不要直接改本机 settings

参考 `/opt/vLLM/ImageHub/docs/中心配置下拉方案-2026-12-12.md`（0.39.7~0.39.44）。

- 中心 `settings.servers[].domains.TTS.models` 是托管配置的唯一真源；
- 节点 BFF 启动后、TTL 60s、`acquire_model()` 前，用 `X-Agent-Token` 拉取并原子写入本机 `settings.json`；
- 只要中心把 TTS 域标为 `managed`，直接改 71 的 `settings.json` 会在下次拉取时被覆盖；
- 改模型启用、GPU、每卡 worker、兜底、超时、入库、保留天数，都应走 50 中心的服务器编辑抽屉；
- 改完不一定立即生效：TTS 要等下一次请求/启动，抽屉显示 applied revision 与“待重启”；
- TTS 卡数固定 1，并发只读 = 各卡 worker 之和，至少保留一个模型；
- `api_store` 的 `voice` 键只作用于 `/v1/audio/speech`，不影响网关裸 `/api/speak`；但 `/api/tts/gw/*` 透传仍应默认不落语音库。

2026-12-13 实查 71 `/api/config/status`：

```text
applied_epoch: null
pending_restart: []
last_error: ""
TTL 拉取已开启，但中心当前没有托管 71 的域，生效的是 71 本地 settings
```

71 当前生效的 TTS 表（单卡 GPU0）：cosyvoice3 4、indextts2 2、breeze-tts 2、
indextts2-5 1、voxcpm2 2，其余各 1；`tts_fallback = moss-vg`。

## 五、待办

| 项 | 归属 |
|---|---|
| 增加 `/api/tts/gw/*` 透传并纳入租约 | ImageHub |
| 71 TTS 表改中心抽屉，不直接改本机 settings.json | 运维 |
| 确认 71 单卡并发与租约宽限 | ImageHub |
| 改 `tts.gateway_url` 指向中心入口 | VoiceHub（等透传上线） |
| 重新测渲染 ETA（单卡） | VoiceHub |

本文只记录缺口，未修改 VoiceHub 代码。
