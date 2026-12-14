# 本地 TTS 发音控制实测与词典方案

日期：2026-12-08  
范围：只讨论 TTS 网关上运行的本地模型（当时在 `192.168.0.70:5576`；2026-12-12 起迁到 71，经 `50:8443/api/tts/gw` 透传），不包含阿里云、火山等云端 API。  
结论：**IndexTTS-2.5 是当前最适合接入发音词典的本地模型；MOSS15 有潜力但 worker 需要先修；CosyVoice3、Qwen3-TTS、Breeze、Fish 不能直接吃拼音。**

## 一、本地模型清单

| 模型 | 说明 | 克隆 | 设计 | 风格/指令 |
|---|---|---:|---:|---:|
| cosyvoice3 | Fun-CosyVoice3-0.5B | 是 | 是 | 是 |
| indextts2 | IndexTTS2 1.5B | 是 | 否 | 是 |
| indextts2-5 | IndexTTS-2.5 0.8B | 是 | 否 | 是 |
| breeze-tts | Breeze TTS 2 3B | 是 | 是 | 是 |
| fish-s2-pro | Fish Audio S2 Pro 4.56B | 是 | 否 | 是 |
| moss | MOSS-TTS-Local 1.7B | 是 | 否 | 否 |
| moss-vg | MOSS-VoiceGenerator 1.7B | 是 | 是 | 否 |
| moss15 | MOSS-TTS-Local v1.5 4B | 是 | 否 | 否 |
| moss15-8b | MOSS-TTS-v1.5 8B | 是 | 否 | 否 |
| qwen3-tts | Qwen3-TTS 1.7B 三合一 | 是 | 是 | 否 |

## 二、实测方法

测试参考音使用生产音色库中的 NARRATOR 参考音：

```text
/mnt/HDD/voicehub/voice_library/generated/mossvg_narrator.wav
时长：17.76 秒
参考文本：人生南北多歧路……水流花谢知何处。
```

通过网关接口：

```text
POST /api/voices/clone       注册测试音色
POST /api/speak              合成测试音频
```

测试文本：

```text
普通：银行行长来了。
IndexTTS 正确注音：银<行|HANG2>行<长|ZHANG3>来了。
IndexTTS 错误注音：银<行|XING2>行<长|CHANG2>来了。
MOSS 拼音：yin2 hang2 hang2 zhang3 lai2 le5。
CosyVoice 拼音：yin2 hang2 hang2 zhang3 lai2 le5。
```

## 三、实测结果

| 模型 | 普通文本 | 拼音/注音输入 | 结果 |
|---|---|---|---|
| IndexTTS-2.5 | 200，2.554s | 正确注音 200，2.113s | **注音生效** |
| IndexTTS-2 | 200，2.171s | 拼音替换 200，2.287s | 支持中文字符与拼音混合，但语法不同 |
| IndexTTS-2.5 | — | 错误注音 200，2.554s | 注音内容会影响结果 |
| MOSS15 | 200，约 2.8s | 纯拼音请求 500 | 当前 worker 连接崩溃，需修复 |
| CosyVoice3 | 200，2.160s | 拼音串 200，8.640s | 把拼音当字母/数字读，不能直接用 |
| Qwen3-TTS | 可用 | 无拼音入口 | 克隆走 `x_vector_only_mode`，没有词典控制 |
| Breeze TTS | 可用 | 无拼音控制 | 只支持设计/克隆/风格指令 |
| Fish S2 Pro | 可用 | 无拼音控制 | 只支持行内情绪 tag |

### IndexTTS-2.5

源码支持：

```text
<字或词|拼音>
```

示例：

```text
他在银<行|XING2>里<行|HANG2>走了半天，发现这笔业务办不<行|HANG2>。
```

拼音大写、带声调数字。`checkpoints/pinyin.vocab` 中存在：

```text
HANG2
ZHANG3
```

实测：

- 普通文本：`银行行长来了。` → 2.554s
- 正确注音：`银<行|HANG2>行<长|ZHANG3>来了。` → 2.113s
- 错误注音：`银<行|XING2>行<长|CHANG2>来了。` → 2.554s

说明注释不是被忽略，而是进入了 G2P 流程。

### IndexTTS-2（1.5B）

