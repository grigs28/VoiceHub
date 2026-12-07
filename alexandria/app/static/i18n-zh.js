/* VoiceHub: 中英文 UI 本地化层（zh：英文源→中文；en：补充中文文案→英文）。 */
(function () {
  "use strict";
  var uiLang = "zh";
  try { uiLang = localStorage.getItem("voicehub_lang") || "zh"; } catch (e) {}

  // 仅中文界面里新增的文案；英文模式需要把它们翻回英文
  var EN_MAP = {
    "有声剧制作台": "Audiobook Studio",
    "用户设置": "User Settings",
    "系统设置": "System settings",
    "账户": "Account",
    "修改密码": "Change password",
    "当前密码": "Current password",
    "新密码": "New password",
    "确认新密码": "Confirm new password",
    "保存新密码": "Save new password",
    "密码已更新": "Password updated",
    "界面": "Interface",
    "主题": "Theme",
    "深色": "Dark",
    "浅色": "Light",
    "存储目录": "Storage",
    "数据目录": "Data directory",
    "小说目录": "Novel directory",
    "上传目录": "Uploads",
    "生成目录": "Generated audio",
    "复制": "Copy",
    "其他": "Other",
    "更新日志": "Changelog",
    "当前用户：": "Signed in as: ",
    "版本：": "Version: ",
    "界面语言：": "Language: ",
    "界面语言": "Language",
    "存储目录：": "Storage: ",
    "上传：": "Uploads: ",
    "生成：": "Generated: ",
    "配置：": "Config: ",
    "磁盘：": "Disk: ",
    "下载/安装 HTTPS 证书": "Download / install HTTPS certificate",
    "退出登录": "Sign out",
    "ImageHub 远程（50 → 70）": "ImageHub remote (50 → 70)",
    "由服务端环境变量 VOICEHUB_IMAGEHUB_URL / KEY 配置；50 调用 70 的 ImageHub 批量接口。": "Configured by server env VOICEHUB_IMAGEHUB_URL / KEY; the web app on 50 calls the ImageHub batch API on 70.",
    "查看解析结果": "View parsed script",
    "查看当前脚本的逐条解析：说话人、文本、表演指令；支持搜索、筛选和下载 JSON。": "Inspect the current script line by line: speaker, text and instruct; search, filter and download JSON.",
    "解析结果": "Parsed script",
    "全部说话人": "All speakers",
    "下载 JSON": "Download JSON",
    "说话人": "Speaker",
    "文本": "Text",
    "表演指令": "Instruct",
    "上一页": "Previous",
    "下一页": "Next",
    "更新日志 · VoiceHub 书声": "Changelog · VoiceHub",
    "加载中...": "Loading...",
    "关闭": "Close",
    "安装 HTTPS 证书": "Install HTTPS certificate",
    "VoiceHub 使用自签证书，SAN 为": "VoiceHub uses a self-signed certificate with SAN",
    "、127.0.0.1": ", 127.0.0.1",
    "。首次访问请先下载并安装到“受信任的根证书颁发机构”。": ". On first visit, download and install it into \"Trusted Root Certification Authorities\".",
    "当前 ImageHub（70）的证书 SAN 只包含": "The current ImageHub (70) certificate SAN only contains",
    "，不能直接用于 50；如需一张证书同时覆盖 70/50，需要重新签发包含两个 IP 的证书并更新 70。": ", so it cannot be used directly for 50. To cover both 70 and 50 with one certificate, reissue it with both IPs and update 70.",
    "下载 voicehub.crt": "Download voicehub.crt",
    "双击证书 → 安装证书 → 本地计算机 → 受信任的根证书颁发机构；或管理员 CMD：": "Double-click the certificate → Install Certificate → Local Machine → Trusted Root Certification Authorities; or run as administrator:",
    "钥匙串访问 → 系统 → 证书 → 导入 voicehub.crt → 始终信任。": "Keychain Access → System → Certificates → import voicehub.crt → Always Trust.",
    "搜索文本 / 说话人 / 表演指令": "Search text / speaker / instruct",
    "未知": "Unknown",
    "没有匹配的条目": "No matching entries",
    "还没有解析结果，请先点“生成标注脚本”。": "No parsed script yet. Generate an annotated script first.",
    "用户名或密码错误": "Incorrect username or password",
    "运行日志": "Run logs",
    "一键转录": "One-click production",
    "转录中…": "Producing…",
    "任务进度": "Task progress",
    "暂无运行任务": "No running tasks",
    "停止中": "Stopping",
    "已停止": "Stopped",
    "全部": "All",
    "生成任务": "Generation tasks",
    "编辑与配置": "Editing & settings",
    "系统与安全": "System & security",
    "小说管理": "Novel management",
    "章节处理": "Chapter operations",
    "脚本编辑": "Script editing",
    "音色配置": "Voice settings",
    "模型配置": "Model settings",
    "登录认证": "Authentication",
    "音频渲染 / 合并": "Audio render / merge",
    "LoRA 训练 / 数据": "LoRA training / data",
    "空闲": "Idle",
    "运行中": "Running",
    "自动滚动": "Auto-scroll",
    "刷新": "Refresh",
    "停止任务": "Stop task",
    "清空": "Clear",
    "下载": "Download",
    "暂无日志。": "No logs yet.",
    "清空该任务的日志？": "Clear the logs for this task?",
    "正在停止任务…": "Stopping the task…",
    "任务已结束": "The task has already finished",
    "停止失败：": "Failed to stop: ",
    "清空失败：": "Failed to clear: ",
    "任务在服务端后台运行，可关闭浏览器；重新打开后可在“日志”中继续查看。": "Tasks run in the background on the server, so you can close the browser; reopen the logs to continue watching.",
    "脚本生成": "Script generation",
    "脚本复查": "Script review",
    "角色音色": "Personas",
    "音频渲染": "Audio rendering",
    "Audacity 导出": "Audacity export",
    "M4B 导出": "M4B export",
    "LoRA 训练": "LoRA training",
    "数据集生成": "Dataset generation",
    "数据集构建": "Dataset builder",
    "预处理": "Preparer",
    "批量预处理": "Batch preparer",
    "章节列表": "Chapters",
    "章节识别关键字": "Chapter keyword",
    "* 为通配，例如 第*章、卷*、Chapter *": "* is a wildcard, e.g. 第*章, 卷*, Chapter *",
    "章节模式会把整章一次性送模型解析；分段大小只用于未分章的整本模式。": "Chapter mode sends the whole chapter to the model in one request; chunk size only applies to whole-book mode.",
    "解析章节": "Parse chapters",
    "重新解析": "Re-parse",
    "章标题参与配音": "Include chapter titles in narration",
    "全选": "Select all",
    "全选已完成": "Select completed",
    "全不选": "Select none",
    "已选章节": "Selected chapters",
    "选择章节…": "Choose chapters…",
    "应用": "Apply",
    "删除已选": "Delete selected",
    "搜索章节标题": "Search chapter titles",
    "还没有章节列表": "No chapter list yet",
    "章节标题": "Chapter title",
    "字数": "Chars",
    "操作": "Actions",
    "预览": "Preview",
    "编辑": "Edit",
    "无标题": "Untitled",
    "全文": "Whole book",
    "前言": "Preface",
    "状态": "Status",
    "合并音频": "Merge audio",
    "章节范围": "Chapter scope",
    "当前编辑器范围": "Current editor scope",
    "章节间停顿（毫秒）": "Pause between chapters (ms)",
    "按章": "By chapter",
    "合并方式": "Merge mode",
    "全部合并": "Merge all",
    "按章：每章输出一个 MP3；全部合并：只输出一个整本 MP3。": "By chapter: one MP3 per chapter; Merge all: a single full-book MP3.",
    "按章输出单独 MP3": "Write one MP3 per chapter",
    "加固定片头": "Add fixed intro",
    "加固定片尾": "Add fixed outro",
    "未上传": "Not uploaded",
    "合并中...": "Merging...",
    "开始合并": "Start merge",
    "下载全书 MP3": "Download full MP3",
    "当前章节范围没有音频分段": "No audio chunks in the current chapter scope",
    "新增条目": "Add entry",
    "重建分段": "Rebuild chunks",
    "拼装已完成章节": "Assemble finished chapters",
    "编辑脚本条目": "Edit script entry",
    "新增脚本条目": "New script entry",
    "删除": "Delete",
    "删除这条脚本条目？": "Delete this script entry?",
    "脚本已保存；音频分段需要重建": "Script saved; audio chunks must be rebuilt.",
    "已删除；音频分段需要重建": "Deleted; audio chunks must be rebuilt.",
    "按当前脚本重建音频分段？已有分段状态会重置。": "Rebuild audio chunks from the current script? Existing chunk status will be reset.",
    "获取模型": "Fetch models",
    "测试": "Test",
    "正在获取模型列表...": "Fetching model list...",
    "跳至": "Go to",
    "页": "page",
    "跳转": "Go",
    "跳至页码": "Go to page",
    "正在测试连接...": "Testing connection...",
    "并发 TTS 请求数": "Concurrent TTS requests",
    "并发 TTS 请求数（50 → 70 上限 2 路，对应 GPU0/1）": "Concurrent TTS requests (max 2 in 50 → 70 mode, one per GPU0/1)",
    "相同种子可复现同一音频；留空或 -1 = 每次随机。": "Same seed reproduces the same audio; empty or -1 = random each time.",
    "相同种子可复现；留空或 -1 = 随机。ImageHub 远程模式暂不传递种子。": "Same seed is reproducible; empty or -1 = random. ImageHub remote mode does not pass the seed yet.",
    "由服务端环境变量 VOICEHUB_IMAGEHUB_URL / KEY 配置；50 调用 70 的 ImageHub 批量接口。并行数上限 2（70 的 GPU0/1 两路），批量任务由 ImageHub 自动分配 lane；批量种子当前仅在本地/外部模式生效。": "Configured by server env VOICEHUB_IMAGEHUB_URL / KEY; 50 calls 70's ImageHub batch API. Parallel workers are capped at 2 (GPU0/1 on 70) and ImageHub assigns lanes automatically; batch seed currently applies only to local/external modes.",
    "没有章节": "No chapters",
    "待生成": "Pending",
    "生成中": "Generating",
    "已完成": "Done",
    "已取消": "Cancelled",
    "全选：是否只选择解析成功的章节？": "Select all: only chapters that parsed successfully?",
    "是否改为全选所有章节？": "Select all chapters instead?",
    "没有选中的章节": "No chapters selected",
    "重新解析会清空当前章节选择和生成进度，继续？": "Re-parsing clears the current selection and generation progress. Continue?",
    "未识别到章节，是否继续并把整本作为一章？": "No chapters detected. Continue with the whole book as one chapter?",
    "章节预览 / 编辑": "Chapter preview / edit",
    "正文": "Content",
    "取消": "Cancel",
    "保存": "Save",
    "章节已保存": "Chapter saved",
    "加载章节失败：": "Failed to load chapters: ",
    "解析章节失败：": "Failed to parse chapters: ",
    "更新选择失败：": "Failed to update selection: ",
    "删除失败：": "Failed to delete: ",
    "保存失败：": "Failed to save: ",
    "用户名": "Username",
    "密码": "Password",
    "登录": "Sign in",
    "下载 HTTPS 证书": "Download HTTPS certificate",
    "新别名": "New alias",
    "输入新的别名目标名称": "Enter a name for the new alias target",
    "添加": "Add",
    "请输入别名名称": "Enter an alias name",
    "别名目标不能是角色自己": "An alias target cannot be the role itself",
    "保存时会把当前角色配置复制给新名称，并把当前角色指向它。": "On save, this role's config is copied to the new name and the role is pointed at it.",
    "首次访问请先下载并安装证书到“受信任的根证书颁发机构”。": "On first visit, download and install the certificate into \"Trusted Root Certification Authorities\".",
    "提示词设置（高级）": "Prompt Settings (Advanced)",
    "生成设置": "Generation Settings",
    "分段大小（字符）": "Chunk Size (characters)",
    "最大 Token 数（响应）": "Max Tokens (response)",
    "LLM 采样参数": "LLM Sampling Parameters",
    "温度": "Temperature",
    "随机性（0 = 确定性）": "Randomness (0 = deterministic)",
    "核采样阈值": "Nucleus sampling threshold",
    "Top-K Token 过滤（0 = 禁用）": "Top-K token filtering (0 = disabled)",
    "最小概率截断（0 = 禁用）": "Minimum probability cutoff (0 = disabled)",
    "存在惩罚": "Presence Penalty",
    "惩罚重复主题": "Penalize repeated topics",
    "禁用 Token": "Banned Tokens",
    "合并连续旁白行": "Merge consecutive narrator lines",
    "提示词自定义": "Prompt Customization",
    "系统提示词": "System Prompt",
    "用户提示词模板": "User Prompt Template",
    "复查提示词自定义": "Review Prompt Customization",
    "复查系统提示词": "Review System Prompt",
    "复查用户提示词模板": "Review User Prompt Template",
    "角色音色提示词自定义": "Persona Prompt Customization",
    "角色音色系统提示词": "Persona System Prompt",
    "角色音色用户提示词模板": "Persona User Prompt Template",
    "角色音色高级编译提示词": "Persona Advanced Compilation Prompt",
    "恢复默认": "Reset to Defaults",
    "发送给 LLM 的文本分段大小（字符）。0 = 不分段，整本一次送模型；其他值按段落/句末标点切分，不会丢字。越小越精确，越大上下文越多。": "Size of text chunks sent to LLM (characters). 0 = no splitting, send the whole book in one request. Otherwise split at paragraph/sentence boundaries without dropping text; smaller = more precise, larger = more context.",
    "LLM 响应的最大 Token 数。如果输出被截断，请调大。": "Maximum tokens for LLM response. Increase if output is being truncated.",
    "复查脚本时，把 instruct 相同的相邻 NARRATOR 条目合并为一条更长的条目。关闭后可获得更精细的逐行表演控制。": "During script review, combine adjacent NARRATOR entries that share the same instruct into a single longer entry. Disable for better per-line voice direction control.",
    "给 LLM 的指令：如何把文本转成脚本。定义输出格式、规则和风格要求。": "Instructions for the LLM on how to convert text to script. Defines output format, rules, and style guidelines.",
    "脚本复查阶段给 LLM 的指令。定义要修正哪些错误以及如何修正。": "Instructions for the LLM during the script review pass. Defines what errors to fix and how.",
    "生成角色音色时给 LLM 的系统指令。基础和高级模式共用。": "System instruction for the LLM during persona generation. Shared by basic and advanced modes.",
    "例如：<think>, <reasoning>": "e.g. <think>, <reasoning>",
    "TTS 模型设置": "TTS Model Settings",
    "TTS 模型": "TTS Model",
    "设计模型": "Design Model",
    "每批角色数": "Personas per batch",
    "并发数": "Concurrency",
    "请求超时（秒）": "Request timeout (sec)",
    "单次 TTS 请求/模型切换最长等待": "Max wait for one TTS request or model switch",
    "同时影响角色音色生成和音频渲染": "Affects both voice generation and audio rendering",
    "设计阶段使用；留空跟随 TTS 模型": "Used in the design stage; leave empty to follow the TTS model",
    "角色设计/预览分批数量": "Personas per design/preview batch",
    "同时影响角色生成和音频渲染；运行中的任务不改变": "Affects voice generation and audio rendering; running tasks keep their current value",
    "TTS 模型、设计模型、每批角色数与并发数": "TTS model, design model, personas per batch and concurrency",
    "高级模式：分批扫描整段脚本提取角色关系，再编译音色。": "Advanced mode: scan the script in batches to extract character relationships, then compile voices.",
    "每批送入 LLM 的脚本条数；40 不是并发数。": "Script entries sent to the LLM per batch; 40 is not a concurrency value.",
    "顺序播放": "Play all",
    "停止播放": "Stop",
    "生成缺失音色": "Generate missing voices",
    "重新生成全部音色": "Regenerate all voices",
    "播放列表": "Playlist",
    "资源库": "Library",
    "试听": "Preview",
    "调整": "Adjust",
    "跟随": "Follow TTS model",
    "跟随 TTS 模型": "Follow TTS model",
    "故事单元提示词": "Story unit prompts",
    "故事单元": "Story units",
    "旁白锁定（全书）": "Narrator lock (book-wide)",
    "NARRATOR instruct 模板": "NARRATOR instruct template",
    "章节标题 instruct": "Chapter title instruct",
    "章级补充": "Chapter supplement",
    "提示词预览": "Prompt preview",
    "故事单元名称": "Story unit name",
    "章节范围（如 2-4,7）": "Chapter range (e.g. 2-4,7)",
    "故事提示词（system 追加）": "Story prompt (system append)",
    "人物、关系、关键事件；不得改变旁白基调。": "Characters, relationships and key events; must not change the narrator tone.",
    "声音与人物提示词（user 追加）": "Voice and character prompt (user append)",
    "复查重点（review 追加）": "Review focus (review append)",
    "音色设计重点（persona 追加）": "Voice design focus (persona append)",
    "新增": "Add",
    "删除": "Delete",
    "载入《儒林外史》模板": "Load “The Scholars” template",
    "旁白锁定：生成和复查后强制使用上面的 instruct，故事单元不能覆盖": "Narrator lock: generation and review force the instruct above; story units cannot override it",
    "角色名统一": "Speaker name normalization",
    "每行一个：别名=规范名，例如 张乡绅=张静斋": "One per line: alias=canonical, e.g. 张乡绅=张静斋",
    "生成和复查后自动替换；用于同一人物的身份、排行、昵称。": "Applied automatically after generation and review; for identities, ranks and nicknames of the same character.",
    "双人合说（可选）": "Duo speech (optional)",
    "语音合成对比": "Speech synthesis comparison",
    "音色对比": "Voice comparison",
    "模型对比": "Model comparison",
    "可多选模型和音色，比较不同音色；生成结果在下方。": "Select multiple models and voices to compare voices; results appear below.",
    "可多选模型和音色，比较不同模型；生成结果在下方。": "Select multiple models and voices to compare models; results appear below.",
    "选择模型和音色，按组合生成对比；结果在下方。": "Select models and voices to generate comparisons by combination; results appear below.",
    "模型（可多选）": "Models (multi-select)",
    "音色（可多选）": "Voices (multi-select)",
    "只比较旁白时只勾 NARRATOR；要比较多角色再勾多个。": "Check only NARRATOR to compare narration; check more to compare multiple characters.",
    "等待中": "Waiting",
    "生成中": "Generating",
    "对比文本": "Comparison text",
    "生成对比": "Generate comparison",
    "播放全部": "Play all",
    "清空结果": "Clear results",
    "音频": "Audio",
    "下载选中": "Download selected",
    "删除失败：": "Delete failed: ",
    "下载失败：": "Download failed: ",
    "自动获取": "Auto-fetch",
    "从网关自动获取模型列表": "Fetch the model list from the gateway",
    "同时影响角色音色生成和音频渲染；模型列表可从网关自动获取": "Affects voice generation and audio rendering; the model list can be fetched from the gateway.",
    "未获取到模型": "No models fetched",
    "未配置": "Not configured",
    "全选": "Select all",
    "取消全选": "Deselect all",
    "删除选中": "Delete selected",
    "复制到已保存音色": "Copy to saved voices",
    "保存为音色名称": "Save voice as",
    "已复制到已保存音色：": "Copied to saved voices: ",
    "复制失败：": "Copy failed: ",
    "轮播": "Carousel",
    "停止轮播": "Stop carousel",
    "请至少选择一个模型和一个音色": "Select at least one model and one voice",
    "一次最多生成 24 条，请减少模型或音色": "At most 24 clips per run; reduce models or voices",
    "下载": "Download",
    "请填写对比文本": "Enter comparison text",
    "请选择模型和至少一个音色": "Select a model and at least one voice",
    "请选择音色和至少一个模型": "Select a voice and at least one model",
    "没有可用模型": "No models available",
    "没有可用音色": "No voices available",
    "加载对比选项失败：": "Failed to load comparison options: ",
    "例如：王德,王仁": "e.g. 王德,王仁",
    "第二人延迟 ms": "Second voice delay (ms)",
    "第二人音量 dB": "Second voice volume (dB)",
    "填两个角色名后，该角色每次渲染会用两个音色各合成一遍，再按延迟和音量混合。留空则按普通单人音色处理。": "With two character names, each render synthesizes both voices and mixes them with the delay and volume below. Leave empty for a normal single voice.",
    "保存本章补充": "Save chapter supplement",
    "保存后清除本章脚本": "Clears this chapter's script after saving",
    "只写本章特例；不要重复人物表": "Only chapter-specific notes; do not repeat the character list",
    "预览拼装结果": "Preview assembled prompt",
    "没有故事单元": "No story units",
    "未归属": "Unassigned",
    "本章提示词补充（可选）": "Chapter prompt supplement (optional)",
    "只写本章特例，例如：前半周进、后半范进；不要重复人物表。保存后会清除本章已生成的脚本。": "Chapter-specific notes only, e.g. first half Zhou Jin, second half Fan Jin; do not repeat the character list. Saving clears this chapter's generated script.",
    "新故事单元": "New story unit",
    "未命名故事": "Untitled story",
    "删除当前故事单元？保存后生效。": "Delete the current story unit? Takes effect after saving.",
    "故事单元已保存": "Story units saved",
    "已载入《儒林外史》故事单元模板": "Loaded the “The Scholars” story unit template",
    "加载故事单元失败：": "Failed to load story units: ",
    "保存故事单元失败：": "Failed to save story units: ",
    "载入模板失败：": "Failed to load template: ",
    "保存本章补充失败：": "Failed to save chapter supplement: ",
    "预览失败：": "Preview failed: ",
    "设计/预览分批提交": "Submitted in batches for design/preview",
    "设计阶段使用的模型；留空则跟随当前 TTS 模型": "Model used in the design stage; leave empty to follow the current TTS model",
    "网关于 70:5576，支持 CosyVoice3 / IndexTTS2 / MOSS-TTS；首次合成按模型加载，单卡同时只驻留一个模型。": "Gateway at 70:5576, supports CosyVoice3 / IndexTTS2 / MOSS-TTS. Models load on first synthesis; only one model resides on a GPU at a time.",
    "同一时间只驻留一个模型": "Only one model resides at a time",
    "CosyVoice3 / IndexTTS2 / MOSS 统一网关": "Unified gateway for CosyVoice3 / IndexTTS2 / MOSS",
    "多模型网关 · 70:5576": "Multi-model gateway · 70:5576",
    "设计阶段使用的模型；留空跟随当前 TTS 模型": "Model used in the design stage; leave empty to follow the current TTS model",
    "未设置": "Not set",
    "按所选章节渲染音频、试听与合并。": "Render, preview and merge audio for the selected chapters.",
    "按所选章节渲染角色对白，试听后可单独重渲染。": "Render character dialogue for the selected chapters; preview and re-render individual lines.",
  };
  var EN_SKIP = {"SCRIPT": 1, "STYLE": 1, "CODE": 1, "PRE": 1, "TEXTAREA": 1};
  var EN_PATTERNS = [
    [/^已选择新别名：(.+)，保存后创建目标角色$/, function (m) { return "New alias selected: " + m[1] + " (target created on save)"; }],
    [/^全部 \((\d+)\)$/, function (m) { return "All (" + m[1] + ")"; }],
    [/^第 (\d+)\/(\d+) 页 · 筛选后 (\d+) 条 · 全部 (\d+) 条$/, function (m) {
      return "Page " + m[1] + "/" + m[2] + " · " + m[3] + " filtered · " + m[4] + " total";
    }],
    [/^共 (\d+) 条 · (\d+) 个说话人$/, function (m) {
      return m[1] + " entries · " + m[2] + " speakers";
    }],
    [/^加载失败：([\s\S]*)$/, function (m) { return "Load failed: " + m[1]; }],
    [/^尝试次数过多，请 (\d+) 秒后再试$/, function (m) {
      return "Too many attempts. Try again in " + m[1] + " seconds.";
    }],
    [/^停止失败：([\s\S]*)$/, function (m) { return "Failed to stop: " + m[1]; }],
    [/^清空失败：([\s\S]*)$/, function (m) { return "Failed to clear: " + m[1]; }],
    [/^共 (\d+) 章 · 已选 (\d+) 章 · 约 ([\d,]+) 字$/, function (m) {
      var n = parseInt(m[1], 10), s = parseInt(m[2], 10);
      return n + (n === 1 ? " chapter" : " chapters") + " · " + s +
             " selected · ~" + m[3] + " chars";
    }],
    [/^第 (\d+)\/(\d+) 页 · (\d+) 章$/, function (m) {
      var n = parseInt(m[3], 10);
      return "Page " + m[1] + "/" + m[2] + " · " + n +
             (n === 1 ? " chapter" : " chapters");
    }],
    [/^(\d+) 章$/, function (m) {
      var n = parseInt(m[1], 10);
      return n + (n === 1 ? " chapter" : " chapters");
    }],
    [/^已识别 (\d+) 章$/, function (m) { return "Detected " + m[1] + " chapters"; }],
    [/^删除已选 (\d+) 章？删除后可通过重新解析恢复。$/, function (m) {
      return "Delete " + m[1] + " selected chapters? You can restore them by re-parsing.";
    }],
    [/^已删除 (\d+) 章$/, function (m) { return "Deleted " + m[1] + " chapters"; }],
    [/^第 (\d+) 章 · (\d+) 字$/, function (m) {
      return "Chapter " + m[1] + " · " + m[2] + " chars";
    }],
    [/^加载章节失败：([\s\S]*)$/, function (m) { return "Failed to load chapters: " + m[1]; }],
    [/^解析章节失败：([\s\S]*)$/, function (m) { return "Failed to parse chapters: " + m[1]; }],
    [/^更新选择失败：([\s\S]*)$/, function (m) { return "Failed to update selection: " + m[1]; }],
    [/^删除失败：([\s\S]*)$/, function (m) { return "Failed to delete: " + m[1]; }],
    [/^保存失败：([\s\S]*)$/, function (m) { return "Failed to save: " + m[1]; }],
    [/^正在生成 (\d+)\/(\d+)：([\s\S]+) · 已用 ([\s\S]+?) · (\d+)\/(\d+)(?: · 预计剩余 ([\s\S]+))?$/, function (m) {
      const fmt = s => s.replace(/分/g, 'm').replace(/秒/g, 's');
      return 'Generating ' + m[1] + '/' + m[2] + ': ' + m[3] +
        ' · elapsed ' + fmt(m[4]) + ' · ' + m[5] + '/' + m[6] +
        (m[7] ? ' · ETA ' + fmt(m[7]) : '');
    }],
    [/^完成 (\d+) 条(?:，失败 (\d+) 条)? · 总用时 ([\s\S]+)$/, function (m) {
      const fmt = m[3].replace(/分/g, 'm').replace(/秒/g, 's');
      return 'Done: ' + m[1] + ' clips' + (m[2] ? ', ' + m[2] + ' failed' : '') +
        ' · total ' + fmt;
    }],
    [/^正在生成 (\d+)\/(\d+)：([\s\S]+)$/, function (m) {
      return "Generating " + m[1] + "/" + m[2] + ": " + m[3];
    }],
    [/^删除选中的 (\d+) 条对比结果？$/, function (m) {
      return "Delete " + m[1] + " selected comparison clips?";
    }],
    [/^模型列表已更新：(\d+) 个$/, function (m) {
      return "Model list updated: " + m[1];
    }],
    [/^已选 (\d+) 个$/, function (m) { return m[1] + " selected"; }],
    [/^删除选中的 (\d+) 个音频文件？$/, function (m) {
      return "Delete " + m[1] + " selected audio files?";
    }],
    [/^已复制到已保存音色：([\s\S]+)$/, function (m) {
      return "Copied to saved voices: " + m[1];
    }],
    [/^复制失败：([\s\S]+)$/, function (m) {
      return "Copy failed: " + m[1];
    }],
    [/^完成 (\d+) 条，失败 (\d+) 条$/, function (m) {
      return "Done: " + m[1] + " succeeded, " + m[2] + " failed";
    }],
    [/^完成 (\d+) 条$/, function (m) { return "Done: " + m[1] + " clips"; }],
    [/^第 (\d+) 章补充已保存$/, function (m) {
      return "Chapter " + m[1] + " supplement saved";
    }],
    [/^已载入《儒林外史》故事单元模板$/, function () {
      return "Loaded the “The Scholars” story unit template";
    }],
    [/^获取失败：([\s\S]*)$/, function (m) { return "Fetch failed: " + m[1]; }],
    [/^连接成功 · (\d+) ms · 模型 (.+)$/, function (m) {
      return "Connected · " + m[1] + " ms · model " + m[2];
    }],
    [/^连接失败：([\s\S]*)$/, function (m) { return "Connection failed: " + m[1]; }],
    [/^共 (\d+) 条 · (\d+) 个说话人$/, function (m) {
      return m[1] + " entries · " + m[2] + " speakers";
    }],
    [/^第 (\d+)\/(\d+) 页 · 筛选后 (\d+) 条 · 全部 (\d+) 条$/, function (m) {
      return "Page " + m[1] + "/" + m[2] + " · " + m[3] + " filtered · " + m[4] + " total";
    }],
    [/^已重建 (\d+) 个分段$/, function (m) { return "Rebuilt " + m[1] + " chunks"; }],
    [/^刷新解析结果失败：([\s\S]*)$/, function (m) { return "Failed to refresh parsed result: " + m[1]; }],
    [/^重建失败：([\s\S]*)$/, function (m) { return "Rebuild failed: " + m[1]; }],
    [/^已拼装 (\d+) 条脚本$/, function (m) { return "Assembled " + m[1] + " script entries"; }],
    [/^拼装失败：([\s\S]*)$/, function (m) { return "Assemble failed: " + m[1]; }],
    [/^当前范围：(\d+) 个分段，已完成 (\d+)$/, function (m) {
      return "Current scope: " + m[1] + " chunks, " + m[2] + " done";
    }],
    [/^第 (\d+) 章 (.+)$/, function (m) { return "Chapter " + m[1] + " " + m[2]; }]
  ];

  if (uiLang === "en") {
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", setupEnglish);
    } else {
      setupEnglish();
    }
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
  "Size of text chunks sent to LLM (characters). 0 = no splitting, send the whole book in one request. Otherwise split at paragraph/sentence boundaries without dropping text; smaller = more precise, larger = more context.": "发送给 LLM 的文本分段大小（字符）。0 = 不分段，整本一次送模型；其他值按段落/句末标点切分，不会丢字。越小越精确，越大上下文越多。",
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
  "Generate Personas": "生成角色音色",
  "Regenerate Script": "重新生成标注脚本",
  "Regenerate All Voices": "重新生成角色音色",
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
  "Merge": "合并",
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
  "5. Setup": "5. 配置",
  "Generating preview (this may take a moment on first run)...": "正在生成预览（首次运行可能需要一会儿）...",
  "Re-designing preview (this may take a moment)...": "正在重新设计预览（可能需要一会儿）...",
  "Generating...": "正在生成...",
  "Downloading...": "正在下载...",
  "Saving...": "正在保存...",
  "Loading file...": "正在加载文件...",
  "Loading chunks...": "正在加载分段...",
  "Training in progress...": "训练进行中...",
  "Training complete!": "训练完成！",
  "Training failed": "训练失败",
  "Training stopped": "训练已停止",
  "Done!": "完成！",
  "Preview ready": "预览已就绪",
  "Voice re-designed": "音色已重新设计",
  "Saved!": "已保存！",
  "No audio": "无音频",
  "No adapters available.": "没有可用的适配器。",
  "No completed samples yet": "还没有完成的样本",
  "No chunks found. Please generate script first.": "没有分段，请先生成脚本。",
  "No voices found. Generate a script first.": "没有音色，请先生成脚本。",
  "No file loaded. Please select a text file first.": "未加载文件，请先选择文本文件。",
  "Please select a text file first using the file picker above.": "请先在上方文件选择器中选择文本文件。",
  "Edit the description, then generate a preview.": "修改描述后再生成预览。",
  "Audio error, skipping": "音频错误，已跳过",
  "Configuration Saved!": "配置已保存！",
  "Character style (e.g. refined aristocratic tone, heavy Scottish accent)": "角色风格（例如：精致贵族腔、浓重苏格兰口音）",
  "Play preview": "播放预览",
  "Generate and play preview (first time may take a moment)": "生成并播放预览（首次可能需要一会儿）",
  "Generate": "生成",
  "Gen": "生成",
  "Stop": "停止",
  "Re-design Voice": "重新设计音色",
  "Female": "女声",
  "Male": "男声",
  "built-in": "内置",
  "not downloaded": "未下载",
  "saved": "已保存",
  "unsaved": "未保存",
  "pending": "待生成",
  "generating": "生成中",
  "done": "已完成",
  "failed": "失败",
  "cancelled": "已取消",
  "running": "运行中",
  "queued": "排队中",
  "-- Select built-in voice --": "-- 选择内置音色 --",
  "-- Select trained adapter --": "-- 选择已训练适配器 --",
  "-- Select voice or enter path manually --": "-- 选择音色或手动输入路径 --",
  "Alias of:": "别名指向：",
  "Built-in Voice": "内置音色",
  "Custom path...": "自定义路径...",
  "Custom Voice": "自定义音色",
  "Voice Clone": "声音克隆",
  "Voice Design": "音色设计",
  "LoRA Voice": "LoRA 音色",
  "Final Loss": "最终损失",
  "Name": "名称",
  "Samples": "样本数",
  "Pause after (ms):": "段后停顿（毫秒）：",
  "Per-line instruct is appended to this description as delivery/emotion direction": "每行的表演指令会附加到该描述后，作为语气/情绪方向",
  "Grayed-out voices need to be downloaded first. Go to the": "灰色音色需要先下载。前往",
  "tab to download them.": "页下载。",
  "anonymous": "未登录",
  "Starting batch…": "正在启动批处理…",
  "Starting…": "正在启动…",
  "Pending": "等待中",
  "Processing": "处理中",
  "Completed": "已完成",
  "Failed": "失败",
  "Cancelled": "已取消",
  "Queued": "排队中",
  "No input file selected": "未选择输入文件",
  "No input file found in state": "状态中没有输入文件",
  "Script generation already running": "脚本生成已在进行中",
  "No annotated script found": "还没有解析结果",
  "No readable text content found in EPUB.": "EPUB 中没有可读文本。",
  "Failed to load default prompts from server.": "无法从服务端加载默认提示词。",
  "Persona generation finished": "角色音色生成完成",
  "Nothing to undo": "没有可撤销的操作",
  "Line restored": "已恢复该行",
  "Cannot generate audio for an empty line": "空行无法生成音频",
  "Please enter a name for the script.": "请输入脚本名称。",
  "Please enter a voice description.": "请输入音色描述。",
  "Please enter sample text.": "请输入示例文本。",
  "Please enter a name for the voice.": "请输入音色名称。",
  "Generate a preview first.": "请先生成预览。",
  "Designed voice not found": "找不到设计音色",
  "Loaded designed voice for editing": "已加载设计音色用于编辑",
  "Clone voice deleted": "克隆音色已删除",
  "Select a ZIP file first.": "请先选择 ZIP 文件。",
  "File must be a .zip archive.": "文件必须是 .zip 压缩包。",
  "Enter an adapter name.": "请输入适配器名称。",
  "Select a dataset.": "请选择数据集。",
  "Select an adapter.": "请选择适配器。",
  "Enter text to synthesize.": "请输入要合成的文本。",
  "Adapter downloaded successfully.": "适配器下载成功。",
  "Select or create a project first.": "请先选择或新建项目。",
  "Enter a root voice description first.": "请先填写根音色描述。",
  "This row has no text.": "这一行没有文本。",
  "Add at least one sample with text.": "至少添加一条带文本的样本。",
  "All samples are already generated.": "所有样本都已生成。",
  "No completed samples to save. Generate some first.": "没有已完成的样本，请先生成。",
  "Audio file required": "需要音频文件",
  "No files selected": "未选择文件",
  "Merge all valid audio chunks into final audiobook?": "合并全部有效音频分段为最终有声书？",
  "Delete this designed voice?": "删除这个设计音色？",
  "Delete this uploaded clone voice?": "删除这个上传的克隆音色？",
  "Delete this trained adapter? This cannot be undone.": "删除这个已训练适配器？此操作不可撤销。"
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
    [/^Loss:\s*([\s\S]*)$/, function (m) { return "损失：" + m[1]; }],
    [/^Batch complete:\s*(\d+) succeeded,\s*(\d+) failed$/, function (m) {
      return "批处理完成：成功 " + m[1] + " 个，失败 " + m[2] + " 个";
    }],
    [/^Batch generation started:\s*(\d+) chunks with (\d+) workers$/, function (m) {
      return "批量生成已启动：" + m[1] + " 个分段，" + m[2] + " 路并发";
    }],
    [/^Fast batch started:\s*(\d+) chunks \(batch_size=(\d+), seed=([^)]+)\)$/, function (m) {
      return "快速批处理已启动：" + m[1] + " 个分段（批大小=" + m[2] + "，种子=" + m[3] + "）";
    }],
    [/^Chunk (\d+) saved successfully$/, function (m) {
      return "分段 " + m[1] + " 保存成功";
    }],
    [/^Dataset "([\s\S]+)" uploaded \((\d+) samples\)\.$/, function (m) {
      return "数据集 \"" + m[1] + "\" 已上传（" + m[2] + " 个样本）。";
    }],
    [/^Delete dataset "([\s\S]+)"\?$/, function (m) {
      return "删除数据集 \"" + m[1] + "\"？";
    }],
    [/^Delete project "([\s\S]+)" and all its samples\?$/, function (m) {
      return "删除项目 \"" + m[1] + "\" 及其全部样本？";
    }],
    [/^Delete saved script "([\s\S]+)"\? This cannot be undone\.$/, function (m) {
      return "删除已保存脚本 \"" + m[1] + "\"？此操作不可撤销。";
    }],
    [/^Estimated LLM calls: ~(\d+) for (\d+) entries with batches of (\d+)\.$/, function (m) {
      return "预计 LLM 调用：约 " + m[1] + " 次，共 " + m[2] + " 条，每批 " + m[3] + " 条。";
    }],
    [/^Load "([\s\S]+)"\? This will replace your current script and chunks\.$/, function (m) {
      return "加载 \"" + m[1] + "\"？当前脚本和分段会被替换。";
    }],
    [/^No non-empty chunks to render!$/, function () { return "没有可渲染的非空分段！"; }],
    [/^Regenerate all (\d+) samples\?$/, function (m) {
      return "重新生成全部 " + m[1] + " 个样本？";
    }],
    [/^Regenerate all (\d+) non-empty chunks\? This will replace existing audio\.$/, function (m) {
      return "重新生成全部 " + m[1] + " 个非空分段？现有音频会被替换。";
    }],
    [/^Save "([\s\S]+)" as training dataset with (\d+) samples\?$/, function (m) {
      return "把 \"" + m[1] + "\" 保存为训练数据集（" + m[2] + " 个样本）？";
    }],
    [/^Saving chunk (\d+) with data:$/, function (m) {
      return "正在保存分段 " + m[1] + "，数据：";
    }],
    [/^Script "([\s\S]+)" loaded\.$/, function (m) {
      return "脚本 \"" + m[1] + "\" 已加载。";
    }],
    [/^Uploaded "([\s\S]+)"$/, function (m) {
      return "已上传 \"" + m[1] + "\"";
    }],
    [/^Saved! (\d+) samples\.$/, function (m) {
      return "已保存！" + m[1] + " 个样本。";
    }],
    [/^Generating (\d+) samples with VoiceDesign\.\.\.$/, function (m) {
      return "正在用 VoiceDesign 生成 " + m[1] + " 个样本...";
    }],
    [/^([\s\S]+) \(custom\)$/, function (m) { return m[1] + "（自定义）"; }],
    [/^([\s\S]+) \((\d+) samples\)$/, function (m) {
      return m[1] + "（" + m[2] + " 个样本）";
    }],
    [/^Failed to process EPUB:\s*([\s\S]+)$/, function (m) {
      return "EPUB 处理失败：" + m[1];
    }],
    [/^Insufficient disk space \((.+)\)$/, function (m) {
      return "磁盘空间不足（" + m[1] + "）";
    }],
    [/^Processing book from:\s*(.+)$/, function (m) { return "正在处理书籍：" + m[1]; }],
    [/^Read (\d+) characters$/, function (m) { return "读取到 " + m[1] + " 个字符"; }],
    [/^Generated (\d+) script entries$/, function (m) { return "已生成 " + m[1] + " 条脚本"; }],
    [/^Speakers found:\s*(.+)$/, function (m) { return "识别到说话人：" + m[1]; }],
    [/^Output saved to:\s*(.+)$/, function (m) { return "输出已保存到：" + m[1]; }],
    [/^Cleared old chunks\.json$/, function () { return "已清除旧的分段文件"; }],
    [/^Split into (\d+) narration segments at paragraph\/sentence boundaries$/, function (m) {
      return "已按段落/句子切分为 " + m[1] + " 段旁白";
    }],
    [/^Split into (\d+) chunks at paragraph\/sentence boundaries$/, function (m) {
      return "已按段落/句子切分为 " + m[1] + " 个分段";
    }],
    [/^Chunk size:\s*(\d+) chars, Max tokens:\s*(\d+)$/, function (m) {
      return "分段大小：" + m[1] + " 字符，最大 Token：" + m[2];
    }],
    [/^Processing chunk (\d+)\/(\d+) \((\d+) chars\)\.\.\.$/, function (m) {
      return "正在处理分段 " + m[1] + "/" + m[2] + "（" + m[3] + " 字符）...";
    }],
    [/^Banned tokens:\s*(.+)$/, function (m) { return "禁用 Token：" + m[1]; }],
    [/^Chapter mode:\s*(\d+) selected chapters$/, function (m) {
      return "章节模式：已选 " + m[1] + " 章";
    }],
    [/^Chunk size 0: sending the whole book in one request$/, function () {
      return "分段大小为 0：整本一次送模型";
    }],
    [/^\[(\d+)\/(\d+)\] (.+) \((\d+) chars\)$/, function (m) {
      return "[第 " + m[1] + "/" + m[2] + " 章] " + m[3] + "（" + m[4] + " 字符）";
    }],
    [/^chunk (\d+)\/(\d+) \((\d+) chars\)\.\.\.$/, function (m) {
      return "分段 " + m[1] + "/" + m[2] + "（" + m[3] + " 字符）...";
    }],
    [/^Single-speaker mode: attributing all narration to '(.+)'$/, function (m) {
      return "单说话人模式：全部旁白归给 \"" + m[1] + "\"";
    }],
    [/^Connecting to:\s*(.+)$/, function (m) { return "正在连接：" + m[1]; }],
    [/^Using model:\s*(.+)$/, function (m) { return "使用模型：" + m[1]; }],
    [/^Error: Input file not found:\s*(.+)$/, function (m) {
      return "错误：找不到输入文件：" + m[1];
    }],
    [/^Error: No script entries generated \(input text is empty\?\)$/, function () {
      return "错误：没有生成任何脚本（输入文本为空？）";
    }],
    [/^Warning: config\.json not found\. Using defaults\.$/, function () {
      return "警告：找不到 config.json，使用默认配置。";
    }],
    [/^Generating personas for (\d+) unique speakers\.\.\.$/, function (m) {
      return "正在为 " + m[1] + " 个角色生成音色...";
    }],
    [/^Generating persona for:\s*(.+)$/, function (m) {
      return "正在生成音色：" + m[1];
    }],
    [/^Processing (\d+) speakers$/, function (m) { return "正在处理 " + m[1] + " 个说话人"; }],
    [/^Advanced persona generation enabled\.$/, function () {
      return "已启用高级音色生成。";
    }],
    [/^Compiling character reference files into final voice personas\.$/, function () {
      return "正在把角色参考整理为最终音色描述。";
    }],
    [/^Compiling persona for:\s*(.+)$/, function (m) { return "正在整理音色：" + m[1]; }],
    [/^No speakers to process\.$/, function () { return "没有需要处理的说话人。"; }],
    [/^Updated voice_config saved to (.+)$/, function (m) {
      return "音色配置已保存到 " + m[1];
    }],
    [/^Error:\s*([\s\S]+)$/, function (m) { return "错误：" + m[1]; }],
    [/^Failed to start review:\s*([\s\S]+)$/, function (m) { return "启动复查失败：" + m[1]; }],
    [/^Failed to start contextual review:\s*([\s\S]+)$/, function (m) { return "启动上下文复查失败：" + m[1]; }],
    [/^Failed to start persona generation:\s*([\s\S]+)$/, function (m) { return "启动角色音色生成失败：" + m[1]; }],
    [/^Failed to cancel persona generation:\s*([\s\S]+)$/, function (m) { return "取消角色音色生成失败：" + m[1]; }],
    [/^Persona status poll failed:\s*([\s\S]+)$/, function (m) { return "角色音色状态轮询失败：" + m[1]; }],
    [/^Failed to insert line:\s*([\s\S]+)$/, function (m) { return "插入行失败：" + m[1]; }],
    [/^Failed to delete line:\s*([\s\S]+)$/, function (m) { return "删除行失败：" + m[1]; }],
    [/^Undo failed:\s*([\s\S]+)$/, function (m) { return "撤销失败：" + m[1]; }],
    [/^Failed to update chunk$/, function () { return "更新分段失败"; }],
    [/^Failed to start generation:\s*([\s\S]+)$/, function (m) { return "启动生成失败：" + m[1]; }],
    [/^Error during batch rendering:\s*([\s\S]+)$/, function (m) { return "批量渲染出错：" + m[1]; }],
    [/^Merge failed:\s*([\s\S]+)$/, function (m) { return "合并失败：" + m[1]; }],
    [/^Error saving script:\s*([\s\S]+)$/, function (m) { return "保存脚本失败：" + m[1]; }],
    [/^Error loading script:\s*([\s\S]+)$/, function (m) { return "加载脚本失败：" + m[1]; }],
    [/^Error deleting script:\s*([\s\S]+)$/, function (m) { return "删除脚本失败：" + m[1]; }],
    [/^Error saving voice:\s*([\s\S]+)$/, function (m) { return "保存音色失败：" + m[1]; }],
    [/^Error deleting voice:\s*([\s\S]+)$/, function (m) { return "删除音色失败：" + m[1]; }],
    [/^Failed to load voice for edit:\s*([\s\S]+)$/, function (m) { return "加载待编辑音色失败：" + m[1]; }],
    [/^Upload failed:\s*([\s\S]+)$/, function (m) { return "上传失败：" + m[1]; }],
    [/^Upload error:\s*([\s\S]+)$/, function (m) { return "上传出错：" + m[1]; }],
    [/^Error deleting dataset:\s*([\s\S]+)$/, function (m) { return "删除数据集失败：" + m[1]; }],
    [/^Failed to start training:\s*([\s\S]+)$/, function (m) { return "启动训练失败：" + m[1]; }],
    [/^Preview failed:\s*([\s\S]+)$/, function (m) { return "预览失败：" + m[1]; }],
    [/^Error deleting adapter:\s*([\s\S]+)$/, function (m) { return "删除适配器失败：" + m[1]; }],
    [/^Download failed:\s*([\s\S]+)$/, function (m) { return "下载失败：" + m[1]; }],
    [/^Failed to create project:\s*([\s\S]+)$/, function (m) { return "创建项目失败：" + m[1]; }],
    [/^Delete failed:\s*([\s\S]+)$/, function (m) { return "删除失败：" + m[1]; }],
    [/^Batch generation failed:\s*([\s\S]+)$/, function (m) { return "批量生成失败：" + m[1]; }],
    [/^Import failed:\s*([\s\S]+)$/, function (m) { return "导入失败：" + m[1]; }],
    [/^Failed to start:\s*([\s\S]+)$/, function (m) { return "启动失败：" + m[1]; }],
    [/^Failed to start batch:\s*([\s\S]+)$/, function (m) { return "启动批处理失败：" + m[1]; }],
    [/^Error saving config:\s*([\s\S]+)$/, function (m) { return "保存配置失败：" + m[1]; }]
  ];
  var SKIP = {"SCRIPT": 1, "STYLE": 1, "CODE": 1, "PRE": 1, "TEXTAREA": 1};
  function translateString(s) {
    if (!s) return s;
    var ts = s.match(/^(\s*\[\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\]\s*)([\s\S]*)$/);
    if (ts && ts[2]) return ts[1] + translateString(ts[2]);
    var m = s.match(/^(\s*)([\s\S]*?)(\s*)$/);
    if (!m || !m[2]) return s;
    var lead = m[1], core = m[2], trail = m[3];
    if (Object.prototype.hasOwnProperty.call(MAP, core)) {
      return lead + MAP[core] + trail;
    }
    for (var i = 0; i < PATTERNS.length; i++) {
      var re = PATTERNS[i][0];
      var match = core.match(re);
      if (match) {
        return lead + PATTERNS[i][1](match) + trail;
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
    var val = node.nodeValue;
    var next;
    if (p.closest && p.closest(".log-window") && val.indexOf("\n") >= 0) {
      next = val.split("\n").map(translateString).join("\n");
    } else {
      next = translateString(val);
    }
    if (next !== val) node.nodeValue = next;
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
  function enTranslateString(s) {
    if (!s) return s;
    var ts = s.match(/^(\s*\[\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\]\s*)([\s\S]*)$/);
    if (ts && ts[2]) return ts[1] + enTranslateString(ts[2]);
    var m = s.match(/^(\s*)([\s\S]*?)(\s*)$/);
    if (!m || !m[2]) return s;
    var lead = m[1], core = m[2], trail = m[3];
    if (Object.prototype.hasOwnProperty.call(EN_MAP, core)) {
      return lead + EN_MAP[core] + trail;
    }
    for (var i = 0; i < EN_PATTERNS.length; i++) {
      var match = core.match(EN_PATTERNS[i][0]);
      if (match) return lead + EN_PATTERNS[i][1](match) + trail;
    }
    return s;
  }

  function enSkip(el) {
    return !el || EN_SKIP[el.tagName] || el.isContentEditable ||
      (el.closest && el.closest("[data-i18n-ignore]"));
  }

  function enTranslateTextNode(node) {
    var p = node.parentElement;
    if (enSkip(p)) return;
    var next = enTranslateString(node.nodeValue);
    if (next !== node.nodeValue) node.nodeValue = next;
  }

  function enTranslateElement(el) {
    if (!(el instanceof Element)) return;
    var attrs = ["placeholder", "title", "aria-label"];
    for (var i = 0; i < attrs.length; i++) {
      var a = attrs[i], v = el.getAttribute(a);
      if (v) {
        var nv = enTranslateString(v);
        if (nv !== v) el.setAttribute(a, nv);
      }
    }
    if (enSkip(el)) return;
    var children = el.childNodes;
    for (var j = 0; j < children.length; j++) {
      var ch = children[j];
      if (ch.nodeType === Node.TEXT_NODE) enTranslateTextNode(ch);
      else if (ch.nodeType === Node.ELEMENT_NODE) enTranslateElement(ch);
    }
  }

  function setupEnglish() {
    document.documentElement.lang = "en";
    document.title = "VoiceHub";
    enTranslateElement(document.body);
    var obs = new MutationObserver(function (records) {
      for (var i = 0; i < records.length; i++) {
        var r = records[i];
        if (r.type === "characterData") { enTranslateTextNode(r.target); continue; }
        for (var j = 0; j < r.addedNodes.length; j++) {
          var n = r.addedNodes[j];
          if (n.nodeType === Node.TEXT_NODE) enTranslateTextNode(n);
          else if (n.nodeType === Node.ELEMENT_NODE) enTranslateElement(n);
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
