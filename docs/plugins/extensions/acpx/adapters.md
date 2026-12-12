# ACP adapter 执行与集成合同

无论 adapter 来自上游还是自行开发，至少应满足以下合同。
协议版本、字段和可选能力以锁定依赖对应的 ACP SDK/类型及实际握手为准，不在本合同中
另定义一套私有请求格式。自行开发时优先复用 ACP SDK，并把新增 SDK 作为精确版本的生产依赖。

## 协议和输出

- 通过 stdin/stdout 传输 ACP；
- stdout 只能包含协议数据，日志、调试信息和诊断必须写到 stderr；
- 支持初始化、创建会话、执行提示词、取消和连接关闭；恢复能力按真实支持情况声明并测试；
- 启动失败时在 stderr 给出可诊断错误，并以非零退出码结束；
- 正确处理不完整输入、异常断开、超时和重复取消；
- 路径中包含空格或中文时仍可工作。

## 工具进度

受管 harness 从当前尝试的 `tool_call` 和 `tool_call_update` 取得工具进度，Thinking 继续由原生
消息流呈现，每段 Thinking 使用稳定的分段 ID。新工具调用和可见正文结束当前段。有前置 Thinking 段的工具进度带上该段的 ID。
原生 ACP 委派直接消费 ACPX 运行时事件迭代器中的工具更新和 Thought。
原生生命周期负责核验运行、会话实例和生命周期代际，采集器将这些身份与当前传输绑定。
进度查询先定位符合请求的运行或收尾记录。存在候选时通过原生 worker 读取一次当前会话，再按最新的传输、运行集合和查询方权限选择唯一结果，响应后释放原生引用。独立 ACP 的开始事件提供 `sessionId` 和运行代际，缺少会话行的 `lifecycleRevision`。开始事件仍在同一事件帧同步读取修订，以免把上一轮进度或历史绑定到同一物理会话的后继修订。退役该调用需要原生开始事件或已准入传输提供精确修订。受管工具桥从原生 worker 取得会话身份和权限，调用工具前通过原生发布状态复核，收尾后释放该引用。

ACPX 提供只读 `acpx.runProgress.read`，使用桌面认证连接已有的 `operator.admin` scope。
请求指定原生 `sessionKey` 和 `sessionId`，可附带精确 `runId`。省略 runId 时仅返回唯一可核验的
当前运行。结果为有界工具列表，每行包含展示顺序、不透明调用 ID、工具类别、上报状态，以及可用时的脱敏标题和目标。
工具类别沿用适配器上报值。后续更新省略类别时沿用同一次调用已收到的值，始终缺少类别时使用通用工具标签。
活动快照可包含适配器通过 `rawInput` 提供的参数。参数经过脱敏，受单次调用大小和每轮历史容量限制。
适配器省略参数的后续更新会沿用同一次调用已收到的值。显式清空或超出展示限制的替换会移除旧值。
命令执行、搜索和网络读取等工具的标题采用通用动作名称，避免把适配器拼接到标题里的命令或查询参数带入展示快照。
原生 ACP 委派快照可包含有界 Thinking 段。Thinking 和 Tool 共用顺序编号，`outputThroughId` 表示最新正文前已出现的编号。
适配器关闭输出流时结束当前 Thinking 的活动状态，整轮结算由原生生命周期确定。
请求带精确 `runId` 和 `includeRetired: true` 时，符合当前权限和会话代际的已结束工具可在正常释放观察后的 60 秒内通过
`retired` 返回。补读内容限于适配器已确认完成或失败的工具行，沿用原 RPC 的 scope 和 profile 访问要求。
独立 ACP 观察使用适配器句柄中的目标 Agent 检查当前允许列表。运行或收尾记录一旦确认失去展示权限，重新启用目标也不会恢复该记录。
展示快照保存在 Gateway 进程内。ACP 输出流收尾时，适配器已确认完成或失败且提供了参数的工具通过原生会话写入器记录到 `chat.history`。
原生 ACP 委派在关闭输出流时等待一次有界历史写入，沿用该流已有的收尾时限。
这些记录使用标准工具内容块，共用活动快照的不透明调用 ID，在历史条目的容量内保留可用的脱敏标题和目标，并且排除在模型上下文之外。
原始适配器调用 ID 和工具输出不进入此路径。
`retired` 返回简要展示信息和可用的参数版本。当前界面可在等待历史更新时保留版本一致的已显示参数。
适配器没有上报参数时沿用工具标题、目标和状态。

