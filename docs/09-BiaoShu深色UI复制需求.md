# BiaoShu 深色 UI 完全复制 · 需求研究

> 日期：2026-11-30
> 状态：需求分析，未改代码
> 目标：VoiceHub（书声）默认深色界面按 `/opt/BiaoShu` 的 Web 设计系统复刻；左侧栏改用隶书展示字体；`STEP 01` 与当前步骤标题同排。

---

## 1. 结论摘要

1. **设计源是 BiaoShu 源码，不是截图**：`/opt/BiaoShu/client/src/web/styles.css`（6,847 行）就是 BiaoShu Web 的完整设计系统；构建产物 `client/dist/assets/index-*.css` 与源码一致。
2. **“完全复制”应复制设计系统层**：深色 token、字号体系、侧栏、STEP 向导、面板/卡片、按钮/表单/表格/徽记/弹窗。BiaoShu 其余 6,000 多行是投标业务样式，类名和 VoiceHub 无关，不能整文件照搬。
3. **VoiceHub 现有的深色主色已经接近 BiaoShu**（`#0b1220 / #131c2e / #2dd4bf / #93a4bd`），差距主要在：
   - 侧栏导航字体、字号、内边距、选中态；
   - 内容区字号整体偏大（Bootstrap 16px vs BiaoShu 13.5px）；
   - 卡片/面板圆角、阴影、内边距；
   - 阶段卡的“已到达/当前步骤”配色；
   - 表格 `table-light`、徽记、表单仍是旧浅色硬编码；
   - 页面背景有渐变，BiaoShu 是纯色 `--paper`。
4. **隶书字体已在本机**：`/opt/BiaoShu/client/public/fonts/AlimamaDaoLiTi-Regular.woff2`（阿里妈妈刀隶体，3.3 MB，7,017 个字符，含中英文）。复制到 `alexandria/app/static/fonts/` 即可自托管，不依赖外网。
5. **STEP 01 与标题同排**：BiaoShu 的 `.workspace-step-current` 是「左 STEP 标签 + 右标题/说明」的横向布局，VoiceHub 现在是上下堆叠，需要改 DOM + CSS。

---

## 2. 设计源清单（实现时逐条对照）

| 内容 | BiaoShu 位置 | 关键类/变量 |
|---|---|---|
| 字体声明 | `client/src/web/styles.css:3-9` | `@font-face AlimamaDaoLiTi` |
| 浅色 token | 同上 `11-77` | `--ink/--paper/--surface/--teal/...` |
| **深色 token** | 同上 `80-121` | `:root[data-theme='dark']` |
| 字号体系 | 同上 `59-74` | `--fs-page-title … --fs-tag` |
| 基础排版 | 同上 `123-170` | `body` / `.mono` / `.muted` |
| 侧栏骨架 | 同上 `172-380` | `.web-sidebar` / `.web-app-header` / `.dossier-nav` |
| 侧栏导航项 | 同上 `405-529` | `.dossier-item` / `.dossier-group-title` / `.dossier-icon` |
| 阶段条 | 同上 `805-868`、`5160-5295` | `.phase-step` / `.phase-step-current` / `.phase-step-done` |
| 当前步骤头 | 同上 `5186-5235` | `.workspace-step-current` / `.section-kicker` |
| 面板 | 同上 `551-566` | `.panel` / `.panel-title` |
| 仪表盘统计卡 | 同上 `5097-5148` | `.dashboard-stat` |
| 项目卡 | 同上 `2027-2166` | `.project-card` |
| 按钮/表单 | 同上 `2272-2336` | `.button-primary/secondary/danger`、`input` |
| 徽记 | 同上 `2238-2268` | `.badge` |
| 表格 | 同上 `2425-2450` | `.data-table` |
| 弹窗 | 同上 `2749-2760`、`3334-3349` | `.changelog-dialog` / `.confirm-dialog` |
| 主题切换 | `client/src/web/theme.tsx` | 默认 dark，键 `biaoshu.uiTheme` |

