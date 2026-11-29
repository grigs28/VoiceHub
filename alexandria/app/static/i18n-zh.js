/* VoiceHub: 中文 UI 本地化层（可逆，不改上游 HTML/JS）。 */
(function () {
  "use strict";
  var uiLang = null;
  try { uiLang = localStorage.getItem("voicehub_lang"); } catch (e) {}
  if (uiLang === "en") {
    document.documentElement.lang = "en";
    return;
  }
  var MAP = {
  "Alexandria Audiobook": "VoiceHub 书声",
  "1. Setup": "1. 设置",
  "2. Script": "2. 脚本",
  "3. Voices": "3. 音色",
  "4. Editor": "4. 编辑器",
  "5. Result": "5. 结果",
  "Designer": "音色设计",
  "Preparer": "预处理",
  "Dataset": "数据集",
  "Training": "训练",
  "System Status": "系统状态",
  "Configuration": "配置",
  "Status": "状态",
  "LLM Settings (Script Generation)": "LLM 设置（脚本生成）",
  "Base URL": "Base URL",
  "URL for your OpenAI-compatible server (LM Studio, Ollama, etc.)": "OpenAI 兼容服务器地址（LM Studio、Ollama 等）",
  "API Key": "API Key",
  "Model Name": "模型名称",
  "TTS Settings (Voice Generation)": "TTS 设置（语音生成）",
  "TTS Mode": "TTS 模式",
  "External Server": "外部服务器",
  "Local Model": "本地模型",
  "Local loads model in-process; External connects to a Gradio TTS server": "本地模式在进程内加载模型；外部模式连接 Gradio TTS 服务器",
  "TTS Server URL": "TTS 服务器地址",
  "URL for the Qwen3-TTS Gradio server": "Qwen3-TTS Gradio 服务器地址",
  "Device": "设备",
  "Auto (best available)": "自动（最佳可用）",
  "CPU": "CPU",
  "Device for local model inference": "本地模型推理设备",
  "TTS Language": "TTS 语言",
  "Auto (detect)": "自动（检测）",
  "Language for audio synthesis only. To generate scripts in another language, edit the prompts under Prompt Settings (Advanced).": "仅用于音频合成。要生成其他语言的脚本，请在“提示词设置（高级）”中修改提示词。",
  "Parallel Workers": "并行数",
  "Concurrent TTS requests": "并发 TTS 请求数",
  "Batch Seed": "批量种子",
  "Seed for reproducibility": "用于复现的种子",
  "Compile Codec": "编译 Codec",
  "torch.compile the audio codec (~3-4x batch speed, slow first run)": "用 torch.compile 编译音频 codec（批量约 3–4 倍，首次较慢）",
  "Optimize Batch Order": "优化批处理顺序",
  "Group by voice type for GPU efficiency (disables sequential order)": "按音色类型分组以提升 GPU 效率（禁用顺序）",
  "Sub-batching": "子批处理",
  "Split batches by text length to reduce padding waste": "按文本长度拆分子批，减少 padding 浪费",
  "Min Sub-batch Size": "最小子批大小",
  "Min chunks before splitting": "拆分前的最小分段数",
  "Length Ratio": "长度比",
  "Max long/short ratio before split": "拆分前允许的最大长/短比",
  "Max Items/Batch": "每批最大条数",
  "Hard cap on sequences per sub-batch (0 = auto from VRAM estimate)": "每个子批的序列硬上限（0 = 按显存自动估算）",
  "Speaker Change Pause (ms)": "换说话人停顿（毫秒）",
  "Silence between different speakers on merge": "合并时不同说话人之间的静音",
  "Same Speaker Pause (ms)": "同说话人停顿（毫秒）",
  "Silence when same speaker continues on merge": "合并时同一说话人继续的静音",
  "Prompt Settings (Advanced)": "提示词设置（高级）",
  "Generation Settings": "生成设置",
  "Chunk Size (characters)": "分段大小（字符）",
  "Size of text chunks sent to LLM (characters). Smaller = more precise, larger = more context.": "发送给 LLM 的文本分段大小（字符）。越小越精确，越大上下文越多。",
  "Max Tokens (response)": "最大 Token 数（响应）",
  "Maximum tokens for LLM response. Increase if output is being truncated.": "LLM 响应的最大 Token 数。如果输出被截断，请调大。",
  "LLM Sampling Parameters": "LLM 采样参数",
  "Temperature": "温度",
  "Randomness (0 = deterministic)": "随机性（0 = 确定性）",
  "Top P": "Top P",
  "Nucleus sampling threshold": "核采样阈值",
  "Top K": "Top K",
  "Top-K token filtering (0 = disabled)": "Top-K Token 过滤（0 = 禁用）",
  "Min P": "Min P",
  "Minimum probability cutoff (0 = disabled)": "最小概率截断（0 = 禁用）",
  "Presence Penalty": "存在惩罚",
  "Penalize repeated topics": "惩罚重复主题",
  "Banned Tokens": "禁用 Token",
  "Comma-separated tokens the LLM is forbidden from generating. Use to disable thinking mode (e.g.": "禁止 LLM 生成的 Token，用逗号分隔。可用于关闭思考模式（例如",
  ").": "）。",
  "Merge consecutive narrator lines": "合并连续旁白行",
  "During script review, combine adjacent NARRATOR entries that share the same instruct into a single longer entry. Disable for better per-line voice direction control.": "复查脚本时，把 instruct 相同的相邻 NARRATOR 条目合并为一条更长的条目。关闭后可获得更精细的逐行表演控制。",
  "Prompt Customization": "提示词自定义",
  "System Prompt": "系统提示词",
  "Instructions for the LLM on how to convert text to script. Defines output format, rules, and style guidelines.": "指导 LLM 如何把文本转换为脚本的指令，定义输出格式、规则和风格。",
  "User Prompt Template": "用户提示词模板",
  "Template for each chunk. Use": "每个分段的模板。使用",
  "for chunk context and": "表示分段上下文，",
  "for the text content.": "表示文本内容。",
  "Review Prompt Customization": "复查提示词自定义",
  "Review System Prompt": "复查系统提示词",
  "Instructions for the LLM during the script review pass. Defines what errors to fix and how.": "指导 LLM 在脚本复查阶段修正哪些错误以及如何修正。",
  "Review User Prompt Template": "复查用户提示词模板",
  "Template for each review batch. Use": "每个复查批次的模板。使用",
  "for the script entries.": "表示脚本条目。",
  "Persona Prompt Customization": "角色音色提示词自定义",
  "Persona System Prompt": "角色音色系统提示词",
  "System instruction for the LLM during persona generation. Shared by basic and advanced modes.": "角色音色生成时给 LLM 的系统指令，基础和高级模式共用。",
  "Persona User Prompt Template": "角色音色用户提示词模板",
  "Template for basic per-speaker persona generation. Use": "基础逐角色音色生成的模板。使用",
  "for character name,": "表示角色名，",
  "for surrounding narration,": "表示周围旁白，",
  "for dialogue samples.": "表示对白样本。",
  "Persona Advanced Compilation Prompt": "角色音色高级编译提示词",
  "Template for advanced mode final compilation. Use": "高级模式最终编译的模板。使用",
  "for the accumulated character reference data.": "表示累积的角色参考数据。",
  "Reset to Defaults": "恢复默认",
  "Save Configuration": "保存配置",
  "Select Book/Novel (Text, Markdown, or EPUB)": "选择书籍/小说（Text、Markdown 或 EPUB）",
  "Single speaker mode": "单说话人模式",
  "— skip the LLM, narrate the whole text with one voice": "— 跳过 LLM，用同一个声音朗读全文",
  "Speaker name": "说话人名称",
  "Voice direction": "表演指令",
  "Useful for first-person memoirs, non-fiction, or anything without distinct characters.": "适用于第一人称回忆录、非虚构或没有明显角色的作品。",
  "Generate Annotated Script": "生成标注脚本",
  "Sends the book to your LLM to split it into annotated chunks with speaker labels and voice directions.": "把书发送给 LLM，切分为带说话人标签和表演指令的标注分段。",
  "Review Script (Optional)": "复查脚本（可选）",
  "Runs a second LLM pass to fix speaker misattributions or formatting issues. Only needed if the generated script has problems.": "运行第二次 LLM 复查，修正说话人误判或格式问题。仅在生成脚本有问题时需要。",
  "Context Window": "上下文窗口",
  "Contextual Review (+/- N)": "上下文复查（前后 N 条）",
  "Contextual review runs in batched LLM calls and will show an estimate after you start it.": "上下文复查会分批调用 LLM，启动后会显示预估。",
  "Reviews each dialog with N entries before and after to fix missed segmentation and wrong speaker labels in difficult author styles.": "对每段对白结合前后 N 条一起复查，修正困难作者风格下的漏切分和说话人误判。",
  "Saved Scripts": "已保存脚本",
  "Save Current": "保存当前",
  "No saved scripts yet.": "还没有保存的脚本。",
  "Script name (e.g. The Great Gatsby)": "脚本名称（例如：了不起的盖茨比）",
  "Voice Configuration": "音色配置",
  "Voices are detected from the generated script. Changes are saved automatically.": "音色从生成脚本中自动识别，修改会自动保存。",
  "Generate Personas": "生成角色音色",
  "Advanced": "高级",
  "Batch": "批量",
  "Voice Parsing Logs": "音色解析日志",
  "Voice Designer": "音色设计器",
  "Design new voices from text descriptions. Generated voices can be saved and used as clone sources in the Voices tab.": "用文字描述设计新音色。生成的音色可以保存，并在“音色”页作为克隆源使用。",
  "Voice Description": "音色描述",
  "Describe the voice characteristics you want": "描述你想要的音色特征",
  "Sample Text": "示例文本",
  "The ancient library stood at the crossroads of two forgotten paths, its weathered stone walls covered in ivy that had been growing for centuries.": "古老的图书馆矗立在两条被遗忘的小路交汇处，斑驳的石墙上爬满了生长了几个世纪的常春藤。",
  "Text to synthesize with the designed voice": "用设计音色合成的文本",
  "Generate Preview": "生成预览",
  "Preview": "预览",
  "Voice Name": "音色名称",
  "Alias of": "别名指向",
  "-- None --": "-- 无 --",
  "Save Voice": "保存音色",
  "Saved Voices": "已保存音色",
  "No designed voices yet. Generate and save a preview above.": "还没有设计音色。请在上方生成并保存预览。",
  "Voice Training Dataset Builder": "音色训练数据集构建器",
  "Build LoRA voice training datasets from audio you own — your own recordings, Creative Commons narrations, or permissively licensed audio. Transcribes and segments into": "用你拥有权利的音频构建 LoRA 音色训练数据集——自己的录音、CC 旁白或宽松许可音频。自动转写并切分为",
  "+ WAV chunks ready for training.": "+ WAV 分段，可直接用于训练。",
  "Batch Mode": "批量模式",
  "Select Audio File (WAV/MP3)": "选择音频文件（WAV/MP3）",
  "Batch Mode:": "批量模式：",
  "Select multiple audio files you have the rights to process. Each will be transcribed and packaged into a separate training dataset ZIP.": "选择多个你有权处理的音频，每个都会转写并打包为独立的训练数据集 ZIP。",
  "Select Audio Files (WAV/MP3)": "选择音频文件（WAV/MP3）",
  "Processing Queue": "处理队列",
  "Audio File": "音频文件",
  "Output Filename": "输出文件名",
  "Confidence": "置信度",
  "Min SNR": "最小信噪比",
  "Start Preparation": "开始预处理",
  "Execution Logs": "执行日志",
  "Generation Logs": "生成日志",
  "LoRA Training": "LoRA 训练",
  "Train LoRA adapters on the Base model to create custom voice identities. Upload a dataset (ZIP with WAV files + metadata.jsonl), configure training, and run.": "在 Base 模型上训练 LoRA 适配器，创建自定义音色身份。上传数据集（包含 WAV + metadata.jsonl 的 ZIP），配置训练并运行。",
  "Upload ZIP": "上传 ZIP",
  "ZIP containing WAV files (24kHz mono) and metadata.jsonl with audio_filepath and text fields": "包含 WAV（24kHz 单声道）和 metadata.jsonl（audio_filepath、text 字段）的 ZIP",
  "No datasets uploaded yet.": "还没有上传数据集。",
  "Build New Dataset": "新建数据集",
  "Open the Dataset Builder to create training datasets with per-line preview and generation.": "打开数据集构建器，创建可逐行预览和生成的数据集。",
  "Training Configuration": "训练配置",
  "Adapter Name": "适配器名称",
  "-- Select dataset --": "-- 选择数据集 --",
  "Start Training": "开始训练",
  "How Settings Affect LoRA Voice Quality": "设置如何影响 LoRA 音色质量",
  "Controls adapter capacity.": "控制适配器容量。",
  "High rank (64+)": "高 rank（64+）",
  "captures voice identity strongly but can override the model's ability to follow instruct/style prompts, producing flat delivery.": "能更强地捕捉音色身份，但可能覆盖模型遵循 instruct/风格提示的能力，导致表达平淡。",
  "Low rank (8-16)": "低 rank（8–16）",
  "preserves expressiveness and instruct-following but captures less voice detail. Start with 16-32 for a balance.": "保留表达力和 instruct 遵循能力，但音色细节较少。建议从 16–32 开始平衡。",
  "Scaling factor for LoRA weights. Effective strength = alpha / rank. Higher alpha relative to rank means the adapter has more influence. A common starting point is alpha = 2x rank.": "LoRA 权重缩放系数。有效强度 = alpha / rank。alpha 相对 rank 越高，适配器影响越大。常用起点是 alpha = 2×rank。",
  "Number of full passes over the dataset.": "数据集完整遍历的轮数。",
  "Too few": "太少",
  ": voice identity won't converge.": "：音色身份无法收敛。",
  "Too many": "太多",
  ": overfitting, stuttering, repetition artifacts. 15-30 epochs is a good range for 20+ samples.": "：过拟合、卡顿、重复伪影。20+ 样本建议 15–30 轮。",
  "Step size for weight updates. Default 5e-6 is conservative. Higher (1e-5) trains faster but risks instability. Lower (1e-6) is safer for longer training runs.": "权重更新的步长。默认 5e-6 较保守；更高（1e-5）训练更快但不稳定；更低（1e-6）更适合长训练。",
  "Samples processed per step. Limited by VRAM. Batch 1 with gradient accumulation is typical for 24GB cards.": "每步处理的样本数，受显存限制。24GB 卡通常用 batch 1 + 梯度累积。",
  "Simulates larger batches by accumulating gradients over N steps before updating. Effective batch = batch_size x grad_accum. Higher values give smoother training at the cost of speed.": "通过累计 N 步梯度再更新来模拟更大 batch。有效 batch = batch_size × grad_accum。数值越大训练越平滑，但更慢。",
  "Sets the codec language prefix token used during training. Must match the language of your training audio. For unsupported languages, try \"english\" as a proxy.": "设置训练时使用的 codec 语言前缀 token，必须与训练音频语言一致。不支持的语言可尝试用 \"english\" 代替。",
  "Training data tip:": "训练数据提示：",
  "For expressive voices, include samples with varied emotions (happy, sad, angry, calm). Neutral-only training data will produce a flat voice that resists instruct prompting.": "要有表现力，训练样本应包含不同情绪（开心、悲伤、生气、平静）。只有中性样本会得到平淡、难以遵循 instruct 的音色。",
  "Training Progress": "训练进度",
  "Epoch:": "轮次：",
  "Loss:": "损失：",
  "Trained Adapters": "已训练适配器",
  "No trained adapters yet.": "还没有训练好的适配器。",
  "Test Voice": "测试音色",
  "Adapter": "适配器",
  "Instruct": "表演指令",
  "Generate": "生成",
  "Dataset Builder": "数据集构建器",
  "Build LoRA training datasets with per-sample generation, preview, and re-generation.": "构建 LoRA 训练数据集，支持逐样本生成、预览和重新生成。",
  "-- Select project --": "-- 选择项目 --",
  "New Dataset": "新建数据集",
  "Delete": "删除",
  "Root Voice Description": "根音色描述",
  "Global Seed": "全局种子",
  "Empty = random. Same seed = same voice.": "留空 = 随机；相同种子 = 相同音色。",
  "Add Row": "添加行",
  "Import JSON": "导入 JSON",
  "Export JSON": "导出 JSON",
  "Generate Pending": "生成待处理项",
  "Regen All": "全部重新生成",
  "Seed": "种子",
  "Save as Training Dataset": "保存为训练数据集",
  "Reference Sample:": "参考样本：",
  "First completed sample": "第一个完成的样本",
  "The reference sample is used as the speaker embedding (": "参考样本会作为说话人嵌入（",
  ") during LoRA training. Pick a clear, representative line.": "）用于 LoRA 训练。请选择清晰、有代表性的一句。",
  "Audio Editor": "音频编辑器",
  "Play Sequence": "顺序播放",
  "Render Pending": "渲染待处理项",
  "Regenerate All": "全部重新生成",
  "Merge All": "全部合并",
  "Preview generated audio": "预览已生成音频",
  "Generate audio for all unrendered chunks": "为所有未渲染分段生成音频",
  "Re-render everything from scratch": "从头重新渲染全部",
  "Combine all chunks into final audiobook": "把所有分段合并为最终有声书",
  "Speaker": "说话人",
  "Final Result": "最终结果",
  "Your Audiobook": "你的有声书",
  "Your browser does not support the audio element.": "你的浏览器不支持音频播放。",
  "Download MP3": "下载 MP3",
  "Export to Audacity": "导出到 Audacity",
  "M4B Export Options": "M4B 导出选项",
  "Title": "标题",
  "Author": "作者",
  "Narrator": "旁白",
  "Year": "年份",
  "Description": "描述",
  "Cover Image": "封面图片",
  "Per-chunk chapters": "每个分段一章",
  "Export M4B": "导出 M4B",
  "OK": "确定",
  "Cancel": "取消",
  "Refresh": "刷新",
  "Download": "下载",
  "Upload": "上传",
  "Actions": "操作",
  "Text": "文本",
  "Language": "语言",
  "Emotion / Style": "情绪 / 风格",
  "Audio / Actions": "音频 / 操作",
  "Batch Size": "批大小",
  "Learning Rate": "学习率",
  "Epochs": "轮次",
  "Config": "配置",
  "English": "英语",
  "Chinese": "中文",
  "French": "法语",
  "German": "德语",
  "Italian": "意大利语",
  "Japanese": "日语",
  "Korean": "韩语",
  "Portuguese": "葡萄牙语",
  "Russian": "俄语",
  "Spanish": "西班牙语",
  "Auto": "自动",
  "A warm, mature female voice with a British accent. Speaks clearly with gentle authority.": "温暖成熟的女声，带英国口音，吐字清晰，语气温和而有权威感。",
  "The ancient library stood at the crossroads of two forgotten paths.": "古老的图书馆矗立在两条被遗忘的小路交汇处。",
  "Neutral narration.": "平稳叙述。",
  "e.g. Lady Narrator": "例如：女旁白",
  "e.g. narrator_warm": "例如：narrator_warm",
  "e.g. Warm, gentle narration": "例如：温暖柔和的旁白",
  "e.g. A male tenor with a steady, clean tone, light nasal resonance, and even delivery": "例如：稳健干净的男高音，轻微鼻腔共鸣，吐字均匀",
  "e.g. <think>, <reasoning>": "例如：<think>、<reasoning>",
  "Book title": "书名",
  "Author name": "作者名",
  "Narrator name": "旁白名",
  "Short description": "简短描述",
  "Creates a chapter for every chunk instead of grouping by detected headings": "每个分段创建一章，而不是按检测到的标题分组",
  "Random": "随机",
  "Generate Script": "生成脚本",
  "for batch context and": "表示批次上下文，",
  "Grad Accum Steps": "梯度累积步数",
  "-1 (random)": "-1（随机）",
  "The ancient library stood at the crossroads of two forgotten paths, its weathered stone walls covered in ivy.": "古老的图书馆矗立在两条被遗忘的小路交汇处，斑驳的石墙上爬满了常春藤。",
  "1. Script": "1. 脚本",
  "2. Voices": "2. 音色",
  "3. Editor": "3. 编辑器",
  "4. Result": "4. 结果",
  "5. Setup": "5. 配置"
};
  var PATTERNS = [
    [/^Failed to load file:\s*([\s\S]*)$/, function (m) { return "文件加载失败：" + m[1]; }],
    [/^Failed:\s*([\s\S]*)$/, function (m) { return "失败：" + m[1]; }],
    [/^Loaded:\s*([\s\S]*)$/, function (m) { return "已加载：" + m[1]; }],
    [/^Poll error:\s*([\s\S]*)$/, function (m) { return "轮询错误：" + m[1]; }],
    [/^Starting advanced\.\.\.$/, function () { return "正在启动高级模式..."; }],
    [/^Starting\.\.\.$/, function () { return "正在启动..."; }],
    [/^Exporting M4B\.\.\.$/, function () { return "正在导出 M4B..."; }],
    [/^Exporting\.\.\.$/, function () { return "正在导出..."; }],
    [/^\((\d+) samples\)$/, function (m) { return "（" + m[1] + " 个样本）"; }],
    [/^(\d+) samples?$/, function (m) { return m[1] + " 个样本"; }],
    [/^(\d+) chunks?$/, function (m) { return m[1] + " 个分段"; }],
    [/^(\d+) voices?$/, function (m) { return m[1] + " 个音色"; }],
    [/^Epoch:\s*([\s\S]*)$/, function (m) { return "轮次：" + m[1]; }],
    [/^Loss:\s*([\s\S]*)$/, function (m) { return "损失：" + m[1]; }]
  ];
  var SKIP = {"SCRIPT": 1, "STYLE": 1, "CODE": 1, "PRE": 1, "TEXTAREA": 1};
  function translateString(s) {
    if (!s) return s;
    var m = s.match(/^(\s*)([\s\S]*?)(\s*)$/);
    if (!m || !m[2]) return s;
    var lead = m[1], core = m[2], trail = m[3];
    if (Object.prototype.hasOwnProperty.call(MAP, core)) {
      return lead + MAP[core] + trail;
    }
    for (var i = 0; i < PATTERNS.length; i++) {
      var re = PATTERNS[i][0];
      if (re.test(core)) {
        return lead + core.replace(re, PATTERNS[i][1]) + trail;
      }
    }
    return s;
  }
  function skip(el) {
    return !el || SKIP[el.tagName] || el.isContentEditable ||
      (el.closest && el.closest("[data-i18n-ignore]"));
  }
  function skipAttr(el) {
    return !el || el.isContentEditable ||
      (el.closest && el.closest("[data-i18n-ignore]"));
  }
  function translateValue(el) {
    var tag = el.tagName;
    if (tag !== "INPUT" && tag !== "TEXTAREA") return;
    if (el === document.activeElement) return;
    if (tag === "INPUT") {
      var t = (el.type || "text").toLowerCase();
      if (["text", "search", "url", "email", "tel"].indexOf(t) < 0) return;
    }
    var v = el.value;
    if (typeof v !== "string" || !v.trim()) return;
    var nv = translateString(v);
    if (nv !== v) el.value = nv;
  }
  function translateTextNode(node) {
    var p = node.parentElement;
    if (skip(p)) return;
    var next = translateString(node.nodeValue);
    if (next !== node.nodeValue) node.nodeValue = next;
  }
  function translateElement(el) {
    if (!(el instanceof Element) || skipAttr(el)) return;
    var attrs = ["placeholder", "title", "aria-label"];
    for (var i = 0; i < attrs.length; i++) {
      var a = attrs[i], v = el.getAttribute(a);
      if (v) {
        var nv = translateString(v);
        if (nv !== v) el.setAttribute(a, nv);
      }
    }
    if (el.tagName === "INPUT" &&
        (el.type === "button" || el.type === "submit")) {
      var nv2 = translateString(el.value);
      if (nv2 !== el.value) el.value = nv2;
    }
    translateValue(el);
    if (SKIP[el.tagName]) return;
    var children = el.childNodes;
    for (var j = 0; j < children.length; j++) {
      var ch = children[j];
      if (ch.nodeType === Node.TEXT_NODE) translateTextNode(ch);
      else if (ch.nodeType === Node.ELEMENT_NODE) translateElement(ch);
    }
  }
  function setup() {
    document.documentElement.lang = "zh-CN";
    document.title = "VoiceHub 书声";
    translateElement(document.body);
    var obs = new MutationObserver(function (records) {
      for (var i = 0; i < records.length; i++) {
        var r = records[i];
        if (r.type === "characterData") { translateTextNode(r.target); continue; }
        for (var j = 0; j < r.addedNodes.length; j++) {
          var n = r.addedNodes[j];
          if (n.nodeType === Node.TEXT_NODE) translateTextNode(n);
          else if (n.nodeType === Node.ELEMENT_NODE) translateElement(n);
        }
      }
    });
    obs.observe(document.body, {childList: true, subtree: true, characterData: true});
  }
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", setup);
  } else {
    setup();
  }
})();
