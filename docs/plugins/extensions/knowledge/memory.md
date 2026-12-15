# Knowledge 记忆读取

应用随同锁定版 OpenClaw 分发 Knowledge 的本地源码。基线的 tag、commit 和源文件摘要记录在
[upstream-source.json](../../../../plugins/extensions/knowledge/upstream-source.json)。打包时按原生插件 ID 替换整包，
其工具、数据目录、技能、控制台资源和 Gateway API 沿用上游契约。更新 OpenClaw 时应从对应发行版重新取得源码和控制台资源，
核对基线后重新应用本地配置、工具加载声明、索引注册、提示词精简和 worker 的 SDK 解析改动。用组装后的原生工具写入、搜索和读取一条测试记录，覆盖两个 worker 的加载。

`plugins.entries.knowledge.config.includeStandingIndex` 默认为 `false`。对话可通过 `knowledge_grep` 搜索记忆，
再用 `knowledge_record` 读取具体条目。设为 `true` 时，插件按原有授权和可用资料恢复常驻 `Knowledge Index`。
默认系统提示只提供几个与可用工具对应的提示。检索、证据引用、保存和更新的详细步骤按需读取 `knowledge-recall` 和 `knowledge-capture`。
应用默认的 Tool Search 目录模式按需提供 Knowledge 工具的完整参数定义。
首轮与当前消息相关的证据提示，以及显式配置的 Recall Gate，继续使用各自的原生门槛。
已有库和助手授权继续由 Knowledge 管理。该设置只控制常驻索引。