构建产物可交叉验证：`grep -o ':root\[data-theme=dark\]{.*' client/dist/assets/index-*.css`。

---

## 3. 字体：阿里妈妈刀隶体

### 3.1 来源与授权

- 文件：`/opt/BiaoShu/client/public/fonts/AlimamaDaoLiTi-Regular.woff2`
- 元数据：`Alimama DaoLiTi` / `阿里妈妈刀隶体`，`(c) 2023 阿里巴巴（中国）有限公司`，Version 1.000 beta
- 许可：阿里妈妈字体免费商用；BiaoShu 自己的做法是「构建期从受控目录注入，字体文件不入库」。VoiceHub 按用户要求**复制进仓库并自托管**，需在 `NOTICE` 增加字体归属与来源说明。

### 3.2 落地

复制到：

```
alexandria/app/static/fonts/AlimamaDaoLiTi-Regular.woff2
```

CSS：

```css
@font-face {
  font-family: 'AlimamaDaoLiTi';
  src: url('/static/fonts/AlimamaDaoLiTi-Regular.woff2') format('woff2');
  font-weight: 400;
  font-style: normal;
  font-display: swap;
}

:root {
  --sans: 'Heiti SC', 'PingFang SC', 'Microsoft YaHei', 'Noto Sans CJK SC', sans-serif;
  --font-body: var(--sans);
  --font-display: 'AlimamaDaoLiTi', var(--sans);
  --font-mono: ui-monospace, 'SF Mono', 'Cascadia Mono', Consolas, monospace;
}
```

### 3.3 使用范围（关键）

BiaoShu 0.0.60 起的规则是：**展示字体只用于左侧导航与顶部站点名，其余全部无衬线**。

必须使用隶书的只有：

```css
.vh-brand-title strong,
.vh-nav-label,
.vh-nav-item { font-family: var(--font-display); }
```

必须改回无衬线的现有规则：

- `h1 ~ h6`（当前 `font-family: var(--font-display)`）
- `.card-title`
- `.step-indicator`
- 隐藏的旧顶栏 `.brand-title`、`.nav-pipeline`（可不动，反正隐藏）

否则把 `--font-display` 指向刀隶体后，所有标题都会变隶书，与 BiaoShu 不一致。

### 3.4 回退

`font-display: swap`；字体缺失时回退 `--sans`，不影响布局。首次加载 3.3 MB，之后浏览器缓存；Docker 镜像增加约 3.3 MB。

---

## 4. 深色 token 全量对照

VoiceHub 当前变量名可保留为别名，新增 BiaoShu 语义名，避免全项目改类名。

