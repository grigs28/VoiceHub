# TTS 模型卸载与冷加载分析

日期：2026-12-10  
范围：70 ImageHub TTS 网关、70 BFF、50 VoiceHub  
现象：40 分钟内 `/api/load` 31 次、`/api/unload` 14 次、`/api/drain` 8 次；GPU 显存在 17GB 上下反复分配。

> 历史分析（2026-12-10）。TTS 已于 2026-12-12 迁到 71；VoiceHub 已删除自动 `/api/load`，现行接入见 `28-TTS迁移71后VoiceHub接入.md`。本文保留 70 时期现场记录。

## 一、结论

1. **VoiceHub 没有自动调用 `/api/unload`。**  
   它只会在模型切换时调用 `/api/load`；网关在加载新模型时内部卸载其他模型。

2. **真正频繁 unload 的来源是两处：**
   - ImageHub BFF 每个图像请求都调用 `_gateway_unload_all()`；
   - 网关 `_service_ready()` 在加载任一模型前卸载所有其他 TTS 模型。

3. **`/api/drain` 不卸载模型。**  
   它只设置几秒的 drain 窗口，让等待中的 TTS 请求继续等待。

4. **同秒出现 breeze ×5 + indextts2 ×5，说明请求层已经混合模型。**  
   网关同一时间只允许一个模型驻留，因此只能来回卸载/加载。

## 二、VoiceHub 侧

| 位置 | 作用 | 是否自动调用 |
|---|---|---|
| `alexandria/app/app.py:5459` `POST /api/unload` | 手动卸载本地 TTS 模型 | 否 |
| `alexandria/app/tts.py:701` `unload_models()` | 清空本地模型缓存 | 只被上面的接口调用 |
| `alexandria/app/tts.py:1336` `unload_design_model()` | 网关模式下空实现 | 调用无效果 |
| `alexandria/app/app.py:2623` `POST /api/tts/lora/unload` | 只卸载 LoRA adapter | 抽屉按钮显式调用 |
| `alexandria/app/tts.py:1080` `_gateway_ensure_model()` | 调 `POST /api/load` | 每次目标模型变化时调用 |

VoiceHub 的自动行为只有：

```text
模型变化 → POST /api/load
```

网关收到 `/api/load` 后，才会在内部卸载其他模型。

## 三、网关侧 unload 位置

70 `/opt/vLLM/imagehub/tts_multi/gateway.py`：

| 行号 | 代码 | 触发条件 | 卸载范围 |
|---|---|---|---|
| 456 | `_service_ready` BFF 托管分支 | 加载 qwen3-tts | 卸载所有其他模型 |
| 483 | `_service_ready` 普通分支 | 加载任一其他模型 | 卸载所有其他模型 |
| 505 | `_unload_model(model, hard=True)` | 目标模型无存活 worker | 只清目标模型残留 |
| 863 | `_unload_asr()` | TTS 模型冷加载前 | ASR，不是 TTS |
| 891 | `_ensure_model` 调 `_unload_asr` | ASR 有 loaded/running | ASR |
| 963 | `_bff_tts_unload()` | 卸载/切换 qwen3-tts | BFF 自管 TTS 服务 |
| 996 | `_unload_model()` | 上述各处调用 | 模型 worker 端口 |
| 1445 | `/api/lora/unload` | 显式调用 | 只卸载 adapter |
| 1847 | `/api/drain` | 图像优先窗口 | **不卸载** |
| 1883 | `/api/unload` | 外部 admin 调用 | 指定模型或全部空闲模型 |

### 关键代码

```python
# gateway.py _service_ready()
for other in WORKERS:
    if other != model and _alive_workers(other):
        _unload_model(other, hard=True)
```

- 只要模型不同，就卸载全部其他模型。
- 不区分其他模型是否在另一张 GPU。
- 这是“同一时间只驻留一个模型”的直接实现。

## 四、BFF 图像互斥 unload

70 `/opt/vLLM/imagehub/app.py`：

| 行号 | 作用 |
|---|---|
| 2007 | `_gateway_unload_all()`：调网关 `/api/unload`，卸载全部 TTS |
| 2021 | `_gateway_drain()`：只调 `/api/drain`，不卸载 |
| 2037 | `_tts_release_for_image()`：等 TTS 空闲 → drain → unload all |
| 2065 | 调用 `_gateway_drain(5)` |
| 2072 | 调用 `_gateway_unload_all()` |
| 2087 | `_image_session()`：每个图像请求入口调用 |

