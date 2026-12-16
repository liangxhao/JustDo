# Memory Wiki 提示词

Memory Wiki 随锁定版 OpenClaw 组装，按原生 ID 完整替换上游包。对话通过 `wiki_search` 查找相关页面，使用 `wiki_get` 读取具体内容；完整工具定义与技能按需读取。
系统提示默认省略常驻的 `Compiled Wiki` 说明。`plugins.entries.memory-wiki.config.context.includeCompiledDigestPrompt` 默认关闭。显式开启后，插件使用现有的编译缓存和授权范围准备摘要。

[upstream-source.json](../../../../plugins/extensions/memory-wiki/upstream-source.json) 记录源码和已发布配套入口的基线。
更新 OpenClaw 时，应从同一个发行版获取源码和预编译查询 worker，并重新应用本地的提示注册与打包路径适配。
组装后通过原生加载器验证提示生成、搜索和读取。