| BiaoShu 变量 | 深色值 | VoiceHub 当前 | 处理 |
|---|---|---|---|
| `--ink` | `#e6edf7` | `--ink` 同值 | 保持 |
| `--ink-deep` | `#f2f6fc` | 同值 | 保持 |
| `--paper` | `#0b1220` | `--paper` 同值 | 保持，但背景改纯色 |
| `--surface` | `#131c2e` | `--paper-card` 同值 | 新增 `--surface`，`--paper-card: var(--surface)` |
| `--surface-alt` | `#1b2638` | 缺失 | **新增** |
| `--notice-warm` | `#2a2314` | 缺失 | 新增 |
| `--notice-danger` | `#2a1614` | 缺失 | 新增 |
| `--notice-soft` | `#121a28` | 缺失 | 新增（日志底） |
| `--teal` | `#2dd4bf` | `--cinnabar` 同值 | 新增别名 |
| `--teal-dark` | `#14b8a6` | `--cinnabar-dark` 同值 | 新增别名 |
| `--on-primary` | `#04201d` | 缺失 | **新增**（主按钮文字） |
| `--on-danger` | `#2a0b08` | 缺失 | 新增 |
| `--amber` | `#f0b45c` | `--brass` 同值 | 新增别名 |
| `--danger` | `#ff7b72` | 缺失 | **新增** |
| `--danger-bg` | `#3a1715` | 缺失 | 新增 |
| `--muted` | `#93a4bd` | 同值 | 保持 |
| `--placeholder` | `#7a8ba5` | 缺失 | **新增** |
| `--border` | `rgba(148,163,184,.22)` | `--line` 同值 | 新增别名 |
| `--shadow` | `0 12px 40px rgba(0,0,0,.5)` | 缺失 | 新增 |
| `--sidebar-bg-top` | `#0d1524` | 硬编码同值 | 改 token |
| `--sidebar-bg-bottom` | `#0a101d` | 硬编码同值 | 改 token |
| `--sidebar-text` | `#e6edf7` | 缺失 | 新增 |
| `--sidebar-muted` | `#93a4bd` | 缺失 | 新增 |
| `--sidebar-border` | `rgba(148,163,184,.18)` | 硬编码 | 改 token |
| `--sidebar-hover` | `rgba(45,212,191,.08)` | 硬编码 `rgba(13,115,119,.07)` | **改** |
| `--sidebar-hover-border` | `rgba(45,212,191,.18)` | 硬编码 | **改** |
| `--sidebar-icon-bg` | `rgba(45,212,191,.1)` | 缺失 | 新增 |
| `--sidebar-active-from` | `#0f766e` | 使用亮青 `#2dd4bf` | **改** |
| `--sidebar-active-to` | `#115e59` | 使用 `#14b8a6` | **改** |
| `--sidebar-active-shadow` | `0 10px 26px rgba(0,0,0,.45)` | 亮青阴影 | **改** |
| `--status-success-bg` | `rgba(45,212,191,.14)` | 缺失 | 新增 |
| `--status-success-text` | `#6ee7b7` | 缺失 | 新增 |
| `--status-danger-bg` | `rgba(255,123,114,.16)` | 缺失 | 新增 |
| `--status-danger-text` | `#ffa39c` | 缺失 | 新增 |
| `--status-warning-bg` | `rgba(240,180,92,.16)` | 缺失 | 新增 |
| `--status-warning-text` | `#f3c97e` | 缺失 | 新增 |
| `--status-info-bg` | `rgba(45,212,191,.12)` | 缺失 | 新增 |
| `--border-strong` | `rgba(148,163,184,.35)` | `--line-strong` 同值 | 新增别名 |
| `--border-danger` | `rgba(255,123,114,.42)` | 缺失 | 新增 |
| `color-scheme` | `dark` | 已有 | 保持 |

**结构建议**：把现有两段 `:root`（原「墨匣」+ BiaoShu 风格）合并成一层：

```css
:root {
  /* BiaoShu 语义 token（浅色值） */
  ...
  /* VoiceHub 旧名别名，减少改动 */
  --paper-card: var(--surface);
  --cinnabar: var(--teal);
  --cinnabar-dark: var(--teal-dark);
  --brass: var(--amber);
  --line: var(--border);
  --line-strong: var(--border-strong);
  --graphite: var(--ink);
}
:root[data-theme='dark'] {
  /* 只覆盖 BiaoShu 语义 token，别名自动跟随 */
  ...
}
```

---

## 5. 字号体系（BiaoShu 0.0.56 原值）

| 变量 | 值 | 用途 | VoiceHub 落点 |
|---|---|---|---|
| `--fs-page-title` | 26px | 页面标题 | `.vh-library-title` |
| `--fs-dashboard-title` | 21px | 总览标题 | 小说库标题可降级备用 |
| `--fs-panel-title` | 16px | 面板标题 | `.card-header h4/h5` |
| `--fs-nav-label` | 16.5px | 侧栏导航 | `.vh-nav-item` |
| `--fs-stat` | 30px | 统计数字 | `.vh-stat-value` |
| `--fs-section` | 22px | 大节标题（预留） | — |
| `--fs-subsection` | 17px | 步骤标题/卡片名 | `.vh-step-head h3`、`.vh-novel-card h3` |
| `--fs-body` | 13.5px | 正文 | `body`、表单、表格 |
| `--fs-small` | 12.5px | 辅助文字 | 副标题、状态、按钮小号 |
| `--fs-hint` | 12px | 提示 | 表单说明、状态说明 |
| `--fs-tag` | 11.5px | 标签 | 阶段 pill、徽记小号 |
| `--weight-strong` | 800 | 统计值 | `.vh-stat-value` |
| `--weight-semibold` | 600 | 强调 | 导航、标题、表头 |