## 会话和模型

Agent 应为每个 ACP 会话维护清晰的会话身份，不要把不同任务合并到同一个全局会话。

如果 Agent 支持模型选择，应通过 ACP 能力与模型列表对外声明；如果不支持，就使用 Agent 自己
的默认模型。不要把主 Agent 当前使用的模型名称直接传给外部 Agent，因为两者的模型命名空间
通常不同。

## 权限

adapter 必须通过 ACP 权限请求上报受控操作，不能绕过运行时策略直接执行。宿主可提供统一权限模式，投影关系如下：

| 宿主权限意图         | 设置值                    | ACPX `permissionMode` | `nonInteractivePermissions` |
| -------------------- | ------------------------- | --------------------- | --------------------------- |
| 禁止受控操作         | `deny-all`                | `deny-all`            | `deny`                      |
| 只读，拒绝操作后继续 | `read-only` + `continue`  | `approve-reads`       | `deny`                      |
| 只读，立即终止任务   | `read-only` + `fail-task` | `approve-reads`       | `fail`                      |
| 完全访问             | `full-access`             | `approve-all`         | `fail`                      |

只读模式还可以选择“拒绝越权操作后继续任务”或“立即终止任务”。只有被 Agent/adapter 正确
上报为权限请求的操作才能被该策略控制；因此权限适配是正式接入的必要项，不应只验证聊天回复。

## 认证

认证应继续使用 Agent 官方支持的凭据存储或由部署方明确提供的进程环境。禁止把 token、密码、
cookie、认证文件内容写入：

- 产品目录或插件的公共文件；
- 启动参数；
- 源码和提交记录；
- 日志与测试快照；
- 安装包中的公共配置。

如果应用启动 Agent 时使用隔离状态目录，而 Agent 默认只会从用户目录读取登录状态，需要在
adapter 内实现最小化的认证衔接，并验证文件权限、刷新流程和退出清理。不要实现“复制整个用户
配置目录”的通用逻辑。

测试时至少覆盖“未登录”“凭据过期”“凭据格式损坏”和“登录状态有效”四种情况。

Claude ACP 委派和托管会话通过锁定的 Claude ACP 0.85.1 与 Claude Code 2.1.259 接入
Claude 用户设置。当部署进程未提供认证或路由时，启动器从 `CLAUDE_CONFIG_DIR/settings.json`
（默认 `~/.claude/settings.json`）读取明确配置的 HTTP(S) 端点和一项 API key 或
bearer token，并保留同一配置中的 Claude 原生模型 ID。启动器只向当前适配器进程传递这些值。
此回退关闭文件系统设置来源和隐式 MCP 服务器，避免工作目录中的设置重定向凭据。ACPX
明确提供的工具服务器和代理权限继续经原有准入。托管会话还会校验已锁定的设置和工具策略。

## 进程生命周期

取消当前回合与关闭会话是两件事：取消应停止当前工作，会话是否保留由原生生命周期决定；
不要把可恢复会话中的存活进程直接判为孤儿进程。会话关闭、父进程退出、协议 stdin 关闭或
应用关闭后，应清理该任务所属的 Agent 与辅助进程。Windows 上要验证进程树清理，
且只能按已核验的启动路径和进程归属清理，不能按 `codex` 等名称杀掉用户的其他进程。

## MCP 工具与 Skills

