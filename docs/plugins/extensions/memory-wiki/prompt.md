# Memory Wiki 提示词

Memory Wiki 的本地源码随锁定版 OpenClaw 打包，沿用原生插件 ID。对话按需调用 `wiki_search` 和 `wiki_get`，从工具定义和技能读取使用说明。
插件已移除常驻的 `Compiled Wiki` 说明。
`context.includeCompiledDigestPrompt` 默认关闭。显式开启后，插件使用现有的编译缓存和授权范围准备摘要。

[upstream-source.json](../../../../plugins/extensions/memory-wiki/upstream-source.json) 记录源码和已发布配套入口的基线。
更新 OpenClaw 时，应从同一个发行版获取源码和预编译查询 worker，并重新应用本地的提示注册与打包路径适配。
组装后通过原生加载器验证提示生成、搜索和读取。
