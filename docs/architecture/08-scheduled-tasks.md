# 定时任务：原生调度与应用结果收件箱

本页按 CronJobService、ScheduledTaskResultSyncService、结果 Store 和 IPC 描述当前实现。系统由两个不同模型组成：原生 job/run 决定何时执行；产品 result receipt 决定用户如何发现和管理结果。

## 1. 两个生命周期

| 模型           | 权威                 | 持久内容                                              |
| -------------- | -------------------- | ----------------------------------------------------- |
| Job            | Gateway cron         | schedule、payload、owner、enabled、delivery、运行状态 |
| Run            | Gateway cron/session | 原生运行身份、结果和历史                              |
| Result receipt | 产品 SQLite          | task/run 映射、摘要、readAt、清理与 tombstone         |
| UI             | Redux/页面状态       | 列表、筛选、加载错误和未读投影                        |

暂停 job 不删除旧结果；删除结果也不等于删除 job。原生 transcript 不复制进结果表，打开详情时仍定位原生会话。

```mermaid
flowchart LR
  UI[任务配置 UI] --> IPC[ScheduledTask IPC]
  IPC --> Service[CronJobService]
  Service <--> Gateway[cron 原生 API]
  Gateway --> Runs[原生 run / session]
  Service --> Sync[ResultSyncService]
  Runs --> Sync
  Sync --> DB[(结果 receipt / readAt / tombstone)]
  DB --> Inbox[应用内收件箱]
  Inbox --> Runs
```

## 2. 配置写入与执行归属

产品编辑器的 schedule 合约为 at/every/cron，payload 区分 agentTurn 与 systemEvent。原生可能包含更多高级任务形态，adapter 需保留可识别但表单未建模的能力，不能保存一次普通编辑就静默抹掉。

新建 Agent-turn 默认由 main 执行，也可选择已有助手，使用隔离运行会话。外部或模型创建的 job 保留原 owner；列表、启停和手动运行不能偷偷接管。产品操作需验证可编辑性、时间与 payload，而非直接透传任意 cron JSON。

Agent-turn 创建和编辑表单可选择任务专用模型，使用应用模型列表和规范化的 OpenClaw `provider/model` 引用（含自定义提供商和套餐模型）。默认不设置任务模型覆盖，遵循 OpenClaw 原生模型选择规则，包括助手/应用默认、子代理模型配置及已有原生会话覆盖；systemEvent 不提供独立模型设置。编辑时保留列表外的现有模型引用及其他 payload 选项。选择“跟随默认配置”时，编辑输入的空字符串由 Main 转为原生 `cron.update` 的 `payload.model: null`，明确清除旧任务覆盖；省略字段仍表示保留现有配置。

编辑器只将完整匹配的时间规则识别为预设，月份、星期限制和六字段表达式不能被简化。
未修改调度时不提交 schedule，保留单次时间的秒／毫秒、原表达式、时区、错峰和固定间隔锚点。
已有未改任务优先展示原生 nextRunAtMs；新建或修改后的时间使用与锁定运行时同版的 Croner
在本地估算，并明确标注估算与错峰范围，实际运行时间以原生调度器为准。已有时区继续用于
计算和显示，本表单不增加时区或思考强度的设置入口。

“高级设置”默认折叠，提供任务超时、备用模型、轻量上下文、错峰窗口和单次执行后保留。
未操作时不生成覆盖值；更新省略字段保留原值，timeoutSeconds／fallbacks 的 null 清除覆盖，
fallbacks 的空数组明确禁用备用模型，lightContext 的 false 明确关闭。错峰的 0 表示准点，
空值保留已有窗口，新任务交给原生默认；单次保留投影为 deleteAfterRun:false，仍可普通编辑。
命令、脚本、会话续跑、外部通知新配置和工作目录仍不在本轮新增表单范围内。

应用新建 job 默认显式发送 delivery mode=none，不依赖上游省略值的默认行为。announce 按任务或会话路由投递结果，webhook 用于外发；应用收件箱不是一种外发 channel，是否进入本地收件箱不取决于是否发到 IM。

