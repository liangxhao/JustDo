# v2026.12.6 逐模块接口审计

应用基线为 `0e3e8407b`，上游基线为 `v2026.10.7`（`157d8c2bc3ea2fa183afdc11088e69690bf8e64e`），
目标为 `v2026.12.6`（`d2bdde99bd3e4ff2907e70c001901982f83492ce`）。
对照本地目标源码、`CHANGELOG/2026.12.6.md` 和目标 npm tarball。验证区分原生文件检查、
应用聚焦测试、冻结运行包与最终 Windows x64 安装版。完整运行清单见[验证记录](validation.md)。

## 已取得的证据

- 目标原包的启动数据库合同通过原生导出绑定与文件 SHA-256 校验，合同摘要为
  `7db4917cdcb8205777f4702db3c3f89f5352125516efe829f3d81a9dece7caae`。
- 使用归档 v2026.10.7 的实际 SQLite owner 在隔离目录建立 shared 20 和 agent 25，
  通过原生会话接口写入一条合成助手记录，正常关闭后用只读连接确认源代际。该样本用于验证跳版本升级。
  目标 Doctor 只读预检将样本识别为 shared 20→42、agent 25→45，未报告未知或拒绝的 owner。
  使用已校验的 Windows x64 Gateway 构建（bundle SHA-256 `f5ef663fb3e0950a115f511dfb8f164ee35027705f6ee2fbd5584b1085600e47`），
  应用维护入口完成升级、保留源代际备份和配置字节，通过只读复查和规范准备，并确认各子进程已关闭。
  单独启动的目标原生会话读者回读了原助手记录。完整移库和安装版验收见[验证记录](validation.md)。
  更新后的原生探针从固定上游 Git 对象读取并校验 agent 22、24 的历史 SQL 样本字节。
- 运行 14 个宿主和聊天聚焦测试文件，共 606 项通过。包括数据库维护子进程、移库与控制器、
  配置同步、退出与热更新、Gateway 启动、冷归档策略、Workshop 服务、重试匹配、历史 wire 及聊天进度。
  Workshop UI 首次导入受依赖复制影响，随后用 worktree 默认 Vitest 配置单独复跑，12 项通过。
- `npm run plugins:app:typecheck` 使用目标 npm 原包的 `dist/plugin-sdk` 通过。Team 群聊执行的
  11 项聚焦测试通过，路由解析使用发布包中的原生函数，模型解析和 Gateway 请求使用替身。
- `management-protocol-native.test.ts` 使用本地目标源码执行 20 项通过，覆盖 Workshop 注册权限、
  退役 RPC、管理请求的原生 schema 和生命周期诊断。会话活动投影与工作区准备的原生源码合同共 7 项通过。
  MCP 元数据及同名归属冲突的四项宿主测试通过。
- Goal 点读的两项源码合同通过，覆盖控制器 owner、未结算的终态持久化及原生 `sessions.describe` 的 `activeRunIds`。
  旧版 `recoverStore` 的四项行为测试使用归档 v2026.10.7 包复验。目标改用 `persistRunningSessionsForRestart`、
  `prepareAgentRestartRecovery` 和 `resumeMarkedSessions`。产物检查覆盖 Stop/重启边界，目标 Gateway 内原请求人、
  工作区和未知结果的组合恢复仍需专门运行。
- 目标的原生配置校验器接受类型化 SecretRef 与运行时已解析的值，拒绝直接写入明文的配置样本。
- Goal 条件接纳经独立审查和辅助函数验证，覆盖同代际成功、物理会话错误、代际变化、接纳回执重放、
  存在原生交接及纯空终态。完整 RPC、子代理及模型返回仍需使用冻结运行包验证。
- 最终系统提示词和子任务模型清单补丁分别通过确切目标原包转换、幂等、实际 esbuild 产物验证。
- 项目技能冲突探针使用目标的 `refreshSkillsDiscovery` 等待 Worker 发布。已在预备运行包验证项目 A/B 的优先级、
  禁用胜出版本时的行为、沙盒连同支持文件的复制和删除后的逐层回退。
- 预备运行包的工作区准备诊断使用实际 Main loader 和原生响应相关性 owner，检查预读待定后恢复、未相关错误和创建发出后不重放。
  原生 Worktree 维护诊断使用隔离临时目录和受控调度、清理操作，验证同任务排队、运行、完成和失败回执。