当前 ACPX 只接受 stdio MCP 启动项。用户 Server 配置仅消费 `command`、`args`、`env`，不支持把 OpenClaw 专用 `cwd`、请求超时、远程 HTTP／SSE 传输或 headers 当作 ACP 会话能力。宿主须先过滤禁用、无命令或不受支持的项，以及保留的工具桥名称，再按用户明确选择发布。

Agent／adapter 必须消费 ACP 会话真实提供的 MCP Server 信息；握手成功不能证明工具可用。应验证枚举、成功调用、权限拒绝、超时、取消和 Server 异常退出，凭据不能经 Server 名称、参数或错误详情泄漏。

Skills 不因开启 MCP 自动共享。外部 Agent 可使用它自身支持的技能；共享宿主技能需要另外设计明确、安全且真实支持的流程。

### 路由技能

本包自带 `skills/acp-router`，只按宿主当前配置且启用的 Agent 目录和实际原生 schema 发送；上游别名不代表已安装或授权。缺少依赖、连接失败或结果未知不会触发下载安装、修改全局命令、启用 Agent、切换执行方式或重放输入。明确直连请求也须核实与受管路径相同的命令、认证、权限和生命周期归属。

## 受管命令、诊断与服务生命周期

本包接收可信宿主在构建／配置阶段提供的结构化 `command` 和 `args`，不把终端用户任意输入变成 executable，也不让缺失命令落到上游 package runner。适配器运行依赖必须在交付前准备，运行时禁止 npm／npx、公共下载或自更新。缺少文件应返回安装／构建诊断。

`acpx.agent.doctor` 只证明启动和基础 ACP 初始化；未启用但已登记的项可诊断，诊断不能扩大任务准入。应区分缺失程序、协议错误、启动超时与握手后的认证失败，不能把一次 doctor 成功宣称为任务、权限、模型或取消均验收。

原生 `sessions_spawn(runtime="acp")` 使用外部 Agent 的 ACP 目标配置。使用内置 `opencode acp` 命令时，OpenCode 2.2.7 的首个无 MCP 会话可能在项目插件激活期间返回 `ServiceUnavailableError`。启动器仅在同一进程提供了同一工作目录前后完整、一致的会话清单时，再发出一次该 `session/new`。恢复条件不足时返回原错误。已建立会话的操作及用户输入各按原请求执行。

启动探测默认关闭，避免缺失可选 adapter 使整个后端不健康。连接超时约束启动和控制操作，不代替原生整轮时限。停止服务必须等待会话和诊断清理完成；清理失败时，不在该服务实例上激活替代 owner。恢复只使用精确未消费的 resumable 记录，不继承前次 Gateway 的进程租约。

Windows 命令包装器、隔离认证、平台依赖裁剪和来源记录见 [README](overview.md) 与 [UPSTREAM](../../../../plugins/extensions/acpx/UPSTREAM.md)。包内实现不导入宿主应用源码，也不把 Core 调度和持久任务状态移进插件。

## 开发与验证

新增专用 adapter 的协议转换、认证和目标特例须归本包，可采用 `adapters/<agent-id>/` 组织；这只是推荐布局，并不存在自动注册约定。集成构建必须显式编译稳定入口、登记其命令并核验目标平台必需文件，单放 TypeScript 源码不会生成可执行入口。

依赖使用精确版本并同步本包 lockfile、许可证及第三方声明，不把一个平台的依赖树复用于另一平台。分发策略以包内 [package.json](../../../../plugins/extensions/acpx/package.json)、[package-lock.json](../../../../plugins/extensions/acpx/package-lock.json) 和 [THIRD_PARTY_NOTICES.md](../../../../plugins/extensions/acpx/THIRD_PARTY_NOTICES.md) 为准。