当前偏差：

| 元素 | 现在 | BiaoShu |
|---|---|---|
| `body` | `0.96rem` ≈ 15.36px | 13.5px / 1.55 |
| 表单、按钮 | Bootstrap `1rem` = 16px | 13.5px |
| 侧栏导航 | `0.88rem` ≈ 14.08px，无衬线 | 16.5px，刀隶体 |
| 侧栏分组标题 | `0.68rem` ≈ 10.88px | 12.5px，刀隶体，600，`.08em` |
| 品牌标题 | `1rem` 700 | 18px，500，`.06em`，刀隶体 |
| 页面标题 | `1.55rem` ≈ 24.8px | 26px |
| 步骤标题 | `1.15rem` ≈ 18.4px | 17px |
| 统计值 | `1.5rem` = 24px | 30px / 800 |
| 阶段状态 | `0.66rem` ≈ 10.56px | 11.5px |

---

## 6. 侧栏规格

### 6.1 外框

```css
.vh-sidebar {
  width: 286px;
  padding: 20px 14px 14px;
  background: linear-gradient(180deg, var(--sidebar-bg-top), var(--sidebar-bg-bottom));
  border-right: 1px solid var(--sidebar-border);
  box-shadow: 24px 0 60px rgba(13, 115, 119, 0.06);
  transition: width 220ms cubic-bezier(0.16, 1, 0.3, 1),
              padding 220ms cubic-bezier(0.16, 1, 0.3, 1);
}
```

- 折叠：`88px`，padding `18px 10px 12px`。
- 当前是 `22px 14px`，宽度和折叠值已对。
- 背景、边框改用 token（当前深色硬编码，值与 BiaoShu 一致）。

### 6.2 品牌区

- 标题 `18px / 500 / letter-spacing .06em / 刀隶体`，颜色 `--sidebar-text`。
- 副标题（有声剧制作台）`12.5px`，`--sidebar-muted`。
- BiaoShu 的站点名居中、Logo 在下；VoiceHub 没有品牌图，保留现有 42px 图标，建议品牌区整体居中。
- 折叠时只留图标 40px，隐藏标题。

### 6.3 导航项

```css
.vh-nav-item {
  gap: 12px;
  margin: 2px 0;
  padding: 10px 12px;
  border-radius: 14px;
  color: var(--sidebar-muted);
  font-family: var(--font-display);
  font-size: 16.5px;
  font-weight: 500;
}
.vh-nav-item:hover {
  background: var(--sidebar-hover);
  border-color: var(--sidebar-hover-border);
  color: var(--sidebar-text);
  transform: translateX(2px);
}
.vh-nav-item.active {
  background: linear-gradient(135deg, var(--sidebar-active-from), var(--sidebar-active-to));
  color: #fff;
  box-shadow: inset 0 1px 0 rgba(255,255,255,.22), var(--sidebar-active-shadow);
}
```

- 图标容器 `32×32`、圆角 `10px`、底色 `--sidebar-icon-bg`；选中时 `rgba(255,255,255,.16)`。
- 分组标题 `.vh-nav-label`：`12.5px / 600 / .08em / 刀隶体 / --sidebar-muted`，边距 `4px 12px 8px`。
- 折叠后：隐藏分组标题、导航文字，图标居中，分组间加分隔线。

### 6.4 侧栏底部

