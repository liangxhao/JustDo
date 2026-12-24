# Automation Permission

`automation-permission` 随应用交付，为 `automations` 和 `cron` 注册原生受信策略。策略处理 `add`、`update`、`remove`、`run`、`wake` 和 `bind` 操作，并读取发起调用的原生会话权限。[插件清单](../../../../plugins/extensions/automation-permission/openclaw.plugin.json) · [策略实现](../../../../plugins/extensions/automation-permission/index.ts)

| 原生会话权限                 | 策略行为                             |
| ---------------------------- | ------------------------------------ |
| `full`                       | 交由原生工具的后续准入和执行流程处理 |
| `read-only`                  | 拒绝变更                             |
| 其他模式或没有可确认的权限值 | 发出原生 `allow-once`／`deny` 审批   |

宿主将 Agent 运行参数中的自动化审批等待时间投影到 `approvalTimeoutMinutes`，支持 2、5 或 10 分钟，默认 2 分钟。`automationPermission.info` 是只读 RPC，可查询策略注册状态、策略 ID 与生效超时。定时任务自身的执行权限由任务配置单独保存。[桌面审批边界](../../../features/execution/openclaw-permission-management.md) · [定时任务设计](../../../architecture/08-scheduled-tasks.md)

[返回扩展索引](../README.md)