包内 `tests/`、`src/*.test.ts` 及注册入口测试覆盖认证、命令 shim、运行代次、session owner、reset／恢复、进程租约、reaper、runtime proxy 和 service lifecycle。测试工作区必须提供匹配的原生 SDK。宿主另测产品目录／设置、MCP 投影、安装包归档以及禁止运行时安装时的真实握手和任务。

正式接入须覆盖非 ASCII 路径、协议污染、格式错误、非零退出、未登录／过期凭据、所有已声明权限与恢复能力；纯聊天、模拟进程和合成协议测试不能替代真实 CLI 及最终安装包验收。每个目标平台记录实际版本、认证前提、通过项及未验证项。

## Ordinary-session tool policy

Managed targets declare a launch strategy, optional discussion qualification
and any retained-input behavior in one ACPX registry entry. Native ACP
targets share the isolated launcher. The common harness owns session
execution, the Gateway tool bridge and cleanup.
[Managed target registry](../../../../plugins/extensions/acpx/src/harness/managed-targets.ts)

Gateway discovery uses the static provider and harness ownership entries in
the ACPX manifest. The product integration guide covers registration for
both delegation and managed sessions.
[External agent integration guide](../../../developer-integration/external-agent-integration-guide.md)

The initial supported policy is local full-permission execution through the
Gateway tool surface. Other permission modes, sandbox execution and organizer
roles require their own qualification. Native CLI tools, ambient MCP,
plugins, skills and uncontrolled project/user settings are disabled by versioned
adapters. Each adapter applies its launch policy and confirms its actual native
model catalog before publishing a managed runtime qualification.

The managed adapters support the configured `tools.fs.workspaceOnly` policy in
ordinary local sessions. The Gateway classifies the run and the ACPX bridge
applies the effective workspace restriction through the bound host file tools
at the confirmed session root. Shell execution follows its own Gateway policy.
Native placement and additional workspace requirements still apply before a
managed adapter is launched.

Scheduled jobs, heartbeat, memory maintenance and overflow continuation are not
qualified by conversation support. Their specialized authority envelopes are
rejected before host-tool construction or CLI launch; this adapter does not
recreate their native permission rules.

`acp-claude` currently requires Claude ACP 0.85.1 and Claude Code 2.1.259.
Every launch checks the actual native executable version and requires an explicit
`ANTHROPIC_BASE_URL`; there is no default public endpoint. New, loaded and resumed
sessions use the same restricted tool/settings policy. Programmatic settings
disable native hooks, command plugin sources and Claude.ai connectors. Native
catalog IDs such as `sonnet` retain their native meaning; an unresolved `default`
alias is rejected instead of being replaced with a model from another provider.
The fixed SDK session title suppresses the locked adapter's idle title helper
when its persisted custom-title metadata is readable. Normal new/load/resume
acceptance observed no extra model requests; this is not a hard RPC fence for
arbitrary metadata I/O failure. Tool and MCP admission retain their own checks.

`acp-codex` uses the bundled Codex ACP 2.1.1 adapter and offers `gpt-5.4`.
The installed Codex CLI runs through the app-server proxy. Compatibility is
determined by the actual app-server operations and native model catalog.
Its configured custom provider must have an explicit HTTP
endpoint. The private home imports only that provider's routing and the owning
prepared authentication, without importing native MCP, plugin or project settings.
Each native session has its own home; catalog discovery uses a separate temporary
scope. The app-server proxy supplies no native execution environments for every
model turn and admits only this attempt's prepared MCP server. Cold resume restores
metadata and applies the same execution fence before any model turn starts.
The existing private home and authorized thread IDs can be reused across CLI
updates when the installed CLI can resume the native thread.

`acp-opencode`, `acp-deepseek-harness` and `acp-hermes` use the same managed
ACPX transport with separate versioned launch policies. Each exact session has
a private native home and working directory. Gateway keeps the admitted project
root, composes the assistant role and project rules, and owns tool calls through
the run's MCP grant. Catalog probes use temporary homes and do not submit a turn.

