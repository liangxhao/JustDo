# Runtime Services 通用运行能力

## 会话策略所有者

Gateway 登记策略所有者后，同一原生运行时中的执行钩子可按状态目录和 provider scope 查询登记实例。登记实例重新核对持久回执中的会话身份、代次和所有者，再返回当时有效的租约引用。执行钩子在首次持久观察精确 run 时绑定该引用，执行预检和工具调用通过异步原生读取核对原会话，再复核原租约与持久运行记录。

整次运行结算、所有者或观察实例退役时，已观察的 run 写入退休标记。确认持久退役后释放活动登记，
当前实例仅保留防止重放的身份摘要。其他实例读取到同一 run 的首次观察时沿用原有记录，无法用新租约重新取得执行权限。

## 会话展示名称

`runtimeServices.sessionDisplayName` 仅处理当前获准的 `operator.admin` backend 请求，
目标限于应用受管会话键。通过公开会话 SDK 异步读取并准备 `displayName` 更新。原生事务核对
当前授权及准备时的会话行，精确会话 ID、生命周期版本及写入前的名称必须匹配。返回仅含目标身份和已确认名称的回执。
`confirmOnly` 只核对原生存储中的字段及身份，用于写入回执丢失时确认结果。
展示名称可以重名，修改保留原生 `label`、会话活动时间和历史。

## 会话 Goal 更新

`runtimeServices.sessionGoal` 接受当前获准的 `operator.admin` backend 请求，目标限于应用受管会话键。
调用方提交精确的 `sessionKey`、`sessionId`、`lifecycleRevision`、`operationId`、读取到的
`expectedGoalId`（没有 Goal 时为 null）和 `set` 或 `clear` 操作。
`set` 可在同一次更新中设置目标、状态及 token 预算，预算为 null 时清除预算。Main 根据会话的
执行观察传入 `allowReplacement`，原生事务只在允许替换时创建新 Goal ID，也复核并发完成后
同一目标是否已变为替换请求。
新目标使用操作 ID 作为 Goal ID，从原生当前 token 基线重新计量，状态或预算更新保留已有用量。
公开会话 SDK 在原生事务中复核授权及会话行，然后返回已提交的 Goal、是否清除及是否请求开始执行。
执行由宿主通过既有会话准入发起。回执不证明已开始或完成执行，未知写入结果也不能据此重发。

## 精确执行失败代码

`runtimeServices.executionFailure` 是 `operator.read` 的窄只读接口。调用方提供精确的
`sessionKey`、`sessionId`、`lifecycleRevision`（未分配时显式为 null）和 `runId`。
Runtime Services 通过公开异步会话和可见原生 transcript SDK 读取当前分支，返回这组身份、
最后一条对应 assistant 消息的结构化 `errorCode` 和 `identityMatched`。没有匹配失败时
`errorCode` 为 null。只有读取前后 SID 和 lifecycle revision 均匹配时 `identityMatched`
才为 true。响应不含原始错误、参数、消息正文或凭据。
该接口不能证明整轮已经结算；Main 必须另行关联精确 `executionSettled:true` 回执，
不能根据单次尝试的失败代码推断工具权限、原始发送授权或终态。若请求与已观察到的原生
整轮失败匹配，接口直接返回其结构化失败码，避免读取长历史。锁定版 SDK 的原生终态事件
提供 run ID 和 SID，但未携带 lifecycle revision。结构化终态在事件送达时同步读取一次
revision，以免同 SID 的重置或分支切换将旧终态归到新 revision。待上游提供携带精确
revision 的事件或等价查询后再迁移此处。回退查询复用原生完整可见分支的异步 owner，
不宣称支持按 run 索引的局部存储查询。

Runtime Services 还提供通用 CLI / ACP 的会话级 stdio MCP 代理：通过公开 v2 工具工厂按
精确 native session/lease 提供固定声明的 `external_mcp`，保留服务器原始 schema 和结果；
每次调用经原生单次审批，不把客户端 MCP 写进全局配置。进程、授权与租约随会话关闭清理。
当前集成宿主的离线组装器提供 `@modelcontextprotocol/client` 及其内嵌 Ajv。独立迁仓方必须显式提供等价依赖和组装步骤，不能假设本包已包含独立安装链。

资源同步与 TypeScript 预编译都将传输和校验器打包为入口旁的 ESM 按需模块。模块使用
`createRequire` 支持所捆绑的依赖，首次使用直接读取离线包。该能力需要宿主提供会话身份、
客户端交互审批及关闭通知。
会话 stdio MCP 仅在 Windows / Linux 提供；macOS 的普通 CLI / ACP 仍可用，但在启动
MCP 进程前拒绝该能力。

锁定的公开 MCP SDK 不提供 detached 进程组创建选项，原生清理
API 也不能清理 macOS 上 attached wrapper 的后代，因此不声明该平台的进程树清理保证。

Runtime Services 在注册时立即建立外部 MCP 的策略、工具工厂与清理回调。准备获准的
会话租约时才加载 schema 校验器和传输客户端。异步加载结束后、创建子进程前，重新核对
租约、当前原生会话身份、管理员及客户端授权和插件状态。加载期间撤销任一权限都将阻止
新进程启动。

Runtime Services 还拥有 `builtin_models` 的请求级认证 Provider 包装：通过公开 SDK
重新解析 Main 发布的会话绑定 exec SecretRef，让运行中的长任务跟随 JWT 续签，
并在退出、换账号或重新登录后拒绝旧任务借用新凭据；模型传输与执行仍由原生拥有。
该包装依赖宿主发布的受管凭据与当前登录身份，复制本包不提供企业认证服务。
内置记忆向量适配器复用该凭据解析器，按 `builtin_models` 的服务地址验证请求，并使用 Bearer 认证。
退出或换账号后，尚未被原生热更新替换的旧适配器也会拒绝新请求。独立配置的向量凭据沿用原有传输规则。
独立 API Key 的不可逆指纹参与原生向量缓存身份，以区分同一地址和模型别名下的不同服务路由。
内置 JWT 续签不改变缓存身份。

