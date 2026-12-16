# Gateway 能力归属与升级核对矩阵

基线来自 `package.json.openclaw`、当前 source lock 与实际产品注册代码。本页帮助判断升级需要核对哪些原生契约；逐补丁清单与上游处置统一在[版本目录 README](../../scripts/patches/v2026.12.10/README.md)，不在此复制编号表。

## 1. 能力与产品消费方

| 能力          | 原生权威                                      | 产品职责                                            | 升级关键检查                                                     |
| ------------- | --------------------------------------------- | --------------------------------------------------- | ---------------------------------------------------------------- |
| chat/history  | transcript、实时与历史协议                    | 身份准入、分页、渲染                                | delta/snapshot、entry identity、可见分支                         |
| session/model | 原生身份和模型设置                            | 产品 key、选择与准入                                | create/describe/patch、provider/model                            |
| Goal          | 内容、状态、预算、续跑准入/回执/累计次数      | 自动续跑 phase、卡片                                | 六状态、resume 预算、goalId/前驱 fence、原生回交互斥             |
| task/Subagent | admission、queue、join、会话状态              | 父子状态、详情与停止                                | spawnedBy 身份、运行状态、后代取消                               |
| approval      | pending、期限、终态与撤销                     | modal、选择校验                                     | stop/restart 及迟到回复                                          |
| compaction    | context budget、压缩和恢复                    | 进度、取消与详情                                    | operation identity、准备阶段取消、断线核对、无标记成功与后继身份 |
| progress_card | session 当前进度                              | 原样展示、显式刷新                                  | revision、scope、clear、refresh 幂等                             |
| run activity  | 模型实际传输活动、工具参数计数                | 阶段、耗时与原更新时间                              | 现代/旧格式缓冲、保活排除、取消、两项有界快照、动画保持          |
| cron          | job/run、调度与 delivery                      | CRUD、结果 receipt                                  | owner 保留、默认 delivery、分页                                  |
| Skill         | 解析赢家、资格与启停                          | 文件事务、来源提示                                  | 工程、助手、个人、托管导入和扩展来源的优先级及删除回退           |
| Workshop      | 技能、版本、变更记录及草稿                    | 预览、归档/恢复及草稿审核                           | 精确草稿 ID、审核前复读、未知写入对账、恢复回执的变更前快照      |
| Worktree GC   | 异步任务、实际目录与快照回收                  | 同任务观察与状态展示                                | jobId/state、同 Gateway 代、queued 非完成、未知提交不重提        |
| Extension     | inventory、启停、卸载与声明校验               | 导入入口、保护和 UI                                 | installed-index、安装和启用中的原生声明确认                      |
| MCP           | 显式定义、扩展声明、原生会话工具准入          | 连接管理、测试和交互视图                            | CLI `list/show` 的工作区、显式覆盖和脱敏，实际会话工具发现       |
| peer send     | 原生 sessions_send                            | 成员/轮次准入、回执                                 | 精确目标、可信 provenance、未知接收                              |
| Agent files   | 原生角色文件                                  | 档案管理与冲突检测                                  | 工作区/文件身份，删除保留历史                                    |
| browser       | 工具准入、原生运行身份、Chrome 配对与中继接点 | `browser-control` 注册工具，Main 管理路由及页面归属 | 默认和显式选路、前后台、Chrome 目标、取消、导航与关闭插件回归    |

窗口、更新、托盘、分组、未读、文件授权和市场 SDK 适配属于产品，不应为 UI 方便增加 Gateway patch。

## 2. 公开 API、Extension 与补丁

先使用公开 Gateway/SDK。需要原生 tool/hook/session extension 时通过受控 Extension；只有锁定 pristine 包缺少且公开能力不能表达的语义才评估补丁。

Runtime Services 提供受限 history detail、回执和进度投影。`ask-user-question`、`automation-permission` 和 `agent-team` 分别拥有问答、调度审批及协作能力。会话记录与定时任务仍由 OpenClaw 管理。

同一个功能可能同时依赖原生契约和窄补丁，例如原生 history 加产品 display-history 边界。不能标成“全部由补丁实现”，也不能因为主 API 原生存在就忽略打包后的补充契约。

## 3. 身份与终态核对

原生 session key、物理 sessionId/incarnation、run ID、entry ID 和产品 sessionId 各有用途。当前 SubAgent 的产品 taskId 就是原生 session key，不是已移除账本的 task ID；完整历史发现按会话记录的 spawnedBy 筛选，导航 parentSessionKey 不用于授权。升级重点不是名字没变，而是返回值能否证明目标身份、分支和 generation。

Stop 需覆盖 native queue、已完成祖先下的活动后代、部分取消失败、立即终态与审批撤销。required-child join 不能由 Renderer “还有子任务”提示替代。会话执行终态、Goal blocked 状态和产品 busy 展示分别核对，不恢复旧 tasks 账本的组合状态推断。

tool_calls finish reason 不能被当作最终回答完成；一次 tool error 也不是 run terminal。实时、回执、历史和恢复 snapshot 必须对同一身份收敛。

只有精确 whole-run lifecycle terminal 且 `executionSettled:true` 建立执行结果；
Stop ACK、chat final、attempt 结束和 idle 不替代该证据。插件 managed runs 还需独立
核对 cleanupSettled，不能据 registry terminal 释放未知工具占用。当前子任务取消用
sessions.abort，不恢复已移除的结果重投递/忽略接口。

## 4. 持久数据与恢复

原生 SQLite transcript 是消息权威，产品只保留索引与回执。普通主会话在完整应用重启与同进程 Gateway 重启后均采用原生自动恢复，不设 app-start 退休边界；Goal 自动续轮和协作未知状态分别处理，不由宿主自动重放副作用。

升级读取历史要验证 reset 前后 display/model-context、分页 offset、超大行补取、工具输入和失败 detail。不能只检查新会话第一条回复。

## 5. 验证步骤

先确认真实 handler 及消费方，再验证目标产物。不能把方法目录、邻近源码或旧 mock 当作最终运行包的合同。

1. 确认 package/source-lock 与 pristine npm 产物一致。
2. 运行原生契约检查，识别已上游化能力和新增差异。
3. 对照补丁总账决定保留/删除/重写，从 pristine 重建。
4. 验证 SDK 动态加载与 Gateway bundle 共享能力注册，尤其 scoped access。
5. 运行 Adapter wire、Extension、controller/history 和打包资源测试。
6. 用最终目标运行时检查启动、发送、审批、停止、重连、历史和平台工具。

## 6. 证据如何记录

契约测试证明产物形态或协议；行为测试证明指定场景；真实模型测试证明该次交互；安装包验证证明对应平台与资源。四者不能互相替代。

### 失败报告与未知结果

报告失败时保留阶段、原生/产品身份和脱敏错误，不复制 raw transcript 或凭据。发现缺口写成明确限制，不通过恢复旧消息缓存、扩大权限或盲目重试把 UI 暂时修成绿色。

逐模块对照必须检查实际 handler，而非仅方法目录或旧 mock；当前实例与测试 gate 见
[本版专项报告](../openclaw-upgrades/v2026.12.10/module-api-audit.md)，流程见
[模块审计清单](../upgrade-checklist/module-api-audit.md)。

10.7 验证记录覆盖 registry 不可变事务发布、原生 peer writer 隔离和 SQLite final checkpoint 接线。本版实际通过范围和待人工验收项见[验证记录](../openclaw-upgrades/v2026.12.10/validation.md)。旧版记录不自动成为本版通过证据。