| Managed runtime | Installed version and model route |
| --- | --- |
| OpenCode | OpenCode 2.2.7, with an explicitly configured default `provider/model` using its built-in OpenAI-compatible transport. The launcher reads global `opencode.json` and `opencode.jsonc`, then any explicit configuration file and inline configuration, including compatible CC-Switch settings. Route settings follow that order and provider restrictions use native precedence. Active machine/MDM OpenCode configuration must be absent for this policy. |
| DeepSeek Harness | The npm CLI `@deepseek-ai/dsh` 0.2.3-alpha.3 and a compatible installed Node version (`^24.22.3` or `>=26.13.1`). The isolated ACP profile registers `deepseek-flash` with an explicit Messages-compatible `DEEPSEEK_BASE_URL` and `DEEPSEEK_API_KEY` pair, from the process environment or the native `DSH_HOME/.env`. |
| Hermes | Hermes 0.21.6 from revision `dce1e9b37581dd62e480a9064dc04a709c2940d3`, installed with Python and the pinned ACP dependencies. The managed entry requires a `custom` Chat Completions route with an explicit context size of at least 64000 tokens. It accepts the custom endpoint's key from the same profile's `.env` and its per-model context in both `custom_providers` and `providers` configuration. `HERMES_PYTHON_EXECUTABLE` can identify the interpreter from the installed environment. |

The native ACP policies advertise only the selected route returned by the ACP
session. A new automatic group resolves that runtime's current default. An
existing member keeps its fixed model selection. Changing a model or installing
a different CLI version requires the corresponding native checks to succeed.
When an OpenCode layer changes the effective endpoint, the new route requires
a credential selected for that endpoint.

DeepSeek Harness can persist a queued input before the result reaches ACPX.
Its managed run records the exact pending submission before dispatch. A
confirmed completion and transcript commit, or cancellation before the ACP
backend receives the turn, can clear the record after transport cleanup. If
ACPX cannot prove whether DeepSeek accepted or drained the input, the original
native session stays fenced. Starting a new discussion or a new collaboration
from a new source session creates a separate execution identity.

Discussion qualification is narrower than conversation support:

| Runtime policy | Conversation and collaboration | Discussion member |
| --- | --- | --- |
| Claude Code 2.1.259 / Claude ACP 0.85.1 | Verified native catalog | `sonnet` |
| Codex app-server / Codex ACP 2.1.1 | `gpt-5.4` | `gpt-5.4` |
| OpenCode 2.2.7 | Exact configured default | Same verified route |
| DeepSeek Harness 0.2.3-alpha.3 | `deepseek-flash` | Same verified route |
| Hermes 0.21.6 / pinned ACP policy | Exact configured `custom` model | Same verified route |

The runtime list advertises whether any model has this capability; resolution
returns the selected model's qualified uses. Each group run checks its actual
factory policy again. Qualification applies to the selected model and its runtime policy.
Exact run inspection reports qualified uses for the fixed model once ACP
submission starts. The Gateway can inspect that live producer from a separate
ACPX registration bound to the same active backend. The execution registration
owns the transport and tool grant. Proof expires with the grant or backend
ownership.

Group members receive the real native group context, their own canonical role
files and the project `AGENTS.md`. Native group privacy filtering excludes
private canonical memory. The optional owning discussion plugin supplies the
source ceiling, participant permits and public native delivery; its persistent
Required policy-owner enrollment remains a negative fence after disable or
restart. These capabilities do not qualify external organizers.

The 2026-11-06 private loopback acceptance passed two rounds with owned OpenClaw, Claude Code
and Codex members plus a borrowed OpenClaw source: eight distinct whole runs,
owned-member Gateway reads, native public mirrors, and one source summary with an
exact successful whole terminal and settled Required receipt. The same checks
passed after cold restart with the original native identities. Active bare-group
and disabled-owner direct inputs submitted no model request; both CLI members
also passed held-request Stop and cleanup. A source `read` denial reached the
actual native MCP target, returned no file result and settled cleanup.
That fixture returned text directly for the borrowed source; its reads,
canonical role, group context and canonical MEMORY exclusion were not checked.