`_image_session()` 使用位置：

```text
app.py:3010
app.py:3448
app.py:3559
app.py:3760
app.py:4657
app.py:5223
app.py:5300
```

每个图像请求都会执行：

```text
_image_session()
→ _asr_release_for_image()
→ _tts_release_for_image()
   → _gateway_drain(5)
   → 等 TTS 空闲
   → _gateway_unload_all()
```

即使 TTS 已经空闲或已经卸载，也会再调用一次 `/api/unload`。

## 五、和 31 / 14 / 8 的对应

### `/api/drain` 8 次

来自 BFF 图像会话：

```text
_image_session → _tts_release_for_image → _gateway_drain(5)
```

drain 不卸载模型，只让 TTS 等待。

### `/api/unload` 14 次

从网关访问日志看，`/api/unload` 来源基本是：

```text
127.0.0.1 → ImageHub BFF
```

不是 50 VoiceHub。

网关内部模型切换的卸载走 worker `/unload`，不会产生网关 `/api/unload` 访问日志。  
因此 14 次 `/api/unload` 主要来自 BFF 图像会话；其余需按具体时间戳核对是否还有 admin/手动调用。

### `/api/load` 31 次

来源：

```text
192.168.0.50 → VoiceHub
```

放大原因：

1. 混合模型请求导致模型切换。
2. 语音合成对比每次新建 TTSEngine：
   ```text
   alexandria/app/app.py:2795
   ```
   新实例的 `_gateway_loaded` 为空，每次都会 `/api/load`。
3. BFF 图像请求刚卸载全部 TTS，VoiceHub 下次合成又要重新加载。

## 六、“同秒 breeze ×5 + indextts2 ×5”的原因

这说明请求层已经混合，不是网关随机卸载。

可能来源：

- 手动单段生成：没有统一模型队列，多次点击可同时发不同模型；
- 语音合成对比：多模型交叉；
- 多模型角色：同一段按模型列表逐个合成，与其他并行分段交错；
- 其他直接调用网关的客户端。

网关只能按“当前驻留模型”处理：

```text
先来 breeze → 卸 indextts2 → 加载 breeze
再来 indextts2 → 卸 breeze → 加载 indextts2
```

每切一次，GPU 显存重新分配一次。

## 七、哪些是“无故 unload”

| 调用 | 判断 |
|---|---|
| BFF `_gateway_unload_all` 每个图像请求都调 | **最接近无故**：不检查网关是否已经全空 |
| 网关 `_service_ready` 卸载所有其他模型 | 有原因，但范围过宽：没有按 GPU 判断冲突 |
| `_unload_asr` | 有条件；ASR 空闲会跳过 |
| VoiceHub `/api/unload` | 无自动调用 |
| LoRA `/api/lora/unload` | 只卸载 adapter |
| `/api/drain` | 不卸载 |

## 八、如果要做到“无特殊情况不 unload”（未实施）

1. **BFF**
   - `_tts_release_for_image` 先查网关是否已经全空；
   - 只在实际需要释放显存时 unload；
   - 不要每个图像请求都 unload 一遍。

2. **网关**
   - `_service_ready` 只卸载目标 GPU 上冲突的模型；
   - 允许不同模型分别驻留 GPU0/GPU1；
   - 或明确拆分两个网关实例。

3. **VoiceHub**
   - 对比页复用同一个 TTSEngine，避免每任务 `/api/load`；
   - 混合模型请求按模型分组/排队；
   - 手动单段生成增加模型感知队列，避免同秒交叉。

## 九、现场核对命令

```bash
# 网关 load/unload/drain 日志
journalctl -u tts-multi --since "2026-12-10 22:00:00" \
  | grep -E '/api/(load|unload|drain)'

# 网关队列
KEY=$(systemctl show tts-multi -p Environment --no-pager \
      | tr ' ' '\n' | sed -n 's/^TTS_GATEWAY_KEY=//p')
curl -s -H "Authorization: Bearer $KEY" http://127.0.0.1:5576/api/queue

# 网关状态
curl -s -H "Authorization: Bearer $KEY" http://127.0.0.1:5576/api/status/detail

# GPU 显存
nvidia-smi
```

## 十、VoiceHub 已去掉自动 load（2026-12-11）

VoiceHub 不再参与调度，已删除：

