# Agent Team 验证与维护边界

本页区分插件独立业务测试、显式宿主集成、原生探针与真实生产验收。业务契约见[Agent Team](guide.md)，数据恢复见[持久化](persistence.md)，接入边界见[宿主集成](integration.md)。

## 独立包检查

在本包根目录安装已声明的依赖后运行：

```bash
npm run check
npm run build
npm test
```

Node、OpenClaw、SDK 与 React 兼容范围以[package.json](../../../../plugins/extensions/agent-team/package.json)为准。公开 SDK 和构建工具必须作为正常依赖提供，不借应用源码、兄弟仓库或宿主 node_modules 回退。独立测试使用本包 Vitest 配置，UI fixture 只实现调用者拥有的公开端口，不加载 Electron bridge、应用 Store 或宿主聊天实现；可选 SQLite 驱动覆盖规则见[测试说明](../../../../plugins/extensions/agent-team/tests/README.md)。

`tests/host/` 是显式宿主集成 profile，独立 suite 排除该目录。没有宿主时明确跳过，需要集成时显式设置 `APP_PLUGIN_HOST_ROOT`；错误宿主路径或损坏的已存在资料应失败，而不是伪装成未安装。此类集成用例依赖外部宿主，不能因业务包迁仓而被宣称为独立测试。

## 原生与宿主探针

以下入口使用独立状态和合成资料。历史记录仅说明所列产物和 fixture 的验证范围，不表示当前包、当前运行时或真实业务模型自动通过；本页保留这些限制，不依赖宿主仓库的升级报告才能理解。

| 验证入口                                                              | 核对内容                                                             | 证据范围                                                          |
| --------------------------------------------------------------------- | -------------------------------------------------------------------- | ----------------------------------------------------------------- |
| `scripts/native/hot-reenable.native-probe.mjs`                        | 同进程关闭/开启、新 proof、旧 App 绑定拒绝、inert holding           | 冻结产物隔离验证，使用可信目录测试覆盖                            |
| `scripts/test/verify-group-discussion-runtime.mjs --tool-inheritance` | 成员工具、来源参与、讨论结束后来源继续工具执行、精确终态与汇总 entry | 历史 v2026.10.6 loopback 合成模型证据，不能延续为当前真实模型通过 |
| `scripts/native/agent-team-message-paths.native-probe.mjs`            | 成员单聊、公开群聊、重放不新增调用、bind/dispatch、定点 CAS 清理     | 历史 v2026.10.6 原生链路证据，元数据与权限端口为 fixture          |
| `scripts/native/main-send-admission.native-probe.mjs`                 | 实际 Store/Adapter/Router、定点观察重读、SID/连接变化、Team 普通发送 | 隔离合成模型与实际 Main 发送链路                                  |

表中脚本路径均相对本包根目录。以上探针均显式依赖集成环境，须设置 `APP_PLUGIN_HOST_ROOT`，
并提供相符的宿主构建、冻结运行时和独立插件产物；原生探针使用所选运行时自带 Node。
热启用探针还核对配套 Workflow 产物和 Required 服务。这些探针随包维护，但不是只安装本包即可独立运行的测试。
不得读取用户资料或把跳过、来源 proof 失效、未运行的用例计为通过。

### 专项探针命令

以下命令从本包根目录运行，仍须先设置 `APP_PLUGIN_HOST_ROOT` 并准备相符的宿主与运行时。
脚本从自身位置解析本插件源码，不搜索兄弟插件仓库，也不通过固定相对路径定位宿主源码。
这些入口保留各自的独立状态和精确身份检查；命令存在不表示本次已执行或已经通过。