- Windows 工作树的生产构建连接预备运行包，通过正常桌面入口读取合成的 Knowledge 记录、已核验证据和修订历史，
  并从 Memory Wiki 综合页跳到原始资料页。默认隔离配置验证两个扩展关闭时的提示与 `MEMORY.md` 预览。

## 模块对照

| 模块 | 上游证据与应用接缝 | 结论与复验入口 |
| --- | --- | --- |
| Gateway 连接与授权 | `packages/gateway-protocol/src/version.ts` 仍使用协议 4。`src/plugin-sdk/gateway-method-runtime.ts` 保留带清单许可的认证请求限定，新加 `sendToResolvedSession`。 | 原生协议 gate 覆盖认证、scope、准备及请求参数，壳层通过连接代次、断线和无效回执测试。全套用户设备上的重连时序仍待实测。 |
| 聊天、历史与增量 | `schema/logs-chat.ts` 新增可选 `restoreRange`、`hasQueuedInput`、`expectedSessionId` 和 `widgetPrompt`，保留原有 `sessionId`、禁止指令解释和 transcript CAS 参数。目标 `sessions-yield-tool.ts` 允许后台命令和调度器产生一般 yield 回执。 | 使用当前 `pendingChildren` 和 `wakeArmed`。初次冻结包通过回环模型实时流、64 KiB 参数、快照和回读。目标 Renderer 针对默认和后台让出分别验收。 |
| 会话与助手 | `src/gateway/server-methods/sessions-create.ts`、`schema/sessions-create.ts`、`schema/sessions-patch.ts`；首次发送使用目标原生会话准入，目标增加逐会话分享。 | 继续以会话键及物理 ID 路由，角色文本由 `agents.files.*` 管理。Windows 原生创建及旧会话回读、实际 Main 准备与迟到或未知接纳的负控已有证据。企业账号下多角色长任务另行验收。 |
| 执行、Goal、Plan 与停止 | `chat-abort-exact-run.ts`、`schema/approvals.ts` 增加参与者可见状态和独立授权；`reply-turn-admission-lifecycle.ts` 会话读取失效消息含明确重试后缀。 | 保留原生停止、插件终结授权和 Goal 的精确结果。完成指引及规则见下表。已交付下一轮的竞态保护继续覆盖全链所有权，真实长期任务与人工审批仍需设备实测。 |
| Agent Team | `src/plugin-sdk/agent-runtime.ts` 的 `resolveDefaultModelForAgent` 在无配置模型时返回 `undefined`。`gateway-method-runtime.ts` 与原生子任务结算仍需对应业务权威。 | 群聊使用实际默认模型，缺失时在 RPC 前用现有错误收敛。SDK 与群聊单测覆盖作用域，当前原生回环入口见复核记录。外部代理 CLI、多人实用和资料量需业务环境。 |
| Swarm Workflow | `runtime.subagent`、`chat.send` 和原生会话存储。 | 目标注册、提交工具、结果预算、读取与清理在独立插件套件验证。生产主会话 Gateway 的回环探针与真实长批次分别记录。 |
| cron | `schema/cron.ts`、`cron.types.ts`。原生增加按事件、时段及闲置的调度，并扩展执行位置。 | 保留已配置的高级字段。原生 schema、权限清除、任务入口和结果收件箱聚焦回归通过。企业投递及长时调度需服务端实测。 |
| Workboard、资源和进度 | `extensions/workboard/src/gateway.ts` 的卡片与面板列表为游标分页，`src/gateway/server-methods/artifacts.ts` 管理资源读取。 | 原生 Workboard handler 与 SQLite adapter 通过，覆盖游标、同版本并发及高水位读取。首轮实时进度及认证 Widget 资源已跑。长任务产物另行验收。 |
| 记忆 | `src/gateway/server-methods/memory-provider.ts` 提供按助手读取的 `memory.status` 和 `memory.search` v2。`extensions/memory-core/src/cli.ts` 的 `status`、`index` 要求离线持有本机状态。 | 在线面板改走 Gateway。Windows 准备包用两名合成助手核对关键词命中、部分覆盖、分块状态与跨助手隔离，确认两条旧 CLI 在 Gateway 持有状态时拒绝执行。保留 Knowledge 和 Memory Wiki 后重新准备 Windows 运行包，使用隔离数据验证两个插件的运行状态、Knowledge 记忆槽和 Wiki 导入及原文回读。企业向量服务与真实用户记忆库另行验收。 |
| 技能与 Workshop | `src/config/skill-workshop-plugin-migration.ts`、`extensions/skill-workshop/src/workshop-list.ts`。原生插件模式接受 `off/propose/auto`，默认 `auto`。 | 宿主保留产品默认关闭，支持 `propose`。实际原生版本、文件、归档和恢复探针及项目技能 Worker 优先级已验证。 |
| 插件管理与权限 | 目标发布插件清单和 `schema/plugins.ts`。`allowPromptInjection` 已改为 `allowPromptModification`；目标 Doctor 保留布尔 grant 并拒绝冲突。本机扩展归属与 MCP 元数据从内部同步 `getRuntimeConfig` 切换到公开的 `openclaw/plugin-sdk/runtime-config-snapshot` 中的 `captureRuntimeConfigAsyncReader`。 | 配置同步保留已有 grant。原生安装、归属和本机注册回查接缝已验证，聚焦验证覆盖已停用扩展和同名包。真实企业市场签名服务另行验收。 |
| SDK 与 Worker | 目标源码 376 个 package exports 中仍有扫描发现的 93 个应用 SDK 子路径。 | 原生模块 gate 通过实际 SDK 注册、Worktree 维护、运行时配置和 SQLite owner 接缝。各独立 Worker 仍使用原始 dist 归属，相关产物检查见验证记录。 |
| 工具搜索 | 目标原生工具注册及 `dispatch_action`，关联宿主工具展示和模型候选 ID。 | 使用目标 `dispatch_action`，活跃 Goal／Swarm 使用严格结果归属。目标原生执行器验证候选、精确 ID、预算及前后端数据结构，真实模型的候选排序另行验收。 |
| 模型、认证与用量 | `extensions/openai/openclaw.plugin.json`、provider contract，及 `sessions.usage` 与原生 usage handler。 | 登录、退出、受管 SecretRef 和 SQLite 权限以原生／宿主用例验证。模型类型检查、回环认证和会话级模型元数据有专门用例。真实账号续签、企业用量上报与账单需服务环境。 |
| 媒体、语音、视频与决策 | `media-understanding-runtime`、provider HTTP、realtime 和 memory embedding SDK。 | OpenAI 源码与精确发布 SDK、合成模型消息、原生 WebSocket STT 已验证。真实录音设备、内网 TTS、视频、embedding 和决策服务需可用端点。 |
| MCP、MCP Apps、Widget 与 draw.io | 目标原生 App 访问跟随会话权限；`ChatSendParamsSchema.widgetPrompt` 新增限制指令解释的声明。MCP 元数据通过公开异步配置读取器，启动期沿用原生 core-only 配置快照。 | 保留人工确认和工作区隔离。首轮冻结包验证实际 Gateway Widget、鉴权查看器及重启回读，MCP App／draw.io 的能力边界有宿主与补丁验证，组织实际集成和设备侧交互仍需实测。 |
| 浏览器与 Chrome | 上游 browser/relay 和 MCP 发布资源；Launcher 保留受管代理开关。 | relay 资源逐字节对照目标发布包，侧栏及组装通过，路由策略有独立用例。真实 Chrome 安装及企业 Native Messaging 配对、页面介入、录制和代理仍需现场验证。 |
| Worktree 与终端 | `schema/worktrees.ts` 新增 `worktrees.sessionOwners`，终端沿用原生 PTY API。 | 按原生维护操作回执核对同代去重和终态，工作树引用检查改为一次本地查询。共享 PTY 的 open、attach、close 和路径有聚焦测试，交互式 Windows PTY 另行实测。 |
| 配置、热更新与退出 | `legacy.ts`、`skill-workshop-plugin-migration.ts`、`config-reload-plan.ts` 与 `gateway-shutdown-budget.mjs`。 | 实际 target schema 和 legacy 预检针对有模型、无模型、可选关闭与匿名配置。生命周期及热更新具备宿主、配置和 supervisor 用例，真实用户退出和长请求关停见设备实测范围。 |
| 启动、历史与存储 | `src/state/openclaw-schema-versions.ts` 声明 state 42、agent 45；Doctor、lease、canonical、snapshot、客户端凭据及安装记录有独立 owner。 | 两个 owner 合同锁定。实际原生数据升级、ASAR 准入、规范准备、历史回读、Windows 跨盘迁移通过。用户真实旧资料与损坏样本按验证记录分别验收。 |
| CLI、ACP 和 app-server | 目标根 launcher、原生 Gateway 准入及整轮终态。 | ACPX 原生 host MCP、普通 CLI 线协议和外部执行入口通过聚焦测试，覆盖精确准备、超时、取消、未知提交及继承权限。真实外部运行器组合另行验收。 |
| 会话导出 | `chat.history`、`chat.message.get` 的授权与游标，Main 的 JSON/HTML 输出。 | 宿主 HTML／JSON 的历史配对、授权分页、互动块和附件聚焦测试通过。真实带大量嵌套附件的离线发行导出另行验收。 |
| 文件预览、窗口和更新 | 无直接业务 RPC，依赖冻结运行包、Electron ASAR、安全 loopback 和打包资源。 | 主要依赖 Electron ASAR、不可变资源清单、loopback、CSP 与导航边界。打包 hooks 和真实 Electron Main 通过项目归档准入。真实安装路径、签名和更新通道仍明确列为设备验收。 |

