# MCP Servers 与 MCP Apps 接入

本目录维护 MCP Apps 跨实现的通用接入约定，不代表新增或随应用打包了某个 MCP Server。

## 标准 App 的启动

使用标准 MCP Apps SDK 和 `ui://` 资源声明即可接入通用宿主。宿主统一处理消息卡片、手动和文件页签的加载状态、首次结果交付和会话切换。App 可以在 `app.connect()` 完成后使用宿主声明的能力，也可以在收到 `ontoolresult` 后调用已授权的工具或读取资源。无需用固定延时、轮询可见性或重新打开页签来同步宿主初始化。

用 `getHostCapabilities()` 判断工具、资源和消息等可用能力。历史只读视图可显示工具结果已经携带的快照，只有原生允许的历史读取能补取数据。插件维护自己的业务加载状态，并处理业务错误和未知写入结果。用于验证标准接入的 SDK、Electron 和 Gateway 流程见 [MCP Apps 验证](../../features/chat/mcp-apps.md#验证)。

## 其他接入能力

- [内容引用接入](references.md)
- [用户配置、扩展发现与随包 CLI 查询](../../architecture/07-plugin-system.md#mcp-配置和原生发现)

[返回插件文档索引](../README.md)