| 命令                                                                         | 核对内容与限制                                                                                                                                                                                                                                                                                                                                                                                                    |
| ---------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `node scripts/openclaw/probe-agent-team-routing.mjs <runtime-directory>`     | 比较普通群广播与保留组织者来源会话的公开 `runGroupThread` 回调。使用临时状态和确定性 dispatcher，不启动 Gateway 或 provider；只断言会话、投递身份与 `toolsAllow` 转发，不证明权限执行、忙会话排队或持久完成投递。                                                                                                                                                                                                 |
| `node scripts/openclaw/probe-agent-team-source.mjs <runtime-directory>`      | 使用隔离 Gateway 和本地 fixture 模型核对来源会话工具限制、排队、取消与投递身份。原 channel 路径是负对照，顶层 `routePreserved=false` 符合预期；internal participation 与 standalone summary 变体必须保留投递与身份。不使用真实 provider 凭据或用户会话。                                                                                                                                                          |
| `node scripts/openclaw/probe-agent-team-peer-return.mjs <runtime-directory>` | 使用本地 fixture 模型、隔离 Gateway 和限定精确会话的 send grant，核对重复 writer 结果会启动真实 organizer 执行，并在并发 history/list 读取下收到 whole-run 终态。调查打包行为时使用目标运行时随附的独立 Node。                                                                                                                                                                                                    |
| `node scripts/openclaw/probe-agent-team-gateway.mjs <runtime-directory>`     | 使用生产 Team 扩展和 Main coordinators，核对模型创建房间、自动汇总、来源参与/mentions、删除来源后公开原生历史保留、关闭后拒绝历史与重新启用后恢复，以及设置资源限制。追加 `--history-toggle-only` 可只检查历史 RPC 注册、关闭后精确已结算收据保留和重新启用后的原生历史恢复；`--cold-start-only` 只检查原生工具执行、工作目录及历史投递。并发指标来自公开原生 lifecycle；排队取消和来源参与共用生产 permit pool。 |
| `node scripts/openclaw/probe-agent-team-settings.mjs <runtime-directory>`    | 使用有界延迟 fixture dispatcher 核对公开 group SDK 的逐请求策略、turn budget、mention 与取消。测量的是 dispatcher 并发，不是真实模型执行或 whole-run 结果。                                                                                                                                                                                                                                                       |
| `node scripts/test/verify-group-discussion-runtime.mjs [runtime-directory]`  | 使用独立状态、loopback 模型及随包 group/summary RPC，核对广播、原生 `NO_REPLY` 不重试空回答、静默轮提前完成、精确 mentions、借用来源身份、来源汇总、整组取消与 provider 失败。产物位于宿主的 `.agent-tasks/runtime/group-mode-native-*/`，不访问用户配置、凭据或历史；只验证原生执行契约，不证明真实模型讨论质量或完整 Main/Renderer 流程。                                                                       |

为 Gateway 探针追加 `--prompt-send-only`，可单独核对两种模式提示经普通 `chat.send`
发送、原生 `read`、`tool_search`、`tool_describe` 和 `task_assistants` 实际返回结果，
以及精确整轮终态。
该场景覆盖默认助手及独立角色工作区，使用隔离 Gateway 和确定性模型。输入框的普通消息
路由与队列选择另由宿主的 composer 测试覆盖。

`node scripts/test/probe-agent-team-ui.cjs` 委托独立构建 Browser 产物探针，使用真实共享 React、
已注册的 Team/Workflow 视图与模式，以及 fixture application/Gateway 端口；不再导入已移除的应用 feature 组件。
Team 原生 send 验证入口是：

```text
node scripts/test/run-send-contracts.cjs --runtime-dir <runtime> --source-root <target-source>
```

历史 Team/Workflow 配对行为和 UI 基线检查位于 `scripts/test/verify-paired-*.mjs`。
这类显式集成场景还要求 `APP_PLUGIN_PROBE_SOURCE_ROOT` 包含两个被测插件，独立于默认 Core 验证命令。
插件源码与这些专项探针都不是构建、启动或测试 Core 应用的必要输入。