新原生功能中的共享会话、外部渠道和云端运行涉及新的产品授权和部署边界，本版维持本地桌面的交付范围。

## Checklist 复核与接口取舍

以生产调用、动态方法、实际 handler 和 SDK owner 交叉核对。静态索引找到 133 个 RPC
候选名称，其中 83 个对应目标 core 注册表，以及 93 个不同的 SDK 子路径，均存在于目标源码
和 npm 发布包。其余 RPC 候选另追到扩展、产品桥接或应用自身协议。动态方法按 owning
manifest 和注册器核对，包括 Workboard、Workshop、Browser、Runtime Services、ACPX、
Agent Team 与 Swarm。存在 exports、名称出现在方法表以及替身接收请求均只作为定位证据。

| 接缝 | 目标接口与取舍 |
| --- | --- |
| 普通发送、会话创建及进程生命周期 | 协议 4、`sessions.create` 与 `chat.send` 继续承载。Windows 目标以逻辑数据库身份绑定实际创建；删除路径格式补丁 018，保留会话键、物理 ID、生命周期版本和客户端代次核对。正常发送不增加额外能力探测。 |
| 历史、自动标题及存在工作目录的会话 | `chat.history`、`chat.message.get` 和 `sessions.describe` 保留。自动标题使用一次 `describe` 已确认的物理 ID，删除旧目录扫描和二次轮询，写回继续做身份 CAS。`sessions.title.prepare` 仅生成候选标题，当前响应缺少物理会话身份。 |
| 让出、进度、停止及故障恢复 | 删除按历史 `sessions_yield` 入参和回执猜测子任务等待的分支。采用 `pendingChildren` 的活动状态和 `wakeArmed`；后台命令、调度和普通让出不产生错误的子任务提示。Stop、断线、提交未知和原生整轮终态仍按原运行身份收敛。 |
| Tool Search、Code Mode 与真实输出 | 当前 dispatcher 为 `dispatch_action`。`tool_search` 和 `tool_describe` 仍有效；Code Mode 的执行、等待和 ACP 的 `tool_call` 事件类型各有独立契约。原生 dispatcher 将内层内容直接交给模型，结构化工具和内层结果留在 details。`tool_call` 工具名仅用于读取已保存历史。 |
| Goal、Plan、协作与 Swarm | Goal 更新在原生实际目标 middleware 层获得精确身份。`finish_goal_turn` 通过原生 `catalogMode: direct-only` 自行呈现，即使 Tool Search 或 Code Mode 启用也作为独立工具。Swarm 使用实际工具结果与同运行原生记录处理提交失败，按模型实际接收内容估算交付预算。Plan 提示与原生协作验证入口使用有效工具名。 |
| Workboard、Workshop、管理与存储 | Workboard 卡片按游标和同代次快照分页。退役 `skills.proposals.list/inspect/apply/reject` 及对应入口，使用 `skills.workshop.list/changes/read/archive/restore`；原有授权分层保留。扩展目录仅从当前已连接 Gateway 读，歧异交给显式 refresh、安装或恢复流程。 |
| 配置、凭据及可选扩展 | 写入 `allowPromptModification`，保留已发布的 boolean grant；旧设置的转换只在配置拥有者执行。内置模型通过应用写入的私有随包 Node SecretRef 读取，删除 017。必需 Runtime Services 与各可选扩展继续分开投影，关闭可选扩展时验证主流程。 |
| 工作区、定时任务、媒体、Web 与终端 | 继续使用目标 `cron.*`、`worktrees.*`、终端、资源和发布 SDK。目录删除前用一次本地会话目录读取保留普通会话、原生子会话及嵌套路径检查。`worktrees.sessionOwners` 要求已知原生键，只返回 owner 展示信息，不含产品 cwd 或尚无原生键的会话。Windows 工具进程使用原生 Job 启动与清理。打包脚本保持原生 resolver 的 dist 模块位置，已确认的进程树清理仍由原生所有者发布。原生部署、关闭与传输配置依据见功能文档和补丁总账。 |
| 已发布用户数据与发行 | 数据库升级、归档历史、配置已发布权限、历史 Tool Search 展示仍按当前 owner 处理。移除的是退役的运行入口和无生产调用的分支。旧版运行时辅助文件留在对应旧版本的验证路径。当前构建配方只纳入当前补丁使用的辅助模块。 |