IndexTTS-2 也支持发音控制，但**语法和 2.5 不同**：

- 2.5：`<字|拼音>` 注音
- 2：中文字符与拼音 token 混合，拼音 token 直接参与建模
- 官方示例：

```text
之前你做DE5很好，所以这一次也DEI3做DE2很好才XING2，
如果这次目标完成得不错的话，我们就直接打DI1去银行取钱。
```

- 这里的 `DE5`、`XING2`、`DI1` 是拼音 token，不是给前一个字加注释
- 合法拼音参考 `checkpoints/pinyin.vocab`
- 官方说明：拼音控制并非对所有声母韵母组合都生效

本次实测：

```text
普通：银行行长来了。                 → 2.171s
拼音替换：YIN2 HANG2 HANG2 ZHANG3来了。 → 2.287s
字符+拼音追加：银YIN2行HANG2行HANG2长ZHANG3来了。 → 4.110s
```

“字符+拼音追加”明显变长，更像字符和拼音都被读出来；因此 IndexTTS-2 应该用**拼音替换**，不要用追加注音。

建议：

- 新项目优先 IndexTTS-2.5
- IndexTTS-2 作为兼容方案，网关按“拼音替换”处理
- 只替换真正有歧义的字，未命中的字保留中文

### MOSS15

MOSS 文档明确支持：

- 纯拼音
- 中文 + 拼音混合
- 拼音 + IPA

但当前 `moss15` worker 收到纯拼音后返回 500，日志是上游 audiocpp 连接断开：

```text
requests.exceptions.ConnectionError:
('Connection aborted.', RemoteDisconnected(...))
```

这不是明确的拼音语法错误，先需要网关修 worker，再做一次完整重测。

### CosyVoice3

README 提到 pronunciation inpainting，但本地推理链路没有暴露简单的注音接口。直接把拼音串当 text 传入：

```text
yin2 hang2 hang2 zhang3 lai2 le5。
```

返回 200，但音频从 2.16s 变成 8.64s，说明模型把拼音当字母和数字逐个读了。

结论：CosyVoice3 第一版不要直接传拼音，改用同音字替换，或由网关单独调研 ttsfrd/SSML。

### Qwen3-TTS

网关 worker 的克隆路径：

```python
"ref_text": "", "x_vector_only_mode": "true"
```

没有发现拼音、SSML、发音词典入口。多音字只能靠模型上下文，或者由 VoiceHub 前置同音字替换。

### Breeze TTS / Fish S2 Pro

源码和文档只体现：

- Breeze：设计/克隆/情绪语速指令
- Fish：行内情绪 tag

没有拼音控制。需要发音控制时只能同音字替换。

## 四、推荐方案

### 1. 网关标准注音协议

不要让网关维护作品词库。让 VoiceHub 把已经解析好的发音传给网关：

```json
{
  "model": "indextts2-5",
  "text": "银行行长来了。",
  "pronunciations": [
    {"text": "行", "pinyin": "HANG2", "occurrence": 1},
    {"text": "行", "pinyin": "HANG2", "occurrence": 2},
    {"text": "长", "pinyin": "ZHANG3"}
  ]
}
```

或者直接按模型传：

```json
{
  "text": "银行行长来了。",
  "tts_text": {
    "indextts2-5": "银<行|HANG2>行<长|ZHANG3>来了。",
    "moss15": "yin2 hang2 hang2 zhang3 lai2 le5。",
    "cosyvoice3": "银行行长来了。",
    "qwen3-tts": "银行航掌来了。"
  }
}
```

推荐第二种：VoiceHub 负责词典和优先级，网关只负责按模型选文本，职责最清晰。

### 2. 能力查询

新增：

```text
GET /api/pronunciation/capabilities
```

返回：

```json
{
  "indextts2-5": "inline_annotation",
  "indextts2": "mixed_pinyin",
  "moss15": "mixed_pinyin",
  "moss15-8b": "mixed_pinyin",
  "cosyvoice3": "homophone_only",
  "qwen3-tts": "homophone_only",
  "breeze-tts": "homophone_only",
  "fish-s2-pro": "homophone_only"
}
```

合成响应头：

```text
X-Pronunciation-Mode: inline_annotation
X-Pronunciation-Applied: 3
```

### 3. 各模型适配