The 2026-11-10 private acceptance separately qualified Codex 0.167.0-alpha.3.2
with two OpenClaw assistants. Collaboration passed six actual deliveries,
including an OpenClaw-to-Codex relay, exact whole outcomes, native history and
source/producer cleanup. A fresh group passed two rounds with all three members
actually reading, checking canonical roles and group context, excluding canonical
MEMORY, and publishing six native replies. Its separate source summary required
an exact successful whole and settled Required cleanup. The borrowed source now
uses native group context on its existing session; its summary remains direct.
These are real CLI/Gateway/coordinator paths with controlled loopback model
responses and fixture product/profile ports; they do not establish autonomous
model organization, full UI acceptance or group Stop/restart on the new CLI.

The 2026-11-12 Windows probes qualified Codex 0.167.0-alpha.4.1 with
Codex ACP 2.1.1, policy version 1 and `gpt-5.4`. The private collaboration
and group runs each included two OpenClaw assistants, Claude Code 2.1.259
with `sonnet`, and Codex. Collaboration verified six deliveries and three
worker runs. Group discussion verified two rounds, eight exact participant
runs and one source summary. Both runs used real CLIs, Gateway tools and
native history with controlled loopback model responses.

The external-agent settings remain an additional permission ceiling. This first
full-session subset also requires external-agent tool permission **Full access**
(`permissionMode: approve-all` in ACPX configuration). Read-only and deny-all
external settings reject ordinary harness execution even if the conversation
itself has full permission. Both checks are repeated for each tool invocation;
selecting a runtime never upgrades either permission setting.

Each attempt receives one immutable tool grant bound to the original native
session incarnation, run and plugin generation. MCP parameters cannot choose
another run or tool-call identity. Calls pass native policy, hooks, argument and
result middleware, and permission checks. Stop revokes admission, joins in-flight
tools and native process cleanup, and prevents a replacement turn if cleanup is
uncertain. Native history and whole-run terminal receipts remain authoritative.
Compact Tool Search and Code Mode targets use the same native invocation boundary;
delivery facts come from the executed target's receipt before result presentation.
Every turn reloads canonical assistant-role files and the admitted project's root
`AGENTS.md` through native context filtering and budgets. Project-local memory or
persona files do not replace the canonical assistant role. Restoring an external session
preserves its identity while applying current instructions and a fresh tool grant.

Before external submission, every attempt honors the native `before_agent_run`
input gate after prompt admission. A rejection never submits the input to the
external session. Its native disposition references the exact admitted entry,
which is excluded from later hook context and external history deltas while the
original native history remains authoritative. A pending file containing only
the native identity and run reference is committed before admission. A failed
disposition write or cancellation retains that negative fence across restart
and refuses continuation; it is never removed by an automatic replay or retry.
A new native session incarnation has a separate identity.

See [UPSTREAM.md](../../../../plugins/extensions/acpx/UPSTREAM.md) for the three-way source comparison, retained
customizations, automated checks and remaining real-agent acceptance work.

## 输入处置持久负记录

ACPX 在 `stateDir/acpx/managed-input-dispositions/` 按 `[agentId, key, SID]` 的 SHA-256 保存输入门禁的 pending 负记录，只含身份、runId、随机登记 ID 和状态。存在门禁时先持久记录，再提交原生 user row；通过门禁才清除，拒绝则先在原生 transcript 写入关联精确 admitted entry ID 的脱敏处置。后续 hook 上下文和 ACP delta 排除该被拒输入，原始历史仍由原生保存。清除须核对本轮原始记录，处置写入失败、取消或读取不明时保留 pending 并跨重启拒绝续体，不自动清除或重发；新 SID 不继承旧记录。该文件不保存正文、凭据或模型授权。
