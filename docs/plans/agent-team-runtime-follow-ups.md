# Agent Team 运行时后续扩展

状态：以下事项尚未实现或尚未取得对应的执行资格，不代表已排期。
普通会话、任务协作及异构群聊的已交付范围和限制，分别维护在
[Team 集成](../plugins/extensions/agent-team/integration.md)、
[Team 验证](../plugins/extensions/agent-team/validation.md)与
[ACPX 运行合同](../plugins/extensions/acpx/adapters.md)。
本文件只记录后续工作，不再承载已完成的成员运行时接入计划。

## 尚未实施的事项

| 事项 | 实现与验收要求 |
| ---- | -------------- |
| 外部组织者和来源汇总 | 为 Codex、Claude Code 等来源分别验证真实 Team 工具链、来源 launch owner/generation、精确本轮 producer、预算、取消及固定总结来源；不以历史 harness 字段推断当前来源。 |
| 单个团队的成员运行时覆盖 UI | 在助手默认之外选择成员运行时，并将覆盖纳入同一提交快照和原子创建契约；已有会话不热切换运行时。 |
| `authProfileRef` 和账号生命周期 | 实现适配器账号引用、刷新与退出清理。只保存引用，不把凭据、路径、endpoint 或 env 当作账号引用。 |
| 更多权限与原生能力 | 分别实现和验证 ask/auto、sandbox/workspace-only、终端及额外原生工具能力，包含真实审批、停止与旁路否决；不自动升级会话或外部 Agent 的权限。 |
| 自动化执行 | 为定时任务、heartbeat、记忆维护和 overflow continuation 建立独立权限封套与验收，不从普通会话资格继承自动化权限。 |
| 更多模型及 CLI 版本 | 对新增模型和 CLI 版本逐用途验收并登记资格；不将 direct-tool 模型的证明套用到 code-mode-only 模型。 |
| 外部会话复制、分叉与工作区 | 为 copy/fork、AppWorkspace 和 worktree 创建原子保留执行选择与新原生身份，覆盖未知创建、删除和恢复；不先创建 builtin 会话再改为外部运行时。 |

## 验收边界

每项扩展使用隔离配置、临时数据库和本地合成模型服务，记录实际 CLI、adapter、
模型及原生产物身份；不读取用户 transcript 或凭据，不启动用户 Gateway。
真实执行、权限和恢复证据分别决定 conversation、collaboration、discussion、
organizer 等用途资格。既有身份、generation、未知投递不重放和精确 whole-run
终态约束继续生效，现行规则不在本计划重复维护。

Swarm、远端 worker、外部 Agent 自建团队和历史搬迁不纳入本清单。
后续工作优先使用应用侧或 Runtime Services 的公开能力；本清单不授权新增
OpenClaw patch 或已撤回的 SQLite 迁移。

各项完成后，将成立的契约和验证边界归入所属插件文档，再删除对应待办。