Runtime Services 提供嵌套 MCP App 历史的受限恢复 RPC：只读原生当前可见历史和当前
策略许可的 UI resource，使用公开 SDK 借用原生连接。挂载时主动取数的历史 App 可以
按原工具和原参数读取已记录结果，缺省值按当前 schema 核对，不执行原业务工具或恢复旧工具授权。
会话 incarnation、生命周期和配置权限变化立即使恢复视图失效，需要宿主提供兼容的原生 UI resource 与挂载请求上下文。
恢复历史 App 时，按需加载 MCP 工具投影 SDK，并在导入后复核当前恢复请求权限。

Runtime Services 还通过公开 prompt/agent-end hooks 记录有限的轮次准入诊断元数据，
只观察本次 hook 的原生身份及 trace，不缓存或推断失败阶段，不改变 prompt 或原生准入。
日志使用原生 JSON 诊断接口；集成方须自行提供受限采集与脱敏界面，不得将局部诊断当作整轮结算证据。

## 模型请求上下文

宿主为 Runtime Services 默认启用 `hooks.allowModelRequest`，配置同步保留显式禁用设置。
原生 `before_model_request` 处理嵌入式 WebChat 对话的模型请求。仅当原生运行时消息和最终请求中的文本能确认对应时
应用策略。命中锁定版的标准自动交付模板时，移除渠道说明和标识 JSON，并保留简短的回复、
私密交付和 `NO_REPLY` 指令。保留轮次指令边界供后续请求引用。

从原生会话信息中移除默认共享所有者 `gateway-owner` 的 `requester_profile` 及对应的
`requester_profile_hint`，包括重放时采用相同字段格式的历史消息。该对象只包含这两个字段时省略整段会话
信息。真实链接用户的档案、引用和其他会话字段、工具授权与时间快照沿用原生文本。
Gateway 继续以连接的实际身份完成鉴权和会话归属检查。对于「分配给我」，模型需要通过
获准的工具查询所有者 ID，或由用户明确提供目标。

普通 WebChat 文本消息的默认发送者前缀也可省略。插件用原生消息键和原文摘要核对运行时生成的
`sender.id=gateway-owner` 前缀，保留时间戳、用户正文和传输追加的 Runtime 尾行。摘要仅在
进程内有界保留，用于核对投影，不参与鉴权或历史读取。用户手写的相同内容和无法核实来源的
前缀照原样发送。

确认出站请求带有完整的原生快照历史时，按实际消息顺序省略审批、exec 会话、子代理、媒体任务和
关注会话的初始或重复空快照。有非空状态、工具活动或摘要后，保留同类的第一次清空通知。exec 的
清空通知用简短文本保留标题、范围和空状态。媒体任务按工具独立追踪状态。活动记录和审批查询失败
照常发送。即使某条消息的
数据全部省略，也保留消息位置供传输层索引使用。

策略只作用于出站请求的字符串消息，覆盖兼容 Chat Completions 的模型路由。压缩摘要、
旁问、CLI 及无法确认来源的消息走原生请求。原生记录仍由 Gateway 管理。

## Session policy ownership

The session-policy-owner fence protects an existing native subject whose tools
require an optional extension's live policy. Enrollment fixes the native session
key, SID and lifecycle revision. Only the proven native owner can enroll or CAS
rebind that same subject. Required policy remains after the optional owner is
disabled and rejects tool calls without a live matching owner. The owner must
revalidate its own persisted source metadata before reconciliation; a new SID or
missing source metadata is not permission to adopt a different subject.

Native-only creators can first reserve an absent session key with their proven
owner lease. New reservations require an exact canonical agent session key from
native routing; aliases are rejected without changing the creation target.
Provider-owned Signal and Matrix opaque identifiers retain native case semantics.
The durable reservation denies tools before the SID exists, closing
the create-to-enroll interruption gap. The first exact enrollment requires its
random reservation ID and original live registration. Reservations are never
released or adopted after a restart; an interrupted, still-pending key remains
unknown. Existing exact enrollments continue to recover through generation CAS.
The service does not create native sessions or authorize a creation retry.

An active policy owner is an additional safety requirement, not a tool grant.
Native permissions, the native run and the optional owner's source policy still
apply. Each exact run durably captures one owner generation in a content-free,
create-once record. Retirement adds a separate permanent marker. Later owner
rebindings or Gateway restarts cannot recapture an old logical run with new
authority. Required prompt capture runs after higher-priority consumer
reconciliation hooks. Each tool call checks the durable observation, exact
native subject and current owner. Missing or retired observations deny tools.
Model input follows native dispatch and the consumer's admission rules.
At 4,096 observed runs per registration, new managed runs cannot call tools
until the Gateway restarts and owners reconcile again. Persistent
run records are looked up by the exact run hash without scanning old files and
are not removed to make room. Corrupt, unreadable or disappearing enrollment or
run metadata remains fenced.

Authenticated backend callers can request a bounded, read-only readiness barrier
for a persisted exact subject. It waits for the owner's actual enrollment event
and then checks the current native identity and owner again. It neither restores
the owner nor sends input. Ordinary inspection remains immediate; missing,
unknown or replaced subjects fail immediately. Waiting ends on disconnect,
service retirement or a ten-second deadline, with at most 256 concurrent waits.
Consumer owner clients never wait for their own reconciliation.