目标 SDK 将 `getSessionEntry` 和 `listSessionEntries` 标为弃用，声明在 v2026.12.6
仍受支持。已改用公开异步配置读取器的调用点使用其目标 worker。会话条目目前仍用于工具
创建、运行进度和权限／所有权复验，其中同步入口需要在原生效果之前取得同一代次的身份。
`getSessionEntryAsync` 是描述性 worker 读取，异步切换时须重新核对当前会话与执行授权。
旧历史导入的离线身份核验也沿用本版公开 SDK 的精确条目读取；切换为批量异步接口需
实测完整导入规模、归属和会话身份。源码将同步条目的退役日期定为 2026-12-31 后的首个稳定版。

## 自动续跑逐规则

| 原规则 | 复核结论与边界 |
| --- | --- |
| `openclaw_repeated_tool_error` | 退役。目标 `packages/agent-core/src/tool-repeat-guard.ts` 和 `agent-loop.ts` 对规范化参数计数，成功调用也计数。第 3 次提示更改方案，第 20 次阻止该重复调用，批次全部被阻止时结算 `tool_repeat_limit`。应用直接显示该终态。旧错误码和固定文案的专用识别均已删除，已保存的错误经通用历史投影读取。 |
| `context_overflow` | 保留。沿用原生 blocked、结构化 provider 原因及目标固定预算预检通知。同一物理会话、当前 run、已结算与同一代次仍必需。应用执行与外部客户端覆盖正向、超时、取消与不重发。 |
| `session_reader_not_current` | 已适配 `reply-turn-admission-lifecycle.ts` 的 `Retry the turn.` 后缀。只在完全匹配原生失败和保存的输入回执时续跑，聚焦用例包含包装错误、旧运行、取消及后续输入负控。 |
| `session_transcript_projection_rebuilding` | 保留目标 `session-transcript-projection-error.ts` 的精确同 SID 终态。历史窗口变化以及普通读取错误不触发续跑。 |
| `reply_generation_exhausted` | 保留补丁 031 对目标 owner 发出的窄结构化终态，只认有推理证据、未形成有效回复的实际整轮结算。确证纯空在模型调用的一次请求内处理。覆盖终态匹配、缺字段、纯空、已取消、跨运行和额度共享的回归。 |

## 清理复核范围

逐一核对首次移植保留的 39 个补丁和此前退役项。014 并入 003，017、018 删除，002 将策略移入
应用。每个保留项的原生能力缺口及每项退役依据见[目标补丁总账](../../../scripts/patches/v2026.12.6/README.md)。
每项实测证据及设备、账号、发行边界见[验证记录](validation.md)。

复核还检查了自动标题及目录读取，普通聊天和任意提交的检查边界，工具和事件协议，
版本安装与升级后的 SQLite 遗留数据，Windows ACL 和路径身份，平台依赖，运行时资源，
扩展停用后的清理，离线、配置和作用域，长任务及原生与应用各自的恢复所有权。
活动列表和未知结果的只读补证仍在调用方需要精确状态时使用。原生工作树维护已产生操作回执，
只在当前代次用同任务 ID 查询。扩展卸载仅对已提交但回执未知的同一安装身份执行有界补证。
已确定的普通成功发送、标题或插件读取无需借此启动刷新或重发。

新增的会话共享、云运行、外部渠道、cron 调度种类及额外终端能力不纳入本次桌面功能范围。
cron 和配置编辑保留上游返回的已配置高级字段，避免一次保存抹掉原有设置。
