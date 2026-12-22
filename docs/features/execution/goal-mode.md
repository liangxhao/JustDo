# Goal 模式

Goal 的 objective、token 预算和六种状态由 OpenClaw 原生会话持有。
Main 的 GoalContinuationCoordinator 只协调续跑、等待和停止，不保存消息正文或重造执行器。
自动续跑上限见[运行参数](agent-runtime-settings.md)，权限仍遵循[权限管理](openclaw-permission-management.md)。

首次启动和显式恢复要求原生 restart-safe 准入。锁定运行时发现任何全局注册的
`before_agent_run` 钩子时，会拒绝 Goal 启动和恢复。Runtime Services 和 Agent Team
在工具调用时核对受管会话的权限，Runtime Services 的内部存储会话由原生锁定 harness
保护。见[应用插件宿主](../../plugins/sdk/app-plugin-runtime.md)。

内置 OpenClaw 的桌面输入框在「+」的命令分组和键入 `/` 后的搜索结果中显示 `/goal`。
显式选中时为本次草稿添加原子的 `/goal` 标签。
正文是目标，发送时使用 `/goal start <目标>`。手动输入的命令保持普通文本编辑和原有发送语义。
确认没有原生 Goal 的普通会话无需读取执行状态快照即可发送消息。
固定为外部运行时的桌面会话直接按通用斜杠规则发送普通消息，包括 `/goal`，无需读取 Goal 状态。
详见[斜杠输入](../../architecture/15-chat-rendering.md#斜杠输入)。

## 续跑与不确定发送

只有精确原生整轮 `executionSettled: true` 终态才允许安排下一轮；chat final、单次
attempt 结束、Stop ACK 或空闲投影不能替代执行结算。目标仍 active、没有停止锁时，
Main 准备权限并再次读取原生 Goal，核对 goalId、状态和会话 sessionId/lifecycleRevision。
正常续跑使用首次核对和准备后的最终核对，两次核对之间的短暂交接等待不再单独读取 Goal。

已准入的整轮终态同时解除本轮上下文压缩的活动标记，并沿既有短暂等待回收旧运行；
即使 chat final 或压缩结束事件缺失，也不能让权限准备永久误判上一轮仍活动。
同轮迟到的压缩进度不重新占有运行；尚无整轮结算的自动压缩和独立手动压缩仍等待
各自的原生结束证据，不以经过时长推断结束。

重试等待显示当前尝试次数，并允许展开错误详情。重试次数表示续跑准备／发送的尝试，
不等于已经开始的模型回合；自动续跑轮数仍只统计原生实际接纳的后继。

准备期间暂停、完成或预算耗尽时不发送；准备期间目标身份或原生会话身份被替换时停止自动续跑，等待用户
重新审视。相同 goalId 的文字编辑使用准备后的最新 objective。

续跑使用 backend `agent` RPC，携带原生 expectedExistingSessionId 和
expectedExistingSessionLifecycleRevision，在原生准入时继续限制会话身份。
合成续跑提示不写入原生用户消息历史。ACK 必须包含原运行 ID 和 accepted/in_flight 状态。

应用的通用错误重试与 Goal 续跑分别管理规则、提示和次数。组合层按精确前驱只允许
一个后继；Goal 在发送前同步核对后继占用，明确提交前拒绝才释放，未知 ACK 保留。
本地候选登记和请求参数准备也属于发送边界：尚未调用 `agent` 时发生异常，释放该候选
的精确认领及本地活动，恢复原前驱，再沿既有退避续跑。登记中的同步 Stop／新输入
会使候选失效，不能在回调返回后继续发送。已经调用请求但结果不明时仍保留 unknown。

明确未发送或提交前拒绝的候选，只结束其同会话、同 clientTurnId 且未改绑原生 root 的
产品运行记录，不改写原前驱或伪造原生整轮终态。若记录清理暂时失败，先释放本地假占用，
每会话只保留该精确候选的清理意图，并在分配下一候选前重试；重连不丢弃这项本地
已知事实。其他运行的记录和活动不能由旧候选清理。

通用错误重试启动的技术后继沿用已有 Goal 次数、失败退避次数与原生实例条件，
其 start 不当作新用户输入来清零。该策略处理期间不另行安排 Goal 后继；结束后，
Goal 只根据真实最终执行终态继续处理。Goal 针对同一失败业务步骤的重试保留通用
错误重试的原预算，完成后启动的新业务步骤才可独立计数。

工具执行后的确证空响应由模型请求层处理，续用原请求的工具与结果。受管 Goal 回合遇到模型或框架错误、
补答耗尽或执行超时，并且原生确认当前回合已完整结算时，在写入失败前驱的同一事务中保留 active Goal。
前驱收据标记 `retryableFailure`。Main 按同一退避和自动续跑额度申请新回合，从已有结果继续，
原回合的失败记录仍保留。模型正文和通用报错文案不决定是否续跑。明确停止、暂停、运行移交、
以及原生已识别必须先处理的认证、权限、计费或配置失败沿各自规则结束。
原生准备条件续跑时保留上一轮的结算和运行 ID，直到新一轮真正开始。该前驱仍由
最终准入在会话锁内与会话身份和续跑额度一并核对。

原生会默认在失败事务中暂停 Goal。031 在原生写入失败结果时决定是否保留 active Goal，
避免使用公开 Resume 启动一轮显式聊天。通用错误重试在派发前发现当前 active Goal 与
`retryableFailure` 前驱收据精确匹配时交还该前驱，由 Goal 按自动续跑额度推进。

自动续跑先核对已有历史、产物及工具证据。目标已经达成且结果已交付时，模型应直接
调用 `update_goal`，以简短非空 note 记录完成依据，不再输出进度说明、重复成果或
“已确认完成”的回复；成功后以返回的 Goal ID 直接单独调用 `finish_goal_turn`，显式选择
`reply: "none"` 结束本轮，不能与更新或其它工具并行。存在新成果或尚未交付的结果时
仍提供所需正文，blocked 仍说明阻碍和需要的行动。提示约束不代替原生 Goal 更新，
也不从“已经完成”的正文或静默回复推断完成；未更新而仍 active
时继续遵循现有结算、身份与额度规则。真实模型是否遵循此提示仍需运行验收。

### 完成工具结果与续跑指导

原生 `update_goal` 的通用成功结果会提示继续提供可见答复；在结果已经交付的自动
续跑中，这会与静默完成指导冲突。Runtime Services 通过公开工具结果中间件，仅在
当前 OpenClaw 自动后继的精确身份已由 `sessions.describe` 核对后，对成功 complete
结果的 `nextAction` 使用一致的条件指导：已有交付且没有新成果时调用 `finish_goal_turn`；
仍有新成果或尚未交付的结果时正常回答。

核对包括当前 key、agent、物理 session、非空 lifecycleRevision、Goal 身份与 complete
状态，以及原生 `goalContinuation.lastAccepted` 的精确 run 和 Goal。该公开投影本身只在
接纳回执仍属于当前原生 session/revision 时发布，不依赖私有 entry 字段或运行 ID 后缀。
普通用户运行、blocked、失败、缺少或失配回执、读取失败和退休注册保留原结果。

原生中间件按实际执行的 `update_goal` 匹配。工具直接调用时处理其结果，经 Tool Search
`dispatch_action` 调用时先处理目录中解析出的目标结果，原生随后把该结果的正文送给模型，
并在 details 中保留工具标识和结构化结果。代码执行控制工具的返回值、其它工具结果和既有
历史均保留原样。中间件只更新指导字段，保留 Goal、note、状态及执行回执。

### 显式结束已交付的自动续跑

原生 backend 回合要求最终答复；单独输出 `NO_REPLY` 仍可能触发“工具已结束但缺少
最终回答”的隔离补全，再次生成已经交付的正文。因此静默结束使用公开工具结果的
`terminate` 契约，不修改原生回复要求或以隐藏字符充当回答。

Runtime Services 的 `finish_goal_turn({ goalId, reply: "none" })` 只表达模型的显式结束
选择，不更新 Goal。注册声明由插件统一持有，实际工具实例只在工厂构建时读取到当前
精确会话的 active Goal 才提供。工厂通过公开会话元数据入口，以当前配置的存储路径、
agent/key 和 `readConsistency: "latest"` 读取，核对物理 session ID、Goal ID 和 active
状态，并在读取前后检查注册与调用权限；无 Goal、历史已完成、暂停、阻塞、额度限制、
身份不明及读取异常均不提供工具，也不加入本轮 Tool Search 目录。此读取不接触消息正文。

可见性只表示当前处于 Goal 模式。工具工厂没有当前 run ID，不能把最后接纳回执当成当前运行身份；
只有拥有原生当前 run 上下文的工具结果中间件，才在上述精确只读核对成功后给该调用
返回 `terminate: true`。普通用户回合、不同 Goal、未完成目标、失配身份、退休注册和
读取失败不能获得静默结束授权；失败结果继续交给原生处理。

同一次执行已构建的工具实例在 `update_goal` 成功后继续存在，因而可以完成显式结束；
执行时不再要求 Goal 仍 active，而由上述中间件验证 complete 和精确自动后继。后续
新回合、权限刷新或压缩恢复重建工具时，已完成 Goal 不再提供该工具；如果完成后才发生
重建，遵循工具不可用的实际结果，不为恢复静默结束而向普通回合持续暴露工具。

完成更新后，直接单独调用此工具。启用 Tool Search 或 Code Mode 时，原生工具目录仍将它
呈现为顶层工具，`dispatch_action` 和 `exec` 的内部目录均不收录。原生仅在该工具批次全部成功、生命周期全部结算
并且结果均明确终止时，才认可主动结束，跳过缺少回答的补全。取消、超时、失败及混合
工具批次仍遵循原生证据，不把本工具结果当成整轮 `executionSettled`。已有正文不做去重
或历史改写；新成果依然需要模型交付。真实模型能否选择正确分支仍需运行验收。

每份模型文本和 details JSON 的输入／输出均限制为 64 KiB UTF-8，文本另限 64 Ki
UTF-16 字符；结构检查最多深度 12、2,048 个节点。公开只读核对同时使用原生请求和
本地 1.5 秒时限；完成结果指导在超时、迟到响应、形状失配或增长超限时只保留原工具
结果，不把已经成功的 Goal 更新替换为中间件错误；显式结束工具未获核验时不终止。

当前锁定的原生 SDK 以同步工具工厂决定是否提供结束工具。工厂上下文尚无预备的当前 Goal 状态，
因此发现阶段仍通过 `runtime.agent.session.getSessionEntry` 核对活动 Goal。升级到移除该废弃成员
的版本前，需要原生工具工厂提供当前会话的 Goal 状态或可等待的准备入口，以保持工具只向活动 Goal
公开。详见[上游退役说明](https://github.com/openclaw/openclaw/blob/v2026.12.10/src/plugin-sdk/AGENTS.md#L51)。

### 原生最终接纳与累计额度

锁定运行时通过 `sessions.goal.update` 的 `action: 'resume'` 启动一轮显式聊天。
OpenClaw 原生自动续跑由聊天后续队列调度。031 仅对 JustDo 桌面会话关闭该队列的 Goal 生产入口，
由 Main 发起自动续跑以应用桌面的回合上限并核对持久接纳回执。
桌面自动续跑走后端 `agent` 请求，携带闭合的 `goalContinuation` 条件，包含 goalId、精确 predecessorRunId、
automatic=true 和当前 maxAutomaticContinuations。补丁 031 在原生最后接纳位置重新核对
相同前驱的整轮结算、Goal、原生实例、主运行、排队输入及原生子任务回交 owner。
接纳和 worker 写入沿用原生输入所有权与 Gateway 工作准入检查，并观察已保留运行权限的撤销信号。

普通主回合直接 final 也可能仍有回交，因此不能仅检查 yielded 或 hasActiveSubagentRun。
待提交的 requester settle wake 也占有回交责任；回交转为新主运行期间不能出现准入空窗。

### 明确延后与退避

明确的 GOAL_CONTINUATION_DEFERRED 是提交前拒绝，释放候选运行。暂态拒绝显示 Waiting，
原生变更或既有 2/5/10/30/60 秒封顶退避触发再次核对；清理 lease 释放可能没有额外通知。
每次仍携带原前驱和实例条件走完整最终准入，定时器不能替代原生授权；额度耗尽停止自动推进，Goal 非 active 则按原生状态显示。它不属于未知发送，不能按网络超时
处理。原生在同一会话写事务中记录最后接纳回执并增加 goal.continuationTurns；相同候选重放
保留原生幂等响应，已完成运行可返回 status=ok 的终态结果，精确接纳回执可从
sessions.describe 的 lastAccepted 核对，不重复执行或累计；相同前驱不能接纳另一候选。
Main 在派发前读取当前续跑上限。它使用已接纳的累计次数，权限准备、拒绝、重连
或内存清理均不重置或增加额度。0 表示禁止自动追加，显式手动继续沿用原有用户操作语义。

### 发送结果未知

发送后超时、回执失配等结果不明确的情况保留同一 runId 和 Main 跟踪，标记
identityPending，不清理运行、不生成新 ID 重发。现有恢复链通过精确 `agent.wait` 核对；
缺失/失配 runId、无终态时间的 timeout 和读取失败都保留未知状态。

确认整轮结算后才按
最新 Goal 决定是否另起一轮。明确未发送或原生提交前拒绝仍可按原有退避重试；停止锁和
连接代次变化始终使迟到结果失效。
终态触发的重试始终携带该终态的原生 sessionId，以及该运行已知的 lifecycleRevision；
查询失败、重复退避和停止失败后的恢复都保留这些约束。

原生 reset 可沿用 sessionId，
因此已知 revision 不能被重试时的新查询结果覆盖。

### 工具超时后的后继轮

原生 `tool_execution` 工具超时可能将原生会话投影为 `interrupted`。
同一 active Goal 在精确整轮结算后仍按既有退避自动续跑，无需人工继续；它创建带上述
条件的新后继 run，不重放原 run 或未知工具输入。后继轮提示先核对权威状态和现有结果，
不得盲目重复可能产生副作用的调用。

超时阶段与 interrupted 展示本身均不授权续跑，也
不能证明工具副作用已回滚。原生 `safeToolsRequired` 的专用恢复路径不等同于普通 Goal
后继轮，不能宣称这里自动具备只读工具限制；实际模型能否正确核对结果仍需端到端验收。

## 问答等待与超时

ask_user_question 默认启用 10 分钟超时，实际时长沿用运行参数配置；只有确实必须
获得用户明确回答时，才显式传入 `timeoutEnabled: false`。超时后，插件清除待回答
请求并将自动默认项或最佳判断提示作为原工具结果返回，当前原生运行继续消费结果。
工具说明要求继续推进任务，不再等待过期问题，不能仅以问答超时为由暂停或阻塞 Goal。

点击问答弹窗或多题向导的 × 会取消本次提问；开启和关闭超时两种策略都立即解除等待，
返回 `The question was cancelled; proceed with best judgment.`，不提交未确认答案或自动默认项。
取消会清理计时器并关闭问答界面，不触发 Stop 或 Goal 暂停；原生当前轮继续消费工具结果。

问答超时本身不是整轮终态，不会抢先创建后继运行。当前轮精确结算后，仍为 active
的同一 Goal 沿既有身份、额度与原生准入条件自动续跑。明确关闭超时的必要问题仍然
等待用户，Stop、暂停、目标完成和预算限制继续按各自原生语义生效。

## 等待子任务与恢复

```mermaid
flowchart TD
  Event[精确终态 / 原生变更 / 重连] --> Main[Main 合并核对]
  Main --> Evidence{当前意图与精确前驱有效}
  Evidence -->|否或未知| Wait[等待或核对原运行]
  Evidence -->|是| Prepare[准备权限并重读 Goal 和实例]
  Prepare --> Guard{原生最终条件准入}
  Guard -->|主运行 / 队列 / 回交 owner| Wait
  Guard -->|额度耗尽或身份替换| Stop[停止自动推进]
  Guard -->|通过| Accept[原子接纳回执与累计次数]
  Accept --> Native[原生 agent 执行]
  Native --> Event
```

精确 `end + executionSettled:true + yielded:true + livenessState:paused + stopReason:end_turn`
且没有失败、取消或超时，表示当前主 run 结算并等待原生交接，Main 显示 Waiting。

error/aborted/cancelled/timed_out/timeoutPhase 不能借由残留 yielded 标记变成正常等待。
子任务仍活动时不伪造主 run 的 Running；原生完成通知和实际主 run 接纳继续由 OpenClaw 持有。

`collect:true` 的子任务不自动通知主会话，结果由原生 agents_wait 重复可读。
没有主 run、排队输入或其他原生回交 owner 时，允许经过相同准入的后继回合读取原任务；
不重新创建子任务，也不新增“已消费结果”账本。Code Mode 的 awaitResults、同 run wait 和
取消规则保持原生语义，本修复不增加跨回合 JavaScript VM 接管或重放。

启动、重连或缺少会话定位的目录变更需要恢复目录。带会话身份的 Goal 变更只合并核对该会话，
子任务变更只核对原生 lineage 指向的等待 Goal。缺少 lineage 时仅检查正在等待交接的 Goal。
普通会话事件和仅用于展示的 `activity-summary` 不触发全量 Goal 恢复。
等待原生回交时，定点读取失败最多在同一连接和决策下补读一次。
`sessions.describe` 的 `goalContinuation` 投影原生结算前驱和最后接纳回执，累计次数从原生 Goal 读取。
回交占用由最终准入返回明确延后。缺少精确前驱证据时保持 Waiting，idle/list 活动位不授权启动。

没有绑定 Goal 的停止记录以发出停止请求的时间为界。只有同一物理会话和代次的原生定点读取
确认 Goal 在该请求之后创建，且其间没有新输入、新停止或未决运行，才清除旧停止记录。
新 Goal 仍按自己的运行回执和应用启动时的停止策略进入相应阶段。

目录恢复时，如果列表首屏截断且缺少至少 32 个受管会话，Main 在发出首个定点核对后按原生游标并行补读一页。
后续尚未发起的定点读取可复用同一连接及目录代次的紧凑行。该行需精确匹配受管会话 key、
具有原生会话 ID 且没有 Goal。未命中、有 Goal 或补页迟到、失败、失效时，沿用定点核对。
完整点读的会话键、实例和生命周期仍匹配，且目录代次未变时，可直接复用它核对续跑回执。

用户输入在 pendingTurnStarts 登记时立即递增会话决策 epoch；每次异步返回、catch 和 finally
都校验原 owner，旧退避不能覆盖新输入，也不能释放后继决策的 lane。

## 原生事件准入

Goal 在主聊天 UI 结束后仍需接收迟到的工具和生命周期事件，因此保留独立的、有界于当前
受管会话的运行身份记录。事件必须匹配原生 sessionKey、sessionId、runId 和单调递增的
原生 agent sequence；WS frame 序号或本地补出的序号不能授权
Goal 变更。

Main 拥有精确后继运行时才可替换记录；chat final 后只接受已准入运行的后续
事件。旧会话、旧代次、其他运行、重复事件和身份缺失事件不得改变 Goal 或触发续跑。
当前锁定 OpenClaw 的内部 lifecycleGeneration 不序列化到公共事件，不能将其作为必填字段；提供该字段时仍检查一致性。连接回调核对当前 client、Main 连接代次和停止标记，拒绝
旧连接迟到事件；清除/删除会话及连接清理同时淘汰运行身份记录。

## 用户操作与回执恢复

聊天卡片用左侧短色条和淡底区分状态。首行左侧是目标，右侧是可用的图标按钮，悬停或键盘聚焦时显示操作名。
下一行显示进度提示或结果摘要，续跑次数与运行时长用图标和数值靠右展示，悬停和屏幕阅读器可获取完整标签。
模型完成后，右上角的对话框用于「继续完善」，勾选用于「确认完成」。

活动事件直接更新桌面执行快照。初次显示或重连打开 active Goal 时，界面按当前 Goal 补读一次
尚未收到的执行快照。原生 Goal 元数据通知和执行身份或关键终态变更可以刷新 Goal。
Goal 元数据读取失败后，活跃界面通过原生变更、重连或用户点击重试重新读取。
没有已知 Goal 的会话可在读取期间或失败后直发普通消息。Goal 操作和队列继续使用已确认的状态。
辅助执行读取失败时继续显示已取得的 Goal。重连后若只有同一 Goal 的旧执行快照表示仍在运行，
用户仍可发送普通消息，也可从重试提示发起停止。收到当前运行事件时，输入栏恢复运行中的停止入口。

通用 app-server 的 `thread/goal/*` 复用同一原生 Goal。显式外部激活的首轮沿外部执行和审批链路
接纳。若原生精确整轮终态确认该运行被 RPC 或 Stop 中断，协调器复核当前 Goal 与会话身份后保留
停止状态，避免把用户中断按执行故障自动重试。参数及轮次边界见 [app-server Goal 接口](../../app-server-api/external-clients.md#threadgoalget--threadgoalset--threadgoalclear)。

编辑、暂停、原生 Resume 和清除使用结构化 Goal RPC，绑定 goalId、原生 sessionId、
operationId 和原始 issuedAtMs。不明确的响应及失配回执保留原操作身份；另一操作必须
先核对该操作，不能跳过未知提交。
普通及历史会话的元数据更新直接作用于已定位的原生 Goal，显式恢复执行时准备工作区。
原生子会话和工作树仍核对各自的归属。
上一操作已被明确拒绝且连接仍有效时，等待中的其他操作重新读取原生 Goal 后独立提交。

INVALID_REQUEST 结合结构化 details.reason 分类。receipt-invalid 和未知 Goal 原因保留
未知语义；expired 将操作退役，不能重发过期请求。下一次显式操作只刷新原生现状并通知
界面，不提交变更；读取失败继续保留退役记录。用户审视刷新结果后再次明确操作，才创建
新身份。operation-conflict、session-rebound、goal-rebound、capacity、invalid 等明确
提交前拒绝可释放原操作。

## 暂停后继续与验证

运行中暂停先停止执行，再修改原生 Goal 为 paused。OpenClaw 原生的显式 Resume
接纳停止后留有 `abortedLastRun` 标记的空闲会话，并核对历史、身份、执行归属和队列。
原生仍为 active、但桌面已停止自动推进的 Goal 使用产品「继续」入口。该入口在请求发出前登记
精确运行身份，以便处理与发送竞态的 Stop 和缺失回执。

自动化覆盖发送后 ACK 丢失、失配回执、暂停/替换准备竞态、原生事件隔离、迟到完成回执
和过期操作恢复。

## 当前验证边界

合成模型和协议测试不替代真实模型下的 subagent/yield、collector/Code Mode 等待、新输入与 Stop/reset 竞争，以及断连、ACK 丢失和应用/Gateway 双重启组合验收；最终安装包的内网冷启动尚需实际环境证据。

## 实现核对入口

工具超时测试通过实际事件准入验证条件后继、拒绝旧身份和重复终态，以及未知回执的恢复。
[续跑协调](../../../src/main/openclaw/goals/goalContinuationCoordinator.ts) · [共享回执](../../../src/shared/cowork/sessionGoal.ts) · [协调回归](../../../src/main/openclaw/goals/goalContinuationCoordinator.test.ts) · [工具超时回归](../../../src/main/openclaw/goals/goalContinuationCoordinator.toolTimeout.test.ts) · [版本验证](../../openclaw-upgrades/v2026.12.10/validation.md)
