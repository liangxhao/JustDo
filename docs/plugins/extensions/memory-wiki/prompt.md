# Memory Wiki 提示词

Memory Wiki 的本地源码随锁定版 OpenClaw 打包，沿用原生插件 ID。提示词只在对应工具可用时说明如何按需查找和读取条目。
`context.includeCompiledDigestPrompt` 默认关闭。显式开启后，插件使用现有的编译缓存和授权范围准备摘要。

[upstream-source.json](../../../../plugins/extensions/memory-wiki/upstream-source.json) 记录源码和已发布配套入口的基线。
更新 OpenClaw 时，应从同一个发行版获取源码和预编译查询 worker，并重新应用本地的文案与打包路径适配。
组装后通过原生加载器验证提示生成、搜索和读取。