任务详情对 current + agentTurn + announce 明确说明最终回复会写入创建任务的会话，
配置了外部通知时还会按其设置发送。其余 announce 使用中性的通知设置说明，保留已知通道、
目标和账户信息；缺少这些字段不能推断为仅应用内发送，也不从任务名或提示词推断 `/loop` 身份。
current + none 不显示回复原会话的承诺。会话绑定的助手任务显示与原对话的关联。
其他高级任务仍提示用户可启停、立即运行或删除，并可在对话中向助手提供任务名称和修改要求。
工具范围的 `*` 显示为所有工具，同时说明仍遵循权限设置。

模型发起任务变更时由 automation-permission 根据原生 session mode 审批。对话的权限设置作用于当前对话，定时任务的执行权限由用户为该任务单独保存。
具有配置版本的 `current` 或 `isolated` 高级助手任务使用普通时间调度且未设任务级只读模式时，
可在任务详情为后续运行选择“完全权限”或“请求批准”。此类任务在独立会话中运行，
未设置任务级权限时由 Gateway 按默认执行策略判定。应用默认按允许列表执行命令，未命中时请求人工审批，文件工具限于工作区。
创建任务的对话权限仅作用于该对话。
保存绑定详情所显示的任务配置版本，只更新原生 `payload.permissionMode`。保存“请求批准”会清除任务级权限覆盖，使用默认执行策略。
原任务归属、会话绑定、通知设置及工具范围继续生效，
原生审批继续由 Gateway 判定。权限变更会使依赖旧执行版本的请求者身份失效，撤销完全权限时不会恢复这类授权。
完全权限任务支持通过桌面任务卡片手动运行。

### 内置浏览器后台执行

浏览器模式继续读取“设置 → 浏览器”。选择内置浏览器时，目标为 `isolated` 或 `current` 的非托管 `agentTurn`
任务可在后台使用同一个 `browser` 工具。`current` 由 OpenClaw 在独立运行会话中执行，浏览器页面归本次运行。
Main 通过原生 job API 核对任务身份和形态，表单的编辑限制以及高级通知等配置不影响浏览器准入。
`systemEvent`、脚本、命令、系统托管和直接绑定持久会话的 `session:…` 任务不在此范围内。
原生最终工具权限仍是前提，只读任务不因无人值守获得浏览器权限。任务专用的 `permissionMode` 作用于 `isolated` 和 `current` 的独立运行会话。

公开 prompt/tool hooks 及 V2 invocation guard 提供确切 jobId、runId、sessionKey、物理 sessionId、生命周期 revision 和工作区；模型参数不能建立这些绑定。Main 以完整原生运行身份创建后台 scope，强制 headless=true，不依赖打开详情或 Renderer ready ACK，显式 false 返回冲突。

页面归当前运行，登录存储与侧栏同 profile 共享；用户在侧栏登录后，定时任务按同 profile 新标签的语义使用 Cookie、localStorage、IndexedDB 等站点数据。任务之间共享该账号状态，但不继承侧栏标签控制权或 Chrome 扩展授权。

确切 whole-run lifecycle terminal 且 executionSettled:true 才产生最终轮末释放；原生工具代次的信号在成功清理时也会失效，单独 revoked 事件立即撤工具权限和 armed 效果、回收定时页，同时保留身份等待真实终态，不把它当作任务取消或完成。断连、停服和退出同样可终止自有页面，但不能代替运行结果证据。清理不清共享 Service Worker 或关闭 profile 连接，不能证明站点派生/已发请求已停止。