- 字号 `13.5px`，颜色 `--sidebar-muted`。
- 主题切换做成 BiaoShu 胶囊：`padding 6px 10px`、`border-radius 999px`、边框 `rgba(238,242,247,.32)`、hover 变琥珀。
- 用户、退出、日志、GPU/磁盘保持现有功能，按 BiaoShu 的 secondary 按钮样式统一。

---

## 7. 内容区与面板

### 7.1 外壳

BiaoShu：`.web-app-main { padding: 28px 32px 48px; }`，内容全宽。

VoiceHub 现在 `.container-wide` 有 `max-width: 1440px` 和 24px。处理：

- 去掉 `max-width`；
- 左侧 `.vh-content` padding 改为 `28px 32px 48px`；
- 保留右侧日志栏的 `margin-right` 逻辑；
- `body` 背景去掉径向渐变，改为纯色 `var(--paper)`（深色最关键）。

### 7.2 面板/卡片

| 属性 | BiaoShu `.panel` | 当前 `.card` |
|---|---|---|
| 背景 | `--surface` | `--paper-card`（同值） |
| 边框 | `1px solid --border` | 同 |
| 圆角 | `14px` | `10px` |
| 内边距 | `20px 22px` | header/body 分开 |
| 阴影 | 无 | 内白高光 + 大阴影 |
| 标题 | 16px / 500 / 无衬线 / `.04em` | 1.24rem / 宋体 |

落地：`.card` 圆角 14、去掉内白高光；`.card-header` padding 改为 `14px 22px`；`.card-body` 改 `20px 22px`；标题 16px 无衬线。弹窗、抽屉、下拉同步为 surface + border + 10–14px 圆角。

### 7.3 统计卡

```css
.vh-stats { grid-template-columns: repeat(auto-fit, minmax(190px, 1fr)); gap: 14px; }
.vh-stat { padding: 18px 20px; border-radius: 18px; background: var(--surface); border: 1px solid var(--border); box-shadow: 0 2px 8px rgba(23,32,51,.05); }
.vh-stat-label { font-size: 12.5px; font-weight: 600; }
.vh-stat-value { font-size: 30px; font-weight: 800; letter-spacing: -.02em; }
.vh-stat-hint { font-size: 12px; }
:root[data-theme='dark'] .vh-stat { box-shadow: 0 2px 10px rgba(0,0,0,.35); }
```

### 7.4 小说卡

```css
.vh-novel-card {
  padding: 14px 16px;
  border-radius: 8px;
  background: var(--surface);
  border: 1px solid var(--border);
}
.vh-novel-card:hover { border-color: var(--teal); }
.vh-novel-card:active  { background: var(--surface-alt); box-shadow: inset 3px 0 0 var(--teal); }
.vh-novel-card h3 { font-size: 17px; font-weight: 600; line-height: 1.45; }
.vh-novel-meta { font-size: 13.5px; }
.vh-novel-file { font-size: 12.5px; }
```

---

## 8. STEP 向导

### 8.1 阶段条

BiaoShu 的每步只有：**数字徽记 + 标题 + 状态**，没有副标题：

```html
<button class="vh-phase-step">
  <span class="badge vh-phase-index">1</span>
  <span class="vh-phase-label">解析配置</span>
  <span class="vh-phase-status">当前步骤</span>
</button>
```

- 容器：padding `10px 12px`、圆角 `14px`、`margin-bottom 12px`、背景 `--surface`。
- 步卡：`flex:1`、`min-width:110px`、padding `10px 12px`、圆角 `8px`、默认 `opacity:.62`。
- 已到达：`background: var(--status-success-bg)`、`border-color: var(--border-strong)`、`opacity:1`、状态文字 `--status-success-text`。
- 当前：`background: var(--sidebar-active-from)`（`#0f766e`）、`border-color: var(--sidebar-active-to)`、全部文字白色；数字徽记 `rgba(255,255,255,.16)` 底、`rgba(255,255,255,.32)` 边框。
- 标题 `13.5px / 600`；状态 `11.5px`。

