# 执行引擎：配置、准入与 Gateway 恢复

当前 Cowork 执行引擎是 OpenClaw。Router 提供稳定产品接口，Adapter 隔离原生 wire 与生命周期，Manager 托管运行时进程。原生版本以 `package.json.openclaw` 为准，运行时补丁清单只维护在[版本目录](../../scripts/patches/v2026.12.10/README.md)。目标产物及尚未验收的范围见[本版验证](../openclaw-upgrades/v2026.12.10/validation.md)；文中较早版本的复现记录不自动扩展为本版通过证据。

Agent 实时事件使用原生 payload 的 `seq`。Main、Renderer 与浏览器侧聊共用该契约，
不再接受旧 `aseq`，也不使用 WebSocket frame 序号或本地计数补造 agent 序号。
缺少原生序号的事件不提交执行结果；现有会话、run、代次和 whole-run 终态校验继续生效。
Main complete 通知携带明确状态，运行快照携带正 revision；字段缺失时 Renderer 保持未知，
不会按旧 preload 的缺省值推断完成或空闲。

## 按问题定位

| 要核对的问题                              | 维护位置                                                                                                       |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Router、Adapter、Manager 各拥有什么       | [三层控制](#1-三层控制各管什么)                                                                                |
| 运行包如何准备，历史如何读取              | [运行时准备](#2-从源码到可启动运行时)                                                                          |
| 引擎何时可用，重启和诊断由谁处理          | [启动与重启](#3-启动与重启状态)                                                                                |
| 配置保存何时真正应用到执行                | [配置发布与准入](#4-配置发布与执行准入)                                                                        |
| 发送、停止、工具错误和原生终态如何区分    | [事件与回执](#6-发送原生事件与产品回执)                                                                        |
| Goal、子任务与重启如何恢复                | [产品协调](#7-goal-与子任务不重造执行器)、[重启恢复](#8-重启与恢复)                                            |
| Code Mode、提示词和记忆如何接入           | [Code Mode](#10-code-mode-工具编排)、[提示词替换](#11-最终-system-prompt-替换)、[记忆](#12-记忆浏览与索引诊断) |
| 外部客户端的媒体、审批和 unknown 有何边界 | [外部执行](#13-外部客户端执行)                                                                                 |
| 可选插件与实际验证如何划分                | [插件执行](#14-可选插件执行)、[验证入口](#15-分层定位与验证)                                                   |

## 1. 三层控制各管什么

### 普通会话的执行运行时

OpenClaw 拥有会话、执行和 transcript。可选 ACPX 插件通过公开 SDK 注册普通 Agent Harness，使用 `sessions.create` 原子固定模型和运行时。应用模型与 ACP native 模型分别处理，未知或不兼容模型不能回落到另一运行时。无固定产品绑定的 ACP 原生会话和未验收的 ACP 复制、分叉入口拒绝继续执行，历史运行时选择以原有绑定为准。

`acpx.agentRuntimes.list` 是无进程探测的只读注册和用途目录。主会话准备直接请求所属适配器的 `resolve`，由它检查 CLI 政策版本、账号和模型目录，调用方用返回结果确认用途及权限模式。续聊携带固定模型；所属适配器只在当前目录已验证该精确模型时复用结果，否则重新解析原模型。`describeRun` 只证明精确 runtimeId/key/SID/runId 对应的当前 producer。主会话的 ACP 绑定检查按已登记的 ACP 运行时和原生 ACP 身份触发。普通历史续聊复用已读出的精确原生会话。

新会话模型菜单按需通过 `acpx.agentRuntimes.models` 读取所选运行时的原生目录。目录刷新独立于执行准入，Main 用所选 native ID 准备该次会话的执行绑定。`sessions.create` 按指定运行时获取并校验精确模型。已有会话沿用固定模型，原生执行入口在需要时重新获取对应模型。native ID 为 `default` 且无法解析时拒绝准备，不猜测底层模型或换用应用 Provider。

```mermaid
flowchart TB
  UI[助手设置 / Team 成员选择] --> Main[Main：固定执行意图]
  Main --> Gateway[OpenClaw：模型目录发布、会话及执行准入]
  Gateway --> OC[OpenClaw 内置运行时]
  Gateway --> ACP[ACPX 普通会话 harness]
  ACP --> External[Codex / Claude ACP 持久会话]
  ACP --> Tools[逐轮 Gateway 工具面 / MCP]
  Tools --> Team[Team 工具与发送准入]
  Team --> Gateway
  Gateway --> History[原生历史及 whole-run 生命周期]
  History --> Chat[既有聊天控制器]
```

普通 ACP harness 每轮创建独立受管 transport 和不可重新绑定的 MCP grant，捕获原生 host 准备的工具面及调用链；SID、lifecycle revision、Gateway/插件 generation、工程和权限变化会撤销调用。原生工具、环境 MCP、插件、skills 与不受控设置由所属版本化适配器关闭。工具参数验证、before/after hook 与权限仍经原生公共调用边界，不能把 MCP 名称或模型提供的 run/tool ID 当作授权。

停止与超时先撤销工具准入，等待在途工具、原生 exec scope 和私有 ACP 子进程清理；清理不明时保留占用并拒绝下一轮。原生 transcript recorder 负责用户输入和模型输出，应用不保存正文副本。attempt 返回、模型 final 与 Stop ACK 仍不能代替整轮 `executionSettled:true` 终态。

```mermaid
sequenceDiagram
  participant T as Team / Main
  participant G as OpenClaw Gateway
  participant H as owning harness
  participant A as 外部 Agent
  T->>G: 固定 runtime/model，准备成员会话
  G-->>T: 精确 SID/revision 与路由确认
  T->>G: sessions_send / 群聊 dispatch
  G->>H: 已准入 run 与本轮工具面
  H->>A: 同一持久外部会话的一次输入
  A->>H: 输出 / 本轮工具调用
  H->>G: 原生工具执行及 transcript 投影
  T->>G: 按精确 key/run 停止
  G->>H: 取消信号
  H->>A: 取消并等待资源收束
  H-->>G: attempt 及清理实际结束
  G-->>T: whole-run executionSettled:true
```

上图只表示成功核实的结算路径。断线、未知接纳和清理失败保留原身份及资源责任，不重发输入、换 owner 或据 idle 补造完成；关闭可选插件也不能删除 borrowed source 或跳过通用收据重核。持久外部会话可在已核实空闲后恢复，但每轮使用新的 MCP grant。

插件策略约束的原生工具调用由 Required 服务提供持久的 owner 负围栏，原生执行入口负责模型输入准入。创建前预留、精确身份登记、generation CAS 与只读就绪屏障的通用接口见 [SDK 宿主合同](../plugins/sdk/app-plugin-runtime.md)。原生开始或精确终态不能由提示钩子补造。群聊的成员入站、participant 与来源安全上限由 [Agent Team](../plugins/extensions/agent-team/integration.md#成员运行时的固定与恢复) 维护，外部适配器政策与输入处置由 [ACPX](../plugins/extensions/acpx/adapters.md#ordinary-session-tool-policy) 维护。

| 层                           | 所有状态                                               | 主要入口                     |
| ---------------------------- | ------------------------------------------------------ | ---------------------------- |
| Router / CoworkEngineService | 产品会话到执行适配器的路由、停止与运行汇总             | `src/main/engine/cowork/`    |
| OpenClawRuntimeAdapter       | 连接、原生身份映射、交互、产品事件、Goal 协调          | `src/main/engine/openclaw/`  |
| OpenClawEngineManager        | runtime 路径、进程 generation、端口、token、启动和重启 | `src/main/openclaw/runtime/` |

Adapter 入口保留生命周期及状态，runtimeGatewayConnection、runtimeGatewayEvents、runtimeHistory、runtimeAskUserInteractions、runtimeGoalOperations、runtimeSessionStatus 处理各领域操作。它们通过显式实时上下文访问入口状态，不复制控制器状态，更不保存 transcript。

`automaticErrorRetry/` 拥有登记错误后的有限技术续跑：`coordinator.ts` 管策略与次数，
`host.ts` 适配现有条件 `agent` 发送、权限准备和无正文回执；`lifecycle.ts` 管理已接纳的
终态暂存、错误展示延后及业务 owner 交接。Adapter 保留原生身份、连接代次与恢复核验，
并创建独立的 `ExecutionSuccessorClaims`，分别注入 Goal 和重试 Host。
Main 先认领精确前驱再查询结构化错误，
与 Goal 在发送边界共享唯一后继约束；两者的提示、次数和授权独立。原生旧轮仍然失败，
仅新运行推进任务。来源范围、停止/未知边界及验证限制见[错误自动重试](../features/execution/automatic-error-retry.md)。

普通启动只读取轻量交付信息与已完成安装记录，打开已有产品数据、加载必要配置后直接
启动 Gateway，不执行宿主数据库预检、会话目录扫描、运行包全量哈希或离线会话规范准备。
当前 schema、会话与插件的准入由 Gateway 自己在启动时负责。正常升级由 `startup/upgrade`
在 Gateway 停止时调用锁定当前版本的原生维护 owner，等待备份、更新、严格复验与
数据库关闭、子进程退出，再允许引擎及外部入口启动。维护失败或结果未知时不能由
EngineManager 的重试绕过此条件。

普通打开记录与原生维护完成回执分别保存，不以跳过
宿主预检伪造维护成功、引擎运行或任务执行终态。
详细四路与失败恢复见[启动与历史升级](../features/app/startup-and-history-upgrade.md)。

Chrome 侧聊通过 Runtime 的窄 `getRunTerminalReceipt` 读取已准入 whole-run `executionSettled:true` 的有界原生身份与终态元数据；chat final 后保留精确退役绑定以接受迟到末端。公共事件可能省略内部 `lifecycleGeneration`，此时仍核对精确原生 session、run、序列及 Main 连接代次。首次显式原生代次会固定到退役绑定，后续显式代次冲突时拒绝接纳。yield 不作为整轮完成；原生明确 timeout 优先于机械 `aborted` 标志，保留为失败。

live 回执缺失时，Controller 仅能使用本进程发送准备已捕获的物理 session/key/连接代次补查精确 `agent.wait({runId,timeoutMs:0})`，并在前后 `sessions.describe` 核对身份和生命周期 revision。合法整轮终态还须有匹配 run、有限 `endedAt` 且非 yield；普通 wait timeout、idle、Stop ACK 均不生成终态。

桌面单个／批量 `runtimeStatus` 对 CLI 和历史 app-server 的只读外部映射只返回运行观察，
不创建、重开、绑定或结算执行回执。外部执行器拥有这些回执；迟到 active 或 idle 快照
不能进入桌面恢复记账。既有异常记录保留，不凭状态观察补造终态或执行数据修复。

已验证的 wait 结算只缓存最多 100 项结果与身份元数据，后续读取仍复核当前原生身份，避免原生 wait 缓存过期或后续轮询使已确认结果倒退；不保存正文、不伪造事件序列。冷重启、连接代次变化或缺少原发送绑定时证据不足仍保持 unknown，不用当前 session 为旧 run 补造授权，也不补发输入。

原生取消通知早于实际执行结算时，补丁 019 只为首次原生取消发布保留
一次迟到结算名额，绑定原生 run、物理 session、agent 与内部生命周期代次；只有同一
原生 producer 明确产生的 `end/error` 且 `executionSettled:true` 才能消费。缺失身份、
重注册、过期代次及重复终态不得借用该名额，不把取消通知改写为结算，也不增加宿主
终态缓存或重发事件。

插件执行的会话读取已异步化。注册保持原生 admitted entry 返回值；异步准备后使用
原生实时断言检查 sessionId、lifecycleRevision、pluginOwnerId，registry actor 的
同步消费/写入回调及取消提交仍保持同步。工具准备的断言只属于原始 options 对象、
run 与 native owner；跨 await 后重新核对调用者，不以 Promise、裸快照或缓存布尔值
替代当前权限与身份。

电脑控制设置每次读取仍获取原生 `config.get`。同一配置 hash 和 runtime 路径的全局
工具权限判断复用一个进程内结果（并发读取共享 Promise），避免反复启动独立的原生
策略检查进程；配置版本或路径变化、设置写入及运行包不可用时失效，失败结果不缓存。
这里只缓存设置展示所需的全局策略判断，不缓存驱动可用性、会话授权或执行结果，
也不改变原生聊天工具准备阶段的电脑能力发现。

## 2. 从源码到可启动运行时

平台构建从锁定 pristine npm 产物开始：安装及校验来源 → 当前精确补丁 → 同步 current → bundle → 官方插件 → 产品资源 → Extension 预编译 → prune。运行时与应用自身 node_modules 是两套依赖集合。

产品提供的角色初始化模板、渠道说明和 Gateway 渠道配置说明集中在 `resources/openclaw/docs/`，由资源同步脚本写入原生 `docs/reference/templates/`、`docs/channels/` 和 `docs/gateway/config-channels.md`。这是构建时的运行时资源来源，不是产品开发文档，也不迁移或覆盖已有用户的角色工作区。

开发路径和安装包资源路径不同，由 Manager 解析。Gateway、原生 CLI、历史导入/校验、插件管理、记忆和浏览器配对使用锁定的独立 Node 24.22.1/npm。构建准备完整官方发行树，按归档及逐文件清单校验后组装为运行时的 `node-runtime/`；开发与安装均从同一冻结运行时解析，不使用 PATH、Electron 内置 Node 或首次运行下载兜底。Electron 继续拥有桌面 UI 和产品数据库的 ABI。bundled Skills、Hooks、Plugins 使用显式运行时目录，不依赖 bundle 中的 import.meta.url 猜源码位置。

Gateway bundle 位于运行时根目录，构建流程必须把原始 `dist/build-info.json` 同步到 bundle 旁，并作为必需 companion 验证。原生迁移检查从执行模块旁读取构建身份；缺失时会把检查点判为失效，每次启动重做迁移检查。这里保留原始构建身份和原生检查点规则，不伪造迁移完成状态；构建、配置或插件迁移指纹变化仍由 OpenClaw 判定是否需要重跑。

Bundle 启动器在 Gateway 正常退出时保存编译缓存，不在就绪后周期性执行同步 `flushCompileCache()`。10.4 运行时实测中，这项同步缓存序列化曾阻塞模型切换与其它 RPC 数秒；移出运行阶段后继续保留正常退出的启动加速缓存。强制终止可能丢失尚未保存的编译缓存，不影响原生会话持久化与恢复规则；一次性 CLI 在导入完成后仍可保存缓存。

冻结 manifest 把补丁、helper、source lock 和构建 recipe 绑定在一起。同版本输入变化也可能拒绝旧产物。历史或部分补丁标记不得就地迁移；从 pristine 包重建，见[开发指南](../development.md)。

原生助手向其它会话转发新任务时，调用者授权与 transcript 写入归属具有不同的寿命。
Gateway 保留发送者的授权、目标校验和取消信号，但目标任务必须取得自己的原生写入归属。
10.4 原生转发入口在恢复调用者上下文并核对当前授权之后，退出发送者的
transcript/CLI-history 写入上下文，避免目标任务在自动压缩后的恢复或终止记录保存时
误用发送者的写入归属。旧补丁 039 已移除；其它 RPC 和目标写入保护保持原生行为。

构建同时使 bundle 与动态 SDK 共用原生 `transcript-write-context` 和其依赖的
`cli-history-boundary` 状态模块；否则上下文清理函数与 CLI 写入者可能操作不同的
AsyncLocalStorage。异步工作载体已经由上游的全局 singleton 共享，保持原生行为。
Main 不接管 transcript 或重试转发。

Gateway bundle 与动态 SDK 共用原生工具调用者上下文、工具元数据和来源凭据模块。外部 harness 通过该上下文注册宿主已接纳的精确会话执行，工具封装沿用原生权限、钩子与回执所需的元数据。

### 轮末修订与流式交付

10.4 的原生 `before_agent_finalize` 默认会延迟整轮正文。补丁 026 为该钩子增加
`appliesToAgentRun` 身份选择器；在 `before_prompt_build` 完成并核对宿主仍有效之后、
模型输出之前，冻结本次 attempt 的 registration 与原 handler 引用。正文等待和轮末
调度共用该集合，reset/修订不重新选择，新的 attempt 才重新核对。身份缺失、读取异常、
异步或非布尔结果均保留保护；只有精确身份上的同步 `false` 能解除该钩子的等待。
最终身份失配拒绝修订，不在已经输出正文后重新纳入钩子。

订阅建立早于该准入冻结。v2026.10.6 为发布原生 transcript-start 信息而复制订阅参数时，
026 保留 `deferTerminalDelivery` 到原始输入的访问器；不能用对象展开提前固定其布尔值。
后续原生 `agent_start`／消息重置读取同一已冻结准入，普通聊天可立即发布正文，
适用、未知或尚未冻结的轮末修订仍保留原生交付等待。原生事件回调和 transcript-start
发布行为不变，补丁验收必须经过真实订阅入口，不能只测试复制之前的参数。

必需运行服务和可选插件分别按原生当前 SID 和自身持久归属
声明适用范围，普通非所属会话可直接流式交付。此准入只控制交付等待，不授予工具、
发起或修订权限，也不构成整轮结算；原生 reasoning 延迟规则和执行终态证据保持原样。

### 原生历史读取的准备与响应

新会话的 `chat.startup` 与历史读取均使用原生 canonical 准备边界。v2026.10.6 的验证缓存统一通过原生 `resolveDatabasePathKey` 解析进程内 owner key，Windows 普通与命名空间路径映射到同一物理键；原 10.4 的 027 已删除。持久 locator 不改写，agent、物理身份、generation 与撤销仍由原生核对，不能凭路径相等伪造 ready 事实。

内层读取可能捕获原生 deferred signal，但外层同步 frame 仍为 pending。补丁 027 在
history/startup 的响应发布前检查同一 frame；pending 时交回原生准备流程，真正完成
后才发布。权限、共享范围及取消仍在原有 read view 中核对，不跨 await 保留失效视图，
也不通过消息缓存、响应去重或重试次数上限掩盖无法准备的问题。

## 3. 启动与重启状态

普通启动的界面就绪和执行就绪分别管理。Main `StartupEnginePreparation` 只拥有当前
process/lifecycle 的准备操作与已确认身份，将 pending/failure 投影到初始化快照；
认证连接、执行权限检查及代次核对全部完成后才能开放 AI 功能。`Running` 或一个返回
Running 但 `success=false` 的权限检查不能完成准入，后者保留准备失败，不伪造成功。
普通启动的主页不等待该准备；引擎失败保留主页、诊断和重试，本地设置与登录可用。

重试及独立重启沿用同一准备 owner，旧操作结果不能覆盖新操作；退出等待在途准备退休。
准备拒绝分别说明应用退出、初始化失败、准备被替代或进程／运行代次变化，不统一替换为
启动失败。仅当本次准备仍为当前尝试且身份匹配时，才用 Manager 当前 Error 的具体消息
补足旧返回值；后继进程的错误、旧初始化失败缓存和日志线索不能替原调用归因。原调用
返回的 Error 保留其具体原因，Ready／Starting 的正常状态文字不能冒充失败根因。
这些解释不改变准入、拒绝或原有只读准备刷新；未确认时只指导核对标题栏状态，不重发
原操作；启动失败通过可见的“查看原因”入口诊断，不从这类未确认解释指导再次启动。
新聊天和已有聊天发送 IPC 在任何配置等待前拒绝未就绪输入，等待后再次复核，防止将
启动期间的点击延迟执行。Renderer 保留草稿，真正就绪后仅自动恢复只读加载，不自动发送。

原生 Control UI 默认关闭；在“设置 → 通用”标题点击 10 次后直接展开开发者区域，
同时将内部 `developerMode` 草稿设为开启，不再提供额外总开关。只有保存后的内部标志与
Control UI 偏好均为开启，配置同步才设置 `gateway.controlUi.enabled: true`，开发运行与
打包应用采用同一规则。Control UI 草稿开启时，其设置下方显示“打开 Control UI”入口；尚未保存
生效时入口禁用并提示先保存。

打开过程沿用显式 preload 的端口及令牌读取，异步等待后
重新核对已保存配置；关闭草稿、保存中或离开页面均撤销在途打开请求。
有效值变化沿用现有配置同步及运行时更新。
完整、无模型、登录状态变化和兼容配置持久化都覆盖旧开关值，合并时保留其它字段；
不增加原生补丁或改变主聊天的认证 Gateway 连接。

Manager 对外 phase 为 ready、starting、running、error；canRetry 与 message 用于产品反馈。共享契约位于 `src/shared/openclaw/engineStatus.ts`；`starting` 上的 `restarting: true` 由 Main 提供，用于区分首次启动与真实重启。它们不是单个 Agent run 的状态。

Gateway 冷启动轮询本机 `/readyz`，由 `ready` 和 `coreReady` 同时确认核心能力就绪后才发布
Running。当前受管进程的原生 `ready` 日志可提前触发一次 HTTP 探测。没有该日志时继续按一秒
间隔轮询。等待绑定确切子进程、进程代次和启动取消信号，退出、停止及后继进程的迟到响应
不能恢复旧启动。原生就绪后仍由上述准备 owner 完成认证连接和执行权限准入。
Renderer 的只读就绪刷新只有在本次或更新的读取／通知实际确认 Main 准入和引擎状态后
才返回已就绪。并发刷新跟随更新的读取；被替代的旧请求完成不证明缓存仍然有效。
订阅结束后不再确认恢复，该刷新也不触发引擎启动、重启或插件变更。

运行时文件就绪检查与 CLI 环境读取不改变正在启动或运行中的 Gateway phase；CLI 读取复用该进程已选定的端口，不因端口已被启动进程占用而重新分配。冷启动的异步资源准备已属于 starting，不能在此期间展示尚未启动的按钮。资源缺失或版本元数据无效仍报告 error。

### 原生重启、退出和代次

原生 `SIGUSR1`、`SIGUSR2` 或 in-process restart 的完整生命周期日志使当前受管进程进入
`starting/restarting`；日志载荷中嵌入的相似文本不构成信号。并发启动共享原生重启的等待，
与配置重载使用相同的 10 分钟完成观察上限。观察超时仅代表尚未确认，不停止仍存活的
同一进程、不发起第二次冷启动，也不提前报告 running；原生当前进程的真实 ready/exit
继续决定结果。等待跨越进程或 generation 变更后，不能停止后继进程。

退出、停止和明确的宿主重启在加入在途启动前取消原地重启等待；取消清理计时器与监听，
退出后的迟到 ready 不再发布 running。原进程真正退出仍走既有退出恢复流程，明确的
宿主重启仍由原停止/启动流程执行。非注销配置同步等待后若当前状态仍为 starting，
返回未确认结果，保留原生正在读取的配置快照，不继续写入或据此停止进程。登录只观察已有启动，
退出仍先撤销凭据并清理配置，其应用确认可以等待运行时就绪。

### 标题栏提示与入口清单

全局引擎提示由 `src/renderer/app/shell/EngineStartupStatusBar.tsx` 渲染，挂载于主界面及设置页的 `WindowHeader`，紧邻 Windows 最小化按钮左侧；其它平台显示在同一标题栏右侧。它不进入右下角 `BottomRightStatusStack`，不随底部通知投影到工作区。

| Main 状态                     | 展示                        | 可点击操作             |
| ----------------------------- | --------------------------- | ---------------------- |
| starting 或执行准入待确认     | 当前阶段                    | 恢复期间可查看原因     |
| error，或启动命令失败         | AI 引擎启动失败             | 查看原因               |
| ready（资源就绪，进程未运行） | 启动 AI 引擎                | 启动 AI 引擎           |
| running 且执行准入已确认      | 隐藏启动提示                |                        |

有本次应用进程内的计时记录时，“设置 → 通用”的开发者区域提供“启动详情”，展示最近一次启动或重启的阶段、各阶段耗时和总耗时。
面板打开后持续更新。成功、失败或取消时固定当次耗时，之后仍可查看。确切阶段暂不可用时，
标题栏使用启动或重启的通用文案。本机服务提示仍按自己的状态显示。

Main 从实际配置同步、排队等待、运行时准备和受管进程启动计时。进程内阶段来自当前子进程的固定
Gateway 进度标记，包含本地状态检查、配置与认证、监听、运行时插件和内部服务。安装版早期插件
加载在配置与认证阶段内，从常规启动输出无法区分该阶段内单个插件的耗时。未观察到的原生阶段
不会补造。应用启动在 `/readyz` 确认 Gateway 核心就绪后等待连接和执行权限确认，直到当前启动流程
完成准入才固定总耗时。真实重启使用新的计时身份，迟到的旧进程输出或旧准入
回调不能完成新一轮计时。
独立的 Gateway 启动或恢复若只记录到原生就绪，详情显示“引擎本地服务已就绪”；应用仍由原有流程确认执行准入。

阶段和时间戳通过现有只读 `AppInitializationState.engineStartupProgress` 状态发布，只用于展示，
不产生引擎生命周期事件。Renderer 在启动详情打开时每秒刷新进行中的耗时，阶段切换和已结束耗时取自 Main。

“查看原因”在主文档的独立弹窗展示 Main 的失败消息或启动命令错误，避免标题栏裁切；可重试时提供启动按钮。UI 不查询或提供已退役的旧版运行时迁移入口。状态文案的中英翻译归 `appTranslations.mts`。

#### 按需采集引擎失败诊断

打开“查看原因”即调用 `engine:diagnostics:collect`，自动采集 Main、Gateway 本地输出和可确认来源的原生日志；重新采集与复制均在该弹窗内完成。Main 在应用进程内保留最近 16 个独立的故障快照，包括 `diagnosticId`、启动和失败时间、进程 generation。自动恢复期间仍提供上次故障的入口。弹窗固定为打开时选中的故障，后台重试、再次失败或恢复都保留当前报告与焦点。重新打开可查看当时的故障。

采集请求按 ID 读取保留快照，未知或已淘汰的 ID 返回过期。引擎状态、身份或进程发生变化时，报告标记该变化。旧进程的故障只使用可归属的日志来源，跳过后继进程的原生日志查询。

采集实现位于 `main/openclaw/runtime/engineDiagnostics.ts`，IPC 与来源校验位于 `main/ipc/openclaw/engineDiagnostics.ts`。Main 日志来自 logger 当前文件及保留的每日/轮转文件；Gateway 输出只读取 Manager 持有的固定日志路径。原生日志仅通过**已连接客户端**的 `logs.tail` 结构化 `file` 确认，再复用既有安全扫描器。

离线、RPC 失败或来源不可信时单独记录缺口，仍采集本地来源；不从日志正文提取路径，不猜临时目录，不启动 Gateway、CLI、修复、模型请求或读取 transcript。Renderer 不能提供文件路径，IPC 仅接受主窗口主框架和合法请求/失败身份。

启动失败按本次启动开始至失败附近的时间关联，保留启动前后 2 秒上下文；运行中发生的错误使用失败前两分钟作为排查窗口，窗口结束不超过点击采集的时刻。复用完整文件捕获大小扫描和多行/UTF-8 拼接，不只取文件尾部，避免五分钟健康超时掩盖启动初期真正的错误。Main 与 Gateway 摘要中的时间按已有日志格式解释；缺少时间或记录过大时明确标记。来源是时间窗口关联，不证明因果、同一原生运行归属或故障已经恢复。

报告优先展示端口占用、资源/ABI、配置、凭据、权限、数据库锁/磁盘、网络、证书及内存等明确记录，再展示一般错误和超时/退出摘要。正常成功记录、配置对象、结构化聊天/模型/工具活动及已识别消息载荷不用于启动归因；未知错误保留可读节选，记录不足时不编造根因。每来源保留最多 30 条优先节选，每条最多 4000 字符；达到展示容量后仍扫描并累计匹配/省略数。来源文件缺失、权限/安全校验、读取超时、文件替换、解析与超长记录分别展示；没有匹配记录不证明不存在错误。

传给 Renderer 前复用 `core/logging/logRedaction.ts` 遮盖常见凭据，原生 JSON 只提取消息/错误/堆栈/错误码等诊断字段。报告包含可读错误与有限启动上下文，路径及错误内容仍可能敏感；界面提示复制分享前检查。报告只保留于本次请求和弹窗，不落产品数据库、不建立日志缓存、不上传。复制从当前已显示报告生成，包含故障身份、时间、版本、进程代次、原因线索、日志节选及缺口；采集中禁用复制，复制失败保留快照并允许重试。

同一主窗口仅允许一个扫描任务。关闭弹窗、刷新、页面导航、窗口销毁或渲染进程退出会取消旧任务，迟到结果不能更新新弹窗；刷新等待旧扫描释放后开始。Renderer 的串行队列跨弹窗重挂载保留；整页刷新丢失该队列时，Main 仍等待已取消任务的所有来源及文件句柄收尾，后继请求在开始前重新核对窗口、框架和故障身份，未取消的并发请求仍拒绝。弹窗正文滚动、操作栏固定，支持 Escape、焦点约束与关闭后返回焦点。该引擎诊断独立于会话右键诊断，不读取会话历史或更改执行结论。

“启动 AI 引擎”通过 `EngineIpc.StartGateway` → Main 的 `ensureOpenClawRunningForCowork`，保留执行策略验证、共享在途启动、复用已运行进程。不能复用 restart IPC，否则过时的 ready 展示可能重启刚刚启动成功的引擎。

首次引导与普通启动页也复用此弹窗和采集接口，按真实引擎状态及 `diagnosticId` 打开；不将 Main 的
Engine 步骤或任意初始化错误视作引擎失败。启动 Gate 仅订阅轻量状态 bridge，点击后加载弹窗并采集。
用户关闭报告后继续原来的首次/普通启动流程。独立的数据库、配置或
界面错误保留各自异常详情，不能用引擎日志覆盖。普通启动的后台引擎启动仍是非致命流程。

Main 为完整重启的停止/准备阶段及崩溃恢复退避阶段连续发布 restarting；原生同进程重启依据当前受管进程的重启/ready 标记发布状态。Renderer 重挂载后读取同一事实，不根据页面访问历史、错误正文或消息推测。热更新、连接重连和延后重启请求本身不等于已开始重启。失败、正常运行和显式停止清除重启展示。

Windows 下 Main 使用 Node 提供的系统物理内存计数。每次 Gateway
进程启动（`spawn`）、收到仍由 Main 持有的进程的 V8 内存崩溃信息（`fatal-stderr`）和
意外退出（`unexpected-exit`）时，在 `main-YYYY-MM-DD.log` 写一行 `[OpenClaw] gateway process memory`。
记录包含 PID、进程代次、`hostPhysicalTotalBytes`（主机物理内存总量）和
`hostPhysicalFreeBytes`（主机空闲物理内存）。进程创建失败时记录 `spawn-error`，同步创建失败
未产生受管进程时 PID 和进程代次为空。采样在这些事件发生时读取，无常驻计时器或采样子进程。
读数代表 Main 观察到该事件时的状态，退出后的读数可能已经反映进程释放的内存。

当前子进程 stderr 的 V8 致命内存错误与创建进程时的 `ENOMEM` 会触发内存分配失败提示。
启动页、主界面标题栏和失败诊断使用同一类型化状态。自动重试期间保留上一次失败提示，
成功恢复、停止或出现新的其他失败时清除。迟到的 stderr 只可补充对应退出状态。
首次初始化若因该次内存分配失败而无法完成，会在初始化失败详情中保留该原因。
内存读数、常规 GC 记录和退出码本身都无法确认内存分配失败或系统提交额度耗尽。

其它类似提示属于局部功能反馈，不使用此全局状态机：

| 位置                 | 代码/翻译                                                                                           | 含义                             |
| -------------------- | --------------------------------------------------------------------------------------------------- | -------------------------------- |
| 设置的端口与手动重启 | `settings/runtime`、`settingsTranslations.ts` 的 `openclawGatewayPort*` / `openclawGatewayRestart*` | 端口保存、生效要求及手动恢复结果 |
| 插件导入与离线能力   | `pluginsTranslations.ts` 的 `extensionImportStageRestartingGateway` / `gatewayOffline*`             | 插件操作进度或当前连接不可用     |
| Workboard            | `workboardTranslations.ts` 的 `workboardGatewayUnavailable`                                         | 暂时无法读取，连接恢复后刷新     |
| 聊天发送与 WebChat   | `chatTranslations.ts` 的 `coworkErrorEngineNotReady` / `chatWebTokenError`                          | 本次操作未能取得执行准入或令牌   |

### 减少非必要重启

普通设置、模型和凭据更新沿用原生热更新与 `secrets.reload`。宿主先比较配置内容，只对实际变化通过同目录临时文件原子替换 `openclaw.json`。运行中的 Gateway 由原生 watcher 应用配置。发送任务不重新投影全量配置，页面查询和浏览器代理调整不重启 Gateway。配置同步等待已有启动完成后再发布普通变更，避免刚启动完成就被替换。手动重启入口在 starting 时只等待现有启动/重启完成并恢复连接，不再紧接着发起第二次重启。

完整配置、无模型的最小配置及其保留／认证同步路径统一投影 `gateway.bind: loopback`，与 Gateway 启动参数一致。启动时即补齐已有无模型配置的固定监听模式，首次添加模型以及清空后重新添加模型不改变监听配置，继续热更新模型目录和凭据。

当前重启触发入口的处理如下；设置保存先判断实际变更，页面访问和会话切换本身不是重启理由。

| 操作或触发条件                                               | 生效方式与重启边界                                                                                                                             |
| ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Gateway 断线、心跳恢复、审批桥重连                           | running 时直接重新进行认证握手，不调用启动健康检查；starting 时加入已有启动，真实退出由 Manager 恢复                                           |
| 输入框语言模型选择及默认值回滚                               | 原生会话选择与模型字段热更新；默认确认不占用发送准入队列，未确认不触发停止或重启                                                               |
| 普通设置、模型目录、MCP、Hook、技能变更                      | 原生配置热更新；仅凭据值变化使用 `secrets.reload`；热更新未完成才请求原生协调重启                                                              |
| 可选扩展启停                                                 | 原生插件运行时回执；技能变更按原生独立更新回执确认；仅原生要求或网络策略变化才重启                                                             |
| 扩展安装、卸载及离线 CLI 回退                                | 优先使用原生运行时回执、`plugins.reload` / `plugins.refresh`。Windows 文件锁独立清理，按原生回执处理可安全续做的卸载 |
| 扩展普通配置或 SecretRef 凭据轮换                            | 优先配置 reload ACK；无环境变量变更时可刷新 native secrets 后定向 `plugins.reload`，只有原生不能热应用才重启；凭据刷新失败保留待刷新并报告错误 |
| 非浏览器代理偏好切换                                         | 核对当前真实子进程的代理 URL/capability、CA、NO_PROXY 环境与活动本地代理一致后，使用动态上游，无需重启；未使用该路由时仍需完整重启刷新继承环境 |
| 浏览器网页代理、链接打开偏好                                 | 只更新网页 session 或 UI 偏好，不重启 Gateway                                                                                                  |
| 端口、Windows sandbox 等子进程环境或扩展出站 Header 策略变化 | 仍需完整重启刷新不可变的启动输入及代理 generation；保留 suspension 与进程 generation 校验                                                      |
| 用户显式重启                                                 | starting 时加入已有工作；running 优先同进程重启；仅明确未发送、不支持或拒绝时可回退，不能对超时/断线的未知请求盲目重试                         |
| 真实进程异常退出                                             | Manager 有界恢复并递增退避；不因单次 WebSocket 握手失败替换健康进程                                                                            |

普通配置热更新未确认时，宿主只为仍持有本次发布的进程及生命周期请求重启。原生已接受的同进程重启由原生协调器合并与延后，冷却等待或 ready 观察超时不追加完整重启。请求已发出但没有权威回执时报告生效未确认，不宣称成功、不停止引擎、不盲目追加重启；配置同步保留已写入事实，执行准入仍独立核验权限。此策略减少冗余重启，不隐藏真实重启或放宽执行准入。

```mermaid
stateDiagram-v2
  [*] --> ready
  ready --> starting: start
  starting --> running: 进程与健康验证成功
  starting --> error: 资源 / 配置 / 端口 / 健康失败
  running --> starting: 受控重启
  running --> error: 无法恢复的退出
  error --> starting: 允许的重试
  running --> ready: stop 完成
```

冷启动在 300 秒内轮询当前受管 Gateway 的本机 `/readyz`，以原生核心就绪状态推进启动。Main 核对进程和生命周期，迟到的同轮就绪日志不会再次推进代次。同进程重启使用 10 分钟的完成观察窗口，观察超时保留仍存活的原进程并报告未确认。真实异常退出连续最多自动恢复 5 次，采用递增退避。连续 Running 至少 60 秒后才重新获得完整预算，短暂就绪后崩溃会继续消耗同一轮预算。耗尽时保留实际失败和“查看原因”，用户显式启动或完整重启可以开启新一轮。用户在退避期间发出的启动请求等待已有恢复。

后台 WebSocket 重连在 Starting 时观察主进程恢复，在 Running 时连接当前 Gateway，在 Error 或 Ready 时结束重连。退避和恢复耗尽由 Manager 管理，普通请求不能绕过它再次启动子进程。端口选择限定 loopback，保存端口还需校验范围与占用。

开发时，本地源码扩展只在真正创建 Gateway 进程前异步复制，复用同一个启动任务；健康进程复用、运行时就绪查询和 CLI 环境读取不重写运行中的扩展。显式重启重新准备源码，已预编译的扩展保持不变。复制失败可重试；复制期间停止后，迟到结果不得创建进程或覆盖停止状态。文件复制不能阻塞 Electron 主线程与连接心跳。

Windows Gateway 子进程通过专用 Node IPC 接收退出请求，宿主注入的 shutdown preload 转交给 OpenClaw 原生 SIGTERM 处理器释放数据库租约；父进程断开时也执行同一清理。不能把 Windows `child.kill()` 当作优雅退出，它会跳过清理，遗留租约在 PID 被系统进程复用且无法读取创建时间时可能阻塞下次启动。宿主以 `shared/app/shutdownPolicy.json` 的统一监督预算允许原生 325 秒清理及 5 秒退出余量，必要时强制结束后再观察最多 15 秒。测试直接读取锁定版本的原生预算模块，防止后续升级改变原生期限而宿主未同步。

显式停止、完整重启和应用退出共用同一子进程的停止 owner、Promise 与首次请求截止时间。ChildProcess 必须实际正常 `close(0, null)`，同时确认进程与输出流已关闭；仅有 `exit` 不能提前放行，也不能再向其旧 PID 发信号。UtilityProcess 按原生 API 的实际 `exit` 判断。强制终止、非零或信号退出及未确认退出都保留为失败；迟到的关闭不能洗掉失败或开放再次启动。引擎显示需要退出并重新启动应用，而不是可重试的 stopped/ready 状态。单独的 agent 数据库 clean-close 回执也不代表插件、共享状态及整个 Gateway 已关闭。

开发与安装态采用相同阶段顺序：启动维护 owner 最多 45 秒，Gateway 前后其它服务累计最多 30 秒，Gateway 停止最多 345 秒；Main 外层监督为 425 秒，开发启动器为 430 秒。阶段到期只是结果未知，仍保留对已启动清理任务的观察，并继续请求 Gateway 停止；不能把计时结束当作资源已退休。只有全部阶段真正成功后才能关闭产品 Store 并正常退出，失败或未知时返回非零退出码，并禁止继续安装已下载的更新。启动器收到明确的开发会话接管回执只释放自身所有权，不把接管称为进程自然退出，也不终止已被接管的应用。

Gateway 运行期间不执行同步编译缓存序列化，缓存由 launcher 在正常退出时保存；一次性 CLI 在导入完成后保存。应用退出开始时先关闭 Manager 的启动准入，再清理依赖和停止 Gateway，避免后台读取或排队的重启在退出期间重新创建进程。

进程 generation 与连接 generation 用于淘汰旧退出通知、重连结果和事件。唤醒或断线后建立新连接，不允许旧 socket 的终态更新新运行。Manager 的进程就绪只代表 Gateway 服务可用，模型认证与 session 权限还有独立验证。

新输入遇到同会话尚未结束的原生重启恢复时，先等待该恢复推进；这时输入可能已经由 Gateway 接收，但尚未发出模型请求。普通主会话在完整应用重启或单独 Gateway 重启后均采用 OpenClaw 原生自动恢复。宿主不按应用启动时间拦截、退休或重写原生恢复 claim，也不注入 app-start 环境边界。原生持久运行状态不包含 `running`；恢复必须保留其精确 session/run 身份、并发 owner 检查、状态竞争保护与失败边界，不能从展示状态推断执行已结束。

## 4. 配置发布与执行准入

宿主诊断可从已认证 lifecycle/chat 失败事件的固定公开错误识别
`replay_admission_rejected`，保留已有运行身份和公开终态字段并记录元数据 warning。
该观察不区分原生三个 replay 拒绝点，不提供私有快照，也不改变准入、发送或重试。
诊断失败不影响执行，整轮结果仍只由精确 lifecycle `executionSettled: true` 终态建立。
字段与日志缺口见[会话诊断](../features/execution/session-diagnostics.md#已保存用户轮次的准入错误)。

配置投影由启动及设置变更流程负责；聊天发送等待已有配置 mutation 完成，复用运行中的 Gateway，不再以 `ensureRunning` 为由重新执行全量配置同步。运行中的执行准入仅并行读取 `config.get` 与 `exec.approvals.get`，验证当前宿主执行/文件边界和审批底线；不启动扩展 MCP 发现、不扫描历史会话模型、不清理凭据，也不修复审批配置。冷启动在同一配置队列中等待进程就绪，并通过原生审批 RPC 初始化必要的底线，再回读验证；不重复配置投影。权限不符仍拒绝准入，进程代次变化时旧校验不能放行、修改或停止新进程。原生会话自身的 mode/root 与身份准备继续保留。

应用配置是否需要同步按实际运行时投影比较。缺失或无效语言与中文使用相同默认值，
因此首次界面保存 `language: zh` 与语言初始化标记不重新同步 Gateway；真正切换中英文
仍同步语音等依赖语言的配置。

普通受管会话准备时，以认证连接定向调用
`sessions.describe({key, agentId})`，让原生 startup-read 路径等待该 Agent 的后台存储准备。
同 Agent 的结构化 `agent-database-inspection-pending`，以及没有结构化故障码的原生
`UNAVAILABLE`，只允许在这个只读探针内按 1/2/4/8 秒退避等待；完整请求和退避共用
120 秒总期限。

明确 inspection-failed、其他结构化故障、目标不符及非原生拒绝立即返回。
成功必须明确返回 `session:null`，或 key 与可选 Agent 字段匹配的公共行；不能将缺字段视为就绪。
同一认证连接、Gateway 进程和已稳定配置下，普通受管会话可以复用先前原生写入确认的边界。
本次读取需确认同一原生会话和 lifecycle revision、相同权限、沙盒继承状态及有效的规范化目录；待应用权限、
未知写入或特殊绑定继续走原生准备。需要写入时仍只调用一次 `sessions.create`，核对原生回执后
再进入发送准入。会话标题仍由创建和独立标题同步流程管理。
停止和替换 pending start 立即取消该等待，连接代次或产品会话的 Agent、绑定、目录、权限
变化也撤销准备；每次异步完成及创建前重新核对。

已经派发的 create/send 不因
`SessionMutationFactsUnavailableError`、超时或断线再次提交，结果未知仍保持未知。
等待保留原发送身份与点击时间，属于首 token 延迟，不额外请求 Gateway 重启。

冷启动成功后单次后台检查遗留受管凭据，发现过程不占配置队列；实际孤立候选逐个进入短队列，重新读取当前配置和认证状态，只删除仍未配置供应商的精确受管默认 API key profile。配置回滚、手工凭据、客户端或进程替换均中止对应清理；任务只使用已有连接，不因后台维护启动 Gateway。普通受管会话准备若发现持久模型覆盖，则只核对当前会话的有效路由，在同一模型操作排序中重新描述并修复已删除的路由；有效原生选择保持，修复沿用设置同步的路由匹配与助手默认规则，并核对原生 session incarnation。无覆盖的新会话不增加此检查，不在首轮发送前扫描全量历史。

新会话发送通过权限验证后，复用本次 `config.get` 快照；电脑插件显式启用且未被显式禁用时，以已有认证连接后台调用原生 `computer.status`，让宿主启动与会话及执行环境准备重叠。调用不阻塞发送或配置队列，同一连接和进程/配置代次只合并在途准备，不缓存可用性、不定时保活、不因后台准备启动或重连 Gateway。失败不影响聊天；原生执行仍判断模型图像能力、会话工具策略和 placement，准备不授予电脑操作权限。进程、配置或客户端变化后丢弃旧准备结果，宿主复用与闲置回收继续由原生服务负责。

Main 仅记录准备 RPC 耗时与可用布尔值，不记录描述符、错误正文或截图；该耗时含 RPC 和宿主准备，不等同于 agent 内纯能力探测耗时。

运行状态、子任务列表、侧栏原生会话发现和配置变更后的模型修复扫描使用原生 `sessions.list` 的 `rowMode: compact`，省略能力目录、插件状态等详情字段；需要完整能力或权限事实时仍使用 `sessions.describe`。省略字段表示未知，不是清除回执。侧栏并发刷新只保留一个在途目录读取和一个共享后续读取；在读取期间到达的请求等待后续新读取，完成结果不缓存，不复制 transcript 或建立第二份目录权威。

Renderer 将会话变更通知按固定 100 ms 窗口合并，读取期间的通知在完成后再刷新一次；手动读取不等待该窗口，清理监听时取消排队并淘汰旧结果。运行状态的并发强制刷新也共享一个后续读取，完整分页要求合并为更强的要求，原有快照代次校验及有效期保持不变。

Renderer 服务初始化共享一个在途任务，避免 StrictMode 或并发挂载重复加载列表，防止较早初始化的监听清理误淘汰较新的首屏读取。销毁推进初始化代次，旧任务结束后不能重新注册监听、标记初始化完成或清除替代任务；失败释放在途任务，后续初始化可重试。列表刷新合并和过期响应校验继续保留。

Main Gateway 客户端仅共享参数与超时策略相同的在途 `sessions.list`，不保留已完成
结果；compact、完整行、分页和筛选保持分离，带调用者取消信号的请求独立执行。
当前连接收到原生事件、发起或结束潜在写操作，以及显式强制状态刷新时，淘汰旧
共享窗口；旧请求结束不能清除替代请求。子任务面板将变更通知按固定 100 ms 窗口
合并，收到子任务相关事件时立即使较早结果失效，切会话或卸载时取消排队。原生
单独发布的 activity-summary 更新保留当前子任务读取，目录变更仍触发刷新。手动刷新仍立即
执行，权限、子任务完整性与原生身份校验保持原有责任边界。

运行状态快照分页若遇到插件热重载拒绝，只对同一已认证连接的原生响应、
`UNAVAILABLE` 及精确 `PluginInstanceUnavailableError` 文案启动恢复；普通不可用、
权限拒绝、断线、超时和同文案本地异常不重试。首次匹配拒绝后有额外 10 秒预算，
按 250/750/1500/2500 ms 最多重新读取四次，各页请求共用剩余超时与取消信号。
每次清空部分结果及在途列表共享窗口，从第一页开始，并固定原客户端与连接代次；
连接变化后不再请求或缓存结果。

重新读取只在第一页开始时采用最新快照代次，
之后的失效通知继续淘汰该次读取。耗尽预算仍返回未知，成功恢复不记录应用查询失败；
Gateway 首次拒绝的诊断日志仍可能出现。此恢复不重启运行时、不重放发送或写操作，
不绕过原生插件实例撤销检查。

桌面主聊天的首轮原生发送支持由实际 Renderer 连接执行：Adapter 准备 session/root、权限、模型、运行 ID 与 Goal intent 后，向受信窗口交出同一份 `chat.send` 参数；Main 保留监听与运行状态。只有已挂载原生 viewer 的 HTTP(S) 聊天连接公告 `inline-widgets`，原生执行按 originating client capability 决定 `show_widget` 是否可用。


Main 的后台连接保持 headless，未增加 UI capability 或 native runtime patch。一次 ACK 必须对应原始幂等 ID，停止控制回执和 structured Goal receipt 分别校验；不确定发送只恢复状态，不重新启动任务。

### 配置发布与策略投影

产品配置来自 app_config、cowork_config、agents、MCP/Hook Store、Extension 开关与受管文件。ConfigSync 构建原生投影，ConfigSyncService 在串行 mutation 中应用并验证。

文件、命令执行和沙盒工具的全局兜底统一由 `executionPolicyProjection` 组装；完整配置和
新建最小配置使用连接默认值，保留最小配置使用已有工具选项，认证同步保留原有权限。
普通配置发布共用受限临时文件写入与重命名流程，各调用点仍负责变更判断、异常处理和回读验证。
仅切换默认模型的发布保留独立的写前竞态检查与清理流程。

命令完成通知使用原生 `tools.exec.notifyOnExit: false` 关闭，避免后台命令在原运行
结束后又向会话追加内部输入并唤醒模型。正常配置和认证同步均覆盖全局值及嵌入式
助手已有的同名覆盖，只管理这一通知选项，保留其他执行参数与权限。ACP 外部运行时
的助手配置不作此改写。后台进程、显式独立服务、`process` 结果读取及原生超时和
停止机制继续由 OpenClaw 管理；不以取消整个会话或重发命令清理迟到通知。

Runtime Services 通过公开 `before_prompt_build` 为非 ACP 助手追加稳定的系统说明，
仅针对可用的 OpenClaw 原生工具：普通 Shell
命令和 Code Mode 程序需要结果时使用 `awaitResults: true`；已返回 running／waiting
时，通过原 process／cell 句柄领取终态后再结束任务，不能为了取结果重新执行。
显式独立服务以确认就绪为目标，不等待服务退出。这是模型行为指引，不是新的终态
门禁；硬性保证来自通知关闭配置，不能宣称模型一定会收齐所有结果。

该修复不增加运行时补丁，也不按同名工具或命令正文改写第三方工具参数。
通知选项由命令启动时捕获，更新并正常重启后对新命令生效；不追改旧进程的归属和选项。

产品禁用 OpenClaw 的设置修复委托、门户、会话仪表盘、GitHub 身份诊断、在线人员/设备查询、
原生网页主题、会议记录、手机 UI 控制、事件提醒、聊天凭据管理和外部渠道会话等工具入口。

全局 `tools.deny` 由一份固定名单统一管理：`ask_user`、
`web_search`、`message`、`nodes`、`gateway`、`openclaw`、`file_fetch`、`dir_list`、`dir_fetch`、
`file_write`、`portal`、`dashboard`、`github_identity_status`、`presence`、`theme`、
`transcripts`、`mobile_ui`、`intent`、`secrets`、`conversations_send`、`conversations_list`、
`conversations_turn`。

完整配置、无模型配置及登录同步均直接使用该名单，不合并旧配置的
全局禁用项。退出登录沿用已发布的工具和会议配置。电脑控制继续根据插件开关额外加入或移除 `computer`；其他权限策略保持原有规则。

同步同时将 `transcripts` 直接设为 `{ enabled: false }`，关闭原生会议记录、自动采集和
会议纪要持久化，不合并旧会议配置。普通聊天历史继续由原生会话存储拥有。
`tts`、`skill_workshop` 不在固定禁用名单中，也不保留针对它们的旧黑名单清理或迁移逻辑。

工具禁用本身不关闭对应原生管理服务。例如，`portal` 禁用不关闭原生门户服务或具有管理权限的
`portal.open` 接口，也不关闭整个 OpenClaw Control UI。已有门户在 Gateway 重启时结束。
`intent` 禁用不取消已有常驻规则或关闭 memory-core 的匹配钩子；普通记忆工具保持原有策略。
`secrets` 工具禁用不关闭底层凭据解析、刷新及模型认证所用的 exec/file SecretRef。

配置同步更新受管的 `meta.lastTouchedVersion`，并在 `meta.migrations.webhookListeners` 固定写入 `true`，使内嵌 Gateway 跳过旧频道 Webhook 监听器预检。完整配置、最小配置及登录同步保留 Gateway 写入的其他原生迁移回执，避免重复迁移和重载。

```mermaid
sequenceDiagram
  participant Product as 产品配置
  participant Sync as ConfigSyncService
  participant G as Gateway
  participant A as Adapter
  Product->>Sync: 期望配置与变更原因
  Sync->>Sync: 构建受管字段，保留非受管状态
  Sync->>G: 写入 / reload 或请求 suspend
  alt 需要重启
    Sync->>A: 断开旧连接
    Sync->>G: 受控重启
    Sync->>A: 重连
  end
  Sync->>G: 回读配置与全局安全兜底
  G-->>Sync: 可验证结果
  Sync-->>Product: success / changed / error
```

不能将“文件已写”当成“配置已生效”。可选插件的用户显式 disable 保留；受保护运行时服务不能被普通开关移除。非 MCP mutation 可发现原生新增 MCP，但产品删除或改名后的同步不能重新导入尚未改写的旧配置。

配置重载分别等待变更检测和应用完成，默认各有最多 30 秒预算，完成即返回。检测到变更后只启动一次完成计时，避免 Windows 凭据解析或插件加载消耗检测预算后，尚在正常执行的热重载被误判为失败并触发多余重启；失败事件仍立即返回，原生接受重启后使用独立的重启完成预算。安全设置切换仍等待主进程同步并验证权限成功，成功后直接更新选项，不再额外运行一次沙盒自检。

原生有时只发布语音工具模型的新配置快照，同时输出源版本已接收。Main 在同一 Gateway 生命周期内通过 `config.get` 核对已应用版本，并用带版本条件的空 `config.patch` 检查回读对应本次写入的文件。空补丁成功时原生返回 `noop`，保存随即完成，Gateway 继续使用现有连接。

Windows 沙盒准入先验证锁定的 MXC 二进制，再运行执行器 `--probe` 与真实无网络隔离进程；插件注册也探测实际选中的执行器。不能用实验性 IsolationSession 的 IsoEnvBroker 服务是否存在来判断 ProcessContainer 可用性。自检失败保持拒绝准入，设置页显示具体原因和诊断入口；系统盘准备仍是用户显式触发的可选操作。详见 [Windows 原生沙盒](17-windows-native-sandbox.md)。

全局 exec/fs 使用 restricted fallback。会话权限走单独 coordinator，确认原生 permissionMode/sessionRoot，按需调用 sessions.create 写入并核对回执。失败时不发送，不能用全局 full 兜底“修好”单个会话。

## 5. 模型与凭据进入执行的方式

模型引用使用限定 provider/model，准备时验证模型目录、当前选择和认证状态。main 的会话默认来自应用设置；非 main 助手可配置独立模型。在线语音、图像和视频按能力隔离；当前视频仅支持本地 OpenAI 插件注册的 `video-openai`，其端点和 SecretRef 独立于聊天、图像模型。其他视频提供方不进入设置、导入或受管配置；安装上游同名插件不改变这一支持范围，详见[模型管理](../features/models/model-management.md)。

自定义 provider 的敏感值投影到受限权限文件，原生配置用 file SecretRef。内置模型从 user_info 中的 mtoken 换取短期 JWT，校验账号与有效期，原生只看到 exec SecretRef；SQLite builtin apiKey 保持为空。轮换触发 secrets.reload，logout/到期停止相关访问并清理派生快照。

同认证会话续期直接同步凭据，不先等待目录发现。配置协调器持有未确认重载回执，文件未变化不能结清；
同实例临时失败先限次重试 `secrets.reload`。内置账号同步未确认时保留 Gateway 与确认待办，
用户停止、认证会话或进程/生命周期替换会阻断旧操作。具体超时、退避和确认规则见认证专题。

凭据解析成功与服务端 Team 授权成功也不同。模型发现、连接测试和真正请求的错误需分别报告。二进制包装不等于抵御同用户逆向的密钥保险库，详细链路见[认证专题](../features/account/authentication-builtin-model-lifecycle.md)。

## 6. 发送、原生事件与产品回执

Adapter 接收产品会话身份，准备原生 session、模型和权限，再提交 chat 请求并绑定原生 run。用户后续直接聊天发送也需要先完成同样的产品准备。

应用重启留下的 checkpoint 在下一次用户输入前，通过当前原生 `sessions.describe`
确认本会话及后代活动，不依赖全部历史目录的分页快照。原生确认主会话空闲、只有子任务仍活动，
普通桌面输入沿用权限准备、运行登记和原生发送入口。仅有子任务活动时，原 checkpoint 保留原状，
当前输入登记自己的新运行。原生明确缺席的旧会话、读取失败、
身份或连接代次变化仍拒绝新输入；本地未确认执行、停止和恢复边界保持。该只读准入不能
生成上一轮终态，原有未知运行恢复与整轮结算仍走各自的精确证据及目录复核流程。

定点读取默认只做准入观察：发现本地 unknown、disconnected 或进行中的恢复时立即返回未知，
不启动或等待断连对账，不发送 `agent.wait` 或取消请求，不清除原围栏。发送、工作目录
变更及插件注册使用这个默认行为。复制和分支由 Gateway 的原生历史创建接口准入。
单项界面状态刷新由 Main 显式设置内部的
`reconcileDisconnected: true`，允许先按原 run 身份执行断连恢复，再重新核对当前活动；
Renderer 参数不能覆盖这个内部选择。恢复未取得精确结算证据时仍保留未知，恢复成功后由
后续操作重新准入，不自动重放先前失败的输入。批量／非定点状态查询沿用既有恢复流程。
主运行状态只附带 Main 已准入的当前运行 ID。原生活动列表也可包含共享会话 key 的旧运行
或直接派生的子任务，只用来投影活动。状态刷新可核对同一运行，或在已结束回执之后为
已准入的新运行补建回执。已有开放回执的运行身份由发送确认与精确恢复流程更新。
子任务和调度活动可保留与当前已确认回执一致的运行身份。
普通聊天已有确切的未知发送回执时，Main 可以为用户新输入授权原生 followup，随后按原身份继续
核对旧请求。授权读取核对会话、工作区、权限与取消状态。原生 Yield 确认接收后，同一已绑定且仍在运行的
回执继续满足授权条件。Gateway 按各自的请求 ID 处理输入。

原生 `sessions.create` 的成功响应先于异步 `sessions.changed` 通知。准备后的定点读取
可能与这条迟到通知交错；不能将第一次读到的空闲结果直接用于准入。仅当产品身份、
客户端及连接代次均未变化、没有本地未知执行/恢复/压缩时，允许丢弃被通知淘汰的
结果，再精确只读一次同 key。重读固定首读的物理 SID 与 lifecycle revision 的
字段省略/null/字符串三态，
仍有通知失效、换代、缺行、错误或身份冲突时返回未知；忙碌仍拒绝发送。
该重读不重新执行准备、创建、注册或发送，也不回退到全局目录。未知原因日志记录
准入原因、会话身份和本地状态元数据，不记录提示词或原生响应正文。
定点读取最终返回未知时，单行告警写明原因并记录实际发起的 `sessions.describe` 次数；只读重查成功时无需告警。
同一会话、同一原因和相同本地标志在 30 秒内只记录一次，确认状态后清除该会话的限流记录。
`unconfirmed-custody` 记录 Main 是否保留待对账状态、对账是否在途及是否仍跟踪待确认运行。
待对账也可由结果未确认的提交触发，不能据此认定 Gateway 此刻断线或任务已失败。

Goal 重放核对、会话用量和标题身份也使用同一目标的 `sessions.describe`，不再搜索目录
后拼接另一时刻的活动事实。原生省略 `activeRunIds` 不等于空数组；已接纳的 Goal 输入
若无法核对当前 run，保留原执行及未知回执，不清成空闲或重新发送。标题查询只读且有界，
源身份或连接代次改变即丢弃结果；这些点查不替代后台恢复或侧栏目录本身的职责。

Main 从 Gateway 会话目录发现模型经原生 `sessions_spawn` 创建的可见子会话。原生会话变更通知触发内部映射发现。接入以 Gateway 的创建来源、可见会话身份及同一助手的受管父会话为依据，经原生详情核对后持久绑定原生 session key。子智能体详情使用该映射续聊，主会话列表只投影独立会话。

继续已绑定的会话时，Adapter 用 `sessions.describe` 核对原生会话身份和实际目录（`sessionRoot`、`spawnedCwd` 或 `spawnedWorkspaceDir`）。存在 Worktree 时还核对检出元数据。普通聊天的发送和历史读取复用同一个原生 key。

设置页 Worktree 面板调用 `worktrees.list/restore/remove/gc` 管理原生登记的记录，不能管理模型通过 shell 自建的普通 Git worktree。

原生 `worktrees.gc` 先返回后台任务回执。Main 在同一 Gateway 代次内仅按原任务 ID 观察，`completed` 才报告完成；断线或超时保留未知结果，不能重新提交替代清理。完整行为与验证边界见[Worktree](../features/workspace/worktree.md#恢复删除与清理)。

原生绑定的权限变化通过 `sessions.patch` 同步，核对 `expectedSessionId`、`expectedPermissionMode` 及原生提供的 `expectedLifecycleRevision`。回执须确认同一会话、权限和实际目录，Worktree 会话还须确认同一检出。采用子会话时保留原生 guarded/workspace/full 模式，未声明模式时使用 ask。事件通过持久原生 key 关联会话。原生事件携带旧委派归属时，续聊终态仍须匹配当前连接已准备的会话身份和产品提交记录中的原生运行 ID。

原生绑定的会话使用已确认的原生工作目录，复制和分叉入口暂不开放，删除须单独确认原生回执。Worktree 检出移除保护读取完整会话目录，引用范围包括检出内的子目录。删除所属 Worktree 会话前须处理引用该检出的其他会话；普通工作目录可以由多个会话共用。

设置中的 `showWorktreeCheckbox` 默认关闭，仅控制新会话输入框右上角的 Worktree 选项是否显示。显示后每次新会话默认不勾选，既有会话和侧边提问不提供该选项。勾选时 Main 先绑定产品会话的原生 key，再调用无初始消息的 `sessions.create(worktree: true)`，校验原生权限、检出身份与实际目录后更新产品 `cwd`，最后才提交首轮消息。创建结果不确定时保留原生绑定与错误状态，避免重新分配目录；准备过程中取消不会发送首轮消息，创建完成后使用原生会话删除接口回收；只有明确的删除回执才能移除产品记录，清理失败时保留检查入口。明确的创建失败经原生查询确认会话不存在后移除产品记录。

Worktree 设置页同时接入 Gateway 全局 `worktreeRoot` / `worktreeAcceleration`。Main 通过原生 `config.get` 读取并仅投影目录、加速、配置版本和应用状态；保存通过与应用配置同步共享的排他队列及带 `baseHash` 的 `config.patch`，回读核对结果。超时/断线不重试写入，配置版本冲突要求重新读取。完整、无模型与认证配置同步保留这两项原生设置。目录变更和加速开关只影响新分配，已登记目录、快照和恢复路径保持原生所有权；页面显示默认目录与固定 `openclaw/<名称>` 分支规则，不将全局目录解释为项目同级布局。

桌面主聊天的原生 WS 文本流由 Renderer 消费；Adapter 将该链路的运行状态、交互、审批、Goal 和会话变化映射为产品事件。Chrome 与外部 app-server adapter 另行消费认证流与原生历史，生成请求／连接内的协议投影，不建立第二份 transcript。wire validator 使用目标运行时的 Gateway 响应契约，复用 `wire/` 的共享解析器。无效或缺失的身份、状态与回执须由原生接口补证。

网络超时可能发生在原生接收之后。run receipt 需要保留未知状态并查询原生事实；无条件重发将造成重复工具副作用。工具错误不必然是运行终态，late terminal 也不能结束新的 generation。

### 工具调用格式纠正

OpenClaw 先在 Completions producer 校验完整参数 JSON，再在 Agent 工具层校验 schema。
原生 schema 参数拒绝生成工具错误结果，并在同一 Agent loop 中交给模型纠正；JSON
解析或对象形状拒绝原本移除整批调用并返回 provider error，因此不会进入该循环。
029 扩展这条原生循环：只对初始候选、完整响应、整批零派发的格式拒绝提供有界的
附加生成。schema、未知工具及执行异常继续使用各自原生处理，不重放用户输入或工具。

Runtime Services 的 facts/policy 维护内容无关的诊断和纯策略；loop 模块维护精确 Agent
对象上的私有 WeakMap 接线。原生 run owner 持有共享计数与总 run budget，通过明确的
runParams → attemptParams → 当前 Agent → AgentLoopConfig 传递能力，finally 卸载。
不新增插件公开恢复 API、执行 RPC、全局 run 注册表、历史缓存或数据库 schema。

streamAgentResponse 在提交终态之前，只对实际完成响应及当前响应内三个零计数
（已执行调用、已提交片段、执行批次）询问恢复能力。原始 SDK 失败、响应身份和 usage
保持原样；core 仅提交 stop/endTurn:false 的不可执行副本，并返回显式校验反馈。

runLoop 先执行原生 prepareNextTurn、shouldStopAfterTurn、steering 与取消检查，再将
反馈作为插件自有的隐藏 custom 消息提交，由原生 generic custom 投影进入模型请求。
不使用需要 prompt retention 的 runtime-context 载体。停止钩子拒绝
续跑时由原生失败通道报告原因，不能把待纠正的副本当作任务成功。

同一 loop 保留此前工具结果及嵌套执行所有权，无需退出 attempt、重建历史或额外读取
嵌套回执。坏 JSON 的整批调用（包括合法兄弟）均未执行；原生 schema 拒绝不保证
整批原子性，合法兄弟可执行，后续请求保留其真实结果。未完成流、其它 provider
诊断、refusal、异步片段已提交、取消或模型变更均不借此取得纠正机会。没有恢复能力
或不符合当前响应零计数时，原生早期 abort fence 保持不变。

#### 纠正预算和禁止重放

格式预算只计 JSON/对象格式纠正，独立于通用错误重试。设置保存后，Main 将 `toolCallRecovery.maxRetries`
投影为 Runtime Services 的 `toolCallRecoveryMaxRetries`。原生运行启动时读取一次，默认 5，允许 0–10。
设为 0 时，已确证的格式拒绝直接走失败结算。该预算跨 loop/compaction/attempt 共享，并消费原有总 run budget，
成功调用工具不清零。接管后不允许 outer-attempt 的 empty-error、模型 fallback
或 text-only 补全另给一组机会。后续断连、503、超时与取消沿真实原生失败及结算通道
结束；主聊天与 subagent 共用接线，Swarm 不新增节点重试。

已接管结果在既有 meta.modelFallbackStopReason 使用 tool_call_format_recovery，
保留已有原因和精确 executionSettled 终态。答案仍受 before_agent_finalize 约束；
撤回草稿不得重新交付或再请求补全。无正文/thinking-only 不要求 text phase；有正文
则仍须逐块确认为 commentary，已显示过程说明按原生身份保留一份。

普通 managed Completions 即使没有结构化 reasoning 字段，也保留原生在工具前已创建的
临时 commentary 签名，前提是当前响应具有唯一、完整、整批零派发的格式拒绝回执。
该保留发生在 producer 原有清理边界，不给其它文字补签名；工具后的未标记文字、显式
最终正文、断流及其它诊断仍沿原有检查结束。direct provider 的外层错误清理保持原样。
这组私有签名在公开插件观察点前已被清理，宿主及 Runtime Services 的公开 API 无法
恢复其原始归属，因此由现有 029 精确接入，不扩大策略授权或添加新的恢复入口。

同一条原生拒绝 diagnostic 携带有界格式反馈；Runtime Services 只从当前 completed
observation 的唯一拒绝记录读取版本 1 白名单。反馈包含同批调用总数、失败调用序号、
固定错误类别、参数 UTF-16 长度及能可靠取得的真实位置，不包含工具名、参数原文、
异常消息或结构预览。分类使用原拒绝点的同步 validator 验证一次性 dummy，不修改或
执行原调用；潜在大整数预处理时省略细因和位置，预算之外的调用不被指认为失败。

提示明确整批均未派发、合法兄弟也须重新评估，以及此前已完成结果继续有效。
反馈缺失或非法时保留原有通用提示，不改变准入、排除、次数或终态；主聊天与原生
subagent 共用这条接线，不增加 Swarm 节点重试。尚无目标内网模型的配对实验结果
证明纠正率提高；诊断正确、反馈实际送达和模型纠正成功须分别判断。

已接管格式纠正链的普通失败，由原生 dispatch 在发布等待回执前调用 Runtime Services
纯投影，复用当前结果所有者已经脱敏的终态原因。只输出 JSON 编码后不超过 2 KiB 的
用户摘要，不复制原生私有 symbol、供应商正文或裸 meta.error；不创建错误缓存或第二
运行登记表。当前取消、超时和隐私会话继续优先，普通未接管失败沿用原生协议。
投影只修改失败 summary，不改变状态、结算、历史、dedupe 顺序和执行次数。

实际安排纠正后由原生发布 lifecycle progress：`stage: retrying`、
`reason: tool_call_format`、实际 `retryAttempt` 和该运行的 `maxRetries`。
聊天仅作有界投影，阶段变化清理旧次数；整轮结果仍须精确匹配的
`executionSettled: true` 终态。历史冻结记录由 Git 追溯；真实模型的 schema→坏 JSON
混合路径、重连和远端安装版尚未完成验收，局部模拟测试不代表整套能力已验收。

## 7. Goal 与子任务不重造执行器

Goal coordinator 在原生目标仍 active 时协调续跑，保存产品 phase 和等待投影。六种原生 Goal status 原样保留。用户操作使用 goalId fence，停止 latch 和等待交互阻止后台抢跑。用户输入开始准备时立即退休旧异步决策；同会话 lane 的迟到 finally 不能释放新决策。

权限准备后重新核对 Goal 与原生会话实例，backend 续跑携带 sessionId/lifecycleRevision
约束。发送结果不明确时保留原运行跟踪，只按精确 agent.wait 回执恢复；不得换新 ID 重发。
自动后继的最终准入由原生现有生命周期锁和会话 writer 仲裁，检查精确结算前驱、Goal、
排队输入与子任务回交 owner；接纳回执与累计次数在同一原生事务提交。Main 显示 Waiting
不等于主 run 正在执行，原生变更触发同连接代次内重新核对。

Goal 事件独立核对原生会话、run 与原生序列，连接回调核对当前 client 和 Main 连接代次，
并保留 chat final 后的合法迟到事件；不要求原生刻意省略的内部 lifecycleGeneration。
结构化操作的回执异常与过期不能当作未提交；完整契约及保留的暂停恢复补丁见
[Goal 模式](../features/execution/goal-mode.md)。

自动后继成功完成 Goal 后，Runtime Services 的公开工具结果中间件通过本注册绑定的
Gateway 只读核对 `sessions.describe.goalContinuation.lastAccepted` 与当前精确会话、
运行及 Goal，统一完成结果的后续答复指导。`finish_goal_turn` 的工厂只在公开最新元数据
确认当前精确会话有 active Goal 时提供工具；普通会话和已完成 Goal 的新回合不提供。
已有交付且无新成果时，模型在完成更新后
直接单独调用 `finish_goal_turn({ goalId, reply: "none" })`；只有同一中间件用原生当前 run
上下文再次核对成功，才为这个显式结束调用返回公开 `terminate` 标志，避免 backend
必答契约在 `NO_REPLY` 后强制补全并重发正文。`update_goal` 自身不被自动终止，仍可
继续交付新成果。Tool Search 先在目标结果应用原生中间件，再将 `update_goal` 结果投影给模型。
`finish_goal_turn` 在 Tool Search 或 Code Mode 启用时仍是顶层工具。整轮结算仍以原生事件为准。


子任务查询分页读取 `sessions.list({ archived:'all', rowMode:'compact' })`。普通子任务使用 `spawnedBy`。带有受信创建来源的可见子会话使用持久 `parentSessionKey` 组织详情导航，使其在控制关系到期后仍可打开。列表按原生 ACP 会话命名空间识别 ACP 委派。聊天卡片通过 `sessions.describe` 精确读取已知子会话，并核对直接父级、原生会话 ID 和当前连接。完整详情可识别普通会话键上 Gateway 明确投影的 ACPX 绑定。OpenClaw 的原生会话投影拥有委派执行与控制归属。

浏览列表校验分页和会话键，可选模型展示字段异常时省略该字段。对当前认证连接上可确认的插件重载或会话数据准备拒绝，浏览读取最多重试两次，共用 10 秒恢复预算。根列表重试从第一页开始，并在刷新代次变化时停止旧读取。界面根据连接、超时、引擎拒绝或数据异常等原因提供提示。

原生仍负责 admission、队列、required-child join 与完成通知。平级协作发送使用原生 sessions_send，产品只负责任务范围和回执。SubAgent 与平级协作有独立生命周期；上游 `agents team create` 是角色预设与原生委派配置，不能直接替代产品 room。跨助手原生委派须同时设计目标授权与助手创建、禁用、软删除的同步；当前不自动将受管 roster 扩展为 `subagents.allowAgents`。

普通主会话通过 `sessions_spawn(runtime:'acp')` 创建子会话时，即使不启用嵌套
admission 检查，也必须在启动前的原生会话写入中保存深度、角色与控制范围，连同原有
父会话、完成接收者和继承工具策略构成完整身份。深度为 1，角色和控制范围使用原生
能力计算；这不额外启用并发配额、目标策略或同步存储读取。完成回传继续要求精确的
私有 handoff 与持久身份相互匹配；缺失或不匹配时保持工具禁用，不能根据通知正文
或父子导航关系补授权。既有缺失身份的历史子会话不自动修补或重放。

展示保留原生 queued、running、done、failed、interrupted、killed、timeout 的区别；interrupted 在产品中显示为已停止。缺少终态证据不能显示成功。详情核对精确原生 session key，再使用同一会话投影中的累计 usage/runtime、activeRunIds 和 lastRunId；新活动运行清除旧终态时间与错误。主模型结束或 UI busy 消失不证明 required child 已被父运行消费。结果不确定时先查原生会话与运行身份，不能重发整个子任务；它可能已经产生文件、网络或 spawn 副作用。

### 执行观测与结果投递

原生接收者按已确认的投递状态结算批次。无需续跑的已交付批次先结清，再处理仍需等待后代的批次。仍需续跑时，已交付的普通结果只引用其运行 ID，保留未交付和重启中断后需要核对的结果。显式 `sessions_yield` 保留续跑资格，批次成员和身份由原生结算流程核对。当前版本采用原生结算流程，见[补丁 042 退役依据](../../scripts/patches/v2026.12.10/README.md#已退役的能力)。

结算续轮按 OpenClaw 的规则将已交付子任务结果放入模型上下文。确证空响应由[模型请求级恢复](../features/execution/automatic-error-retry.md#模型请求级响应恢复)重发当前请求，沿用该请求已有的工具和子任务结果。

当前原生会话投影提供生命周期、耗时、运行身份与累计用量；旧任务摘要中的 execution、deliveryStatus 和 diffStat 已不属于此读取契约，界面不伪造等待原因、交付状态或变更统计。结果交付仍由原生执行系统管理，执行结束不意味着父任务已消费结果。完整读取替换成员集合，包括确认无子任务时的空列表。分页或校验失败向界面返回刷新失败，界面保留当前会话上一次成功读取的列表并提供重试。短时状态缓存只保存完整读取，按 Gateway 连接代次及刷新代次隔离。

委派取消必须经过产品会话与原生 `spawnedBy` 控制树归属核对，最多沿 64 层父身份查询并检测循环。已核验后调用 `sessions.abort({ key, clearQueued: true })`。可见子会话的续聊核对产品映射、受信创建关系、物理会话 ID 和当前连接，通过普通权限准备与发送流程准入。原生未明确确认或连接中断时保留失败语义，不自动重新 spawn 或重跑工具。上游已移除的结果重投递/忽略按钮同步退役。

嵌套浏览按需请求单层，每页 50 条；多层导航保留稳定原生 session key，游标绑定父层 keys 与 offset。根任务 `getSubTaskStatus` 轮询仍分页遍历全部直接子会话；原生单次投影已包含状态与用量，无需逐条 tasks.get 或二次生命周期拼接。大型历史根列表仍有完整扫描成本。子树浏览和精确操作不创建第二套调度器。

插件的独立调度、容量及执行规则由包内文档维护，宿主只提供通用准入与原生执行接口。见[插件索引](../plugins/README.md)。

### 原生批量子任务容量

运行时设置将 Swarm 与普通 SubAgent 容量分开保存，并通过 ConfigSync 投影到原生 `tools.swarm`。当前受管项是 `enabled`、`maxConcurrent`、`maxChildrenPerGroup`、`maxTotalPerGroup`；缺少新字段的旧设置采用默认值 true、8、50、200。应用校验范围分别为组并发 1–64、组内存活子任务 1–200、组内累计子任务 1–1000；这些是应用设置的可选范围，不是原生硬上限。配置合并保留未受管的原生 Swarm 字段，常规保存、最小配置与认证切换使用一致投影。

这些设置控制原生批量委派容量，不属于插件工作流调度，也不创建助手档案或协作房间。collector 聚合仍由原生执行系统拥有。

## 8. 重启与恢复

Manager 将配置触发的重启排在正在进行的启动之后，不能先停止再复用旧启动 Promise。对外的 `startGateway` 等待已排队重启的最终结果，交互恢复与扩展读取不会收到中间的 stopped 状态；重启内部使用独立的单次启动操作，避免等待自身。等待期间的显式停止取消后续排队启动。

同一 Electron 进程内重启 Gateway 与完整应用重新启动，普通主会话都使用原生 durable recovery，允许未完成任务自动续跑。原生恢复决定是否继续、观察已有 owner 或报告受阻；Main 不另行重放输入，也不把恢复尝试失败当作整轮执行已终结。已撤除实现旧宿主退休策略的 005 补丁，生成运行时必须从锁定的 pristine 包重建。

产品恢复再分别核对 session/runtime、run receipt、Goal、待答问题和协作投递。Goal 的产品自动续轮仍保留本次应用激活边界，用户 Stop 与待答状态不能被普通会话原生恢复策略覆盖。queued 正文不存在时不能从投递元数据伪造消息。

## 9. 网络与日志

Gateway 环境由 Manager 按 generation 构造，包含系统 CA、依赖工具与受控出站代理。仅显式 opt-in 的 one-shot CLI 使用该代理环境。Manager 将环境传给对应的子进程。

embedding host 关闭 Bonjour、shell snapshot、自重生和非产品 channel；不要开启没有配套工具资源的全局 offline 假设。摘要日志会压缩高频消息，完整事件诊断必须对照原生 JSON 日志，见[日志排障](../development.md)。

## 10. Code Mode 工具编排

运行设置中的 Code Mode 是原生 OpenClaw 工具编排能力，保存于现有
`agentRuntimeSettings:v1` 配置记录的 `codeMode.mode`，取值为 `off / auto / on`。
新配置默认 `off`，已保存的 v1 设置须符合完整当前结构，不再逐字段升级旧对象。界面保留
“自动（待模型支持）”但禁止选择；已有显式 `auto` 值保留并如实显示，可改选开启或关闭。

配置同步在完整配置、无模型配置、
登录与退出路径中映射到 `tools.codeMode.enabled = false / "auto" / true`，并选择
`executor: "quickjs"`。原生超时、输出、并发等其他 Code Mode 参数保留。

`auto` 由实际模型目录的 `compat.codeMode` 能力标记决定，不根据模型名称自行猜测。
应用投影的自定义模型可能没有该标记，因此自动模式不保证启用；需要验证这些模型时可
选择开启。该设置控制嵌入式 OpenClaw 运行时，不控制外部 ACP 或 provider-native harness。
本期界面管理全局启用方式，不提供逐模型覆盖编辑器；原生覆盖优先级由 OpenClaw 判定，
认证范围同步保留已有 agent/model 覆盖。普通完整同步仍按应用的托管模型与助手配置重建，
不能把手改生成配置当作持久的逐模型设置入口。

模型生成的 JavaScript、工具目录/MCP 发现、结果暂存、`exec / wait`、取消及失败恢复
均由 OpenClaw 管理；Main 不增加执行器或结果缓存。QuickJS 插件的显式禁用仍受尊重，
执行器缺失或被禁用时原生运行失败，不自动降级到 Node VM。内部工具调用继续经过
Gateway 权限、审批及 hooks；QuickJS 隔离本身不授予额外工具权限。

可运行 `node scripts/test/openclaw/verify-code-mode-runtime.mjs [runtime-directory]`，只读检查
打包产物的 worker、WASM、文本编码模块，并实际验证执行、等待恢复、失败与取消。
该检查无需模型凭据，不替代真实模型/MCP/审批端到端验证。

### 已安装技能发现与会话中间结果

原生 `skills_search` / `skills_read` 分别搜索有效的已安装技能和读取完整说明。
提示词目录因预算省略技能时仍可搜索；禁用或禁止模型调用的技能不进入有效目录。
有读取权限时搜索可使用有界正文，撤销读取权限后只保留元数据搜索；读取技能不授予
执行技能所需工具的权限。Code Mode 使用同一目录的 `skills.search` / `skills.read`，
Main 不建立第二份技能索引。

交互式 Code Mode 的 `await store(key, value)` / `await load(key)` 可跨 cell、后续
回复及 Gateway 重启复用当前原生会话中的小型 JSON 值；普通 JavaScript 变量和
`results.save` 的当轮引用没有这一持久化语义。只有完成的 cell 提交缓冲写入，失败或
取消的未完成 cell 不提交。单值上限 256 KiB、当前值总量上限 1 MiB；覆盖或删除不会
抹除原生历史中的旧版本。此能力沿用 Code Mode 开关，没有独立的产品存储开关。

`node scripts/test/openclaw/verify-native-skill-state-runtime.mjs [runtime-directory]` 使用隔离
Gateway、本机合成模型和与产品相同的 `stateDir/skills` 导入位置，检查上述发现、
读取权限、跨轮/重启持久化、会话隔离及失败/取消行为。它通过正常聊天执行入口和
精确 `executionSettled` 终态核对，不读取用户 transcript；合成模型不证明真实模型会
主动选择技能或正确编排 Code Mode，也不替代 MXC 实机验收。

## 11. 最终 system prompt 替换

Main 在 `runtime/systemPromptReplacementRegistry.ts` 注册内置规则，先规范化换行，
再依序处理最终 system prompt。规则与自定义条目一起写入
`openclaw/state/system-prompt-replacements.json`。补丁 002 在模型相关提示词组装完成后、
provider dispatch 前调用应用维护的 `runtime/native-support/final-system-prompt.mjs`。
它只接收最终 system prompt。下一次嵌入式执行尝试组装初始提示时读取当前规则。
内置 ID 优先于同名持久化条目；自定义规则随后执行，最多 100 条。

### 内置规则的精确匹配范围

当前内置规则移除上游默认的公开 Docs、Source 和 Support 链接，并去掉本地 Docs 路径的公开镜像后缀。
Documentation 段指引助手核对原生 `Docs` 路径，确认指向随包运行时文档后读取该路径下的 `desktop/index.md`。原生决定项目文档优先级与沙箱可读路径。原生 `session_status` 检查、`openclaw status` 诊断和本地 Docs/Source 路径继续可用。打包来源与验收见[随包 Agent 文档](runtime-documentation.md)。

`Care`、`Authorized Senders`、`Control UI Side Chat` 和 `OpenClaw Control` 按原生标题及正文匹配，保留相邻的插件指导。
身份声明说明核心能力由 `PRODUCT_NAME` 开发，OpenClaw 提供运行时。

内置规则压缩原生的执行、续办、运行上下文、工具调用和消息交付说明，合并 WebChat 中重复的附件提示。
保留审批用法、交付指令、托管和外链边界。技能目录和工具 schema 由各自的原生能力与配置生成。

原生 Runtime 行位于可搬移标记中。Windows 本机的标准 WebChat 会话保留 `session`、可用时的
`repo`、`os`、`shell` 和当前 `model`。其中 `os` 写为 `Windows_NT`，具体版本和架构可按需查询。
有明确活动设备、使用其他渠道与能力或模板无法确认时，采用原生 Runtime 行。Chat Completions
兼容传输可在组装请求时把该行附在首条用户消息之后。

随应用打包的 Knowledge 在系统提示中提供简短的读写提示，详细流程按需读取技能。常驻 `Knowledge Index` 默认关闭，
记忆可通过工具按需读取。见 [Knowledge 记忆读取](../plugins/extensions/knowledge/memory.md)。
本地 Memory Wiki 的工具和技能提供查询说明。`Compiled Wiki Snapshot` 由原生配置控制，默认关闭。
见 [Memory Wiki 提示词](../plugins/extensions/memory-wiki/prompt.md)。

`Control UI Embed` 的现行单行说明允许查看器已准入的 HTTP(S) 网页，继续禁止本地文件和任意回环地址。
`Reasoning=stream` 的提示行可带原生推理命令说明，其他推理级别仍使用上游描述。

原生工作区提示推荐的 `.openclaw/tmp/` 替换为 `.${PRODUCT_NAME_LOWERCASE}/tmp/`，用于指导助手主动选择的临时文件路径。
本机命令的 `TMPDIR`、`TMP`、`TEMP` 由 OpenClaw 执行层设置，工作区可写时指向原生的 `.openclaw/tmp/`。

### 旧内置规则的退休

旧版的两条审批提示已退出原生提示词，现行审批提示继续随原生 `Tool Call Style` 提供。
WebChat 私聊说明由原生执行器放在当轮上下文，退出最终 system prompt 的品牌替换范围。
启动合并持久化规则时会丢弃这三个已发布的受管 ID，自定义规则保留原有顺序和 100 条上限。
002 的安装点在每次嵌入式尝试的初始提示组装。

Runtime Services 通过原生 `before_model_request` 钩子精简模型实际收到的
[WebChat 私聊上下文](../plugins/extensions/runtime-services/services.md#模型请求上下文)。

## 12. 记忆浏览与索引诊断

记忆页按用户所选助手读取其工作区 Markdown 资料，默认 `main`，不维护第二份记忆库。
选择切换使旧请求失效；助手禁用不隐藏其已有记忆，已删除助手不再作为新选择。
显式绝对工作区可离线浏览；用户目录、相对路径和隐式工作区通过原生
`agents.files.list` 取得实际路径，避免复制 OpenClaw 的默认身份和目录推导规则。
本地列表有界并发读取文件前缀。打开预览时核对实际路径与打开的文件身份，并从同一文件句柄读取正文。

“设置 → 模型 → 向量模型”保存记忆的默认向量模型。Main 将该选择投影到 OpenClaw 的原生记忆配置。
搜索经认证的 Gateway `memory.search` v2 返回当前助手和提供方的 `hits`、`coverage` 与 `warning`。
Main 核对助手与结果引用的提供方身份，保留会话、额外目录和其他提供方的检索片段。
只有 Memory Core 命中且路径通过工作区内规范记忆文件校验时才开放本地预览。
部分覆盖和读取失败保留各自的诊断。

概览可见时通过已连接的 Gateway 读取 `memory.status`，同一份文档结果只发起一次状态读取。
状态报告选定助手的提供方健康，Memory Core 内置后端通过 `details.legacy`
补充分块数与索引细节。面板根据 `vector.semanticAvailable`、FTS、索引身份和同步错误展示状态。
有效身份下的完整向量索引可以在服务未探测时单独报告。概览展示脱敏后的降级、不可用和具体索引异常诊断。

Knowledge 和 Memory Wiki 的桌面读面通过两个定型 IPC 使用现有 Gateway 连接。
Knowledge 的固定原生查询始终显式传入当前助手。列表和详情核对助手的私有库身份，
列表和检索翻页分别核对原生目录和索引快照，正文续读核对记录哈希。未初始化的库显示为空，读取失败单独反馈。
面板按用户操作读取列表和详情。正文续读只请求正文窗口，沿用本次阅读取得的证据、修订与关联记录。
Wiki 总览使用原生编译页面目录，搜索和详情固定在 Wiki 资料库，详情使用精确页路径和有界行窗口。
Wiki 正文中的站内 Markdown 链接只形成同一助手范围内的原生页面查找。证据、参考资料和正文跨度保留来源与有界预览信息。

Gateway 负责在线索引同步。强制重建的离线维护要求见[助手记忆](../features/assistants/profiles-and-subagents.md#记忆与历史)。
文档统计只统计 Markdown 文件，不等价于原生 SQLite 短期召回、整理信号或记忆条目数量。

计划任务的记忆总开关表示配置意愿，原生任务的 enabled 和调度记录表示任务状态。
启用总开关不覆盖原生暂停状态，插件 allow/deny/slot 限制仍生效。

## 13. 外部客户端执行

CLI `exec`、入站 ACP 和已实现的 app-server 子集共用 Main 原生准备/模型队列、执行预约及会话后端。Windows 控制台启动器只拥有 stdio，直接连接认证命名管道；POSIX 使用应用隔离桥。无需客户端专用开关或 task-token，`CODEX_HOME` 标记只用于身份，不能授权恢复。

外部执行和普通 Chrome 侧栏共用[自动重试规则与阶梯等待](../features/execution/automatic-error-retry.md)。各自的发送入口保留同一客户端请求或轮次，并核对每次原生运行的身份、结算与审批归属。一个已结算的失败仍可有应用侧续跑，发送结果未知时保留当前原生尝试的预约。

按连接实际能力，在准入前安装会话 MCP 租约和独占运行审批 owner，并固定原生 SID/incarnation。ACP 和启用客户端审批的 app-server 在 `agent` 调用中声明交互式 `webchat`（`deliver:false`）；普通 CLI 保持非交互审批。新协议使用 `source='cli'` 精确映射，旧来源仅作只读历史定位。Chrome 不使用这份外部映射，继续由 `source='chrome-extension'` 的产品会话和专属 Controller 管理发送。

### 输入、模型与原生发送边界

标准输入读取真实图片字节，校验类型及大小后交给原生附件通道。文本合并成单个 message，图片保持彼此顺序；live 用户 Item 与历史按这个原生归一化形状呈现，不承诺文本与图片的任意交错。客户端可使用的 data URL、受限远程地址和工作区 localImage 由所属入口的显式能力决定：通用本机客户端可读取真实工作区内的文件，Chrome 不接纳客户端本地路径。音频、文件 ID 和未配置的远程抓取能力明确拒绝，不插入描述图片的占位文字代替媒体。入口参数与资源限制见[统一 app-server](../features/external-clients/app-server.md)。

图片要求最终模型在真实目录中声明 image 输入；Chrome 对标准和既有 image 附件统一核验 requested／会话保存值／配置默认值。异步读取前后核对来源、原模型、目录、默认选择、客户端与连接代次，拒绝期间发生的替换；原生准备后再次核对，并在实际发送时固定模型与回读结果。能力缺失在模型、权限或运行计时变更前明确返回未发送；普通文档附件不要求视觉模型。发送前同会话的短期准备 token 防止两次并发提交互相覆盖 owner，它不授予原生执行权。

通用外部客户端的非空文本（可带图片）沿用 `agent`，提交 `expectedExistingSessionId` 和 `expectedExistingSessionLifecycleRevision`；纯图片没有伪造文本，使用允许空 message 的 `chat.send`。Chrome 聊天本来就使用 `chat.send`。后者提供显式 sessionId／权限检查，但没有 `agent` 的 lifecycle-revision 原子比较能力；宿主通过提交前后精确 key、物理 SID、revision、原生客户端／连接代次和当前 owner 检查保护边界，不能宣称两条路径具有相同的原子性。身份或 ACK 结果不确定时保留 unknown，不重发。外部纯图 ACK 的 run ID 与预期不符仍为 unknown；Chrome 只通过已验证 ACK 将实际原生 run 绑定到逻辑客户端 turn。

### 审批 owner 与撤回

已知原生 run 可直接安装精确 owner；原生实际 run 尚未确认时使用 prepared owner，审批先有界等待 ACK。只有 ACK 的实际 run、key、SID、revision、客户端与代次全部匹配时才展示，审批本身的 runId 不能成为认领证据。不匹配、到期或撤回均拒绝，原 owner 在精确结算前保留，避免转交桌面或另一连接批准。

命令一次授权、连接内精确指纹的 `acceptForSession` 与原生 bundle-mcp App 持久授权分别处理，不互相改名或放宽范围。只有原生 resolve 明确成功且身份仍当前时才登记会话指纹；结果未知不重试另一决定。Chrome 关闭或退订只撤回交互与 scope，不自动停止原生任务；显式 Cancel 先拒绝，再对本次发送方的精确 run 异步请求停止。选择矩阵和撤销范围维护在[会话权限](../features/execution/openclaw-permission-management.md#app-server-客户端审批)。

未盖章的非 lifecycle 进度通过有界 FIFO 等待，同连接的精确 session/incarnation 与 active-run 或 owning lifecycle-start 证明后才采用。匹配的整轮终态可界定更早进度，但执行结算不等待进度读取。

结果未知时持久预约继续保留。可见 final、Stop ACK 和连接替换均不证明执行结束；缺少可信 continuation 或带 scope 资源的替换连接不触发重放。只有经过身份复核的原生整轮中断终态才能返回 interrupted 协议结果，取消请求被接收本身不够。模型正常结束时原生终态也可携带 `stopReason: 'stop'`，此时仍按成功结算。完整客户端流程见[CLI / ACP](../features/external-clients/agent-cli.md)，通用协议见[app-server](../features/external-clients/app-server.md)。

### 已结算执行的长回复恢复

原生整轮终态的最终正文快照可能被截断。普通 `agent` 路径可使用同次发送的 final RPC，
也可通过当前认证 Gateway 的 `agent.wait` 获取该运行经历史权限校验的完整输出。
补齐时核对原运行、key、SID、revision、所用客户端与连接代次，且正文按原生裁剪规则投影后
必须与终态快照一致。纯图 `chat.send` 路径通过认证 Gateway 的完整历史补齐，只接受唯一精确
run stamp 的 `final_answer`，并合并同一消息的多个文本 block。

不选取“最新回复”，不使用 commentary 或混合 run stamp，不保留 Main 正文缓存。缺少唯一完整最终消息、身份变化、读失败或不匹配时只报告输出无法完整恢复；已经证明的执行结算仍保留，不改写成执行失败，也不再次发送模型请求。

### 原生 registry 发布边界

当前锁定运行时的运行记录是不可变 postimage。产品 owned-run 元数据通过原生 `mutateSubagentRuns` 事务发布，保持物理 owner/generation、sessionId、epoch、revision 和提交回执核对；不直接修改已发布记录，也不调用已移除的持久化 API。取消、终态与清理继续依赖同一原生 owner；相同 runId 的新 owner 不继承旧回执。未知提交不启动第二次执行。

## 14. 可选插件执行

插件通过原生公开 API 管理业务执行；产品宿主只持有通用准入、Native 注册关联和清理围栏。业务协议见[插件索引](../plugins/README.md)，Core 不重建插件调度器。

## 15. 分层定位与验证

运行诊断在 Adapter 的原始 Gateway 事件入口旁路采集安全字段，先保留身份再让执行 owner 清理 active turn；迟到终态可以补充诊断，但不能重新激活执行。只有 `executionSettled: true` 的 lifecycle end/error 确认整轮结果，attempt finishing 和 chat final 另行解释。停止请求保留显式用户来源，连接清理前保存活动运行快照；诊断监听失败与执行隔离。

诊断查询只使用 `getGatewayClient()` 返回的已连接客户端，不能走会自动启动运行时的 `requestGateway()`。可选 `diagnostics.stability` 仅提取全局数量与丢失计数，不能归因为某轮故障。不发送 `/diagnostics` 或调用反馈上传。

用户打开、切换运行或刷新诊断时自动采集日志，也可单独重试；采集期间禁止导出半成品。日志采集使用同一已连接客户端的 `logs.tail`，由原生端选择正确日志源；不使用 stdout 中的路径执行本地文件读取。Main 对本软件 Main/Cowork、运行服务输出及原生结构化 `logs.tail.file` 确认的文件逐块完整扫描、关联及闭合值投影。默认原生日文件枚举同目录同命名族，自定义来源仅扫描精确文件；文件扫描不受预览条数、尾部字节或总耗时限制。

每来源完成状态、解析缺口、全部匹配类别计数和预览省略数独立记录；单次 I/O 超时、取消和源文件变化不得标为扫描完成。日志只作为提示证据，不参与权威终态分类；采集生成新快照，导出与界面预览一致。来源不可用、截断和省略均保留在包内，离线不会启动运行时。

| 层   | 典型故障                            | 证据                                     |
| ---- | ----------------------------------- | ---------------------------------------- |
| 资源 | 入口或二进制缺失、freeze 不匹配     | runtime manifest、安装/构建输出          |
| 进程 | 端口占用、启动退出、健康超时        | Manager phase 与 Gateway 启动日志        |
| 配置 | 原生回读不一致、suspend/reload 失败 | ConfigSyncService 结果                   |
| 认证 | JWT 过期、模型不可用、Team 拒绝     | 脱敏模型诊断                             |
| 会话 | mode/root 不收敛、身份失效          | session prepare 与原生 describe          |
| 显示 | 原生有事件但 UI 缺失                | controller generation、history reconcile |

回归入口为 Manager/ConfigSyncService 测试、Adapter 各领域测试、wire validator 测试及 `tests/openclaw/runtime/`。版本升级必须验证 pristine contracts 与最终打包产物，不能用旁边的 OpenClaw 开发副本代替。

定点准入与状态恢复分别由 `runtimeSessionStatus.targeted.test.ts`、
`sessions.sendAdmission.test.ts`、`sessions.targetedEventRetry.test.ts` 和 `sessions.test.ts`
验证，覆盖默认零对账／零原生请求、进行中恢复围栏、取消的未知发送、Main 独占恢复选项，
以及显式状态刷新仍能恢复但不凭空闲结算。真实断连整轮回执与 Goal 恢复继续由 Adapter
connection/goals 测试覆盖；这些模拟回归不替代原生产环境端到端验收。