- `_gateway_ensure_model()` 及其本地 `_gateway_loaded` 缓存
- `_gateway_speak()` 前的自动 `/api/load`
- `_gateway_register_clone()` / `_gateway_register_design()` 前的自动 `/api/load`
- `design_voice()`、`_gateway_generate_design()` 里的自动 `/api/load`

现在 VoiceHub 只发：

```text
POST /api/speak
POST /api/voices/clone
POST /api/voices/design
```

由 ImageHub 的 `queue_sched` 和 `_service_ready()` 决定加载、排队、切换、卸载。

代价：首次合成/首次设计请求会包含模型冷加载时间；失败也通过对应请求返回。

实测（2026-12-11 00:32:22，50 → 70）：

```text
POST /api/voices/clone  200 OK
POST /api/speak        200 OK
没有 /api/load
```

`breeze-tts` 由 `/api/speak` 内部 `_service_ready()` 加载，VoiceHub 不再预热。

## 十一、当前结论

```text
VoiceHub 没有无故 unload
BFF 图像互斥是频繁 unload 的主要外部来源
网关模型切换是混合模型请求下的必然卸载
drain 不卸载，只是等待窗口
```

本文初版只做分析，未修改代码。ImageHub 侧已按本文结论完成修复，见第十一节。

## 十一、ImageHub 侧修复与核实（2026-12-10）

### 1. 与本文一致的结论

- VoiceHub 不自动 `/api/unload`，只发 `/api/load`：属实；
- 31 次 `/api/load` 来自 `192.168.0.50`：属实；
- 同秒 breeze ×5 + indextts2 ×5：任务表确认（创建时间 `1796916389`，22:46:29），
  同批 indextts2 请求实际耗时 258s；
- 网关 `_service_ready` 加载任一模型前卸载全部其它模型、不区分 GPU：属实。

### 2. 需要修正的一处归因

本文第四节把 14 次 `/api/unload` 主要归给“BFF 图像会话”。实际时间线：

- 22:53~22:56 在 ImageHub 上跑了 **3 条 + 5 条 Tela 视频并发测试**，视频同样走
  `_image_session()`，每个任务一次 `_gateway_drain` + `_gateway_unload_all`；
- 8 次 drain 与其中 8 次 unload 正好对应这批测试；
- 其余 unload 来自图像会话与网关内部调用。

结论方向不变（BFF 图像互斥是外部主要来源），但数字里含测试流量。

### 3. 已实施修复（ImageHub 仓库）

四个“跨域空转卸载”方向全部加上**明确空闲才跳过**的判断，判断一律 fail-closed
（状态查不到就照原逻辑卸载）：

| 方向 | 位置 | 版本 | 跳过条件 |
|---|---|---|---|
| TTS 网关 → BFF TTS | `tts_multi/gateway.py` `_bff_tts_unload()` | 1.29.35/1.29.36 | workers 非空且全部 `stopped` 且 `loaded` 为假 |
| BFF → ASR 网关 | `app.py` `_asr_gateway_unload()` | 1.29.37 | `/api/models` 所有模型 `running=0` 且 `loaded=0` |
| ASR → TTS 网关 | `asr_multi/gateway.py` `_unload_tts()` | 1.29.37 | `/health` 无 `resident`、无存活 worker、无 loading |
| TTS → ASR 网关 | `tts_multi/gateway.py` `_unload_asr()` | 1.29.38 | `/api/models` 所有模型 `running=0` 且 `loaded=0` |
| **BFF 图像互斥 → TTS 网关** | `app.py` `_gateway_unload_all()` | **1.29.39** | `/health` 无 `resident`、无存活 worker、无 loading |

本文第八节第 1 条（BFF 不要每个图像请求都 unload）已由 1.29.39 完成。

### 4. 现场验证

```text
45 秒窗口（期间有真实 TTS 流量）：
  imagehub  /api/unload 次数: 0
  asr-multi /api/unload 次数: 0
  tts-multi /api/unload 次数: 0

23:26 重启（v1.29.38）后至 23:34：
  /api/load 4 次（目标模型已驻留，走快速路径）
  ASR /api/unload 0 次
```

### 5. 尚未实施及原因

1. **网关按 GPU 判断冲突、允许两个模型分卡驻留**：当前不可行。实测 breeze-tts
   4 个 worker 占 ~17GB，indextts2 一套相近；两张 24GB 卡放不下两套模型。
   除非减少每卡 worker 数，否则“一次驻留一个模型”仍是硬约束。