Gateway 探针编译宿主当前的真实 Runtime Services 入口及清单，沿用所选冻结运行时的原始 execution profile，
不注册 Team 退休业务 RPC、不修改 profile 或原生产物证明。Team 的保留型数据目录由真实宿主准备服务创建。
历史开关场景在关闭前已完成讨论：它逐项核对通用 Required 收据的 owner、operation、writer、输入摘要、
全部成员 key/SID/revision/run、settledRunIds、outcome 与 cleanupComplete，并与认证 Gateway 的精确
whole-run 终态对应；关闭后须保留同一收据。它只证明已结算收据的保留，不证明关闭期间新结算在途执行。
启停通过原生热应用及独立技能同步完成，要求同一 Gateway 进程和连接、新 Native 注册及旧绑定拒绝。
Windows 沿用生产 polling 模式及 Native 的 30 秒技能树扫描周期，局部文件发现窗口为 40 秒（30 秒周期加 10 秒调度余量），不设置全局短 polling interval；其他平台保留 5 秒窗口。探针从 `skills.status` 的权威 workspaceDir 写入本次隔离技能，核对三次真实内容刷新及 Team 技能仍然发布，并记录每次耗时、扫描周期和最大等待。这不构成 5 秒被动刷新的产品承诺。
探针使用宿主现行 shutdown preload/消息关闭自有 Gateway。常规退出等待上限为 45 秒，
`--prompt-send-only` 使用 60 秒，覆盖两次模型执行的清理和启动器写回编译缓存。
超时仅停止仍存活的自有子进程，再有界观察 3 秒。未确认回收时记录 unknown 并退出失败。
模型服务关闭同样有界，只有正常退出后才输出最终 `ok`。
此场景不执行完整产品 Main disable lease、待发输入取消事务或真实企业模型验收。

2026-11-07 的 Windows 定向复验中，`--cold-start-only` 与 `--history-toggle-only` 均以退出码 0 完成，并确认自有 Gateway 正常关闭。冷启动完成两名成员的真实工具执行和公开历史投递，耗时 6,734 ms；历史开关后的三次文件变更分别在 15,250、366 和 29,845 ms 被实际观察，保持生产扫描周期及严格内容断言。该记录仅覆盖本节所述隔离合成模型与定向场景，不代表完整组织者、产品禁用事务或安装包验收。

## 异构成员运行时验收