| 模型 | 处理 |
|---|---|
| IndexTTS-2.5 | 多音字转 `<字|PINYIN>`，只标注歧义字 |
| IndexTTS-2 | 歧义字替换为拼音 token，例如 `YIN2HANG2HANG2ZHANG3`，不要追加在原字后面 |
| MOSS15 / MOSS15-8B | 命中词转带声调拼音 |
| CosyVoice3 | 先调研 ttsfrd/SSML；不支持则同音字 |
| Qwen3-TTS | 同音字替换 |
| Breeze / Fish | 同音字替换 |

## 五、系统库与作品库

放在 VoiceHub，不放进网关。

### 系统库

只收单一读音的字/词：

```text
蘧 → qú
駪 → shēn
姪 → zhí
笏 → hù
蘧公孙 → qú gōng sūn
监生 → jiàn shēng
相公 → xiàng gōng
```

不要把真正的多音字单字放进系统库：

```text
行、长、重、着、还、都、了、发、差、数
```

这些必须靠作品库词条或上下文模型。

### 作品库

只收本书特有：

```text
蘧公孙 → qú gōng sūn
翟买办 → zhái mǎi bàn
籥翟 → yuè dí
莺脰湖 → yīng dòu hú
张国重 → zhāng guó zhòng
```

优先级：

```text
作品库词条 > 作品库单字 > 系统库词条 > 系统库单字
```

同层：

```text
最长匹配 > priority > 先定义优先
```

匹配后锁定区间，短规则不能覆盖长规则。

### 系统库生成

建议自动生成一版再人工审核：

1. 取常用汉字 + 本书生僻字
2. 用 pypinyin `heteronym=True` 查全部读音
3. 只有 1 个读音的字写入系统库
4. 多音字不写入系统库单字
5. 本书高频专名写入作品库

## 六、界面

左侧“高级工具”下新增：

```text
发音词典
```

两个 Tab：

```text
[ 系统库 ] [ 作品库 ]
```

系统库：

- 全局共享
- 搜索、编辑、导入导出
- 显示来源、备注

作品库：

- 当前作品可编辑
- 原文、拼音、优先级、备注
- 支持角色级规则
- 冲突检测
- 试听一句话，显示命中规则
- 未命中多音字/生僻字报告

## 七、处理流程

```text
原文
→ 文本归一化
→ 作品库最长匹配
→ 系统库最长匹配
→ 剩余多音字交给模型或 g2pW
→ 按模型生成 tts_text
→ 调网关
```

每个分段保留：

```json
{
  "display_text": "监生",
  "tts_text": "见生",
  "annotations": [
    {"text": "监生", "pinyin": "jian4 sheng1", "source": "system"}
  ]
}
```

显示、字幕、导出用原文；只有送 TTS 的文本被改写。

## 八、实施顺序

**P0**

1. 网关支持 `pronunciations` / `tts_text`
2. IndexTTS-2.5 注音接入并回归测试
3. CosyVoice3/Qwen3-TTS/Breeze/Fish 统一同音字
4. VoiceHub 系统库 + 作品库 + 侧栏入口

**P1**

1. 修复 MOSS15 worker 500，接入混合拼音
2. 未命中报告
3. 试听预览、命中规则展示
4. 导入/导出

**P2**

1. CosyVoice3 ttsfrd/SSML 调研
2. 角色级发音规则
3. g2pW 上下文消歧

## 九、测试材料

本次实测音频：

```text
/tmp/idx25_plain.wav
/tmp/idx25_annot.wav
/tmp/idx25_annotwrong.wav
/tmp/idx25_correct.wav
/tmp/idx25_wrong.wav
/tmp/moss15_plain.wav
/tmp/moss15_pinyin.wav
/tmp/cosy_plain.wav
/tmp/cosy_pinyin.wav
```

测试参考音：

```text
/tmp/ref_narrator.wav
```

## 十、风险

- MOSS15 纯拼音当前 500，不能直接上线
- CosyVoice3 拼音串会被当字母读
- Qwen3-TTS/Breeze/Fish 没有注音入口
- IndexTTS 注音要控制数量，全句注音会影响韵律
- 系统库不能收多音字单字，否则会把错误读音锁死
- 作品库规则必须允许 override 和禁用