2. **VoiceHub 侧两项（本文第八节第 3 条）仍未做**：
   - 对比页复用 `TTSEngine`，避免每个任务都发 `/api/load`；
   - 混合模型请求按模型分组/排队，减少整池换模型次数。
   这两项是降低切换成本的主要杠杆；修复后每批切换可从几十次降到 1~2 次。

### 6. 补充核对命令

```bash
# 网关健康（判断是否“明确空闲”的口径）
curl -s http://127.0.0.1:5576/health
# resident / loading_total / workers 计数 均为空，才算空闲

# ASR 网关模型状态
curl -s http://127.0.0.1:5577/api/models
# 所有模型 running=0 且 loaded=0，才算空闲
```

## 十二、当前混组调度逻辑（ImageHub 侧，2026-12-10）

### 1. “混组”在队列层怎么表示

所有模型请求进同一棵调度树，**target = 模型名**：

```text
queues = { "breeze-tts": [t1,t2,...], "indextts2": [t3,...], ... }
```

每个 target 独立排队，并发上限 = 该模型 worker 数；`active` 包含“已放行、
在 worker 里排队”的请求。全局 `queue_timeout`（默认 600s）、`queue_limit`
（默认 500）。

### 2. 放行顺序

`queue_sched._dispatch_locked()` 的固定顺序：

1. 当前目标（`_current`）队列非空 → 队首放行（并发未满时），不看其它模型；
2. 当前目标 `active > 0` → 不切换，哪怕别的模型等更久（允许饿死，不做老化）；
3. 当前目标彻底空闲（`active=0` 且自身队列空）才换目标：
   - 选等待人数最多的 target（平票取最早到达）；
   - `switch_debounce_ms`（默认 300ms）防抖，窗口内当前模型来请求则取消切换；
4. 第一个请求即使权重大于并发也放行，避免大批次永远排不上。

### 3. 换模型 = 整池卸载 + 重载

- `_hot_target()` 只读 `_resident` 快照（后台 2s 校正）；
- `_service_ready(model)` 发现目标未加载时，`_unload_model(other, hard=True)`
  杀掉其它所有模型的 worker，再启动目标池；
- 一次切换 = 卸 4 个 worker + 重载，实测 30~60s，期间新模型请求全部排队。

### 4. 混组的实际行为

以 22:46:29 同秒提交 breeze×5 + indextts2×5 为例：

```text
1. 选中一个模型作为 current（先到/多数派/已驻留者优先）
2. 它的请求按并发成块执行（4 条在跑，第 5 条等释放）
3. 另一个模型的 5 条严格排队等待（实测 indextts2 等 258s）
4. current 全部跑完 → 防抖 → 硬卸载 → 加载另一个模型（30~60s）→ 开跑
```

结论：当前混组是**按模型分块的时分复用**，不是同时驻留/并行服务两个模型；
切换成本 30~60s 是主要延迟来源（40 分钟 31 次 `/api/load`、14 次 unload）。

### 5. 明确语义

- 不抢占：在途任务必须跑完才切；
- 同模型连续优先，不会被另一模型的零星请求打断；
- 调度器只有一个 `_current`，GPU 上只驻留一个模型；
- 卸载/加载期间跨域互斥（TTS↔ASR↔IMG/VID）照常生效。

## 十四、ImageHub 侧结论与约束

1. **不做多模型同时驻留**。依据 `ImageHub/docs/TTS调度逻辑说明.md`：
   “一张 24G 卡同一时间只能驻留一个大模型，切换 = 卸载旧的 + 加载新的”；
   `docs/多域调度规则-2026-12-10.md`：hot 只读单一 `_resident["model"]`。
   曾试验“breeze→GPU0、indextts2→GPU1 双模型常驻”（v1.29.41），因不符合
   该规定已回滚（v1.29.42），settings 恢复 gpus [0,1]、每卡 2 worker。
2. **混组按文档规则执行**：同模型请求攒成一批（严格优先、允许饿死），
   当前目标 `active=0` 且 `waiting=0` 后才切换，多数派选目标、防抖可取消；
   混组的表现就是“按模型分块的时分复用”，切换成本 30~60s 属于规则内代价。
3. **已完成的修复**：空转卸载消除（1.29.35~1.29.40），只保证不再出现无谓
   `/api/unload` 与日志噪音；空闲判断改为严格校验（fail-closed）。
