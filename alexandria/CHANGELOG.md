# 更新日志

版本规则：`MAJOR.MINOR.PATCH`，PATCH 和 MINOR 最大 99：

- `0.0.99` → `0.1.0`
- `0.99.99` → `1.0.0`

## [0.0.2] - 2026-11-29

- 会话安全加固（随机密钥/Secure/注销失效）；新增证书下载安装 UI

## [0.0.1] - 2026-11-29

首个 **VoiceHub 书声** 版本（从 Alexandria 改造）。

### 平台
- 品牌从 Alexandria 改为 VoiceHub 书声
- 中文 UI 本地化层；配置移到第 5 步；右上角用户菜单
- 会话登录 / 退出；当前用户、版本号显示
- 点击版本号查看本更新日志（Markdown 解析）

### 有声剧
- 分轨 / 复查 / 角色音色默认提示词改为中文，支持旁白、角色、心声、系统、宠兽、章节标题
- 50 Web 调 70 ImageHub：单条 TTS、批量 TTS、Design → Clone、克隆音色复用
- 70 侧 2 个 TTS worker（GPU0/1），批量动态分 batch
- 数据中心迁移到 `/mnt/HDD/voicehub`
