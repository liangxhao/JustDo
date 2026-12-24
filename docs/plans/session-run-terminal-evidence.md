# 产品运行计时的终态证据收敛

桌面产品计时的后备结算仍待收敛。本文记录 `src/main/ipc/cowork/sessions.ts` 中尚未使用精确整轮终态的分支。终态要求见[执行引擎](../architecture/05-agent-engine.md)。聊天 Controller 和 Chrome 侧栏已有各自的停滞状态恢复流程，本计划范围是 Main 的持久计时回执。[聊天运行状态与恢复](../architecture/15-chat-rendering.md)

只读 CLI 与历史 app-server 会话已由其外部执行 owner 管理回执；`reconcileRuntimeStatus` 对这些来源提前返回，桌面观察不能创建、重开、绑定或结束其计时。该边界已有 `sessions.test.ts` 回归，不属于剩余改造范围；下文针对仍进入桌面后备分支的会话。

## 已确认的缺口

`src/main/ipc/cowork/sessions.ts` 的 `reconcileRuntimeStatus` 仍包含以下后备结算：

| 分支                         | 当前行为                                                                                                              | 缺少的证据                                              |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| 已接纳的计时                 | 两次有间隔的 known-idle 观察后，可根据产品状态或 Stop 标记结算                                                        | 原执行的精确整轮终态                                    |
| Stop / yield 后变空闲        | 可能参与上述状态收敛                                                                                                  | Stop ACK / 空闲均不证明执行已结算                       |
| 未知准入的 wait 后备         | 请求携带 `unknownAdmission.runId`，但允许响应省略 `runId`；在刷新得到已知空闲后，以相同的 `ok/error/timeout` 规则结算 | 精确 run 与 `executionSettled:true`，并排除普通观察超时 |
| 缺 `acceptedAt` 的 wait 后备 | 请求携带 `rootRunId ?? clientTurnId`，但允许响应省略 `runId`，以 `ok/error` 或带 `endedAt` 的 `timeout` 判 terminal   | 精确 run 与 `executionSettled:true`，并排除普通观察超时 |

缺少 `acceptedAt`、运行快照为空闲且已有 aborted 标记时，还会直接结束为 aborted。
这里需要区分明确未派发的取消与仅收到 Stop ACK 的未知发送；缺少接纳时间本身不能证明未派发。

不同的活动 root 已不能覆盖未结束的原计时。`sessions.test.ts` 仍覆盖空闲确认及宽松 wait 结算；修正时需同步改写这些测试。

这些规则不构成原生 whole-run 证据。不能用产品计时、空闲、本地展示 final、启动 checkpoint
或 Goal 历史重放的展示清理证明执行成功。发送准入和产品计时结算应分别验证。

## 实施要求

- 原运行只有获得精确 key/SID/run、连接代次与 `executionSettled:true` 的整轮终态后才结束计时。
  新 root 出现不能先结束或覆盖旧运行；证据不足保留未知。
- 优先复用 `getRunTerminalReceipt`；必要的 `agent.wait` 补查必须使用原先已准入的原生绑定，
  前后核对同一 SID/revision 和连接，要求精确 runId、有限 endedAt，排除仅证明让出、pendingError
  和普通观察超时的结果。有早先 yield 标记的运行仍可由后续明确的原生整轮终态结算。
  冷重启后旧绑定缺失时继续保留未知。
- 明确未派发的提交可以结束提交等待；缺少 acceptedAt 或 Stop ACK 本身不能证明未派发。
- 不增加 transcript 缓存、不用全局列表为单个输入造终态、不补发未知输入。

## 验收

改写既有“空闲即完成”用例，补充重复空闲、root 替换、Stop/yield、缺绑定、错 SID/run/代次、
补查期间身份或计时改变等负例，均不能 finish 或新建计时覆盖旧回执。正例使用真实精确
整轮终态验证 completed/failed/aborted，以及旧运行确实结算后新 root 的独立记录。
同步更新计时与重启恢复的功能说明，完成后移除此计划并将契约归入架构文档。
