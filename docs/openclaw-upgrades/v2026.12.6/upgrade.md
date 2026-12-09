# 升级决策与来源

| 项目 | 基线 | 目标 |
| --- | --- | --- |
| 应用 | `dev` 提交 `0e3e8407b`，应用版本 `v2026.12.9` | `codex/openclaw-2026-12-6` |
| OpenClaw | `v2026.10.7`，提交 `157d8c2bc3ea2fa183afdc11088e69690bf8e64e` | `v2026.12.6`，提交 `d2bdde99bd3e4ff2907e70c001901982f83492ce` |
| Node | 24.22.1 | 24.22.1，满足目标原生包 Node 约束 |
| 依赖 | `@openclaw/ai@2026.10.7`、`@openclaw/fs-safe@0.26.0` | `@openclaw/ai@2026.12.6`、`@openclaw/fs-safe@0.28.2` |
| Windows MXC | `@openclaw/mxc-sandbox@2026.10.7` | `@openclaw/mxc-sandbox@2026.12.6`，原生 SDK 仍为 0.9.0 |
| SQLite | State 20，Agent 25 | State 42，Agent 45 |

目标 npm 包共 133,195,090 字节，SHA-256 为
`e11bfa222fff442410151af0164e05ff792ef7508d57232a6c99bc835b6e3890`。
npm registry 的 integrity 与下载字节一致，`dist/build-info.json` 的提交与本地 tag 一致。
[上游发布记录](https://github.com/openclaw/openclaw/releases/tag/v2026.12.6)

上次实际升级提交为 `c48a21e69`。本次验证重点覆盖随后在 `dev` 交付的启动与首响、
数据目录迁移、自动错误续跑、请求级传输恢复、浏览器代理、Tool Search 结果预算和会话导出。
v2026.12.1 候选的源码及测试记录只用于定位已知接缝，目标产物证据须重新取得。

目标原包中的 Skill Workshop 由独立原生扩展提供。应用保留原有本地模型、工具和插件策略，
维护 CLI、Gateway 和动态 SDK 对原生模块所有者的共同引用。上游会话共享、项目协作及云运行
使用不同的授权和服务边界，本次仍按应用现有产品入口交付。各模块结论见[接口审计](module-api-audit.md)。