能力、限制及真实验证范围见[浏览器设置](../features/browser/browser-settings-design.md#内置浏览器的前台与后台执行)。

## 3. 创建、手动运行与轮询

### 写入和运行的正常链路

```mermaid
sequenceDiagram
  participant U as UI
  participant S as CronJobService
  participant G as Gateway
  participant R as Result sync
  U->>S: 创建 / 修改 job
  S->>G: 校验后 cron mutation
  G-->>S: 原生 job
  S-->>U: 规范化结果
  U->>S: 手动运行
  S->>G: 原生 run 请求
  G-->>S: 接收结果
  S->>G: job/run 查询与事件后刷新
  S->>R: 当前 job 列表或单个已结束 job
  R-->>U: receipt upsert / 未读变化
```

手动运行的请求返回不是完成通知。列表需要后续原生状态更新；重复查询可合并，写请求不能因轮询超时自行重试成第二次执行。shutdown 先停止 polling，避免依赖关闭后再产生后台工作。

任务卡片根据原生 `runningAtMs` 单独显示“运行中”和本次开始时间，不依赖已有历史或
任务是否仍启用；运行期间隐藏“上次运行”行，避免将旧时间、状态或错误提示混入本次状态。
手动请求等待和入队回执不作为运行标记；原生标记清除后再显示已有的上次运行信息。

“运行历史”在原生已结束记录上方，根据已挂载任务状态的 `runningAtMs` 展示独立的
“运行中”条目和开始时间，随原生任务快照更新。该条目不生成 run/session 身份或结果回执，
也不参与历史分页；原生未提供确切运行会话身份时不显示会话入口。历史加载或失败重试
仍独立展示；运行标记清除只移除该条目，不推断成功、失败或完成结果。
历史列表仅显示状态、开始时间、耗时和可用的完整结果入口，不展开完成／通知状态、
模型、用量或运行诊断；详细信息仍可在完整结果中查看。

原生事件携带的 job 以完整受控快照更新页面，轮询比较完整任务投影，既同步运行状态，也修复
启停、名称、配置版本等变更。原生自动停用不能只更新 lastStatus 而让页面继续显示已启用；
自动停用原因、最近诊断和连续跳过次数保留为原生事实，不由错误文字或空闲状态推断。

### 启动与重启期间的页面门禁

Renderer 在首屏就绪后后台初始化定时任务服务，先订阅事件，再读取任务和结果。首次任务列表通过 Main 等待 Gateway 就绪，启动超时由 Main 的 Gateway 生命周期管理；Renderer 不另设 10 秒初始化超时，避免正常冷启动被误报为失败。等待不阻塞首屏，也不提前返回空的成功列表；Gateway 启动和 RPC 的实际失败仍通过 Main/IPC 现有错误路径处理。

普通启动提前开放工作界面后，定时任务页的任务／结果导航保持可用，原生内容在
Main 确认当前引擎的执行准备完成前显示等待状态；首次等待不加载系统任务设置、
运行历史或结果详情，不开放新建、修改、启停、手动运行与调度设置。进程 `running`
不能代替该准入。引擎就绪后只读加载任务与系统设置，任务读取中显示加载状态，
不能先显示空任务；明确失败显示顶部引擎状态入口的恢复指引。首次安装、迁移和
正常升级仍遵守原有启动门禁。

首次准入后保留已挂载内容和编辑草稿，引擎重启期间使页面内容暂不可交互，并在
恢复后重新读取任务、系统设置及已打开的运行历史。页面写操作同步检查就绪状态，
不会将启动阶段的用户操作排队到就绪后自动执行；已经提交的操作仍由原生回执确定
结果，不因页面等待而取消、重发或推断完成。

## 4. 首次同步：建立已读基线

结果同步器初次没有 baseline 时，抓取有界全局历史窗口，最多 200 条、每任务最多 20 条。初始化保存 baseline 时间及任务 watermark，已有历史作为基线，而不是突然产生大量新未读通知。

baseline 必须持久化，不能每次启动重新决定“什么算新结果”。成功提交后再发送 refreshed/unread 事件，UI 通知失败不能回滚已持久结果。

这些数值来自 `scheduledTaskResultSyncService.ts`，是同步窗口而非原生历史保留上限。

## 5. 增量对账和中断恢复

启动对账重新 upsert 最近最多 100 条，以修复映射并保留已有 readAt；随后按每任务 watermark 和 lastRunAtMs 决定是否 catch-up。分页大小为 50，追赶位置持久化，中断后从保存的进度继续。

旧 watermark 在本轮同步开始前捕获，不能先写最新结果再把它当追赶终点，导致跳过中间运行。结果按时间顺序 upsert，稳定原生身份去重。

单个 finished job 的快速同步不代表拿到了权威 job 列表，不能据此删除其他任务的 catch-up。普通 reconcile 用 single-flight 合并；forceGlobal 若遇正在同步则等待后再执行完整对账。

## 6. 结果读取、未读与跳转

ScheduledTaskResultStore 提供分页、未读计数及 readAt 更新。读状态属于产品，不依赖原生运行是否成功；失败任务同样可能有应查看结果。重复 upsert 不重置用户已经读过的结果。

结果回执附带有界、白名单的原生完成状态、诊断、实际模型和用量元数据，并跨重启保留；
不存储完整 transcript 或任意诊断详情对象。执行结果、整体完成和外部投递分别展示，未知保持
未知。带整体失败／未知、投递错误或警告／错误诊断的 NO_REPLY 结果不会被例行静默过滤隐藏。

收件箱按日期组织时间轴，每次原生运行独立成卡，左侧展示开始时分、完整时间提示和本地化
耗时；未读节点继续遵循用户任务、非例行且未读的原有规则。卡片右上角保留完整会话、
运行详情与删除按钮，日期折叠、批量选择和原生分页游标保持独立。
摘要复用安全 Markdown 解析，收起时按块与表格单元格边界提取原文的纯文本前缀，最多
240 个 Unicode 码点且限制三行，不调用模型改写；底部可展开完整的已保存摘要排版。
展开内容只保留静态文字，不挂载聊天工具、媒体或链接交互，也不代表完整原生会话。
眼睛图标旁的“运行详情”按钮统一打开本地
回执弹窗，集中展示时间、状态、模型、用量、通知及完整诊断；卡片不再重复显示诊断或
折叠详情。弹窗内诊断直接展开，相同错误／摘要与诊断事件之间的重复文本只展示一次，
不同时间或来源的原生事件仍分别保留。无会话或已跳过的结果同样可查看；打开详情不读取
会话、不更新已读状态。此展示不改变原生结果、未读或例行结果筛选；通知问题不改变执行状态。

Gateway 启动恢复会把中断写入执行错误和投递错误字段，同时将投递状态标为未知。任务卡片和
运行详情显示本地化的中断原因，省略同一个中断的投递错误副本，并展示原生提供的投递状态。

打开结果先解析对应原生 session 身份，再复用聊天详情。失去原生 artifact 应给出不可用状态，不能创建空 transcript 假装结果恢复。系统管理任务的操作能力与普通用户任务区分展示。

长期记忆整理由 `memory-core` 在后台执行。已识别的整理任务在运行历史和结果收件箱直接打开
运行详情，展示原生运行记录的开始、结束时间、耗时、状态和已有诊断，包括没有会话的运行。
确认完成的成功运行显示“整理流程已完成”。写入条数没有随原生运行记录保存，详情明确标注
这一点，并说明只有符合条件的素材才会写入长期记忆。

### 原生历史与工具展示

历史运行继续按确切物理 sessionId 读取，保留归属复核与分块版本校验。公开 transcript SDK 返回的是脱敏消息，不是 `chat.history` 的显示投影；Runtime Services 只将完整、合法的 `openclaw.nested-tool.v1` 原生活动转换为成对的工具调用／结果显示块，保留 entry ID、run ID、父调用、输入、输出和错误状态。结果元数据仅保留受限浏览器路由及退出码／耗时等展示字段，不从任意诊断详情开放交互组件。

未知、格式不完整或已投影的 custom 消息保持原样。Renderer 因而可将最终正文前已结束的浏览器嵌套工具与 Thinking 一起收进“处理过程”，不再被不可见的空 custom 记录切断；折叠仍不建立执行结论，也不改写原生历史。

## 7. 删除是可恢复的跨边界事务

```mermaid
flowchart LR
  Request[删除结果请求] --> Barrier[抑制该 run 的同步写回]
  Barrier --> Wait[等待当前 reconcile]
  Wait --> Check[拒绝 running 结果]
  Check --> Cleanup[清理原生 artifact / 记录进度]
  Cleanup --> Delete[删除 receipt 并保存 tombstone]
  Delete --> Unread[更新未读投影]
```

删除和同步有共享 barrier，避免刚删除又被正在进行的分页写回复活。清理失败保留结果及可重试记录；不能先删 receipt 再失去 artifact 身份。

响应丢失后再次删除，若 receipt 已不存在但 durable tombstone 证明删除完成，返回幂等成功。纯内存 suppression 只保护当前并发，跨重启防复活依赖持久 tombstone。

## 8. 失败与用户结果

任务列表的“失败”筛选统计上次运行失败的任务。数量大于零时在筛选按钮内显示浅红色数字徽标，
点击即可筛出这些任务。任务卡片的上次运行状态提供单个任务的失败信息。

| 故障                   | 应有行为                                           |
| ---------------------- | -------------------------------------------------- |
| Gateway 断开           | 列表显示连接/刷新失败，不用空数组推断所有 job 被删 |
| 单页历史查询失败       | 保留已持久结果与 catch-up 位置                     |
| 重复原生 run           | upsert 同一 receipt，保留 readAt                   |
| 原生结果被外部清理     | 结果条目可诊断，详情不伪造消息                     |
| 删除运行中结果         | 拒绝，先完成或停止原生执行                         |
| 部分 artifact 清理成功 | 按进度重试，不无限重复已完成步骤                   |

## 9. 系统任务与验证入口

### 系统任务与技能学习边界

应用按原生声明标识 `memory-core:memory-dreaming-promotion` 识别长期记忆整理，关闭时保留其设置卡片。
用户、助手和模板创建的任务即使带有 `declarationKey`，也归入自定义任务，并按原生配置决定可用操作。
已存在的旧版原生心跳任务继续按系统任务处理。结果同步按当前任务分类校正已有回执的系统标记，保留已读时间。

锁定原生已退役每周技能整理任务；应用不再合成该定时任务卡片，也不从定时任务页修改
skills.workshop.autonomous.mode。该设置属于原生技能自动学习能力，不能将它呈现为周期整理。
此修正不改用户已有技能设置，不删除原生历史或结果回执，也不保留退役任务形态的专属兼容。
定时任务系统设置只管理原有记忆整理能力，不再接受旧 skillMode 写入。
手动学习继续使用当前聊天的原生 `/learn`，不另建学习启动器。

技能页的工坊弹窗管理 main 的当前技能、保存版本与已生效变更；现行流程见[插件系统](07-plugin-system.md)，真实内网验收见[现行说明与验证边界](07-plugin-system.md)。

### 实现与回归

主要代码位于 `src/main/scheduler/`、`src/main/ipc/scheduledTask/`、`src/main/data/scheduledTaskResultStore.ts`、`src/shared/scheduledTask/` 和 Renderer scheduled-tasks feature。

回归需覆盖 schedule 与时区、原生 owner 保留、默认 delivery、基线不泛滥未读、超过一页的追赶、中断重启、readAt 保留、删除和 reconcile 竞争、tombstone 幂等及原生历史缺失。测试应验证用户看到的结果，不只比对请求对象字段。

内置无头浏览器另由 `scripts/test/browser/verify-browser-cron.cjs` 验证真实 at timer 自动触发：使用隔离 Gateway 和本地合成模型，经认证插件事件、实际 job 查询与 Main/Electron 执行 browser open/text/screenshot，等待精确 whole-run 终态及同 job/session 的原生成功运行记录，检查页面回收和进程正常退出。

已在 Windows 冻结 v2026.10.7 原生产物配合当前 Main/插件源码通过；不调用 cron.run，不证明业务模型/SSO 或当前完整安装包已验收，详见[验证边界](../features/browser/browser-settings-design.md#内置浏览器的前台与后台执行)。