**当前问题**：VoiceHub 阶段卡用亮青描边表示当前，且每卡有第三行副标题，与 BiaoShu 不一致。

### 8.2 当前步骤头（已确认：完全按 BiaoShu 左对齐）

> 2026-11-30 确认：采用 BiaoShu 原版左对齐，不做居中三层。`STEP 05` 保持小字在左，标题与描述在右。

BiaoShu 实际效果（STEP 05 商务模板）：

```
┌──────────────────────────────────────────────────────────────┐
│  STEP 05   商务模板                                           │
│            绑定商务模板源文件，提取章节与字段。                │
└──────────────────────────────────────────────────────────────┘
```

- 整体左对齐；`STEP 05` 12.5px / 600 / 青色 / 字距 .08em，在左侧垂直居中；
- 标题 17px / 600，描述 12.5px 灰色，位于标题正下方，与标题左边缘对齐；
- 容器 padding `9px 14px`、圆角 14、左侧 3px 青色竖线、间距 12px。

现在 DOM：

```html
<section class="vh-step-head">
  <div class="vh-step-head-text">
    <span class="vh-step-kicker">STEP 01</span>
    <h3 id="vh-step-title">解析配置</h3>
    <p id="vh-step-desc">…</p>
  </div>
</section>
```

`STEP 01` 是块级，所以换行。目标 DOM：

```html
<section class="vh-step-head">
  <span class="vh-step-kicker" id="vh-step-kicker">STEP 01</span>
  <div class="vh-step-head-text">
    <h3 id="vh-step-title">解析配置</h3>
    <p id="vh-step-desc">…</p>
  </div>
</section>
```

目标 CSS（对应 BiaoShu `.workspace-step-current`）：

```css
.vh-step-head {
  display: flex;
  align-items: center;
  gap: 12px;
  margin: 4px 0 10px;
  padding: 9px 14px;
  background: var(--surface);
  border: 1px solid var(--border);
  border-left: 3px solid var(--teal);
  border-radius: 14px;
}
.vh-step-kicker {
  flex: none;
  margin-top: 3px;
  color: var(--teal);
  font-family: var(--font-body);
  font-size: 12.5px;
  font-weight: 600;
  letter-spacing: .08em;
}
.vh-step-head-text { flex: 1 1 auto; min-width: 0; }
.vh-step-head h3 { margin: 0 0 2px; font-size: 17px; font-weight: 600; color: var(--ink); }
.vh-step-head p  { margin: 0; font-size: 12.5px; color: var(--muted); }
```

效果：

```
┌────────────────────────────────────────────────────┐
│ STEP 01   解析配置                                   │
│           LLM / TTS / 提示词配置。                   │
└────────────────────────────────────────────────────┘
```

### 8.3 阶段卡（已确认：按 BiaoShu 数字徽记）

BiaoShu 阶段卡里是数字 `1`，不是 `STEP 01`；`STEP 01` 只出现在当前步骤头。

已确认按 BiaoShu 改：

- 阶段卡第一行改为数字徽记 `1`～`6`（`.badge` 描边胶囊）；
- 去掉第三行副标题（`LLM / TTS / 提示词` 等）；
- 只保留「数字徽记 + 标题 + 状态」三行；
- `STEP 01` 只保留在下方当前步骤头。

如果后续希望阶段卡继续显示 `STEP 01`，则与 BiaoShu 有可见偏差，需要单独说明。

---

## 9. 组件皮肤映射

### 9.1 按钮

BiaoShu 只有三套：

```css
.button-primary, .button-secondary, .button-danger {
  font-size: 13.5px;
  padding: 8px 16px;
  border-radius: 10px;
}
.button-primary { background: var(--teal); border-color: var(--teal); color: var(--on-primary); font-weight: 600; }
.button-primary:hover { background: var(--teal-dark); }
.button-secondary { background: var(--surface); border-color: var(--border); color: var(--ink); }
.button-secondary:hover { border-color: var(--teal); color: var(--teal); }
.button-danger { background: transparent; border-color: var(--danger); color: var(--danger); }
.button-danger:hover { background: var(--danger); color: var(--on-danger); }
```

