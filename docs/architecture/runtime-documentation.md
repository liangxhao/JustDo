# 随包 Agent 文档

`resources/openclaw/docs/desktop/index.md` 是 Agent 查询产品行为的入口。`reference/templates/` 保存角色工作区使用的模板。运行时资源同步将 `resources/openclaw/docs/` 合入原生包的 `docs/`，以本地 `docs.json` 发布当前产品导航，并在资源汇总日志中报告文档同步结果。同步完整替换 `channels/` 和 `desktop/`，原样复制角色模板和 Gateway 渠道配置，按同路径覆盖已受管的原生文档入口。原生 Gateway 启停、诊断、安装器、插件管理等常用入口引导至桌面流程。其余原生参考用于查询原生接口或独立部署。产品指南中的 `{{productName}}` 来自发布元数据，`{{cliName}}` 复用应用 CLI 命名。路径占位符 `<stateDir>` 和 `<cli>` 表示当前配置实际解析出的路径。产品设置和操作以 `desktop/` 指引及现场状态为准。

Main 通过现有的最终提示替换入口将产品问题引导至 Runtime Services 的 `product_docs`。该工具按随包索引读取 `docs/desktop/` 的固定指南，沿用原生工具准入。MCP 查询、技能查找与编辑、浏览器交互与接管等常用流程直接写在可调用页面中。表外链接用作补充参考，读取仍受工作区和沙箱策略约束。项目的 `docs/docs.json` 也可能让原生优先显示项目文档。`tool_describe` 查到原生 `skill_library` 时会在结果中补充技能指南的查询方法，并注明该工具管理 Gateway 中的版本化个人库。核实加载路径时应以当前应用和会话的发现结果为准。

| 产品行为 | Agent 文档 | 产品证据 |
| --- | --- | --- |
| 任务目录、个人技能优先级、导入及刷新、Windows 沙箱技能资源 | [技能](../../resources/openclaw/docs/desktop/skills.md) · [路径与配置](../../resources/openclaw/docs/desktop/data-and-config.md) | [插件系统](07-plugin-system.md) · [权限](../features/execution/openclaw-permission-management.md) |
| 安装、迁移、诊断和设置所有权 | [维护](../../resources/openclaw/docs/desktop/maintenance.md) · [设置](../../resources/openclaw/docs/desktop/settings.md) | [Windows 安装](../windows-installer.md) · [数据存储](10-data-storage.md) |
| 工作区、终端、定时任务、Goal、压缩、工具格式恢复和委派权限 | [执行](../../resources/openclaw/docs/desktop/execution.md) · [工作区与聊天](../../resources/openclaw/docs/desktop/workspace-and-chat.md) | [执行引擎](05-agent-engine.md) · [定时任务](08-scheduled-tasks.md) |
| 插件目录与显式安装、MCP 注册表与当前会话挂载、MCP App | [插件与 MCP](../../resources/openclaw/docs/desktop/plugins-and-mcp.md) | [插件中心](../features/plugins/plugin-hub.md) · [当前补丁](../../scripts/patches/v2026.12.10/README.md) |
| 内置浏览器、Chrome、侧栏录制与人工介入、`web_fetch` 代理 | [桌面浏览器](../../resources/openclaw/docs/desktop/browser-workspace.md) · [Chrome 扩展](../../resources/openclaw/docs/desktop/chrome-extension.md) | [浏览器设置](../features/browser/browser-settings-design.md) · [Chrome 扩展侧栏](../plugins/chrome-extensions/chrome-assistant/side-panel.md) |
| 入站 CLI／ACP、产品 app-server、外部会话归属 | [CLI 与 ACP](../../resources/openclaw/docs/desktop/cli-and-acp.md) · [app-server](../../resources/openclaw/docs/desktop/app-server.md) | [外部入口](../features/external-clients/README.md) · [协议与能力](../app-server-api/compatibility.md) |

## 补丁与文档复核

按[当前锁定版本的补丁总账](../../scripts/patches/v2026.12.10/README.md)核对对外行为。按编号定位现有实现和验收依据。

| 补丁 | Agent 应据此做的事 |
| --- | --- |
| 001、025 | 使用受管依赖环境和桌面维护流程，核对数据所有者与进程退出，避免自行操作在用数据库。 |
| 002、003 | 从产品索引查能力，用当前任务目录和应用上下文核对实际作用域。 |
| 008、012、028、032、034 | 按真实交付记录交文件，在已选消息上分支，按完整运行回执判断结算。 |
| 009、010、033、040 | 从插件中心显式安装，区分发布提交和激活结果，未知结果先核对清单与回执。 |
| 013、037、049、055 | 按会话、角色和个人目录的实际优先级选技能，用当前提示提供的可读路径。刷新、安装成功和下一轮发现分别验证。 |
| 015、016、019、020、036、038、050 | 使用已准入的任务目录、任务权限、终端与委派身份，检查当前子任务模型和权限后再操作。 |
| 022、026、029、031、053 | 区分压缩、工具格式纠错、模型请求、Goal 后续与整轮结果。对未确认的动作先核对状态。 |
| 023、054 | 通过实际电脑操控开关及适配器核对活动，按真实请求路径检查浏览器和 `web_fetch` 代理。 |
| 030、041、056 | 依据当前会话目录打开 MCP App，按有效视图继续。区分 MCP 注册表、连接测试和会话准入。 |

维护时先核对设置页、Main、工具契约和[目标版本补丁清单](../openclaw-runtime-patches.md)。在改变使用方式的旧入口补一条可直接执行的产品说明或明确链接。停用旧入口时保留跳转页，或从原始运行时重新准备资源，以免复用目录保留旧覆盖内容。内部传输、存储事务、渲染归属和补丁定位继续由工程文档记录。验收至少检查索引和相对链接、改名后的构建输出、归档中的实际文件，以及正常、项目文档和沙箱条件下的完整 Agent 提示。真实界面或模型操作应分别记录环境和结果。
