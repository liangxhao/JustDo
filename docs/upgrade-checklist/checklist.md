# OpenClaw 升级检查清单

升级 OpenClaw、重新生成运行时补丁，或刷新本地 OpenAI 源码替换前，必须先读本文。
检查范围包括供应链、Gateway/SDK 契约、配置与执行、消息展示、产品功能和最终安装包。
运行时能够启动、TypeScript 编译通过或一次聊天成功，都不足以证明升级完成。

升级时同时核对[流式与执行](streaming-and-execution.md)、
[宿主与发行](host-and-release.md)和[逐模块上游接口审计](module-api-audit.md)中的专项检查项。
执行恢复优先核对[重试缺口验收](streaming-and-execution.md#重试缺口验收)，覆盖普通桌面、
排队、子任务抽屉和模型传输的不同结果。

当前仓库基线为 `openclaw@2026.12.10`；后续升级以 `package.json.openclaw.version`
为准。源包 integrity 以目标版本补丁目录的 `source-lock.json` 为准，逐补丁能力、
上游证据、依赖与删除条件以该目录 `README.md` 为唯一总账。本文不固定补丁数量，
也不把历史版本验收结果当作目标版本的通过记录。

数据目录迁移另有 `src/main/storage/relocationNativeContract.json`，升级时须与既有
`nativeDatabaseContract.json` 一并核对 snapshot/sanitizer、Doctor/maintenance 租约及
canonical owner 的导出和字节身份；运行显式 `storage-relocation.native-smoke.mjs` 的
`transaction` 用例。该用例只用合成数据，不能代替安装版全部历史/附件验收。

版本对应的产物身份、验证范围与未验收项见[升级记录](../openclaw-upgrades/README.md)。

勾选项覆盖当前交付功能、仍受支持的数据兼容路径和现行运行时补丁。每个领域应记录「通过 / 需适配 / 未验证 /
不适用」，附目标版本、测试或人工场景及证据；不适用必须说明原因。即使判断无需
修改代码，也应说明对照了哪些原生契约、运行了什么回归。已知限制仍以
[功能文档](../features/README.md)及对应架构说明为准。

## 1. 升级基线、范围与变更记录

- [ ] 按[模块接口审计清单](module-api-audit.md)覆盖功能索引与全部生产原生调用，
      在 `docs/openclaw-upgrades/<目标版本>/module-api-audit.md` 交付独立报告，
      逐模块记录上游差异、适配结论、正反向用例、真实原生契约证据和未验收项；
      同步本目录和升级记录 README 的入口。不得仅引用旧 mock 或测试总数宣布兼容。
- [ ] 保留当前工作区改动，在隔离 worktree 中升级。记录应用提交、旧/新 OpenClaw
      版本、目标平台、Node/Electron 约束以及本地插件版本，避免混入无关修改。
- [ ] 以 `dev` 上次实际修改 `package.json.openclaw.version` 的提交为起点，回看之后的
      故障、性能排查及验证，含跨越起点仍在处理的会话。用当前提交、功能契约和复现证据
      核对已交付行为、待验证问题与仅在分支试验的方案。续做已有升级 worktree 时，
      对照上次验收的应用提交与本次基线，复测期间新增或变更的受影响链路。沿用的证据
      标明原应用提交、运行时和验证入口。
- [ ] 阅读旧版到目标版之间的 release notes、breaking changes 与实际代码差异。
      若使用上游 checkout，核对 tag/commit 与目标 npm 包；同时比较发布包的 dist、
      worker、CLI、SDK exports 和 manifest，不能只依据源码或发布说明。
- [ ] 跨越 2026 年 12 月 31 日的同步 SQLite SDK 兼容期时，逐项核对
      [上游替换表](https://github.com/openclaw/openclaw/blob/v2026.12.10/docs/plugins/sdk-migration/sqlite-async.md)。
      在目标实际发布包中验证常规启动、历史回读，以及开启可选执行插件后的准入和终态。
      [Goal 工具](../features/execution/goal-mode.md)、[ACPX 独立委派](../plugins/extensions/acpx/adapters.md#工具进度)、
      [失败回执](../plugins/extensions/runtime-services/services.md#精确执行失败代码) 和
      [Swarm Workflow](../plugins/extensions/swarm-workflow/workflows.md#验证范围) 仍有同步边界，须在移除旧 SDK 前完成等价替换。
- [ ] 为 Gateway 方法/事件、SDK API、插件注册、原生配置、存储格式、浏览器扩展和
      模型协议分别建立变化列表，关联下文受影响领域及产品调用方。
- [ ] 为每项原有补丁或本地差异明确选择：原生已覆盖、移到应用层、移到普通插件、
      接受原生行为变化，或保留窄接线。删除时同步修改调用方、测试、构建清单和文档，
      写明用户影响；不能仅以「上游有类似功能」认定等价。
- [ ] 按[随包 Agent 文档](../architecture/runtime-documentation.md)核对上游入口与现行产品行为。
      从目标包中验证文档索引、相关旧路径、构建品牌和模型实际看到的 Documentation 段，覆盖正常会话、项目文档优先和沙箱不可读的情况。
- [ ] 从未经修改的目标 npm 包重建。新版本创建自己的补丁目录与 source lock，
      重建 pristine contracts；不得修改版本号后沿用旧 anchor、迁移旧 vendor runtime，
      或添加历史/部分补丁形态的就地兼容。只允许当前精确形态的幂等。
- [ ] 核对插件裁剪策略与全部上游插件清单。新增插件逐项决定保留、裁剪或本地替换；
      未知插件应使构建失败，不能自动进入发行版或默认启用。
- [ ] 使用独立测试 profile，按各自边界备份产品数据库、Gateway state、插件状态及
      必要配置；凭据和原生日志不进入 Git。存储变更必须单独说明上游支持范围及恢复方法。
      数据准入失败时保留原库。
- [ ] 分别验证迁移升级安装、正常升级安装、首次安装和正常启动。正常升级必须覆盖
      跳过原生版本、实际 schema 待更新、失败/取消后恢复及全部现有数据保留。
      已有完成记录、OpenClaw 版本相同、版本顺序校验通过且无未完成事务时直接正常启动，
      不做宿主数据库预检或离线规范校验；实际原生数据准入由 Gateway 负责。
      正常启动仅刷新 `lastOpenedIdentity`，保留 `completedIdentity`；维护路径成功后才提交
      完整交付回执。记录失败报错，未完成事务仍精确绑定目标。
      集中声明目标 owner 与支持的来源 schema，不以相邻版本 if 分支串接升级。
      覆盖共享库版本已提交但参与者身份列尚未补齐的中断状态。用现有原生数据库升级探针
      验证同一组备份与排他锁下恢复、保留身份及历史，随后由真实原生入口写入参与者记录。
- [ ] 应用或 runtime 任一降低时先提示并等待用户选择“仍然启动”，确认后接回同一
      正常启动流程，验证受信主 frame、精确请求/目标、单次消费和退出取消。确认不能
      标记就绪或成为永久跳过；版本不可可靠比较、数据格式不支持及实际加载失败仍
      显示具体错误并保留数据，相同 schema 数字或用户点击确认不能代替实际兼容性。

工程流程见[补丁操作指南](../openclaw-runtime-patches.md)和
[构建脚本说明](../../scripts/README.md)。手动下载资源的地址、完整文件名和缓存位置统一维护在
[离线下载文档](../offline-downloads.md)；准备与打包命令见[开发指南](../development.md)和
[构建脚本说明](../../scripts/README.md)，不要在本文复制另一份下载清单。

## 2. Gateway、SDK 与跨进程契约

先核对原生请求/响应，再检查应用 adapter、共享校验、preload 和 Renderer 消费方。
对于删除或重命名的接口，不能继续发送旧请求，再用空列表或 UI 推断补齐含义。

| 接缝           | 必须对照的变化与通过标准                                                                                                                                  |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 连接与能力协商 | WS 初始化、认证、角色/scope、事件订阅、能力声明和错误形态；旧连接 generation 失效，重连重新读取权威状态，不创建第二个 Gateway                             |
| 聊天数据面     | `chat.send/startup/history/message.get/abort` 的 closed schema、回执、分页和事件；完整页与增量页的 session 身份分别核对，数据仍由指定聊天 controller 消费 |
| 会话与子任务   | `sessions.create/describe/list/changed/abort`、fork/reset、物理 sessionId、incarnation 与父子控制归属；以目标版本实际支持的原生会话投影为准               |
| 执行与交互     | whole-run lifecycle、`executionSettled`、原生运行 registry、Goal、问题与审批的身份/取消语义；接收、执行结算和工具清理分别确认                             |
| 插件 SDK       | package exports、注册方法、hooks、`runtime.subagent`、取消信号、trace/span 与 worker imports；所有本地扩展在目标 SDK 下实际注册，不仅通过应用类型检查     |
| 管理 API       | plugins、skills、cron、artifacts、progressCard、memory、worktrees、terminal、browser 与 config 的参数和返回值；区分可选能力缺失、无数据和读取失败         |
| 配置应用       | schema、null/省略/默认语义、`config.patch` 版本 hash、reload/suspend/restart 事件；文件写入、本地保存与运行时生效分别验证                                 |
| HTTP 资源      | Widget、媒体和预览的认证/来源/路径、大小与缓存规则；新资源 URL 或 descriptor 不能自行成为权限                                                             |

- [ ] 更新 `src/shared/openclaw/` 的原生契约/校验及 `src/main/engine/openclaw/`
      的对应 adapter。新增 IPC 同步 channel 常量、typed payload、Main handler、最小
      preload 和 `src/renderer/types/electron.d.ts`，验证权限及非平凡参数。
- [ ] 比较未知字段、缺字段、null、空结果、截断结果、冲突、拒绝、超时、断连和迟到响应。
      新增枚举先确认语义，不把未知状态映射为成功，也不静默丢弃有效原生内容。
- [ ] Gateway bundle、动态 SDK 与插件共用必要的原生状态模块实例；跨 bundle 验证
      grant/read/revoke、原生会话访问 registry、transcript write context 与 CLI-history
      boundary。不能只验证每个模块单独 import 成功。
- [ ] 保持 Main 的产品生命周期/权限/元数据、Gateway 的执行/原生历史、Renderer 的
      显示投影边界。不得恢复 `cowork_messages`、Main/Redux transcript cache，或由插件
      导入应用 `src`；required Runtime Services 不依赖可选插件注册时机。

参考：[架构](../architecture/02-architecture.md)、[进程模型](../architecture/03-process-model.md)、
[执行引擎](../architecture/05-agent-engine.md)、[数据存储](../architecture/10-data-storage.md)。

### 2.1 MCP Apps 原生生命周期

MCP Apps 使用原生认证 WS 接口。当前基线通过补丁 041 为已打开的视图续原生租约；
关闭视图停止本地交互和续租，视图及临时授权在剩余租约到期后回收。
完整契约见 [MCP Apps 宿主](../features/chat/mcp-apps.md#公开生命周期能力的边界)。

- [ ] 普通模型切换只更新当前会话，默认模型通过显式设置更新。用目标版本验证原 App 视图继续交互、
      已准备的上下文由新模型消费一次，并单独记录默认模型热更新后的视图行为。
- [ ] 重读目标版本 WS 派发、App view/disposer、SDK 与方法描述，核对公开续租、精确
      请求取消、可确认的最终视图释放和多窗口隔离。优先使用等价的公开能力，按补丁总账
      核对 041 的删除条件，续租和视图恢复按[宿主专题](host-and-release.md#appswidget-与跨轮资源)验收。
- [ ] 核对 TTL、授权范围、原生过期和后台收尾语义；分别测试本地 AbortSignal、已发出操作、等待审批/提问、断线、迟到响应，不把取消 ACK 当成副作用回滚。
- [ ] 验证原生 view/launch/history/formResource 返回形态，普通工具 descriptor 与问题预览引用各从认证来源准入。
- [ ] 回归精确 `updateId` 清理、文件 ETag/订阅、旧 session/incarnation/generation 拒绝、跨窗口影响及未知结果不重试；核对冷启动 draw.io 三种导出仍不依赖公网资源。

## 3. Thinking / Tool / Content 消息流与历史展示

**每次升级都要重新核对消息流适配。** 检查链路为原生事件/历史 → Gateway client →
准入与 reducer → history reconciliation → timeline pipeline → React/Lit 展示。
只有完整链路语义未变且回归通过，才能记录「无需重新适配」。

### 3.1 实时事件与段顺序

- [ ] 对照 reasoning/redacted-thinking、正文、工具前 preamble/commentary、tool call、
      update/result/error 的原生形态、owner 与序号。Thinking 缺失可能是模型能力或配置
      所致，不编造思考内容；工具前后多段正文不能合并后再按时间戳猜排序。
- [ ] 分别处理 delta、累计 snapshot、可替换段和 `replace:true`，覆盖空字符串撤回。
      累计快照不能再次 append；正文撤回不能清除独立 Thinking、Tool 或 preamble，
      迟到旧段也不能复活已撤回内容。
- [ ] 验证 sessionKey、物理 sessionId、runId、lifecycle/connection generation、
      toolCallId、entry identity 与各 owner sequence 的准入。重复、乱序及稀疏恢复事件
      不覆盖新内容，不能用一个全局 latestSeq 拒绝其他 owner 的有效补缺。
- [ ] 覆盖单次 run 内 Thinking → Content → Tool → Content、多工具并发/交错、
      多次模型 attempt/fallback、工具失败后继续回复，以及只有 Thinking 或空回复。
      工具状态不能取代整轮失败原因，错误后已有部分输出继续保留。
- [ ] 验证工具 `progressText` 与 partial result 分开更新，终态接管后清除临时进度；
      迟到 partial 不回退进度，input/result 补全不丢失。禁止为每个进度帧轮询历史。
- [ ] 对照 Tool Search 的核心 `dispatch_action` 包装及 Code Mode 嵌套记录。`exec({code})`
      展示原生标题与代码，普通 `exec({command})` 保持 shell 含义；`wait`、嵌套调用和
      取消使用原生事件，不增加第二套等待执行器或结果缓存。
- [ ] 区分 `chat.final` 的显示收敛、attempt 完成、Stop ACK 与真正 whole-run
      `executionSettled:true`。终态后迟到 delta 不重新开启运行，旧 run 不结束新 run。
      实时终态漏发且完整 `activeRunIds` 已排除原 run，或同一物理会话已确认空闲时，按原 run 的
      `agent.wait` 补证。覆盖已出现后继 run、自动压缩仍显示、确认超时带早先 yield，以及辅助请求先送达准备事件。

### 3.2 历史、重连与完整消息

- [ ] 运行中重连或首次打开活动会话时，同时对照 `chat.history.messages`、
      `inFlightRun.text` 与 `inFlightRun.events`。无正文的进度事件不能抹掉独立 text；
      迟到历史补入旧消息，但不能覆盖已接受的更新实时尾部。
- [ ] 比较刷新前后 Thinking/Tool/Content 的原生显示投影、原生 entry ID 与 commentary。
      回读按原生历史顺序展示已持久化内容。实时与回读的 Thinking 交错差异按各自证据记录。
- [ ] 验证初始历史、旧页、增量页、message get 和分块补全的 cursor、offset、字符预算、
      truncated 标记及取消。缺失一页不是消息被删除；完整消息读取不能吞掉独立 commentary。
      最新页没有可见行时仍可向上加载。旧页并入折叠过程后显示本批进度，保留阅读锚点。
      失败或游标没有推进时保留现有内容和游标，允许重试。换代后丢弃旧响应。
- [ ] 覆盖分页期间追加消息、分支 leaf 变化、reset/fork、冷归档读取和读失败重试。
      当前会话/连接/历史 generation 变化后旧读取失效；读取失败保留已显示内容，
      不提交空成功快照。已有会话的发送和导出仍受各自的权威历史门禁，普通新会话的
      首条发送按[流式专题](streaming-and-execution.md#首发重连与整轮结算)单独验收。
- [ ] 工具 input、失败 detail 和 compaction detail 仅凭原生身份有界补取。超大结果、
      补取超限或临时失败保留可诊断占位，不根据「已截断」文字猜原文或永久空结果。
- [ ] 实时用户气泡、`session.message` 和历史接管按原生身份/幂等键去重。
      连续发送相同文字仍显示两次，不能用文本相等合并真实输入。

### 3.3 输入、过程折叠与阅读交互

- [ ] 核对 `queueMode:followup`、`pendingInputs`、`inputReceipts`、独立 pending 分页、
      `suppressCommandInterpretation` 和精确撤回。接收 run 与后继执行 run 不混淆；
      普通尚未持久化输入不误入排队卡片，消费后正式用户消息及时出现。
- [ ] 排队编辑与引导在精确撤回成功后才提交新输入身份，沿用已批准的附件、引用和权限。
      运行切走时检查原生 followup 接管。引导从排队卡片交接到实时消息只显示一次，按
      `steerTargetRunId` 与迟到的工具、正文及回读历史对齐。结束后同轮引导进入处理过程，
      搜索按可见顺序定位。显示位置未确认时，提交仍沿用原生准入。
      消费与撤回竞争、回执不明时保留输入并后台核对；只有确认原输入已撤回且替换未发出时
      才提供手动恢复排队。见[待处理输入](../architecture/15-chat-rendering.md#原生待处理输入与排队发送)。
- [ ] 挂起引导同时具有 `steerNow.status:available` 和握手能力 `chat.steerNow` 时显示「立即发送」。
      桌面回归同目标双击合并、响应丢失后只读核对。普通 followup 保持原顺序。
      用 `node tests/openclaw/runtime/pending-input-smoke.cjs <runtime-directory> --steer-now`
      在目标包复验后台命令等待、重复请求去重、重连和独立 Stop。
- [ ] 覆盖首条输入已接收但 transcript 尚未创建、发送与停止竞争、结果不明、重连及
      Gateway 重启。保留草稿与原请求身份，先核对原生事实；不能盲目重发或自动执行中断输入。
- [ ] 主聊、侧聊、Goal、结构化待答和 Swarm 使用各自的提交规则。Team 模式提示随普通聊天提交。
      附件、引用、网页上下文和功能标签的异步准备绑定原草稿身份；旧 ACK 不清空新草稿。
- [ ] 用原生 `commands.list` 回归桌面与 Chrome 的菜单和斜杠建议，分别验证命令、参数、
      `source: skill` 标签、当前助手/会话切换，以及显式手输命令。桌面 `/fork` 和 `/followup`
      可通过手输提交，目录不建议这两项。Chrome 额外核对宿主对命令目录与提交的能力限制。
- [ ] Thinking/Tool 过程折叠、用户展开状态及 live→history 的接管保持稳定，关闭/重开
      过程详情不丢失有效内容。展开全文、复制、代码与 Read/Write/Apply Patch 展示复用
      同一原生参数/结果，不把任意 JSON 猜成业务卡片。
      Apply Patch 在实时和历史中按文件显示差异，覆盖多文件、移动和删除，解析失败时仍能
      查看原始参数。验证文件差异和长工具输出的独立折叠与搜索定位。
      检查已结束的过程摘要在桌面、独立工作区和 Chrome 的历史接管。临近最后回复的 MCP App
      卡片保持原生顺序和独立入口，展开摘要或切换工作区后仍能打开。
- [ ] 用真实流验证未闭合代码/公式/Mermaid、长工具输出、图片加载、音视频播放和本地
      HTML 链接。Markdown/错误/工具输出继续清洗，媒体与路径经受控打开通路。
- [ ] 验证向上阅读暂停跟随、历史窗口锚点、搜索定位、选择/引用、窄窗口、主题与
      独立工作区。用长流、完成快照和迟到历史检验跟随平滑及阅读位置。工具行换位保留
      展开状态和键盘焦点。开启系统「减少动态效果」后仍验证既有动画。
- [ ] 模型和用量以实际原生 run/history 为准；fallback 后显示实际模型，最近请求的
      上下文占用与累计 Token 分开，过期或未知预算不得显示为准确值。桌面整轮耗时用
      同一原生 run 的可信终态起止时间，只显示在该轮最后一条可见回复或失败行。缺少
      时间或归属证据时省略，迟到终态在下次权威刷新后补齐，覆盖停止、刷新和旧历史。
      运行中区分整轮耗时与静默等待，同轮原生重试保留已确认的起点。重连保留已接收的
      参数字符数，收到当前连接的新进度后恢复显示最近更新时间。

实现与回归入口：`src/renderer/libs/openclaw-chat/{gateway,model,pipeline,components}/`
及 Cowork chat/composer；完整契约见[聊天渲染](../architecture/15-chat-rendering.md)。

## 4. 上下文压缩、预算与物理会话切换

- [ ] 对照原包的 agents.defaults.compaction 严格 schema，验证旧配置经完整、最小和仅认证同步后均可原生加载。覆盖旧字段残留、热重载与新建配置。

- [ ] 分别验收用户手动压缩、模型/预算触发的自动压缩，以及溢出、超时等恢复压缩。
      对照开始、准备、进度、完成、失败、取消和跳过的原生生命周期及原因；不能只测
      普通成功路径或以普通聊天 final 判定压缩结束。
- [ ] 复验[工具轮前缀摘要为空](streaming-and-execution.md#工具轮预检后压缩摘要为空)。
      按请求用途对照模型请求和原生结算，记录目标版本的恢复结果，再决定是否需要原生修复。
- [ ] 手动 `sessions.compact` 的 `operationId` 绑定一次提交，使用
      `sessions.compaction.status/abort` 核对与取消同一操作。覆盖排队、准备、运行、
      终态清理期间取消，以及取消早于迟到 admission。
      独立 `/compact` 走同一操作入口。精确终态先到时验证可继续聊天，迟到 RPC 只补同一操作的展示。
      桌面上下文圆环的操作保留正文、附件、引用与模式，运行中可查看用量。Chrome 分别覆盖
      空草稿菜单直接执行和命令标签随提交执行，重连后只核对原压缩操作。
- [ ] 请求超时、断线、会话级 `no-active-run` 不构成操作终态，不重发压缩、不解除
      发送隔离。Gateway 重启后的未知结果明确提示未确认，并验证迟到提交取消围栏。
- [ ] 验证自动压缩与活动模型 run、工具执行、停止、重连、Goal 续跑和跨会话转发并发。
      原生写入 claim、incarnation 与目标会话所有权不混用；不能关闭写入保护来消除错误。
- [ ] 比较压缩后的实际模型输入、工具 call/result 配对、system prompt、角色文件、
      工程规则与必要上下文保留。压缩摘要不能替代原始 transcript；不维护产品摘要库。
- [ ] 检查压缩标记、Token 指标、摘要详情与有界补取。缺少摘要仅按原生 entry ID 查询；
      `markerExpected:false` 的成功不伪造持久标记、不反复补查。失败/跳过不能显示为成功。
- [ ] 原生压缩若产生后继物理 sessionId，先用匹配 key/连接/历史世代的权威历史确认，
      再原子替换身份、分页与上下文占用。旧 sessionId 的流、补取及预算全部失效；
      活动 run 只有经后继 `hasActiveRun/activeRunIds` 证明仍归属它时才重绑。
- [ ] 核对 `totalTokens`、`contextTokens` 与 `contextBudgetStatus` 的实际口径和模型
      窗口有效性。当前占用分母优先用 `promptBudgetBeforeReserve`，不能以剩余预算或
      预估值冒充。分子缺失时可用同一预算快照的 `estimatedPromptTokens`。同物理会话和模型
      的活动轮次暂缺用量时，上一笔已知值只作带 `~` 的展示。终态、压缩、分支、重置和身份变化使旧值失效。
- [ ] 对照内网维护请求的 purpose/human initiation、模型端点与凭据。
      手动 `/compact` 附加要求若目标 RPC 仍不支持，应继续明确拒绝，不能静默丢弃。

入口：聊天 `chat-controller-compaction`、Main 的 `runtime/native-support/`、
当前版本压缩补丁与 `native-compaction-lifecycle` / controller compaction 测试。

## 5. 摘要视图、任务进度、输出与来源

下列内容名称相近，但数据源和生命周期不同，升级时必须分别验证：

| 展示                   | 权威来源                                                                  | 不能作为替代的证据                             |
| ---------------------- | ------------------------------------------------------------------------- | ---------------------------------------------- |
| 上下文压缩摘要         | 原生压缩记录及精确详情                                                    | UI 摘要面板、成功提示或自行整理的文本          |
| 聊天标题栏「摘要」     | 当前会话的 Goal、progress card、子会话与资源 metadata、Team/Workflow 关联 | 扫描工具参数、工作区文件或其他会话记录         |
| Thinking/Tool 过程摘要 | 当前 Renderer 的原生 timeline 投影                                        | 新建一份持久 transcript 或重写原生段顺序       |
| 团队/流程汇总与交付    | 对应批次、原生执行与交付回执                                              | 成员最后一条回复、ACK、Graph 已无 running 节点 |

- [ ] 摘要按当前会话展示 Goal objective、任务进度、子智能体、输出、来源、
      Swarm Workflow 与 Agent Team；无关会话和旧 generation 的数据不能出现。
      Goal 和 progress card 各自使用原生生命周期及入口。
- [ ] 对照 `progressCard.changed` 与 `progressCard.get` 的 revision 和作用域。手动刷新
      绕过缓存执行只读 `get`，不会调用可能发起模型工作的原生 `refresh`。暂态失败保留
      已确认卡片并显示错误，明确 `null` 或撤权时清理，同 revision 可确认刷新，旧结果
      不接管。
- [ ] 回放 Code Mode 下进度工具入口错误、后续实际工具成功的顺序。核对目标原生是否清理
      已恢复的工具错误及实际整轮结算，失败的进度更新仍可展开工具详情，已有工具结果与交付保留。
- [ ] 输出通过认证 `artifacts.list(sessionKey,messageRole:'assistant')` 与助手明确
      交付引用形成；工具 Write 参数、任意触及文件和用户附件不冒充助手交付。
      核对 artifact ID、附件身份、message seq、managed-media 伴生关联与截断补全。
- [ ] 来源使用当前已加载的用户附件/文件引用，以及成功且具有原生 externalContent
      归属的 `web_search/web_fetch` 结果；覆盖真实 `dispatch_action` 与 Code Mode 嵌套结果。
      不调用不存在的 `sources.list`，不采纳普通助手链接或任意 custom JSON。
- [ ] 输出与来源去重不跨消息猜路径；仅在去重身份中忽略网页 fragment，实际打开保留
      锚点。按需复用文件/图片/浏览器预览，不调用下载来制造副本，不在 metadata 复制 base64。
- [ ] 验证三条预览、「查看全部」资源 Tab、输出空态、失败保留已确认条目及重开重试。
      不可打开的内联文档、丢失文件和超大资源显示真实限制；切换会话后的旧读取不打开系统工具。
- [ ] Team 计数以真实协作批次/群聊房间、Workflow 以关联流程为准；子智能体用原生会话
      状态与累计用量。关闭详情 Tab 保留摘要入口，关闭可选插件则按契约隐藏其入口。
- [ ] 首次有意义内容只自动展开一次，不抢焦点或切换 Tab；手动关闭后轮询、新条目和
      切回会话不重新打开。主题、窄屏、键盘及独立窗口保持可用。

入口：Cowork `components/display/summary/SessionSummaryPanel`、资源列表/打开逻辑，
聊天 `chat-summary-resources`、`session-summary-resources`、`process-summary-takeover`
及对应测试；数据边界见[聊天渲染](../architecture/15-chat-rendering.md)。

## 6. 执行、审批、Goal 与助手

### 6.1 准入、结算与恢复

- [ ] 发送先准备并回读原生权限、sessionRoot/cwd、模型与身份，再委托一次原生提交。
      未知发送/启动保留 unknown，查询相同身份；不凭最新消息、run-ID 后缀或 prompt
      标记推断授权或执行结果。
- [ ] 只有匹配整轮的 lifecycle terminal 且 `executionSettled:true` 建立执行结论。
      required-child join、工具 scope 清理、插件 custody/cleanup 各自核对；停止 ACK、
      idle、owner 更换或某 attempt 结束不能替代结算。
- [ ] 完整应用重启与同一应用内 Gateway 重启分别验收，普通主会话均按原生 durable
      recovery 核对自动续跑、精确身份与并发 owner。重启后的恢复由原生持久记录和 owner
      裁决，覆盖重启前已有的可恢复运行。Main 不重放输入，也不补发 abort。
- [ ] 覆盖权限应用失败、模型不可用、首事件前取消、断线后迟到接收、后台会话停止、
      自动重连和退出期间的排队重启。旧 generation 的通知不能更新新运行或重启已退出应用。
- [ ] 逐项验证原生重启恢复、登记错误的自动重试和 Goal 后继轮，含同一前驱的竞争、
      yield 后重连及用户 Stop。对[每条已登记的错误](streaming-and-execution.md#已登记错误的自动续跑)
      分别记录目标版本是否仍适用、是否需适配或可退役，附实际错误码、原生回执和正反例证据。

### 6.2 权限、交互与目标模式

- [ ] ask/auto/full 正确映射 guarded/workspace/full；新会话默认与当前会话权限分开。
      活动 run 期间变更显示 pending，原生回读失败禁止发送，不用全局 full 兜底。
- [ ] 登录、退出和配置同步保留桌面内嵌 Agent 的 `tools.exec.notifyOnExit:false` 政策，
      真实后台命令完成不会唤起额外模型轮次，原生查询、等待和取消仍可用。外部执行器
      继续按自身配置，历史内部完成通知按来源识别。
- [ ] structured question 与 automation approval 核对 request/run/session 身份、
      用户选择、超时、停止、重连和重复回答；运行参数的等待期限仍实际生效。
- [ ] 并发子执行、Team 或 Workflow 的同名问题按原生 request 分开展示，权限审批暂时
      隐藏问题时保留草稿。多窗同答只允许一个请求提交，未知答复只读核对 pending，停掉
      一名成员不结算其他成员。缺 SID 的受管审批仍限单次决定，不借用当前会话授权。
- [ ] Goal 创建、暂停、显式继续、等待用户、完成/失败与预算限制逐状态验收。
      goalId fence、停止 latch 和自动续跑门禁有效，普通继续不能暗中恢复 paused goal。
- [ ] 编辑、撤回、fork 绑定合法持久 entry，在 Goal、reset、sending、压缩、
      历史未就绪和身份缺失时保持门禁；不能只在界面禁用而让后台路径绕过。
      有原生 entry ID 和正式回复结束原因的旧回复，缺少本地运行回执时仍可分支。新分支
      在选中的完整回复处截止，自动打开并在后台加载运行记录。ACP 与 Worktree 按各自能力限制。

### 6.3 助手、原生 SubAgent 与用量

- [ ] 助手创建/保存/启停、独立模型、角色文件读写与冲突保护正常。
      角色目录固定 `stateDir/agent-workspaces/<agentId>`，工程 cwd 与项目 `AGENTS.md`
      仍按原生规则加载；切换助手创建新会话，不搬历史、不改项目规则。
- [ ] 助手软删除保留历史身份与角色文件，不调用会清除原生会话索引的 `agents.delete`。
      同名新助手获得新身份；配置同步、cron 归属与历史团队引用不被重新绑定。
- [ ] 子任务查询使用 `sessions.list/describe` 与 `sessions.changed`。发现历史子任务时
      分页读取原生会话，按返回的 `spawnedBy` 精确筛选。取消权限按所属原生控制关系核对，
      单独的 `parentSessionKey` 不授予取消权限。
- [ ] 子会话 queued/running/done/failed/interrupted/killed/timeout、嵌套导航、取消、
      完整快照替换及旧响应隔离正确。界面状态来自当前原生投影。
- [ ] `sessions_spawn(visible:true)` 的可见子会话按实际助手、工作目录和权限核对
      继续对话，输入仅进入该子会话。回归隐藏或身份不匹配的拒绝、首条任务归属，以及
      Stop 仅作用于该子会话及其受管后代，父会话可继续使用。
- [ ] 普通 SubAgent、原生 Swarm 分组、可选 Agent Team 与 Swarm Workflow 独立。
      不把长期助手 roster 自动加入跨角色 allowlist，不用原生 `agents team create`
      直接替代产品房间。累计 usage 与本轮上下文快照不能混用。

### 6.4 Code Mode 执行与会话中间结果

- [ ] 核对现有 Code Mode 开关及 QuickJS 执行器配置，实际验证 exec、wait/resume、
      失败与取消。缺失执行器不能降级为 Node VM；普通 JavaScript 变量、当轮
      `results.save` 引用与显式 `await store/load` 的生命周期分别验证。
- [ ] 验证已完成 cell 的 JSON 值可跨 cell、后续用户回合和 Gateway 重启恢复；
      会话之间隔离，失败或取消的未完成 cell 不提交缓冲写入。覆盖超限拒绝、覆盖与
      删除后读取；按目标版本核对单值/总量限制，不将历史旧值视为已物理擦除。
- [ ] 保存与恢复由原生会话的 `openclaw.code-mode-store` entries 负责，检查其不进入
      面向展示的聊天历史；Main/Redux 不复制中间结果，也不新增 VM 或等待快照缓存。
      使用精确整轮 `executionSettled:true` 终态核对，重启前确认关闭结果，不重发未知执行。

参考：[权限管理](../features/execution/openclaw-permission-management.md)、
[运行参数](../features/execution/agent-runtime-settings.md)、
[助手](../features/assistants/profiles-and-subagents.md)、[执行引擎](../architecture/05-agent-engine.md)。

## 7. 工程、Worktree、共享终端与记忆

- [ ] 普通工程和原生 Worktree 都验证实际 cwd/sessionRoot、中文/空格路径、创建失败与
      不确定回执；审批、文件预览、Review 和工具执行使用真实检出根，不用源仓库代替。
- [ ] Worktree 的 `sessions.create(worktree:true)`、可见子会话接纳、继续已有身份、
      `worktrees.list/restore/remove/gc` 及引用保护正常。未知创建不再分配第二个 checkout；
      `worktreePreserved` 或未知删除不直接删目录/分支。当前 Worktree 会话仍限制复制/fork。
- [ ] 无提交分支只在原生明确拒绝且回读确认会话不存在时，提供用户确认的初始提交。
      取消保留草稿、附件和 Worktree 选择，确认后保护无关暂存项，提交成功才重走原生
      创建；已有本地 HEAD 无远程分支仍可创建。加入未知创建和提交失败的负例。
- [ ] Gateway 运行时，从首页切换默认工作目录，在同一进程回读应用的任务根和已配置的
      受管 ACP 目录后保存偏好，失败保留原偏好。Gateway 未启动时，核对保存后在启动时应用。
      随后首条任务使用新根，切换完成无需等待历史会话、插件全量发现或关闭的应用面板。
- [ ] 已有普通会话更改 cwd 必须确认当前会话及后代空闲，提交前复核原目录、原生绑定
      和最新回执。覆盖忙碌、未知提交、Worktree 及外部会话的拒绝。新发送或
      新终端应用新 cwd 与原生 mode/root，旧 PTY、角色和历史保留原身份，迟到发送意图
      的 `expectedWorkspaceRoot` 失效，历史相对链接以点击时所属会话目录解析。
- [ ] 原生全局 worktreeRoot/acceleration 通过带 `baseHash` 的配置 patch 保存并回读，
      只影响新分配；配置同步不覆盖这些非产品副本字段，冲突/超时不自动重放写入。
- [ ] Review 以 `sessions.describe/diff` 和前后 incarnation 核对真实 checkout。
      原生基线、scope/commit 与路径校验正确；共享目录的修改不能宣称全部来自本 Agent，
      `.agent-tasks/` 只作展示分组，不从原生差异删除。
- [ ] 共享终端绑定已准备原生会话，由 Gateway 拥有 PTY/buffer。创建、shell/args/cwd、
      输出 offset、输入、取消/关闭及助手发现实际有效；断线只 attach 原 PTY，不 reopen
      或重放未知输入。关闭/隐藏 Tab 和终止执行的含义分开。
      Windows 分别验证显式关闭终端、shell `exit` 和终端仍打开时关闭 Gateway。核对尾部
      输出、PTY 清理及 Gateway 进程实际退出。
- [ ] 验证多终端、Windows 输入法、独立窗口与后台会话归属。不把 UI 选中终端推断为
      助手可识别的「当前终端」；terminal banner 变化仅作展示验收，不当作启动证据。
- [ ] 记忆面板用当前助手调用认证 `memory.search` v2 与 `memory.status`，核对返回的助手和提供方身份。
      验证部分覆盖、实际索引故障和 embedding 健康。仅预览经当前工作区校验的 Memory Core 文件命中，
      有明确绝对工作区时离线仍可浏览本地文件。强制索引重建按[离线维护流程](../features/assistants/profiles-and-subagents.md#记忆与历史)单独验证。
- [ ] 从扩展页分别启停 Knowledge 和 Memory Wiki，核对 Knowledge 切换当前提供方，Wiki 独立启用。
      验证当前助手的目录、正文和分页，区分空库与读取失败。切换助手或页签后拒绝迟到结果，
      两者均关闭时复验默认 Memory Core。

参考：[Worktree](../features/workspace/worktree.md)、
[共享终端/审阅 IPC](../architecture/03-process-model.md)、[执行引擎](../architecture/05-agent-engine.md)。

## 8. 定时任务、结果收件箱与系统任务

- [ ] 对照 cron schema、事件、job/run 查询和 mutation。at/every/cron、时区、
      夏令时边界、非法时间、启停、编辑、删除和手动运行都按原生行为验证；
      不在应用新增第二套调度时钟。
- [ ] agentTurn/systemEvent 的 payload、owner、隔离会话、工作区、权限、模型覆盖与
      delivery 正确。普通编辑保留表单未建模的原生字段及列表外模型；model 省略为保留，
      `null` 为清除。新建显式 `delivery:none`，不靠上游默认规避外发。
- [ ] 手动运行与真实定时触发分别检查原生 run/session 身份、模型请求和权限审批。
      接收 ACK 不显示完成，无人值守不自动 full；超时不重复提交第二次运行。
- [ ] 对话创建、权限受限且符合条件的 `current` / `isolated` 高级助手任务，从详情按当前
      配置版本授予和撤回「完全权限」。在隔离环境用同一个工作区外写入验证授予后可执行、撤回
      后恢复原限制；过期版本和非管理员变更仍被拒绝。原对话权限、任务 owner、通知及工具范围保持有效。
      「请求批准」清除任务级覆盖，回到 Gateway 默认策略。实时和待审命令审批均按原生
      `cronExecutionSource` 显示定时任务来源。来源字段只用于展示，另核对实际审批结果。
- [ ] 冷启动先订阅再读取，等待 Main 的 Gateway readiness；不以提前空成功列表掩盖
      冷启动，不在 Renderer 加与宿主冲突的独立初始化期限。退出先停止 polling。
- [ ] 首次同步持久 baseline，不把全部旧历史变成未读；增量同步跨多页追赶，
      watermark/catch-up 在中断和重启后继续。单 job 快速同步不冒充权威全量清单。
- [ ] 若升级改变原生 run ID，沿用一次性收件箱截止策略。保留任务和现有条目，将旧条目标为已读，
      截止前完成的历史留在原生运行历史；截止后完成的结果正常入箱。避免逐条迁移旧 ID。
- [ ] receipt 以原生 task/run 身份去重，重复 upsert 保留 readAt；失败结果可读，
      未读计数、筛选、标记已读和详情跳转一致。正文仍按原生 session 读取，不复制历史。
- [ ] 运行中结果拒绝删除；删除/reconcile barrier、分步 artifact 清理、持久 tombstone
      与丢失响应后的幂等正常。部分清理失败保留可恢复记录，不能删除后又被同步复活。
- [ ] 用原生 `declarationKey` 验收长期记忆整理的系统归类与保护，既有旧版原生心跳仍归系统。
      用户、助手和模板创建的任务即使有声明标识也归自定义；纠正已有结果分类时保留 `readAt`。
- [ ] 原生结果已清理、Gateway 离线、历史单页失败和助手软删除分别显示真实状态，
      不创建空 transcript 或用空列表认定全部任务已删。
- [ ] 运行中重启 Gateway，核对原生 job/run 回执与实例更换，确保记录明确中断、同一
      失败只出现一次；无法确认归因时保留实际错误。长时记忆维护任务回归投递与执行结果
      的独立展示，原生未返回的写入统计保持未知。
- [ ] 「完整会话」用精确原生会话读取历史，验收 `openclaw.nested-tool.v1` 的调用及结果
      配对、过程折叠、未知形态保留。「运行详情」独立展示已有回执和投递状态，缺 transcript
      仍可查看。执行失败、整体完成未知、投递错误或诊断告警的 `NO_REPLY` 结果继续显示。

入口：`src/main/scheduler/`、`src/main/ipc/scheduledTask/`、
`src/shared/scheduledTask/`、结果 Store 与 Renderer scheduled-tasks；
完整契约见[定时任务架构](../architecture/08-scheduled-tasks.md)。

## 9. 插件、技能、MCP、Hooks 与产品扩展

### 9.1 管理、安装与有效清单

- [ ] 在目标 SDK 下核对 manifest/schema、main/setup/provider-policy/provider-contract/
      capability catalog、tools/RPC/hooks/widget kind 注册及来源。安装目录存在不证明
      已加载；不能只 import index 来证明 CLI/Gateway 选择了正确入口。
- [ ] Extension 查询、启停、安装/更新、卸载分别验证运行态回读、reload/refresh 与
      必要重启。已提交但响应丢失先查 inventory，不重复破坏性 CLI 操作；
      文件锁失败保留真实原因，不以 stop/mutate/start 或强制重试绕过原生生命周期。
- [ ] 分开验证 `plugins.list` 的期望开关与实际 `runtime` 健康状态：注册/服务失败
      显示错误，`unloaded` 不推断失败；`needs-setup` 即使没有缺失环境变量也显示
      配置警告。清单成功后能清除旧错误，不为展示错误修改开关或管理权限。
- [ ] 测试本地目录/压缩包导入、换包/文件变化、取消选择和部分安装失败。选择安装包后直接提交，
      原生校验声明、来源、包身份和 staging。未知格式拒绝，不把上游 bundle 识别能力当作产品已实现转换。
- [ ] 已安装扩展一次点击即可启用。原生要求确认时，Main 只处理原连接上同一插件的
      预提交响应。声明变化使旧确认失效。另验离线启用、operator grants 和独立的 App
      代码 hash 信任。安装等待覆盖依赖准备与运行时应用。普通 RPC 超时后先核对结果。
- [ ] 多入口包分别核对 manifest owner、原生子条目 ID、精确安装路径和市场身份。
      以原生 metadata/ownership 为准，不按 ID 前缀猜归属；CLI 最终回执匹配实际
      子条目，列表、配置、更新和卸载使用同一已核验目录。验证无预授权子条目的新安装，
      以及已提交失败回包中的 owner/代表条目对账，不能因包级扫描没有子 ID 误判已卸载。
- [ ] 原生明确已提交、后续应用失败时，保留 `installationCommitted`、可确认身份和
      安装路径，市场仍记录本次版本；市场安装响应不泄露内部路径、凭据或原始错误。
      未知结果不冒充提交，仍可能被原生读取的临时源不能被清理，不自动重复安装。
- [ ] 卸载覆盖明确未发送、已发送后超时/断线、原生拒绝与目录部分删除；只有明确
      未发送才允许离线 CLI 恢复。结果不明先核对权威清单和本次包路径，不能重放卸载。
      同一 Gateway 的后续清单变化可能确认延迟卸载，必须同时核对原目录与原生归属；
      Gateway 换代或目录仍在时保留未确认状态。
      安装时才启动 Gateway 的场景也要检查网络策略、原生重启要求和实际运行态收敛。
- [ ] Windows 普通目录、junction、坏链接、恢复副本、worker/CLI 清理与真实原生
      卸载验证不跟随链接误删宿主 runtime；不放宽原生 hardlink/文件引用校验。
- [ ] Skill 有效赢家按目标原生目录优先级与会话 cwd 核对，验证工程 `skills/`、
      `.agents/skills/` 与其他同名来源、删除后的回落及 Windows 沙箱读取配套文件。
      管理页的主助手清单与真实模型运行分别检查，区分 `eligible` 和 `enabled`，测新扫描、
      watcher 延迟和启停后的迟到响应。关闭赢家不自动改用下一份。手动导入后的即时发现按
      [宿主专题](host-and-release.md#插件发布技能与离线资产)复验 049。
- [ ] 对照 055，在受管 Gateway 与 CLI 中发现 `~/.agents/skills/`，验证来源标记
      `agents-skills-personal` 及真实同名解析。工程和助手工作区的技能优先，个人技能优先于
      `stateDir/skills/`。覆盖目录联接、删除后的回退和沙箱可读的已授权资源路径。
- [ ] 验证 `skills_search/skills_read` 按需发现已安装技能：即使提示词目录因预算省略，
      仍可搜索并读取完整说明；覆盖元数据/有界正文搜索、完整读取超出搜索前缀的正文、
      禁用及禁止模型调用的技能过滤。用与产品导入相同的 `stateDir/skills` 位置验证。
      配置同步保留明确设置的原生技能自动学习模式 `skills.workshop.autonomous.mode`。
- [ ] 撤销读取权限后仅保留元数据搜索，正文搜索与完整读取不能绕过权限；Code Mode
      的 `skills.search/skills.read` 使用同一原生目录和权限。读取技能不授予执行权限，
      Main 不建立第二份技能索引；工具可用性与真实模型会否主动选用分别记录。
- [ ] MCP 用户配置与 Extension 提供项分开，扩展连接参数只读，独立启停服从原生
      归属与管理权限；关闭的连接仍可显式测试，测试不修改保存配置或启用状态。
      真实验证连接、工具/资源/提示发现、资源读取、
      调用、取消、timeout 与进程退出；Windows npm/npx、嵌套包 bin、中文/空格路径
      和 Chrome MCP 均要握手，不能把某条批处理诊断直接判为连接失败。
      Windows 用扩展提供的 stdio MCP 验证连接测试和会话工具发现。随包 npm/npx 入口优先于
      继承的同名命令，Gateway 直接调用 Node 时解析随包 `node.exe`，嵌套包 bin 经受管脚本保留
      预加载。显式 npm 用户配置优先于随包默认值。
- [ ] 对照 056，用随包 CLI 核对 `mcp list`、`mcp show`、具名 `mcp show` 与 `mcp status` 的文本及 JSON，
      验证 `status --verbose` 沿用同一清单。用 `tests/openclaw/runtime/mcp-cli-list.native-smoke.mjs` 复验。
      覆盖仅扩展声明的服务、显式同名覆盖、停用覆盖、脱敏、未知名称和工作区无法解析时的
      stderr 提示。`doctor`、`probe` 的具名连接检查与当前会话实际工具准入分别验证。
- [ ] MCP 导入导出覆盖 `mcpServers` JSON/JSONC、含糊的 HTTP 类型
      选择、同名跳过或改名、部分失败及新条目默认关闭。导出只接受可管理连接，默认清空
      环境变量与请求头值，两类凭据独立确认才写入。回导检查待补凭据及原生测试连接。
- [ ] Hook 文件、开关、数据库与配置事务一致，拒绝不支持的链接和半成品发布；
      父扩展变更刷新附带 Hook/MCP，不只翻转旧卡布尔值。
- [ ] 市场默认无业务 provider 时显示未配置；只支持已接入的 extension/skill/mcp。
      核对安装来源/版本、更新对账与受保护同名项，不凭空恢复公网 catalog 或厂商默认目录。
- [ ] 分别验证市场更新、本地重新导入和父扩展更新，更新保留用户明确停用状态；
      无市场映射的本地/系统同名项不能获得市场更新权限。按实际交付能力记录不适用项：
      当前 Hook 无独立市场更新入口，Skill/Hook 无独立执行测试按钮，不能以模拟按钮代替验收。
- [ ] 清单读取失败保留最近确认状态与错误，迟到查询不覆盖新操作。配置同步尊重显式
      optional disable，受管适配器遵循所属设置；通用插件入口的保护同时由 Main 强制。

### 9.2 每种扩展的独立验收

| 扩展/能力                                 | 升级必须验证的行为                                                                                                                                                         |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Runtime Services                          | required 保护、原生受限读取/授权、执行结算/cleanup、禁用可选插件后的回执对账与清理；不得依赖可选插件或复制 transcript                                                      |
| ask-user-question / automation-permission | 问题/审批注册、等待/超时/取消、身份与重连恢复；非交互维护请求不能伪装为人类发起                                                                                            |
| agent-team                                | 协作 Graph、seal/whole-run 结算、独立验收、群公开镜像与内部历史、来源汇总、定向 @/引用、holding FIFO、unknown 队头、模式提示的普通发送与排队、设置冲突、禁用后 custody 及借用来源保留 |
| swarm-workflow                            | 原生 owned-run 准入、DAG/revision、任务信封、人工介入、暂停/停止、批次分页、产物 hash、独立验收、精确结果投递；预算区分排队/执行，旧执行和工具清理未确认时不重试           |
| browser-control                          | 唯一 browser 工具、真实 guest/目标/权限桥、文件边界与取消；模式切换不产生两个提供方                                                                                        |
| smart-canvas / 原生 Widget                | kind/resource 注册、真实 `show_widget` 准入、认证 `canvas.document.view`、CSP/origin/source/generation、嵌套核心工具身份及去重；建议先确认加入草稿，再由用户发送           |
| stt-local-cli                             | 显式开关、模型路径/依赖、录音与附件转录、取消/释放、离线可用性；关闭麦克风入口不误关闭独立附件转录                                                                         |
| tts-local-cli                             | 原生 `tts` 工具与本地 speech provider 注册、独立模型选择、缺失模型撤下 provider、试听/朗读及取消释放；语音页选择不覆盖扩展设置，下载文件共享                               |
| typesafe / 决策模型                       | 原生 `decision_evaluate` provider、schema、模型/凭据配置、条件托管及失败行为；不绕过会话权限                                                                               |
| acpx / 外部 Agent                         | setup 预编译、目录发现、连接/session/replay/cancel 与外部 MCP；保持外部执行器边界，不能假定拥有本地 managed-run 的结算/清理保证                                            |
| 原生 Workboard                            | boards/cards CRUD、expectedUpdatedAt 冲突、ready 派发、start/stop 与真实 session/run、事件后刷新、可选关闭；四栏 UI 不冒充另一套调度器                                     |
| OpenAI / QuickJS 等受管适配器             | 通用插件入口禁止绕过所属设置启停/删除；QuickJS worker/WASM、Code Mode exec/wait/取消实际可用，缺失执行器不得自动降级到 Node VM                                             |

- [ ] 可选插件逐个覆盖关闭、开启、运行中关闭、快速关闭再开启、Gateway/应用重启、
      历史读取和删除。关闭隐藏工具/导航/功能标签，保留约定历史；旧草稿选择与在途
      发起失效，但正文、附件和引用不丢失。
- [ ] Agent Team、Swarm Workflow、Workboard 与原生 collector 分别记录结果。
      插件 accepted/ACK、某节点完成、Graph 不再 running 或可选插件关闭，都不能推断
      整个执行及工具已结算。
      Agent Team 中断讨论在无待发输入且持续 `unknown` 时降低后台查询频率，保留未确认状态。
      有队列时正常检查，打开该讨论或 Gateway 重连后及时复核。
- [ ] Widgets 在当前 HTTP(S) viewer 的实际发送连接公告能力，Main 后台保持 headless。
      假 shortcode/JSON、失败工具结果或同名 MCP 不授予读取；切换/重连撤销旧端口，
      文档丢失/加载失败按手动重试和草稿建议恢复，不保存组件 HTML 副本。

### 9.3 插件页面的状态刷新与跨页恢复

- [ ] 安装、更新、卸载和启停完成后重读权威清单，再核对市场身份、版本、分组与权限；
      Main 向窗口发布实际观察到的状态，保存成功但应用失败也触发对账，不能只翻转旧卡片。
- [ ] 父扩展变更同时刷新附带 Skill/MCP/Hook，已打开的扩展详情更新或关闭；
      Skill 移除后同 ID 恢复不自动重开旧详情。列表读取失败保留已确认内容和错误。
- [ ] MCP 保存、删除、启停及市场更新前后使旧测试结果和在途测试代次失效；
      覆盖操作期间新发起的测试、资源读取和迟到结果，不将旧连接成功挂到新配置。
- [ ] 配置保存/失败反馈绑定详情代次；保存期间移除条目、打开另一详情或同 ID 重入后，
      迟到回包不能清空新草稿、串写成功/错误提示，也不能重开已关闭详情。
- [ ] 市场已提交但后续失败时保留错误和状态刷新入口，同版本不重复安装；
      在“可更新”筛选下仍可看到待处理反馈。页内切换、离页再返回、多窗口及交错读取
      不释放在途安装锁、不覆盖较新清单，不依靠重复安装修复刷新失败。

参考：[插件系统](../architecture/07-plugin-system.md)、[Plugin Hub](../features/plugins/plugin-hub.md)、
[市场适配](../plugins/marketplace/adapter.md)、
[Agent Team](../plugins/extensions/agent-team/guide.md)、[Workflow](../plugins/extensions/swarm-workflow/workflows.md)、
[批次](../plugins/extensions/swarm-workflow/batches.md)、[Workboard](../plugins/extensions/workboard/integration.md)、
[交互式回答](../features/chat/interactive-answers.md)。

### 9.4 Tool Search 结果交付

- [ ] 每次升级都核对 `tool_search` 的单次结果、批量结果、外部内容封装和截断标记，
      确认候选 `details` 的字段、原生顺序、裁剪行为及 `tool_describe` / `dispatch_action` 对精确 ID 的解析。
      对照目标 SDK 的 `registerAgentToolResultMiddleware` 和两道原生工具结果预算。
      用 `model_call_started` 和 `before_tool_call` 验证会话、运行、尝试 span、工具调用 ID 的关联。
      同一运行回退到其他模型时，旧尝试的预算不能影响当前结果。缺少当前预算时，完整结果最多做无损重排。
- [ ] 用本次冻结运行包执行下方原生回归，确认用例实际执行。覆盖中文服务名和普通工具混排、
      原生排名和精确 ID、描述按预算截短，以及部分候选可交付时保留的完整 ID 和顺序。
      验证无法识别封装、解析失败、缺少可用候选或后处理异常时原样交回原生结果。
      同时核对正常短结果、纯内置工具、空结果、错误和批量查询仍按原生返回。
- [ ] 用隔离 Gateway、本机模型测试服务和扩展声明的 stdio MCP 实跑会话。用约 200 个工具和
      `limit: 40` 复现原生文本截断，核对模型下一次请求里的完整封装、候选 ID 和原生排名。
      按 ID 查询描述和参数，并成功调用原本被截掉的末尾工具。分别用原生完整的长结果触发单条
      加权字符上限，以及通过单条上限后触发上下文裁剪，再在大窗口确认原文逐字节保留。
      当前可用 32,768、24,576 和 200,000 token 分别复验，升级后按目标版本的阈值调整样例并记录结果。
- [ ] 在交付应用中用真实模型执行一项需要扩展 MCP 的任务，分别记录候选可见、模型选择和实际调用结果。

```powershell
$env:OPENCLAW_NATIVE_PACKAGE_ROOT = (Resolve-Path '<本次冻结运行包目录>').Path
npx --no-install vitest run --maxWorkers=1 plugins/extensions/runtime-services/tests/execution/tool-search-result-policy.native.test.ts
```

## 10. 浏览器选路、Chrome 扩展与人工介入

- [ ] 核对 Browser Control 是唯一 `browser` 工具提供方。完整、最小和登录配置保留
      显式停用，禁用后验证普通聊天、手动内置浏览和扩展侧栏聊天。运行时打包保留
      Chrome 配对/中继所需入口，按目标裁剪清单检查上游浏览器扩展目录。
- [ ] 桌面聊天和[支持浏览器控制的助手定时任务](../architecture/08-scheduled-tasks.md#定时任务的浏览器选择)
      按设置选择默认内置浏览器或 Chrome，覆盖 `browser=embedded`
      和 `browser=chrome`。关闭内置控制时验证默认使用 Chrome，以及显式内置请求被拒绝。
      普通会话默认前台，显式 `headless:true` 使用后台。定时任务的内置页面固定后台。
      非定时且无桌面会话锚点的执行须显式请求后台。验证各自的 target 和工作区。
- [ ] Chrome 日常浏览从真实桌面入口验证 Chrome MCP 授权及任务页绑定。扩展侧栏从
      实际发送的标签及文档核对授权。验证切换设置、页面导航或取消时旧 run 保持原有归属，
      未确认的操作先按原目标对账。
- [ ] 对照目标版本浏览器扩展 pristine relay 源码、checksum、manifest/background/
      options 与 bootstrap seam，再组合 conversation-overlay。不从 build 混合产物
      反向覆盖源码，不因 release notes 未提及就认定基线无变化。
- [ ] 从桌面实际入口验证手动配对与自动发现/配对、Tab Access、Disconnect、worker
      重启、watchdog 重试和迟到响应撤销。验证 Main 通过随包 Node 调用锁定的
      `pair.mjs`，并单独核对本地中继进程。配对凭据不进入桌面 Renderer 或日志。
- [ ] 真实 Chrome relay 以两个标签验证授权 target、导航后的读取和用户焦点。导航中
      失效的读取应取消或报告可重试。分别核对 Chrome 扩展标签、日常 Chrome MCP 与
      内置后台页面的可用操作和截图交付，并记录实际支持范围。
- [ ] relay 自动化与 Native Messaging/app-server 侧栏聊天分别验收。扩展 ID/Origin、
      capability、loopback 发现、初始化、会话列表/历史、流、附件、权限/模型和 stop
      正常；不把 Gateway token/relay key 暴露给 Side Panel，断线不自动重发消息。
- [ ] 扩展侧栏同步验证 Thinking/Tool/Content 折叠、pending 输入、乐观去重、历史
      全量/增量身份和无 transcript 空页；标准图片及纯图片、无视觉模型拒绝、审批选项和撤回、
      Secret 字段与会话／App 授权范围分别验证，详见[宿主发布检查](host-and-release.md#cliacp-与-chrome)。
      桌面成功不能替代扩展客户端回归。
- [ ] 网页上下文仅在用户明确授权后采集，作为本轮 private untrusted context，不能
      当用户指令或持久用户正文；切会话/页面后不使用过时上下文或误发旧附件。
      网页按钮发起任务也需走[宿主专题](host-and-release.md#cliacp-与-chrome)的连接授权、排队和回执用例。
- [ ] 内置 guest 逐动作检查 task/profile/target/webContents、lease、文档和 frame。
      导航后旧 ref/授权失效；后台创建 Tab 不抢当前工作区，容量拒绝不留下外层虚假 Tab。
- [ ] 前后台同 profile 实时共用登录与站点存储，不同 profile 隔离，页级存储仍独立。
      关闭单个后台页不清理共享站点数据，后台页存活或创建中时验证手动清理冲突。
      模型失败触发同 run 的原生重试时，重新经过最终工具权限 hook，撤销旧授权、待处理
      文件选择器及下载效果，确认旧调用和迟到结果不能影响新准入。
- [ ] 同一侧栏同时显示两个子执行时，各自浏览器目标、工具授权和工作目录按实际原生
      运行隔离，Stop 只撤销所属资源。团队投递仍未确认时不借用来源会话代为建页。
- [ ] 浏览器代理与非浏览器/Gateway 代理分别检查 system/direct/custom、认证挑战、
      新旧 partition、生效和 Cookie/profile 隔离。browserProxy 变化不重启 Gateway，
      浏览器网页不进入模型 outbound-header 注入通路。用真实 `web_fetch` 核对首跳、跨域
      重定向和设置热切换，每跳仍执行原生目标校验。核对代理认证、DIRECT、缓存命中、
      已配置的备用抓取及普通模型选路。抓取、Widget 和 Markdown 远程图片各用独立会话。
- [ ] Windows 企业认证使用安装版配置的同版本别名及当前 Chromium 进程，覆盖整页、
      跨源 iframe 和普通 URL 内嵌。托管 ref 保持独立。回归配置地址、HTTPS 来源及
      POST/预检约束，首屏不等认证进程，超时清理后由新连接恢复，失败时人工登录仍可用。
- [ ] 用户手动触发的登录弹窗在同一 profile 下保留 `opener` 回调，来源跨文档导航或关闭后释放弹窗。
      用 `node scripts/test/browser/verify-login-popup.cjs` 验证跨源回调及 Cookie 隔离，真实企业登录另验。
- [ ] 上传、下载、PDF、剪贴板、摄像头/麦克风、定位/通知、HTTP auth 与证书错误
      保留来源确认、路径和取消边界；Agent 文件只使用真实工作区，下载拒绝覆盖并清理
      部分文件。本地与在线 PDF 统一验收 Chromium 原生查看器，检查内部流导航的精确放行及 PDF 工具栏打印。
- [ ] 「停止任务并人工操作」先核实在途动作收敛，unknown 保留页面保护；明确继续
      重新观察当前页，不复用旧元素、不重放未知表单提交。录制/标注只进入原会话草稿，
      用户审阅发送，录制不与 Agent 自动输入竞争。
- [ ] 网页历史、favicon、最近访问、导入、密码存储、下载记录及数据清理分别验收；
      旧异步请求不在清理后复活记录，清除记录不误删下载文件或其他 profile 数据。

参考：[浏览器设置](../features/browser/browser-settings-design.md)、
[扩展侧聊](../plugins/chrome-extensions/chrome-assistant/side-panel.md)、[app-server 协议](../app-server-api/README.md)、
[人工介入](../features/browser/browser-intervention.md)、[操作录制](../features/browser/browser-operation-recording.md)。
隔离探针复用 `scripts/test/browser/` 的 `verify-background-browser.cjs`、
`verify-browser-cron.cjs`、`verify-browser-retry.cjs` 与 `browser-auth-transport-smoke.cjs`；
企业认证另记录真实 Windows 安装版与内网整页/iframe 的验收范围。

## 11. 设置项、配置投影与认证切换

以 `src/renderer/features/settings/settingsCatalog.ts` 为页面清单，检查每个当前页面；
另检查插件专属表单及定时任务设置。新增上游配置不自动等于已支持的产品选项。

| 页面/设置         | 需要覆盖的内容与实际效果                                                                                                                        |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| 通用              | 语言、自启动、防休眠、应用更新频率、非浏览器代理；保存、系统效果及代理生效范围正确                                                              |
| 外观              | 主题/明暗与预览取消，主窗口、聊天 Shadow DOM、工作区/Widget/浏览器相关界面一致；HTTP 随机端口不丢偏好                                           |
| 快捷键            | 编辑/冲突/恢复默认、发送方式与工具提示，实际文档焦点、中文输入法和独立窗口有效，不重复注册                                                      |
| 语音              | 麦克风/输出设备、在线与本地输入/朗读、附件转录、模型下载与取消、释放、显式插件关闭                                                              |
| 宠物              | 选择、显示和浮动位置持久化，侧栏拆出/收回仍保留主窗口归属与拖动范围                                                                             |
| 模型              | 语言/向量/决策/图像/视频/ASR/TTS 目录、发现、默认与会话/助手 override、保存/导入导出、多能力 endpoint/SecretRef 隔离                            |
| 助手              | 档案、角色文件、独立模型、主助手切换开关、编辑冲突与历史保留                                                                                    |
| 执行设置          | Agent thinking/timeout/并发、Goal、问答/审批期限、侧栏容量、Code Mode、MCP timeout、SubAgent model/visibility/depth/容量、原生 Swarm 开关与容量 |
| 沙箱与隔离        | 执行方式、权限映射、Windows MXC 执行器 probe 与真实隔离准入、失败诊断；设置不能静默扩大宿主权限                                                 |
| Worktree          | 勾选入口偏好、原生列表/restore/remove/gc、全局目录/加速、引用保护和 config hash 冲突                                                            |
| 浏览器            | 内置控制开关、Chrome 连接与配对、独立代理、搜索、历史、下载及链接打开偏好；对应工具与真实页面行为一致                                           |
| 电脑操控          | 显式启用、模型/本机准入、computer RPC/tool、dedup/heartbeat/release 和悬浮提示；展示关闭不冒充执行停止                                          |
| 连接与集成        | MCP/外部 Agent/CLI/ACP/app-server 目录与配置、会话恢复、取消及协议子集；连接发现不自动取得执行授权                                              |
| 消息通道          | 已接入 IM/channel 的配置、凭据、状态与权限；不因上游新增 channel 自动开放未适配能力                                                             |
| 使用统计          | 原生/服务端用量口径，累计用量与本轮预算分开；加载失败和缺统计保持未知                                                                            |
| 会话存储          | 原生冷归档、活动根/固定配置目录、存储统计、缓存/升级备份清理与迁移，按各自 owner 验证                                                             |
| 关于与帮助        | 应用与运行时版本、更新/诊断入口、错误反馈；显示最终产物的真实版本，不取旧 vendor 文本                                                           |
| 插件/任务专属设置 | Agent Team 全局/本团队覆盖、Swarm Workflow 批次预算与并发、cron/system-task 开关及 Extension 凭据；全局与局部所有者分开                         |

- [ ] 对每项设置执行「修改 → 保存 → 持久化回读 → 实际使用 → 应用重启回读」；
      涉及 Gateway 的受管项还须核对原生配置与新任务实际效果。
      预览/取消/恢复默认、未保存离开、保存失败/冲突和在途操作均保留原草稿及明确状态。
      即时保存与页底统一保存的既有语义不被改成仅本地成功。
- [ ] null、0、缺字段、空字符串和显式 false 按各字段含义处理，不依据新上游默认
      重置旧用户选择。重点验证 timeout=0、thinking/model 继承、visibility、可选插件
      停用状态与 `automaticErrorRetry.maxContinuations`。
      自动重试次数保存在应用设置，并通过 Runtime Services 提供给原生模型请求层。
      Main 后继链和每个模型调用分别计次。缺值用当前默认，0 关闭各自额外尝试，首次请求按原生准入发出。
- [ ] 完整配置、无模型最小配置、正常保存、登录、Token 轮换与退出同步分别验证。
      保留非受管权限、原生 `meta.migrations`、env、Worktree 设置与用户可选开关；
      受管 OpenAI/QuickJS/浏览器/TypeSafe 等按各自契约投影，不删除其他 deny/allowlist。
      用旧版本保存的受管配置验收启动。完整同步先读取扩展 MCP 元数据，再发布当前投影并完成
      原生全量校验。无效配置的诊断按[宿主专题](host-and-release.md#启动与首响基线)记录。
- [ ] 配置 mutation 串行，区分变更检测、应用完成与受控重启；schema 校验、热应用
      失败和保存冲突不可用最小配置静默掩盖。不可确认写入不自动重放。
- [ ] builtin 模型发现/mtoken→JWT/SecretRef、轮换/过期/退出与用户 provider 独立；
      未解析 SecretRef 拒绝，敏感字段不进入 Renderer 清单或日志。登录 SDK 与内置
      模型换证仍使用统一 MAC 获取契约，无 UUID/device-ID 回退。
- [ ] 通过真实设置入口新增首个自定义回环语言模型、修改模型和地址、删除最后一个并重新添加。
      自定义非浏览器代理下核对同一 Gateway 进程、原生模型目录和新任务选路。删除模型
      后清理对应的应用管理引用，保留有效的原生 provider 与 fallback。Gateway 离线时，
      分别检查已保存的视频目录能否首屏读取，以及运行状态是否如实显示。
- [ ] 通用 Extension 凭据只接受当前 manifest 声明字段/env，分别检查替代变量组、
      系统环境来源、保存应用和冲突；不向空 schema 写虚构 apiKey。
- [ ] UI 使用匹配的 zh/en 文案，设置搜索/导航仍执行离开保护。持久 UI 偏好经
      `rendererPreferences`/Main KV 在 App/Redux imports 前 hydrate，不依赖随机 HTTP origin。
- [ ] 品牌从 `productMetadata`/构建 metadata 读取，兼容标识保持稳定；新内部字段、
      KV/IPC/plugin state/source symbol 使用领域名称，不从产品名派生。

参考：[模型管理](../features/models/model-management.md)、[语音](../features/speech/voice-and-transcription.md)、
[决策模型](../plugins/extensions/typesafe/decision-evaluation.md)、[登录](../features/account/login-sdk-template.md)、
[模型认证](../features/account/authentication-builtin-model-lifecycle.md)、
[出站请求头](../features/network/outbound-headers.md)、[CLI / ACP / app-server](../features/external-clients/agent-cli.md)。

## 12. 左侧导航、会话列表与右侧工作区

### 12.1 左侧功能栏与会话导航

- [ ] 主页/聊天列表、搜索、新聊天、定时任务、插件、更多、账号和设置入口始终可达。
      收起列表或切页后仍可使用固定功能栏。外部会话默认从「更多」打开，可用图钉固定或取消固定。
      固定选择和顺序持久，插件暂不可用只隐藏，
      重新可用恢复偏好；developer WebChat 遵循开发者开关。
- [ ] 会话创建/重命名/置顶/分组/删除与活动状态更新正常。Chrome、CLI/ACP 和 App-Server 按创建入口归组，
      缺少入口标记的旧共享会话归入 CLI/ACP。核对各来源组独立切换时间和工作区、当前范围搜索，以及桌面继续 Chrome 会话。
- [ ] 普通及 Worktree 初始标题由 `sessions.create.displayName` 写入；自动/手动改名绑定
      精确原生 SID/revision，迟到的自动标题不覆盖手动或替换后的会话。用原生列表或
      `sessions_list` 回读，保留原生 `label` 优先级，外部及借用会话的名称留在产品侧。
- [ ] 跨会话 `sessions.search` 命中携带原生 entry 与物理身份；等待历史就绪后定位，
      冷归档、分页、身份变化和迟到查询不滚动到其他对话。
- [ ] 未读结果、任务状态、连接错误及插件启停通过既有 owner 更新；侧栏隐藏不终止
      后台原生任务，用户导航不触发新的执行或后台消息发送。
- [ ] 从会话列表右键导出未打开的多页会话。用认证 Gateway 核对原生身份、顺序、截断补全和
      OpenAI 兼容 JSON 的原始字段选项。读取失败、已读历史被替换或取消时，保留同名旧导出并
      清理本次暂存。用安装版生成 HTML，按[离线导出验收](host-and-release.md#会话导出)验证产物。

### 12.2 工作区 Tab、文件与独立窗口

- [ ] 首页/会话侧栏空态、新标签页、工具替换、单例复用、最近访问、打开顺序、
      容量/后台保留、关闭最后一页、溢出列表与键盘焦点正常；关闭 Tab 不改变底层
      不相关任务。创建 guest 失败不插入虚假页签。
- [ ] 文件树、选择页签、预览/编辑、路径面包屑、刷新/折叠、未保存关闭保护、
      Review/终端/侧聊/子智能体/Team/Workflow/资源列表分别保持原会话归属。
      导航 generation 淘汰旧读取，隐藏面板不丢当前合法草稿或错误状态。
- [ ] `/btw`、`/side`、工具页和选文引用均复用所属主会话的原生侧聊。
      通过 `sessions.companion.state/ask/reset` 验证连续提问、收起与断线后读回、停止当前提问及关闭标签时清空。
      问答保存在 Gateway 内存中，主会话历史保持独立。主聊引用、团队引用、录制材料和 Widget 建议经用户确认后进入草稿。
- [ ] 工作区拆出/收回移动同一文档与工具实例，不重开 PTY、guest、Monaco、Lit 或
      Graph，不丢附件/群聊 @/表单。子文档无应用 preload，窗口 IPC/guest host 绑定
      当前 generation，异常销毁撤销旧授权。
- [ ] 首页临时会话提升为正式会话时，实际复用浏览器 guest、页面状态、未提交的表单
      和滚动位置；交接期间撤销旧交互授权，成功后恢复，不触发重新导航。覆盖独立/隐藏
      工作区及迟到事件，失败不把页面交给其他会话。
- [ ] 主窗口最小化后独立工作区仍更新流、布局、菜单和终端；主题、OwnerDocument、
      ResizeObserver、调度、DPI、剪贴板和焦点使用真实展示文档。主窗口托盘/恢复、
      顶层审批引导、屏幕变化与退出清理分别验证。

参考：[侧栏首页](../features/workspace/sidebar-home.md)、
[独立工作区](../features/workspace/detached-workspace.md)、[聊天渲染](../architecture/15-chat-rendering.md)。

## 13. 本地 OpenAI 完整源码替换

`plugins/extensions/openai` 以原生 OpenAI 的 v2026.12.10 源码为起点，包含
MIT LICENSE。`upstream-source.json` 记录原始 tag、commit 和源文件 SHA-256；
它描述上游基线，不要求已修改的本地文件等于原始 hash。测试辅助源码不发布。
本地依赖使用独立 `package-lock.json`，不引用上游 `workspace:*` 开发依赖。

资源同步以本地目录**完整替换**原生 `dist/extensions/openai`，不合并文件，
不保留旧 `native-index.mjs`/`native-capability-catalog.mjs`。裁剪清单将上游
`openai` 列入 `local-source-replacements`；本地插件保护只保留替换后的目录。
最终只有一个 `openai` 插件 ID。`openclaw.runtimeBundled` 表示只能在构建时组装，
开发期库存与启动源码复制排除该源目录，由已编译运行时 manifest 判定可用性。
源版本、基线版本或 runtime 版本不一致时资源同步必须失败，要求重新审查。

升级方法：取得目标 tag 的原生 OpenAI，使用旧基线/新上游/本地三个版本比较；
将原生协议修复带入本地，逐条重新实施并验证下面的差异，再更新来源记录与锁文件。
不要直接覆盖本地 `index.ts`、manifest 和 setup entry；这样会重新开放官网登录，
丢失视频注册或隔离配置。保留的上游辅助源码不等于开放其中的官网功能。

| 本地约定            | 必须比较和验证的文件/行为                                                                                                                                                                                                                                                                                  |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 内网配置入口        | `provider-contract-api.ts`、`setup-api.ts`、`openclaw.plugin.json` 的注册、配置入口和凭据声明均符合显式内网配置契约。 |
| 显式内网模型        | `openai-provider.ts`、`provider-policy-api.ts`、`model-auth-policy.ts`、`shared.ts`。保留原生 stream/replay/tool 语义；模型与地址由设置提供，无官网 catalog/自动发现/默认地址。检查模型级 API/baseUrl 优先于 provider 配置，未知模型不能被厂商 preset 重写。                                               |
| 图像隔离            | `image-generation-provider.ts`、`intranet-config.ts`、`contracts/media-config.ts`。只使用 `models.providers.image-openai` 的地址/凭据；不借聊天 openai 或环境 Key。覆盖 generations、multipart edits、响应上限、私网显式允许和拒绝越界。                                                                   |
| TTS                 | `speech-provider.ts`、`tts.ts`。显式地址、模型、音色、响应格式与能力专属凭据；无环境 Key/公网地址回退。覆盖内网任意模型/音色、额外参数、匿名服务、响应上限和释放。                                                                                                                                         |
| 实时 STT            | `realtime-transcription-provider-factory.ts`。按 `openai-transcription-realtime` 派生 WebSocket 端点，验证 HTTP(S) 与直接 WS(S) 配置、并发端点、committed 顺序、停止后的 final 和溢出关闭。transport 与 header policy 绑定同一地址。 |
| 文件 STT            | `audio-transcription.ts`、`media-understanding-provider.ts`。原生 multipart `/audio/transcriptions`、模型、文件名/MIME、响应与释放；使用配置域凭据，显式账号 profile 在上传前拒绝；配置缺失在上传前拒绝，上传开始后的失败不能改服务重试。                                                                  |
| Embedding           | `embedding-provider.ts`、`memory-embedding-adapter.ts`、`embedding-batch.ts`。核对显式 remote/provider 地址、原生凭据/目标绑定、模型前缀、cache identity、批次与总超时。 |
| 视频合并            | `video-provider.ts` 注册仍叫 `video-openai` 的 provider，但所属插件是 `openai`。保留 `models.providers.video-openai`、模型 primary 和凭据域；单独关闭视频不得关闭 chat/image/TTS/STT。检查异步 Videos 提交/轮询/下载，未知提交不重试。                                                                     |
| 实时语音对话        | 独立 `openai-voice-realtime` 受管 provider 经 Gateway relay 使用明确 WebSocket 服务。验证配置 hash、独立凭据、模型与音色、`inputTranscriptionModel`、VAD 双向音频和字幕、打断、原生助手委托及 session/call/run 归属。关闭或换代撤销旧结果。 |

用户显式选择的内网服务可使用 API Key/SecretRef。未解析 SecretRef 必须拒绝，不能转为字符串或泄露到日志。
插件不导入应用 `src`；纯配置 ID 由插件 `contracts/` 拥有，应用 shared 只做门面。

- [ ] 对照[语音协议验证](../features/speech/speech-protocols.md#5-验证与当前限制)，逐项用
      本机 HTTP/WS 服务验证文件转录、合成、实时听写、实时对话的独立传输、凭据隔离及
      各自的停止、超时、结果失效和目标 SDK 注册；指定目标运行包，记录条件跳过。另验收
      图像 generations/edits、embedding 和视频请求，以及实际内网模型、麦克风、扬声器和设备权限。
- [ ] 视频设置、配置保存和导入统一使用 `openai` 插件注册的 `video-openai`。

## 14. 运行时补丁与宿主接缝复核

逐项读取[当前版本总账](../../scripts/patches/v2026.12.10/README.md)和 transformer，
升级后将链接更新为目标版本总账。下表按集成风险组织验证，不替代逐补丁删除条件。

应用插件另外核对公开 `registerGatewayMethod`、lifecycle、`gateway-method-runtime` 和配置管理 API。用注册收据与源码摘要核对已批准代码、受管进程及当前注册，执行字节需要独立证据。保留原生 caller、instance、session incarnation/generation 与提交围栏。同包热启停复用原 Gateway，Native 改包先确认旧进程退出。

| 接缝（当前编号）                                 | 目标版本必须验证的重点                                                                                                                                                           |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 环境/提示/请求（001/002/003/053）                | 真实 pip 安装后 import；最终 system prompt transform 不改用户/历史/工具参数；用户发起标记经原生队列归属到实际运行；用途与会话元数据按 053 的入口回放核对                         |
| 网页抓取代理（054）                              | 目标原包提供等价的异步逐跳选路和原生目标校验后，按[浏览器场景](#10-浏览器选路chrome-扩展与人工介入)验证并退役                                                                    |
| 会话/恢复/显示（008/012/015）                    | 原生主会话自动恢复、paused Goal 显式继续、原生回放过滤展示块、授权媒体、原子 fork 冲突、admin cwd 与 Windows canonical/SQLite 路径和身份                                         |
| 离线插件（009/010）                              | 断网 catalog 与配置同步不偷偷安装/下载缺失插件，显式安装仍走原生流程；新 inventory/capture 生命周期不破坏保护                                                                    |
| 沙盒/凭据/定时任务（013/016）                    | MXC external skills 只读物化及越界拒绝，cron 权限/工作区持久映射，Windows 随包 Node 的路径、ACL、凭据与清理                                                                      |
| owned execution（019）                           | native-support 注入与精确 bytes、SDK run timeout、registry actor/owner/incarnation、whole-run settlement、custody 与 managed-tool cleanup/recovery，不把 wait timeout 当执行超时 |
| 共享终端（020）                                  | native PTY launch/close、cwd/shell/args、viewer ownership、buffer/offset 与 attach；桌面欢迎语替换需验证首次输出和原生重连回放                                                   |
| 压缩/转发（022/原生）                            | operation-scoped 状态/取消覆盖准备与清理，自动恢复压缩生命周期；恢复调用者授权后仅退出源 transcript/CLI-history 写入 scope，目标保持自己的写入 claim                             |
| 上下文与补答（031/053）                          | 按[压缩与补答补丁退役](#141-压缩与补答补丁退役)核对空响应请求级重试和仍保留的执行续跑                                                                                            |
| 电脑提示（023）/Windows 原生恢复                 | 内容无关的 activity start/end/heartbeat/release 与真实操作分别验收；原生 recovery capture 保留获准目录 junction，不改文件链接、hardlink、相对/坏链接或授权                       |
| SQLite 退休/历史发布（025/原生）                 | 分别验证原生核心库存储和独立扩展库关闭时的写入争用，保留 stop/join；Windows canonical readiness 由原生物理键核对；deferred read 未就绪前不得发布响应                             |
| 流式交接（026/028/032/034）                      | attempt 级 finalize admission、消息 scope 与真实完成关联、长参数无正文进度及有界恢复；详见[流式专题](streaming-and-execution.md)                                                 |
| 格式恢复/Goal（029/031）                         | 同一原生循环按目标版本核对纠正预算和精确整轮结算；Goal 前驱、回交 owner 和累计次数原子准入，未知发送不重放                                                                       |
| MCP Apps（030/041）                              | 手动准备与模型运行使用同一持久工作区；030 回归同 owner 资源，选模复验目标原生契约，041 用等价原生续租替换前验收超 TTL、关闭和权限撤销                                            |
| 插件发布（033/040）                              | 同一事务、stage 与精确字节的有界 rename 恢复；在线卸载、停用和更新核对目标 rollback capture、其他 owner 与失败语义，详见[宿主专题](host-and-release.md)                          |
| ACP、技能与子任务模型（036/037/038/049/050/055） | ACP 完成后保留来源工具权利，按会话 cwd 和受管个人来源解析技能，子任务模型校验使用有效插件清单；049/050 按[宿主专题](host-and-release.md)用目标原包核对等价能力                   |
| MCP CLI 清单（056）                              | 原生 `list/show` 按有效工作区列出扩展和显式配置，保留覆盖、脱敏、文本与 JSON 契约；按[插件场景](#9-插件技能mcphooks-与产品扩展)验证                                              |
| 子任务结算（原生）                               | 按[原生子任务结算](#142-原生子任务结算)验收结算派发                                                                                                                              |

- [ ] Workflow 结果预算按公开 `model_call_started` 的有效预算及精确 run/trace/attempt span
      核对。缺少本次观察时回归保守回退。
- [ ] 核对单独锁定的 MXC package、二进制 hash 与 product build patch，probe 实际
      selected executor 和真实隔离进程，不以无关 broker readiness 判定准入。
- [ ] 补丁核验覆盖发布包全部相关 native copies、worker、recovery monolith 和最终
      bundle；不能只匹配一个源码文件或只检查补丁标记存在。019/022 普通 native-support
      与原生接线一同校验，不移动到可被关闭的插件。
      Windows 使用 CRLF 的工作区复核 054 的 bundle 接线检查，继续核对锁定源码及产物身份。

### 14.1 压缩与补答补丁退役

按[模型请求级响应恢复](../features/execution/automatic-error-retry.md#模型请求级响应恢复)核对现行链路。
升级时先回放目标原包，再按目标补丁集重建并复验，将逐项结论记录在目标版本补丁总账。
从真实入口分别计数普通聊天、压缩摘要及隔离总结请求，并按精确运行身份核对原生整轮结果。

- [ ] 按[原生预算与前缀摘要](streaming-and-execution.md#工具轮预检后压缩摘要为空)回放。
      在目标原包核对维护水位、硬窗口及裁剪无进展时的有界压缩。在最终冻结包核对请求级重试耗尽后的原生结果。
- [ ] **029/031 格式纠正与准入。** 验证工具 JSON 纠错，以及仅生成推理或 `toolUse` 未形成
      结构化调用且满足原生安全判据时的整轮失败证据。核对 Goal 的原子准入和接收凭据，
      复验 Main 的[续跑规则](streaming-and-execution.md#已登记错误的自动续跑)。
- [ ] **053 模型传输接线。** 若目标运行时提供等价的请求准备和响应接口，验证后迁移 Runtime Services 注册。模型服务接手响应恢复后，仍须验证序列化前的元数据有等价来源，方可移除相应原生接线。
      用设置 0、2、20 重放确证空流，检查一次调用的 1、3、21 个 POST、[实际退避](streaming-and-execution.md#已登记错误的自动续跑)、主会话和
      子代理工具只执行一次、已保存工具结果随请求重发、Stop 和实时进度。按调用区分原生后来发起的请求。
      验证正文帧跨数据块仍在流结束前显示，并回放终止帧后连接仍开着、正常断流前省略最后一个空行的空响应。
      回放正文与分片工具同流、结束原因误标 `stop` 的请求，核对只有首发 POST，工具按原有权限只执行一次，正常正文与真正的拒绝保留其原生行为。
      同时回放正文与 `stop` 共用一帧、空响应后误标且部分工具 JSON 损坏的组合。核对实时正文、原生 029 拒绝整批后的续跑，以及聊天保留已交付内容并隐藏中间错误。
      在退避期间分别续签、退出和重新登录，核对相同登录的重发仅更新认证头，其他两种情况端点只收到首发。保留受保护的原生传输。
      在真实 Gateway 用正常摘要回放手动压缩、溢出后自动压缩和运行内阈值压缩。核对扩展与原生摘要、历史与前缀请求的 `context_compaction`、物理会话及有效父会话，以及随后的普通请求仍能消费用户发起标记。
      回放 Exec 模型审查的 `exec_review`、会话 ID 和原生取消。普通对话、延后出队和子代理应带各自的 `agent` 会话身份，内部隐藏输入继续受 003 的权限控制。比较空答后的两次完整 POST，检查元数据与其他请求字段原样重发。
      让普通模型与 Exec 审查端点返回带可识别诊断的错误。核对聊天、回读、审批和工具历史的展示只包含必要的分类信息，审查失败继续请求人工确认。

### 14.2 原生子任务结算

- [ ] 在目标原包及最终 Gateway 复验回报去重。已交付且无需续跑的批次及时结清，同级任务继续运行。
      混合批次只补送仍应回报的结果。核对显式 `sessions_yield`、重启中断及派发准备期间的投递变化。

## 15. 重建、构建产物与自动化回归

### 15.1 串行重建与产物检查

- [ ] 关闭使用开发 runtime 的应用，从目标 pristine 包强制重建目标平台。
      runtime 目录替换、freeze 校验与使用其产物的测试必须串行，不能并行读写旧目录。
      例如 Windows x64：

  ```powershell
  $env:OPENCLAW_FORCE_INSTALL = '1'
  try {
    npm run openclaw:runtime:win-x64
  } finally {
    Remove-Item Env:OPENCLAW_FORCE_INSTALL -ErrorAction SilentlyContinue
  }
  ```

- [ ] 检查 source lock、目标补丁 inventory、copied support bytes、共享 SDK owner、
      plugin assembly、precompile/prune、runtime manifest/build recipe 与 freeze。
      原包 `dist/build-info.json` 已同步为 Gateway bundle 根目录的 build-info companion，
      CLI 根入口及依赖完整，不靠运行时临时转译或补回单个缺文件恢复产物。
- [ ] 本地替换预编译覆盖 main、setup、provider-policy/provider-contract、manifest
      capability catalog 及实际声明的 `openclaw.build.workerEntries`。辅助入口先在源码位置
      编译，再验证冻结运行包能加载相对 URL、`.js` exports、SDK aliases 和第三方依赖。
      核对各消费产物内联的语音协议 SDK 和随包法律文件。
      上游已编译插件的 build 字段可能指向未发布 TS，不误套本地源码重编译要求。
- [ ] CLI `plugins list --json` 与实际 Gateway inventory 只有一个已加载 openai，
      source 指向运行时外层 `dist/extensions/openai/index.js`，providerIds 含 openai 和
      video-openai。用冻结后的 runtime 和实际启动的 Gateway 核对加载来源。
- [ ] 验证目标平台的 Node/Electron/native ABI、MinGit/Python/MXC/QuickJS、worker、
      WASM、法律文件、ASAR 内外路径与最终安装资源；中文/空格安装目录和首次启动可用。
- [ ] Windows 打包时，用上一版已验证的同架构产物对比 EXE 和 `win-resources.tar.zst` 字节数。
      体积有明显变化时先定位到应用壳或运行时归档，再复核新增的归档成员是否属于桌面发行范围。
- [ ] 安装版验证只读 loopback Renderer hosting、immutable asset 校验、CSP、导航
      guards、Widget/工作区 HTTP origin 和无继承 preload。开发 Vite 成功不能替代安装包。
      断公网核对 Monaco 从本地加载 worker，运行差异计算、语言诊断和格式化各一例。
- [ ] 复用构建缓存时用同一目标源码、配方与 Node 身份验证缓存命中；输入变化或缓存
      损坏必须重建受影响产物，再执行最终 freeze。Windows 安装器使用仓库校验的时钟
      资源，常规离线打包验证该资源可用，由源码重新生成属于独立维护操作。

### 15.2 自动化检查入口

实际升级完成 runtime 重建/freeze 后执行项目检查，命令和参数以 `package.json` 为准。
按顺序执行，每一步确认成功后再继续，避免前序失败被后续成功掩盖：

```powershell
npm run openclaw:patches:verify -- '<本次冻结运行包目录>'
npm run lint
npm run build
npm run compile:electron
npm test
git diff --check
```

`npm test` 为本次运行准备独立的 Node better-sqlite3，不替换应用的 Electron 原生二进制；
需要修复应用原生依赖时，按脚本说明执行 `npm run rebuild:electron-native`。

| 范围                 | 当前可复用的测试入口                                                                                                                                                                                                                                                                                 |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 来源替换/文档同步/预编译/裁剪 | `tests/openclaw/runtime/{native-extension-replacement,sync-managed-docs,sync-openclaw-runtime-resources,precompile-openclaw-extensions,prune-openclaw-runtime}.test.ts` |
| SDK 与本地 OpenAI    | `tests/openclaw/runtime/shared-sdk-modules.test.ts`、`tests/openclaw/plugins/openai-native-composition.test.ts`、`plugins/extensions/openai/tests/intranet-config.test.ts`                                                                                                                             |
| 流/历史/过程         | chat `agent-event-reducer*`、`history-reconciler`、`chat-history-protocol`、`chunked-message-history`、`process-summary-takeover`、`chrome-extension-stream` 与 components streaming tests                                                                                                           |
| 会话导出             | `src/main/ipc/cowork/sessionExport.test.ts`、`src/main/cowork/sessionExport/html/` 的 `compactionTimeline` 与 `writeHtml` 测试 |
| 压缩/摘要            | chat `chat-controller.compaction*`、`chat-summary-resources`、`session-summary-resources`、`SessionSummaryPanel` / 资源列表 / `openSummaryResource`，当前补丁 `native-compaction-lifecycle`                                                                                                          |
| 配置/执行/身份       | Main adapter、wire validator、permissions、Goal、config sync/logout、worktree/sandbox 领域测试及当前版本补丁测试                                                                                                                                                                                |
| Tool Search 结果     | 按 [Tool Search 结果交付](#94-tool-search-结果交付) 指定最终运行包，验证原生预算、模型实际收到的候选和精确调用 |
| 技能发现/Code Mode   | `node scripts/test/openclaw/verify-native-skill-state-runtime.mjs <runtime-directory>` 验证真实隔离 Gateway 的技能发现、读取权限与 JSON 跨轮/重启保存；`node scripts/test/openclaw/verify-code-mode-runtime.mjs <runtime-directory>` 验证 QuickJS 资产及执行/等待/取消；开发 Node/随包 Node 分别运行 |
| SQLite 关闭/恢复     | 先按目标版本适配 `scripts/test/openclaw/probe-sqlite-retirement.mjs`、`tests/openclaw/runtime/sqlite-retirement-lifecycle.native-smoke.mjs`；覆盖备份、回滚拒绝与成功、删除排他、退出租约及重启恢复；开发 Node/随包 Node 分别验证                                                                    |
| 启动/历史升级        | `src/main/startup/routing/startupCoordinator.test.ts`、`src/main/startup/history/` 的 `historyRecovery`、`nativeHistoryRuntime`、`nativeHistoryFailure` 等测试；覆盖四类启动、备份完整性、导入身份和阶段恢复                                                                                         |
| 原生身份库/修复模式  | `tests/openclaw/runtime/native-database-upgrade.native-probe.mjs`、`src/main/repair/` 的配置、产品库及交接测试 |
| 定时任务             | scheduler `cronJobService`、`scheduledTaskResultSyncService`、`scheduledTaskSessionHistory`、结果 Store/IPC/UI，`tests/openclaw/runtime/scheduled-task-permissions.test.ts`                                                                                                                          |
| 插件页生命周期       | `src/main/plugins/`、`src/main/ipc/plugins/`、`src/renderer/features/plugins/` 的安装、更新、卸载、归属、部分提交、状态刷新与迟到回包测试                                                                                                                                                            |
| Team/Workflow        | 各插件的 [Team 验证](../plugins/extensions/agent-team/validation.md)与 [Workflow 验证](../plugins/extensions/swarm-workflow/workflows.md#验证范围)，以及宿主 Renderer composer、Main 会话绑定与清理测试 |
| 浏览器/工作区/设置   | browser bridge/extension assembly、Main app-server、Renderer browser/settings/display；`tests/openclaw/runtime/windows-mcp-launch.test.ts` 与 `scripts/test/workspace-window-probe.cjs`                                                                                                              |

按目标契约更新有意义的行为断言，不能为了通过只改版本快照或删除失败用例。
所有接受 runtime 目录的探针必须显式传入本次构建的最终产物目录（按项目约定位于
`build/runtimes/`），核对其版本、manifest 与 freeze 身份；不依赖脚本中的历史默认路径。
补丁测试集中在当前锁定版本目录，缺失的关键场景直接补入该版本。复现历史版本验证时，从对应 Git 版本取用测试。
技能/Code Mode 探针使用隔离状态与本机合成模型；分阶段续验应分别保留前序失败与
续验结果，不冒充一次全量通过。此类验证不证明真实模型会主动选择技能、正确编排
Code Mode 或通过 MXC 实机准入；本版专项证据见[升级记录](../openclaw-upgrades/v2026.12.10/README.md)。

插件还需按目标版本适配并运行 `tests/openclaw/runtime/` 下的实际原生验证：
`plugin-management.native-smoke.mjs`（安装/更新/启停/卸载）、
`plugin-capability-consent.native-smoke.mjs`（原生 staging 契约，声明变化后旧确认失效）、
`plugin-package-ownership.native-smoke.mjs`（多入口包、清单与市场身份）及
`extension-mcp.native-smoke.mjs`（扩展连接发现与测试）。使用独立配置、端口和凭据，
不触碰用户运行中的 Gateway；原生 fixture 通过仍不能替代下节真实界面与企业服务验收。

## 16. 真实应用验收与完成标准

自动化检查后，按目标平台在真实应用中记录以下组合场景。安装版必须有独立记录；
fixture、合成输入和本机测试服务不替代真实模型、设备或企业页面验收。

| 场景             | 最低验收证据                                                                                                                                                                      |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 多段消息与恢复   | 真实模型产生 Thinking/正文/工具交错和失败继续；运行中断连/重连、刷新/切会话后内容和身份正确，无重复/串流                                                                          |
| 压缩与继续       | 手动/自动/恢复压缩，准备阶段取消及断线核对；压缩后继续调用工具、刷新历史与上下文占用正确                                                                                          |
| 进度/资源/摘要   | progress card 更新、文件/图片/网页交付、嵌套 web 来源、查看全部与预览；空态/失败和切会话不误显示                                                                                  |
| 权限与目标       | 三种权限、审批/问题、Goal 暂停/继续；停止及两类重启无未知操作重放                                                                                                                  |
| 子会话/团队/流程 | 原生 SubAgent、Agent Team 两种模式、Workflow/批次分别执行与停止；精确结算/cleanup、unknown 和禁用恢复有效                                                                         |
| cron 收件箱      | 一次手动与一次真实定时触发，结果详情/未读/readAt，多页追赶及删除后重启不复活                                                                                                      |
| 插件生命周期     | Skill/MCP/Hook/Extension 按支持范围实际安装/更新/启停/测试/卸载；父扩展联动、详情/市场状态刷新、部分提交、受管保护、Windows junction 与离线行为正常；真实在线热变更和企业市场另记 |
| 浏览器与扩展     | 验证内置前后台页面、Chrome 实际授权与配对、侧栏聊天、中继及插件关闭后的普通流程；核对人工介入、文件、PDF 和下载                                                                   |
| 设置与认证       | 保存后实际新任务使用，取消/冲突/完整/最小/登录退出投影；chat/image/STT/TTS/video 不串凭据                                                                                         |
| 工程与桌面       | 普通工程/Worktree、Review、共享终端 attach、左右侧栏、工作区分离/最小化/托盘及安装版资源正确                                                                                      |
| 启动与历史升级   | 新装、当前 SQLite 覆盖安装、已发布 JSONL 升级分别验证；无缓存断公网冷启动，备份/隔离/初始化/导入/映射/最终检查各阶段退出重启，历史与附件可读且能续聊                              |
| 会话导出         | 安装版生成 JSON 和 HTML，按[会话导出](host-and-release.md#会话导出)断网复验历史、附件与静态预览 |

长任务相关升级应执行真实超过一小时的任务，验证排队不计执行预算、跨 yield/fallback
计时、停止后工具清理、重启后精确核对及安全人工重试。物理双屏、不同 DPI、系统
中文输入法、原生剪贴板、麦克风/系统音频按平台另记，不能以合成事件宣称通过。

启动与普通会话首响按[启动与首响基线](host-and-release.md#启动与首响基线)记录新旧产物的
分段对照，旧版数据应在替换运行时前留存。

诊断先查看活动数据根的 `logs/main-YYYY-MM-DD.log` 与 `openclaw/logs/gateway.log`。
未搬迁时数据根默认为 `%APPDATA%/<productName>/`。必要时对照 `[gateway] log file:`
指向的完整原生 JSON 日志及认证原生事件。简化日志缺行、控制台没有输出或 UI 已空闲
均不构成结算证据。会话诊断只用已有连接及受限历史/日志接口，不为诊断启动 Gateway，
不直接读取 transcript 文件；提交记录仅保存脱敏证据。见
[开发排障](../development.md)与[会话诊断](../features/execution/session-diagnostics.md)。

升级记录至少包含：

- 旧/新版本、应用提交、源包 identity、本地 OpenAI 基线、平台与最终产物身份。
- 各领域「通过 / 需适配 / 未验证 / 不适用」及原因、执行过的命令/场景、证据位置。
- 补丁/插件/SDK 的保留或删除决策、对应用户影响与已更新的调用方/文档。
- 未验证的服务/平台、已有验收限制、新增回归和阻塞项；不能以其他领域通过抵消。

只有来源/产物核验、必要自动化检查和受影响的关键应用链路通过，才可声明相应范围
升级完成；关键链路仍未验证时不能标记完成，其他未验证范围和限制应明确记录。
同步更新本文、目标补丁 README、相关架构/功能文档和
`docs/openclaw-upgrades/<version>/` 的验证记录；保留有价值的设计说明，将待验收
工作留在 plans，不承诺未执行的验收。