Bootstrap 映射：

| Bootstrap | 目标 |
|---|---|
| `.btn-primary` | BiaoShu primary；文字 `--on-primary`（深色下是深墨绿，不是白色） |
| `.btn-secondary`、`.btn-outline-secondary` | secondary |
| `.btn-success`、`.btn-outline-success` | 同 primary（VoiceHub 的成功操作用青色） |
| `.btn-outline-primary` | secondary，hover 青色 |
| `.btn-danger`、`.btn-outline-danger` | danger |
| `.btn-info`、`.btn-warning`、`.btn-dark` | secondary（逐处审计） |
| `.btn-sm` | 12.5px / 5px 10px |

### 9.2 表单

```css
input, textarea, select, .form-control, .form-select {
  font: inherit;
  font-size: 13.5px;
  color: var(--ink);
  padding: 7px 10px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--surface);
}
input:focus, textarea:focus, select:focus { border-color: var(--teal); outline: none; }
.form-label { font-size: 13.5px; color: var(--muted); }
.form-text, .form-text.text-muted { font-size: 12px; }
::placeholder { color: var(--placeholder); }
```

深色下当前输入框是 `#0f1828`、圆角 6、字号 16；改为 surface + 10 + 13.5。

### 9.3 徽记

BiaoShu 徽记是描边胶囊，不是实心：

```css
.badge {
  padding: 1px 10px;
  border: 1px solid var(--border);
  border-radius: 999px;
  font-size: 12.5px;
  color: var(--muted);
}
```

现有 70 处 `.badge` + `bg-*` 实心色需要逐类映射为描边色：

- 成功：`border --teal / color --teal`
- 警告：`border --amber / color --status-warning-text`
- 危险：`border --danger / color --danger`
- 中性：`border --border / color --muted`

### 9.4 表格

```css
.table { --bs-table-bg: transparent; --bs-table-color: var(--ink); --bs-table-border-color: var(--border); font-size: 13.5px; }
.table > thead th { padding: 10px 14px; background: var(--paper); color: var(--muted); font-size: 13.5px; font-weight: 600; border-bottom: 1px solid var(--border); }
.table > tbody td { padding: 10px 14px; border-bottom: 1px solid var(--border); }
```

深色重点修复：

- `.table-light` 现在硬编码浅米色 `#F7F1E4`，深色下是亮块 → 改为 `--bs-table-bg: var(--paper)`、文字 `--muted`；
- `.table-hover` 行 hover 的 `rgba(181,138,74,.09)` → `var(--sidebar-hover)`；
- 页面里内联 `bg-white` 的表格容器 → 深色下 `var(--surface)`；
- `.table-primary/.table-info` 行选中色改为 `--surface-alt`。

### 9.5 弹窗/下拉/抽屉

- 背景 `--surface`，边框 `--border`，圆角 `10–14px`，阴影 `--shadow`。
- 标题 16–17px / 600，正文 13.5px。
- BiaoShu 确认框/更新日志有 **顶部 4px 琥珀色边**；建议 VoiceHub 的 modal 沿用（可选）。
- 下拉项 padding `8px 12px`、字号 13.5、hover `--surface-alt`。

### 9.6 右侧运行日志

BiaoShu 没有等价组件，按 BiaoShu 的 panel/job-dock 语汇统一：

- 容器：`--surface`、`--border`、圆角 `14px`、阴影 `0 12px 32px rgba(0,0,0,.45)`。
- 标题：13.5–16px / 600。
- 日志正文：等宽 12.5px，背景 `--notice-soft`（`#121a28`），文字 `--ink`，行高 1.55。
- 按钮使用 secondary 皮肤。

---

## 10. 改动文件清单