2026-11-06 的成员运行时验收使用 ACPX 的 `probe-ordinary-harness.mjs --team --restore-owner`
及 `probe-codex-gateway-runtime.mjs --team --restore-owner`，覆盖真实 CLI 的普通会话、
成员准备、native 派发、MCP 工具与回传、精确 whole-run 终态，以及原 SID/revision 的
重启恢复。恢复使用一次公开只读就绪屏障，核对 owner generation 前进且没有模型输入
重放；Claude 另验恢复后全新的普通用户消息及本轮工具/原生历史。探针使用临时数据库和
loopback 合成模型，仅替代产品/档案数据与原子绑定准备端口；Main Team 协调器、原生
hooks、CLI、工具、历史与终态均实际运行。锁定版本与静态检查限制见
[ACPX 验收说明](../../../../plugins/extensions/acpx/UPSTREAM.md#validation-boundary)。

该次异构群聊的隔离入口为 ACPX 的 `probe-ordinary-harness.mjs --team --group --group-only
--group-lifecycle --codex-peer <本机 Codex executable>`。它使用实际 CLI、原生群聊分发、
Main 讨论协调器、Required 收据及本地合成模型，核对同房间的 OpenClaw、Claude Code、
Codex 和借用来源。目录资格保持生产实现，不在探针中强行添加 `discussion`。
具体版本、模型和最新通过范围随 ACPX 验收说明维护；合成响应不能证明模型自主讨论质量。

2026-11-06 的隔离实机验收通过同群两轮、每轮四名 participant 的八个独立 whole-run、
公开消息和固定来源汇总。实际读取、角色与群上下文、canonical MEMORY 排除的断言
仅覆盖 owned 成员；当时借用来源的 fixture 直接返回文本，没有执行这些检查，不能把
八个终态推断为来源也通过了这些断言。汇总另核对成功终态与
Required 的 completed/cleanup 回执。两个外部 CLI 均真实执行后再 Stop，逐 run 验证
取消、清理及 producer 退休。启用和禁用状态下的裸成员输入均在模型前被拒绝。
冷重启只恢复原 SID/revision、运行时选择及新 owner generation，不提交模型输入；
之后同房间全新两轮再次通过，并确认被拒原文没有进入后续模型上下文。来源 deny(read)
负控实际到达原生内层工具政策，读取未执行，各运行终态及群清理仍有精确证据。
可见开始前 Stop 的窗口仅有保留 unknown 的针对性测试，不从已开始执行的实机 Stop
外推为该窗口已完成清理。

该次应用构建、Main 类型检查、受影响 Core、Team、ACPX 和 Swarm 测试分别执行。
仓库完整 `npm test` 仍有未通过项，包含 dev 既有消息准入／界面文案断言及当时 worktree
未重建冻结原生产物的校验；不将该结果记为全量通过。此处运行源码插件的独立产物，
不更新用户安装、不改写共享冻结 Gateway，也不构成安装包冷启动验收。

### 2026-11-10 三成员定向复验

本次使用本机实际 `codex-cli 0.167.0-alpha.3.2`、Codex ACP 2.1.1、`gpt-5.4`、
Node 24.22.1 和 OpenClaw v2026.10.7。冻结 Gateway bundle SHA-256 为
`42733290610681d270148c1998d6709bcab81246e136fd851524093957cb7766`，探针核对运行前后未变。
每种模式使用独立临时状态、助手角色目录、项目和 loopback 模型服务，不读取用户配置、
凭据或会话。实际 CLI、Gateway、Main 协调器、MCP、公开原生历史和终态均运行；
模型响应和产品／档案元数据、原子绑定准备端口为受控 fixture。

协作入口为 ACPX 的 `probe-ordinary-harness.mjs <runtime> <codex-executable>
--codex --team --three-member-team`。A 为 OpenClaw 来源组织者，B 为独立 OpenClaw 成员，
第三名为 Codex，共三名。实测通过 A→B、A→Codex、B→Codex、B→A 以及 Codex 两次回传
的六次投递。B 执行一次、Codex 执行两次，三人均实际读取共享约束并使用各自 canonical role；
来源收齐三个报告后 seal，之后逐投递核对精确 whole-run、completed outcome、原生身份和
历史。seal 仅登记收束意图，不能代替完成；来源及成员的历史写入、待发输入、producer 退休
和 Required 发起回执 released／cleanup 均另行确认。历史可能在 whole 到达后短暂仍显示
active，探针仅有界只读等待同一身份的清理，不重发输入或用空闲补造终态。

群聊入口在同一命令追加 `--group --group-only`，与协作使用不同临时进程和状态。
三名 participant 各执行两轮，共六个独立 whole-run；A 复用原来源 key/SID/revision，
B 与 Codex 为 owned 成员。三人每轮均通过实际读取、canonical role、真实 group context
和 canonical MEMORY canary 排除检查，公开原生历史中每人恰有两条回复。固定来源汇总
另有一次精确成功 whole 和 Required completed／cleanup 收据，整组正常关闭后才输出成功。

修复前的实测捕获 A 首次模型请求 `groupChatTypePresent=false` 且私有 canonical MEMORY
canary 存在，定位到借用来源的 `ChatType: direct`。生产修复仅将该 participant 的上下文
设为 group，保留原身份、webchat 传输和工具权限，汇总仍走独立 direct 路径。
修前失败场景的正常关闭超时、随后执行 fallback，不计作 Stop／cleanup 验收通过；
修后上述完整正例的执行、回执和进程清理均已通过。

同一 CLI 的前置专项另通过原生 shell／patch 负控、prepared MCP 实际调用、同一物理会话
恢复及新 grant、普通 Gateway 历史／角色刷新，以及 held Stop 的精确 aborted whole 和
producer 退休。上述结果不证明真实企业模型自主组队、讨论质量、完整 Renderer 交互或
最终安装包验收，也不把旧 CLI 的群聊 Stop／冷重启证据沿用为本次新 CLI 已实测。
本次另通过 ACPX 39 个文件／215 项测试、Agent Team 83 个文件／1,288 项测试，以及
Team SDK strict check 和独立构建；不据此宣称仓库完整 Core suite 或最终安装包通过。

## dev 同步检查

2026-11-30 同步至本地 dev 后，Agent Team 80 个文件／1,124 项通过，覆盖延迟初始化、
团队目录约束及异构成员的固定运行时。以下真实 CLI 验收记录仍归属各自的隔离运行。

2026-11-09 的 dev 同步只执行应用构建、Main 类型检查、lint 和受影响域的自动化测试，
没有重新运行真实 CLI 或安装包验收。2026-11-06 和 2026-11-10 的实机记录只证明各自
锁定产物和隔离场景，不把这些结果作为后续同步产物的实机通过证据。

2026-11-12 同步至 dev 后，Team 83 个文件／1,294 项、ACPX 39 个文件／215 项、
Renderer／Shared／preload 12 个文件／195 项、Main 定向 17 个文件／386 项测试分批通过；
Main 类型检查、独立 App Plugin SDK 严格检查、应用构建与 lint 均通过。
Main 新增的错误续跑回归用例核对固定运行时的产品会话及原生外部执行不会被自动续跑接管，
普通已授权输入仍走原准入；见[错误自动重试](../../../features/execution/automatic-error-retry.md#范围与验证边界)。
Required 相关 5 个文件中 96 项通过，一个未修改的 4,096 次持久化容量用例达到 35 秒测试
时限，单独复验仍超时；没有调整生产或测试阈值，不记为该组全通过。只读核对 prepared 原生
运行时的补丁集标识与 dev 锁定值一致，未改写该产物。本次没有重跑真实 CLI、完整 UI 或安装包验收。

2026-11-18 同步至 dev 后，应用构建、Main 类型检查及 lint 通过，Agent Team 80 个文件／1,119 项、
ACPX 39 个文件／215 项通过。隔离探针使用 Claude Code 2.1.259 和本地合成模型，验证经普通
来源提示发起的协作往返、两轮异构群聊及来源汇总，并核对整轮终态和进程清理。现装
Codex CLI 不在既有版本范围内，四成员联测未完成。

### 2026-11-12 四成员实机验证

Windows 隔离验收使用两个 OpenClaw 助手、Claude Code 2.1.259／Claude ACP 0.85.1／
`sonnet` 和 Codex CLI 0.167.0-alpha.4.1／Codex ACP 2.1.1／`gpt-5.4`。
OpenClaw v2026.10.7 使用 Node 24.22.1，Gateway bundle SHA-256 为
`b665f9c7462cb8cb0058fcfe43a7dae1e5f77fbc1bdf9b4bc0682c9f12ab18de`，两次运行前后均一致。

从 ACPX 的 `scripts/probe-ordinary-harness.mjs` 传入原生运行时和 Claude executable，追加
`--team --four-member-team --codex-peer <Codex executable>`。协作验证通过 A→B→Claude→Codex
的接力和三次回传，共六次实际投递。四人均实际读取共享文件并保留各自角色，A 收齐三份结果后
收束。探针逐项核对原生投递、精确 whole-run、公开会话历史及 Required 回执和进程清理。

独立进程追加 `--group --group-only` 验证同一四人组合。两轮各有四次实际读取和公开发言，
共八个精确成员 whole-run。探针核对每次执行的身份、固定运行时和模型、角色和私有
canonical MEMORY 隔离、外部 producer 退休，以及 A 的独立汇总和 Required 清理。
联测使用真实 CLI、Gateway、Main 协调器和原生工具。模型回复由本地测试服务控制，产品档案
与绑定准备使用临时测试端口。同日单独使用本机配置发起的 Claude Sonnet 请求成功。

两种模式都可追加 `--automatic-members`，以外部 Agent 的稳定执行身份组成同一支队伍。协作由组织者按名称准备外部成员。群聊在 Claude 用户设置没有模型覆盖时核对已登记的群聊默认模型。该探针使用私有用户设置和模拟模型服务。宿主的执行身份、SQLite 外键、启用状态及与旧助手重名的情形由独立 Main 测试覆盖。

验证预编译部署产物时追加 `--assembled-acpx`。该选项使用生产资源装配和预编译流程生成 ACPX 入口、分块和策略文件。模型解析之后继续验证真实 CLI 的 MCP 文件读取、终态和清理，以覆盖只编译源码目录时无法发现的资源路径错误。

### 2026-12-01 五种外部 Agent 的 Windows 验证

在生产模式 Gateway 中验证全部五种外部 Agent 的原生准备。每个助手的 `models.list`
先返回确切模型，再创建并回读同一原生会话的 runtime、model 和 SID。该阶段没有提交模型输入。
本次使用 OpenClaw `v2026.10.7`，Gateway bundle SHA-256 为
`897306636bf7c8e2764a8dd714cba44c3f0e060f86bbb0d3795f2bf7b8d7a27f`。
Claude Code 2.1.259 使用 `haiku` 验证协作会话准备。Codex 0.167.0-alpha.4.1 使用 `gpt-5.4`。

三种新增运行时分别使用真实 CLI、打包装配的 ACPX、Team 原生插件、协调器和本地合成模型，
完成协作往返及两轮群聊。协作确认冷启动只解析一次成员模型、工具实际回传、精确 producer
和整轮终态。群聊确认公开原生镜像、成员角色、私有 MEMORY 排除、固定来源汇总和完整清理。
各次使用私有产品档案及绑定测试端口。

| 新增成员 | 验证版本和模型 | 协作 | 群聊 |
| --- | --- | --- | --- |
| OpenCode | 2.2.7，`team-probe/open-code-probe` | 往返通过 | 两轮通过 |
| DeepSeek Harness | 0.2.3-alpha.3，Node 24.22.3，`deepseek-flash` | 往返通过 | 两轮通过 |
| Hermes | 0.21.6，固定源码版本，`custom:gpt-4.1-mini` | 往返通过 | 两轮通过 |

复现入口为 ACPX 的 `scripts/probe-ordinary-harness.mjs <runtime> <cli-or-interpreter>`。
新增目标使用 `--native-acp opencode`、`--native-acp deepseek-harness` 或 `--native-acp hermes`。
使用 `--production-catalog` 验证生产会话准备，或使用 `--assembled-acpx --team --group`
验证两种 Team 成员流程。环境要求和固定模型见 [ACPX 运行合同](../acpx/adapters.md#ordinary-session-tool-policy)。

#### 五种外部运行时同队

同队场景使用一位内置组织者和五位外部成员。探针接收真实 CLI 的绝对路径，模型请求发往本机测试服务。DeepSeek Harness 需要能在测试进程的路径中找到符合要求的 Node，Hermes 使用其已安装环境的 Python。

```text
node plugins/extensions/acpx/scripts/probe-ordinary-harness.mjs <runtime> <claude> --assembled-acpx --team --all-runtime-team --codex-peer <codex> --opencode-peer <opencode> --deepseek-harness-peer <dsh> --hermes-peer <python>
```

在单独的进程中追加 `--group --group-only`。群聊探针按名称调用真实宿主组织入口，核对初次解析次数、两轮公开发言、精确原生终态、来源汇总和进程清理。OpenCode 使用含注释的 JSONC，Hermes 使用迁移后的 Provider 配置和同一配置目录下的密钥引用，测试服务检验收到的凭据。

Windows 复验中，协作由内置组织者逐个派发任务。五位外部成员都调用了 Gateway 文件读取工具，并把结果发回组织者。五次派发和五次回传均有精确原生终态，组织者收到全部结果，批次与进程清理均已结算。

六人群聊在首发准备时执行五次模型解析。两轮共收集 12 个精确原生终态、各成员的公开发言和一份来源汇总，成员队列与 ACP 进程均已清理。两种模式的产品档案与原子绑定端口使用隔离 fixture。

2026-12-01 从锁定原包重建 Windows Gateway，bundle SHA-256 为
`9265b654f9288da97727074a6054c51fc12dae134a85b348bd28000f535534c0`。联测从 Gateway 核对生效的
`tools.fs.workspaceOnly` 与桌面默认值一致，六人群聊通过两轮执行和清理断言。
一次五种外部成员同队的协作复验中，五位成员均通过工作区预检并发起模型请求。
Gateway 的 `agent` 派发回执超时，协作批次未结算。
ACPX 的 [Gateway 工具探针](../../../../plugins/extensions/acpx/scripts/probe-host-tool-surface.mjs) 使用真实宿主能力核对全局、成员及分类助手的文件策略。工作区内文件可读写，工作区外的兄弟路径和 Windows 目录联接均拒绝读写。

ACPX 统一目标登记后沿用同一冻结原生产物复验。五种外部 CLI 均完成模型解析，并与内置来源助手
在群聊第一轮各取得一个精确的 `executionSettled: true` 终态。第二轮的内置来源运行在探针截止时
仍为进行中，来源汇总与 Gateway 优雅退出未达到验收条件。

同一产物的 OpenCode 代表性复验经普通来源消息派发协作任务并回传，取得双向投递的精确整轮终态。
独立群聊探针通过宿主入口组织两位内置助手和 OpenCode，验证两轮公开发言、六个精确整轮终态、
固定来源汇总、Required 回执和 Gateway 正常退出。模型请求使用本机测试服务，外部成员使用真实 OpenCode CLI。

## v2026.12.6 OpenCode 与 OpenClaw 混合复验

Windows 隔离 Gateway 使用锁定的 OpenClaw、真实 OpenCode CLI 和本机测试模型。任务协作通过成员准备、派发、Gateway 工具读取及双向回传，双方投递均取得匹配的原生整轮终态。混合群聊由 OpenClaw 组织者、独立 OpenClaw 成员和 OpenCode 完成两轮，验证公开历史、六次整轮终态、清理回执及原会话汇总。

同一运行包通过混合群聊的停止清理、停用后保留会话、冷重启恢复以及来源权限拒绝。关闭 Agent Team 后，普通 OpenCode 会话的执行和停止也通过。

探针使用临时的产品和助手档案端口。这轮证据覆盖 OpenCode，未逐一验证其他外部 CLI 或生产模型服务。

### Claude Code 与 Codex 四成员复验

同一冻结 Gateway 使用两个 OpenClaw 助手、Claude Code 2.1.259（`sonnet`）和
Codex CLI 0.174.0-alpha.17（`gpt-5.4`）。真实 CLI 连接本机测试模型，产品档案与会话绑定使用隔离端口。

任务协作验证了六次投递、成员接力与回传、整个批次的精确终态和清理。群聊完成两轮、八次成员整轮执行、
公开发言、固定来源汇总和 Required 清理。复验通过生产协调器核对群聊状态，等待两轮外部执行和汇总，
并独立核实原生状态、整轮终态及清理回执。

### 移除 Codex CLI 版本名单后的复验

同一冻结 Gateway 使用此前名单外的真实 Codex CLI 0.167.0-alpha.4.2，通过普通会话、停止、与 OpenClaw 的协作往返及两轮群聊。探针验证了精确整轮终态、来源汇总和清理。关闭 Agent Team 时，Codex CLI 0.174.0-alpha.17 通过普通会话和停止。

独立 ACP 探针使用 0.167.0-alpha.4.1 创建原生会话，保留含旧 `cliVersion` 的标记，再用 0.167.0-alpha.4.2 恢复同一线程。新授权的 MCP 工具成功调用，原生 Shell 与补丁操作都被拒绝。探针使用本机测试模型及私有状态目录。

## 未完成的生产验收

完整生产群 FIFO、首条消息 viewer 委托、真实 UI/语音、多窗口和权限竞争尚未完成端到端验收。
历史开关探针通过不代表完整组织者流程通过：组织者探针仍在 sender/relay/authorization
联合断言处失败。模型自主组织、讨论内容质量、企业模型工具选择，以及真实产品／档案端口配合的完整 Main 房间流程
也没有被固定响应模型证明。

长期记忆只有 custom-role/隐藏上下文及 FTS 的局部证据；REM/NREM dreaming 和其他原生
管理/channel 恢复入口尚未实际验收。保存房间意图不等于每名成员已准备，accepted、空闲、
Stop ACK 和可见最终文字均不能替代各执行的精确 whole-run 终态与工具清理。
