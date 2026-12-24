# OpenClaw v2026.12.10 升级记录

以 Windows x64 为构建目标，从 dev 的 `ba8c4774d6e6016e732abfb79918faaaf4adf931` 独立检出。
上一版 v2026.12.6 由 `3d9c71595` 引入。回看此后的提交，重点复验参与者身份列、
异步会话读取、待处理输入、插件热更新、临时侧聊、记忆库及启动恢复。
开发 Node 24.22.1，Electron 约束为 `^42.6.2`。应用版本独立于运行时版本。

- [清单复核与逐补丁取舍](review.md)
- [接口索引](interface-index.md)
- [逐模块接口审计](module-api-audit.md)
- [本地 OpenAI 源码替换](openai.md)
- [补丁、上游证据及删除条件](../../../scripts/patches/v2026.12.10/README.md)
- [验证范围和限制](validation.md)

## 来源和产品变化

官方 npm 包的 build-info 提交与本地源码标签均为
`0f68edcaed4adacaf1ce2df4d887bf603949b664`。SHA-512 integrity 和 tarball SHA-256
见[源包锁](../../../scripts/patches/v2026.12.10/source-lock.json)。
补丁从目标发布包重新定位。024 已由原生 Windows 恢复逻辑接管，未新增补丁。
手动压缩按原生客户端摘要路径核实提交，自动压缩核对 checkpoint 验证、前次摘要和渲染。
定时任务创建保留新版创建者身份核对。Goal 沿用精确整轮结算和撤权条件。

原生 agent 库由 schema 45 升到 47，状态库仍为 42。原库升级、备份和恢复沿用
[启动维护](../../features/app/startup-and-history-upgrade.md)与[数据存储](../../architecture/10-data-storage.md)。
请勿用目标 schema 数字代替实际原生准入。未对开发者个人配置和会话执行迁移。

Runtime Services、Agent Team、Swarm Workflow 的本地版本均为 1.0.0。
本地 OpenAI、tts-local-cli 与 MXC 插件对齐 2026.12.10，MXC SDK 仍为 0.9.0。
新增的 llmman 属于未启用的外部模型提供方，按内网裁剪策略移除。
当时的 Chrome 扩展采用上游持久化暂停访问标签 ID 的实现。升级工作树验证使用 2.5.2，合入时使用包含自动配对修复的 2.5.3。当前版本由[扩展组装脚本](../../../plugins/chrome-extensions/chrome-assistant/scripts/prepare.cjs)定义。

## 合入后的同版本变更

合入后的同版本改动统一了 `browser-control` 工具入口，增加了受管个人技能发现（055）和 CLI 对扩展 MCP 清单的支持（056，覆盖 `mcp list`、`show`、`status`），并随运行包交付本地 Agent 文档。当前契约见[插件系统](../../architecture/07-plugin-system.md)、[浏览器设置](../../features/browser/browser-settings-design.md)和[随包 Agent 文档](../../architecture/runtime-documentation.md)。本页的构建和[验证记录](validation.md)对应升级当时的产物，同版本后续改动的证据见各自说明。