| 文件 | 改动 |
|---|---|
| `alexandria/app/static/fonts/AlimamaDaoLiTi-Regular.woff2` | 新增（从 BiaoShu 复制） |
| `alexandria/app/static/index.html` | 新增 `@font-face`；重构 token 两层为一层；侧栏/阶段条/步骤头/卡片/按钮/表单/表格/徽记/弹窗/日志样式；步骤头 DOM 调整 |
| `alexandria/app/static/i18n-zh.js` | 阶段标签/步骤说明如有改动同步 |
| `NOTICE` | 增加阿里妈妈刀隶体归属与来源 |
| `CHANGELOG.md` | 版本记录 |
| `alexandria/Dockerfile.web` | 无需改（`COPY app/` 已包含 static） |

无需改后端、API、数据目录。

---

## 11. 验收清单

1. 默认深色，刷新保持深色；浅色主题仍可用。
2. 侧栏：286px / 折叠 88px；导航为刀隶体 16.5px；选中态深青渐变 `#0f766e → #115e59`；hover 青雾；分组标题 12.5px 刀隶体。
3. 内容区：纯色背景、无径向渐变；`padding 28px 32px 48px`；全宽。
4. 步骤头：`STEP 01` 与「解析配置」同一行，左侧 3px 青色竖线，圆角 14。
5. 阶段条：当前步骤深青实底白字；已到达浅青底 + 浅青字；待进行 62% 透明度；数字徽记。
6. 统计卡 18px 圆角、30px/800 数字；小说卡 8px 圆角、17px 标题、hover 青边。
7. 按钮：青色实底 + 深墨绿文字；secondary 描边；圆角 10。
8. 表单：13.5px、7×10、圆角 10、深色 surface 底、placeholder `#7a8ba5`。
9. 表格：表头深色 paper、13.5px、muted；无亮色 `table-light` 残留。
10. 徽记：描边胶囊，无实心亮色块。
11. 弹窗/下拉/抽屉：surface + border，无白底残留。
12. 日志：surface 面板、等宽 12.5、`#121a28` 底。
13. 1440 / 1024 / 390 宽度无横向滚动；折叠侧栏和日志不遮挡内容。
14. 无 JS 报错；中英文切换正常；刷新停留当前 step/tool。
15. Playwright 截图对比 BiaoShu 深色关键页。

---

## 12. 风险与待确认

| 项 | 说明 | 建议 |
|---|---|---|
| 字体文件入 Git | 3.3 MB 二进制 | 按用户要求复制；后续可用 `pyftsubset` 子集化到 UI 字符，减到几百 KB |
| 字体许可 | 阿里妈妈刀隶体免费商用，但需署名 | `NOTICE` 写明版权与来源 |
| 阶段卡数字徽记 | 已确认按 BiaoShu：数字 `1`～`6`，去掉副标题 | 已定 |
| 品牌区 | BiaoShu 站点名居中 + Logo；VoiceHub 是图标 + 两行标题 | 保留图标，整体居中，标题 18px 刀隶体 |
| 浅色模式 | 用户只要求深色复制 | 浅色保留现有 token，但共享字号/组件规则 |
| 移动端 | BiaoShu 侧栏变顶部横排；VoiceHub 现在是抽屉 | 生产以桌面为主，建议保留现有抽屉 |
| Bootstrap 冲突 | 108 个 btn、108 个 form-control、80 个 table 引用 | 用一层高优先级皮肤覆盖，逐页截图验收 |

---

## 13. 实施顺序（确认后）

1. 复制字体 + `@font-face` + NOTICE。
2. 合并 token 两层，写入 BiaoShu 深色全量 token + 字号变量。
3. 侧栏（品牌/导航/选中态/折叠/底部）。
4. 内容壳、面板/卡片/统计卡/小说卡。
5. 阶段条 + 步骤头（STEP 同排）。
6. Bootstrap 皮肤：按钮/表单/表格/徽记/弹窗/下拉。
7. 右侧日志栏。
8. Playwright 验收 + 版本号 + CHANGELOG + 构建部署 50。
