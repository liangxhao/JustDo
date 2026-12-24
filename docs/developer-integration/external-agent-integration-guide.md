# 自定义外部 Agent 接入指南

> 适用对象：需要为本应用增加一种外部 Agent 的适配开发者、构建人员和验收人员。
>
> 运行版本以 `package.json` 和锁文件为准。
>
> 本指南覆盖外部 Agent 的 ACP 子任务委派、助手普通会话和 Agent Team 成员接入。运行依赖在构建时随包交付或由部署方预装。

本文面向新增原生 ACP CLI、第三方 ACP adapter，以及企业自研 Agent 的开发者。自研 Agent
只有 HTTP/API 接口时，也可以通过本地 ACP adapter 接入。助手角色与模型配置见
[长期助手档案](../features/assistants/profiles-and-subagents.md#执行运行时选择)。

这里的调用方向是“本应用 → 外部 Agent”。
如果目标是“外部脚本／自有客户端 → 本应用”，应使用[app-server API](../app-server-api/README.md)，
不需要在外部 Agent 目录登记条目，也不使用本文的 ACPX 委派配置。

本文是仓库开发指南，可从[开发接入接口索引](README.md)进入。面向最终部署者的命令、认证和运行前提，
应随新适配器提供无需本仓库源码即可阅读的说明。
示例中的 `example-agent`、包名和入口文件均为占位值，接入时应替换为实际产物。

## 最短接入路径

产品内置外部 Agent 同时接入 ACP 子任务委派和托管执行两条路径。已有标准 ACP 命令可复用 ACPX
的 stdio 传输。普通会话、任务协作和群聊共享托管运行时，按实际 CLI、adapter 和模型验收各自用途。

| 用途 | 所需接入 |
| --- | --- |
| ACP Subagent | 登记启动命令和品牌图标。通过 `sessions_spawn(runtime="acp")` 验证实际委派。 |
| 助手普通会话 | 在 ACPX 登记目标和托管启动策略，并声明 Gateway 归属。验证实际模型、工具权限和会话生命周期。 |
| Agent Team 任务协作成员 | 复用托管运行时，验证 `collaboration` 用途的真实派发与结果回传。 |
| Agent Team 群聊成员 | 复用托管运行时，按实际 CLI、adapter 和模型验证 `discussion` 用途。 |

### 新增一个标准 ACP CLI 要改哪些地方

假设部署环境已安装支持 `example-agent acp` 的 CLI。可从[原生命令模板](#42-原生-acp-命令模板)开始，按下表核对同一目标的三个标识。

| 标识 | 在哪里登记 | 哪些地方自动复用 |
| --- | --- | --- |
| `example-agent` | [产品目录](../../src/shared/integrations/externalAgentCatalog.ts)登记名称和命令，[ACPX 目标表](../../plugins/extensions/acpx/src/harness/managed-targets.ts)用同名键登记启动策略 | 启用设置、ACP 允许列表、`sessions_spawn.agentId` |
| `acp-example-agent` | [插件 manifest](../../plugins/extensions/acpx/openclaw.plugin.json) 的 `providers` 和 `activation.onAgentHarnesses`，顺序与产品目录一致 | 助手运行时、原生模型目录、Team 执行绑定 |
| `runtime-agent-example-agent` | 由宿主生成，勿手写助手配置或插入数据库 | 受管角色、Team 自动成员、存储明细 |

产品目录负责展示和用户设置，ACPX 负责启动和执行，Gateway 在插件加载前读取静态归属声明。
这三处由[发布契约测试](../../tests/openclaw/runtime/acpx-plugin-contract.test.ts)核对。
已有标准 CLI 可直接复用传输和打包流程。只有随包增加依赖或文件时才需要调整交付检查。
助手选择器、Team 发现、存储页面均按目录派生，无需为该 Agent 编写分支或新增轮询。

1. 确认命令能在目标平台非交互启动，凭据已准备，stdout 只输出 ACP 协议数据。
2. 在 `EXTERNAL_AGENT_CATALOG` 增加稳定 ID、名称和结构化 `adapter` 命令，默认停用；包装器按需登记 `cliCommand`。
3. 补齐品牌图标和图标样式；CLI 提示自动使用目录配置。
4. 登记 ACPX 托管目标，并在 manifest 声明 Gateway 归属。若使用内置 adapter，锁定依赖并补齐
   runtime 同步、预编译和安装包必需文件检查。
5. 重新构建应用与受影响的 runtime，先测试握手，再启用、保存并验证委派和托管执行。

| 修改点         | 实现入口                                                                                                                                                                                                                             | 新 Agent 的接入要求                                                  |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------- |
| 产品目录       | [externalAgentCatalog.ts](../../src/shared/integrations/externalAgentCatalog.ts)                                                                                                                                                     | 增加一项；类型、设置默认值和页面列表随目录派生                       |
| 中英文说明     | [settingsTranslations.ts](../../src/renderer/services/i18n/settingsTranslations.ts)                                                                                                                                                  | 复用通用 CLI 标签；无需逐 Agent 翻译命令名                           |
| 图标与样式     | [ExternalAgentBrandIcon.tsx](../../src/renderer/features/settings/integrations/ExternalAgentBrandIcon.tsx) | 增加图标分支和 `AGENT_ICON_STYLES` 项 |
| adapter 与依赖 | [ACPX 扩展](../plugins/extensions/acpx/overview.md)                                                                                                                                                                                  | 原生 CLI 可依赖部署方安装；内置 adapter 进入扩展源码或锁定的生产依赖 |
| 构建与归档检查 | [runtime 资源同步](../../scripts/openclaw/sync-openclaw-runtime-resources.cjs)、[打包校验](../../scripts/packaging/electron-builder-hooks.cjs)                                                                                       | 内置方案增加入口和目标平台必需文件校验；预安装方案记录环境前提       |

现有配置同步器从产品目录和启用状态生成 ACP 目标配置与允许列表。助手运行时选项、Team 成员身份和
设置持久化复用同一产品目录。产品目录、ACPX 托管登记、Gateway manifest 的 ID 由现有契约测试核对。

### 作为助手执行运行时或 Agent Team 成员交付

产品目录派生运行时 ID `acp-<id>` 和自动成员身份 `runtime-agent-<id>`。同一个启用开关供
ACP 委派、助手设置和 Team 使用。保存启用项后，该运行时出现在「设置 → 助手 → 执行运行时」。
Team 工具和界面按已启用的目标、当前权限和运行时用途发现成员，用户可以直接按名称邀请。
成员准备时解析并固定实际模型。角色和指定模型可通过助手档案配置。

1. 在 `MANAGED_AGENT_DEFINITIONS` 中用产品目录的 `id` 作为键，填写显示名和 `prepareLaunch`。
   托管注册流程据此生成 `acp-<id>` 的 OpenClaw harness，并调用指定的启动策略。
   [托管目标登记](../../plugins/extensions/acpx/src/harness/managed-targets.ts)
2. 原生 ACP 目标可使用 `nativeLaunch` 包装自己的启动策略。策略按 `NativeAcpPolicyInput`
   与 `NativeAcpPolicyLaunch` 接口提供命令与参数、进程环境、CLI 版本和原生模型 ID。策略在
   隔离目录中按需导入认证与模型配置，并关闭 Agent 自带的工具、环境 MCP、插件和未经控制的
   用户与工程配置。该启动器返回的 `policy.modelId` 会将目录限定到一个模型。固定模型的目标设置
   `fixedModel: true`，由 ACPX 核对实际会话的模型。支持切换模型时，实现能传递所选模型的
   `prepareLaunch`，按需加载启动策略，并让 ACP 会话报告可用模型及当前模型。
   [原生 ACP 启动接口](../../plugins/extensions/acpx/src/harness/native-acp-launch.ts)
3. 支持群聊时，`discussion.policyVersion` 必须与启动策略返回的 `policyVersion` 一致。
   通过 `discussion.modelIds` 返回已验证的群聊模型，可选 `defaultModelId` 指定
   群聊默认模型。后端会持久化尚未确认的输入时，声明 `persistUnsettledInput: true`，由托管流程
   跟踪处置结果。现有托管会话要求外部 Agent 设置为「完全访问」，普通会话或 Team 来源会话使用
   「完全权限」。
   [ACPX 普通会话合同](../plugins/extensions/acpx/adapters.md#ordinary-session-tool-policy)
4. 在 ACPX manifest 的 `providers` 和 `activation.onAgentHarnesses` 中登记同一个 `acp-<id>`。
   Gateway 从这些静态声明识别模型提供方和助手运行时的插件归属。
   [ACPX manifest](../../plugins/extensions/acpx/openclaw.plugin.json)、[发布契约测试](../../tests/openclaw/runtime/acpx-plugin-contract.test.ts)

标准原生 ACP 目标的运行时接入集中在目标条目与启动策略。公共托管流程负责 ACP 会话、Gateway 工具
转发、整轮终态和清理。Team 按同一套用途资格和运行回执发现、准备及执行成员。
OpenCode、DeepSeek Harness 和 Hermes 共用原生 ACP 启动器。Codex、Claude Code 的专用包装器
处理各自的启动、认证和工具约束。需要转换 HTTP/API 或目标专有协议时，可提供本地 adapter。
[专用 adapter](#方式-c开发专用-adapter)

普通会话、Team 成员和原生 ACP 子任务共用 [ACPX 进度合同](../plugins/extensions/acpx/adapters.md#工具进度)。
适配器通过 ACP 的 `agent_thought_chunk`、`tool_call` 和 `tool_call_update` 发布可展示内容。
标题使用适合展示的动作说明，命令、查询和完整 URL 放在原始调用字段中。
工具类别或细节缺省时，聊天使用已有 Tool 行和已上报状态。文件目标优先使用 ACP 的 `locations`。
新增或升级 CLI 后，可用[普通会话探针](../../plugins/extensions/acpx/scripts/probe-ordinary-harness.mjs)的 `--progress`，
在隔离 Gateway 上核对实际 Tool 的实时状态和整轮完成后的精确回执。

### 验证运行时和模型

| Gateway 方法 | 验收重点 |
| --- | --- |
| `acpx.agentRuntimes.list` | 检查注册状态和候选用途。仅出现在列表中，尚不能证明真实任务可以执行。 |
| `acpx.agentRuntimes.models` | 新建会话的模型菜单按 `runtimeId` 读取。原生 `availableModels` 提供模型 ID 和名称，目录排除占位值 `default`，并受启动策略的 `modelId` 和可选的 `catalogModelIds` 约束。 |
| `acpx.agentRuntimes.resolve` | 创建会话或成员时解析实际模型，核对最终 `modelRef` 与选择一致。群聊另按 `discussion` 规则核对已验证模型。 |

模型 ID 原样传递。首次请求模型目录可能启动 CLI，已绑定会话继续使用原模型。
参见[助手运行时选择](../features/assistants/profiles-and-subagents.md#执行运行时选择)和
[ACPX 登记与解析](../../plugins/extensions/acpx/src/agent-runtime-registration.ts)。

组队和群聊的组织者及固定来源汇总当前使用内置助手。
[异构成员运行时验收](../plugins/extensions/agent-team/validation.md#异构成员运行时验收)

## 1. 先了解接入边界

外部 Agent 是随产品版本交付的能力，不是让最终用户在设置页面中自行填写命令行。
接入者需要在源码中登记 Agent、准备运行文件、补齐图标与文案、完成测试，然后重新构建应用。
设置页面只负责：

- 启用或停用当前版本已经登记的 Agent；
- 测试某个 Agent 的 ACP 连接；
- 设置统一的权限、超时和工具访问策略；
- 通过页面右下角的统一“保存”按钮持久化设置。

“测试”与“启用”彼此独立。测试不会修改启用状态，也不会自动保存设置。
将默认权限切换为“完全访问”时，先在应用内确认，再通过统一“保存”应用设置。

接入外部 Agent 使用 ACP（Agent Client Protocol）。应用通过标准输入和标准输出与 Agent
进程通信，并由内置 ACPX 运行层管理会话、取消、关闭、权限请求和可选的 MCP 工具。

开发时可在独立 Gateway 配置中先验证 ACP 委派和诊断。用 `plugins.entries.acpx.config.agents`
提供结构化命令，`diagnosticAgents` 声明可调用 `acpx.agent.doctor` 的目标，Gateway 启用
ACP 派发后由 `acp.allowedAgents` 选择委派目标。产品版本交付仍按上面步骤完成委派和托管执行的登记。

当前 ACPX 运行层只接收 stdio MCP 启动项；配置投影会排除 HTTP/SSE、已禁用或无命令的 Server，以及保留的 `openclaw-plugin-tools`、`openclaw-tools` 桥名称。支持其他传输需要先更新运行时协议与 Agent 能力验证，不能仅增加设置开关。

### 1.1 调用链与职责

```mermaid
flowchart LR
  Catalog[构建时 Agent 目录] --> UI[设置 / Agent 委派]
  Catalog --> Sync[Main 配置同步器]
  UI -->|统一保存| IPC[Preload / Main IPC]
  IPC --> Store[(产品设置)]
  Store --> Sync
  Sync --> Config[Gateway ACP 与插件配置]
  UI -->|测试 agentId| Doctor[Main / acpx.agent.doctor]
  Config --> Gateway[OpenClaw Gateway]
  Doctor --> Gateway
  MainAgent[主 Agent] -->|原生 ACP 委派| Gateway
  Gateway --> ACPX[内置 ACPX 扩展]
  ACPX -->|ACP / stdio| Adapter[外部 Agent 或 adapter]
  Adapter --> Target[CLI / 自研 Agent 服务]
```

- 应用负责目录、界面、设置持久化、配置投影和安装包。
- OpenClaw 负责原生任务调度、会话身份、恢复和结果交付；ACPX 负责协议连接、适配器进程及权限处理。
- adapter 负责目标 Agent 特有的协议、认证和能力转换。Renderer 不启动进程、不直接调用 Agent 服务。
- 会话与消息继续由原生执行层管理；接入时不在 Main、SQLite 或 Redux 增加消息缓存。

### 1.2 保存后会生成什么

ACP 与 MCP 配置投影位于 [mcpProjection.ts](../../src/main/openclaw/config/plugins/mcpProjection.ts)，
由 [openclawConfigSync.ts](../../src/main/openclaw/config/openclawConfigSync.ts)统一写入受管配置：

| 配置位置                                       | 生成规则                                                                             |
| ---------------------------------------------- | ------------------------------------------------------------------------------------ |
| `acp.enabled` / `acp.dispatch.enabled`         | 至少有一个 Agent 启用时为 `true`，全部停用时为 `false`                               |
| `acp.allowedAgents` / `acp.defaultAgent`       | 启用项按目录顺序生成；第一个启用项为默认 Agent                                       |
| `agents.entries.runtime-agent-<id>`            | 为支持的用途生成唯一受管角色。原生 ACP 委派直接使用允许列表中的目标 ID |
| `sessions_spawn.cwd`                           | 工程任务显式传入任务目录。省略时可能继承发起助手的角色目录 |
| `plugins.entries.acpx`                         | 保持启用，`startupProbe: false`；全部 Agent 停用时仍可单独诊断                       |
| `plugins.entries.acpx.config.diagnosticAgents` | 登记全部目录 ID，不受启用状态限制                                                    |
| `plugins.entries.acpx.config.agents.<id>`      | 有 `adapter` 的目录项投影为 `command` 和 `args`，包括尚未启用的 Agent                |

保存通过 `ExternalAgentIpc.SET_SETTINGS` 校验、持久化并同步运行配置；同步失败时会尝试回滚，
以返回结果判断是否生效。不要手工修改生成的 JSON 来完成接入，后续同步会重新投影这些字段。

默认权限为只读，越权请求默认拒绝后继续，连接操作超时为 120 秒，三个工具共享开关均关闭。
超时可选 30、60、120、180、300 秒，限制 ACP 启动与控制操作，**不限制任务总时长**；
任务时限由 OpenClaw 原生运行策略负责。

## 2. 选择接入方式

按下面的顺序选择，越靠前越简单。

### 方式 A：Agent 原生支持 ACP（推荐）

如果 Agent 已经提供稳定的 ACP 启动命令，例如 `example-agent acp`，可直接注册结构化命令并复用传输层。
助手与 Team 仍需登记托管启动策略及 manifest 归属。

适合条件：

- 命令启动后直接通过 stdin/stdout 说 ACP；
- 不会向 stdout 输出日志、欢迎语或进度条；
- 支持应用需要的会话创建、提示词、取消和关闭流程；
- 目标机器已可靠安装该命令，或该可执行文件会随应用一起打包。

内置 Codex/Claude 条目只分发 ACP 协议适配器，不分发第三方 Agent 可执行文件。
用户自行安装对应 CLI；包装器启动时读取 PATH 或 `CODEX_PATH` /
`CLAUDE_CODE_EXECUTABLE`（Claude 也支持插件 `claudeExecutable` 配置）。
缺少 CLI 时连接测试失败并提示单独安装，不在线下载，也不使用 SDK 自带代理。
组装和最终安装包检查拒绝 Codex/Claude 平台二进制依赖；更改适配器版本时需保留此检查。

### 方式 B：使用现成的 ACP adapter

如果上游提供独立的 ACP adapter npm 包，可以把它锁定到内置 ACPX 扩展中，再通过受管
Node.js 启动。依赖必须在构建阶段安装并进入最终安装包，运行时不得使用 `npm`、`npx`、
包 URL 或在线下载。

### 方式 C：开发专用 adapter

如果 Agent 不支持 ACP，也没有可用 adapter，在
`plugins/extensions/acpx/adapters/<agent-id>/` 下实现专用适配器。协议转换、认证衔接、
Agent 特有的参数和兼容逻辑都应留在该目录，不要把 Agent 特例散落到设置页面或通用运行
代码中。

adapter 的职责是把 ACP 请求转换为目标 Agent 能理解的调用，并把 Agent 的增量输出、
工具请求、错误和终态转换回 ACP。

### 自研 Agent 只有 HTTP/API 接口时

采用方式 C：在本地运行 `ACP stdio adapter → 自研服务 API`。目录中登记本地 adapter 命令，
服务地址和凭据由 adapter 的受控配置或部署环境提供。当前设置页没有任意 URL、API Key 或
远程 Agent 注册入口；直接把 URL 填入 `adapter.command` 无法完成接入。

至少设计并验证以下映射：

- ACP 会话 ID 与远程任务/会话 ID 的对应关系，确保并发任务隔离；
- 流式输出、工具请求和任务终态，避免把“请求已接收”当作执行完成；
- 权限请求到远端受控操作的准入，不能远端先执行、本地再询问；
- 取消向远端传播；若服务不支持取消，应明确能力限制及任务关闭后的远端行为；
- 网络超时、断线和恢复；对状态不明的任务先查询或报错，不自动重复提交可能产生副作用的任务。

这是一种需要开发的适配方案。adapter 随包交付只消除了运行时安装依赖，远端任务仍需要
可访问的服务和有效认证。

## 3. 接入前检查清单

开始改代码前，先确认以下信息：

1. Agent 的稳定产品名和稳定 ID；
2. 是否原生支持 ACP，以及所支持的 ACP 版本与能力；
3. 启动命令、参数、工作目录和必要环境变量；
4. Windows、macOS、Linux 各自支持的 CPU 架构；
5. 认证信息存放位置，以及无交互启动时如何读取；
6. 是否支持 ACP 权限请求、取消、会话恢复、模型选择和 MCP Server；
7. 可执行文件与图标的许可证是否允许随产品分发；
8. 在目标环境中是“预先安装 CLI”，还是“随应用打包 CLI/adapter”。

如果某个平台没有可用产物，应在发布范围中明确排除该平台，不要注册一个永远无法启动的
占位命令。

## 4. 在产品目录中登记 Agent

权威目录位于：

`src/shared/integrations/externalAgentCatalog.ts`

### 4.1 ID 规则

`id` 必须：

- 使用小写字母开头，后续可用小写字母、数字和连字符，长度最多 50 个字符。
- 在整个目录中唯一，发布后保持稳定。
- ACP 目标 ID 使用目录中的原值。派生的 `runtime-agent-<id>` 须符合 OpenClaw 助手身份的 64 字符上限。

避开 `main`、保留前缀 `runtime-agent-`、现有外部 Agent 和助手档案的 ID。配置同步只为外部目标自动创建 `runtime-agent-<id>` 角色，并保留用户自定义的同名助手。没有同名原生配置时，`sessions_spawn(runtime="acp", agentId="<id>")` 的新会话归发起助手，执行器仍为指定目标。已有会话保留原始归属。
存储明细将原始目标 ID 和受管角色的统计合并显示，遇到产品自建助手时单独展示。无需迁移原生历史。
目录定义会检查格式、派生角色长度、保留名称和重复项。接入前仍需核对已有助手档案和其他插件的命名。

不要把版本号、用户名称、安装路径或模型名称放进 ID。例如使用 `example-agent`，不要使用
`example-agent-v2`、`alice-example-agent` 或 `gpt-example-agent`。

目录顺序就是设置页面中的展示顺序。当多个 Agent 被启用时，第一个启用的 Agent 会成为
默认 ACP Agent，因此调整已有条目的顺序属于行为变更，需要重新测试。

新 Agent 通常应设置为 `defaultEnabled: false`。升级到包含该 Agent 的版本后，已有用户会
获得安全的未启用默认值，不需要单独编写数据迁移。

`ExternalAgentId`、`EXTERNAL_AGENT_IDS` 和设置中的 `agents` 由目录派生。
`validateExternalAgentSettings()` 为新增项补默认值，并忽略已不在目录中的旧设置项；
不要再维护一份独立 ID 列表。

### 4.2 原生 ACP 命令模板

```ts
{
  id: 'example-agent',
  name: 'Example Agent',
  defaultEnabled: false,
  adapter: {
    command: 'example-agent',
    args: ['acp'],
  },
},
```

`command` 和 `args` 必须分开保存，运行时使用 `shell: false` 启动。不要写成
`command: 'example-agent acp'`，也不要通过 `cmd /c`、PowerShell 或 shell 字符串拼接参数。

### 4.3 内置 npm adapter 模板

```ts
{
  id: 'example-agent',
  name: 'Example Agent',
  cliCommand: 'example-agent',
  defaultEnabled: false,
  adapter: {
    command: ExternalAgentCommandToken.NodeExecutable,
    args: [
      `${ExternalAgentCommandToken.AcpxPluginRoot}/node_modules/example-agent-acp/dist/cli.js`,
      '--stdio',
    ],
  },
},
```

可使用的路径 token：

| Token                 | 运行时含义                    | 常见用途                                     |
| --------------------- | ----------------------------- | -------------------------------------------- |
| `${NODE_EXECUTABLE}`  | 应用管理的 Node.js 可执行文件 | 启动打包后的 JavaScript adapter              |
| `${ACPX_PLUGIN_ROOT}` | 已安装 ACPX 扩展目录          | 定位 adapter、npm 包或随扩展交付的可执行文件 |
| `${OPENCLAW_ROOT}`    | 已安装 Agent Runtime 根目录   | 定位运行时自带资源                           |

优先使用 token，不要写开发机器的绝对路径。token 可以嵌入参数字符串，但命令最终仍必须以
结构化 argv 启动。

当前 `ExternalAgentAdapterDefinition` 只支持 `command` 和 `args`，不支持目录级 `env`、
`cwd` 或 `url` 字段。认证环境和服务配置由 adapter 或明确的部署流程提供；如需扩大合同，
必须同时修改 shared 类型、配置投影、ACPX schema 和运行时，不能只在示例中增加字段。

### 4.4 随扩展交付的原生可执行文件

```ts
adapter: {
  command: `${ExternalAgentCommandToken.AcpxPluginRoot}/bin/example-agent-acp.exe`,
  args: ['--stdio'],
},
```

如果文件名或目录随操作系统、CPU 架构变化，建议增加一个固定的 JavaScript launcher，
由 launcher 根据 `process.platform` 和 `process.arch` 选择对应文件。launcher 必须：

- 验证最终路径仍位于扩展目录之下；
- 使用 `shell: false`；
- 继承协议需要的 stdin/stdout/stderr；
- 转发退出码和启动错误；
- 将取消传递给当前任务，并在父进程退出、协议 stdin 关闭或会话关闭时清理所属子进程及其后代。

### 4.5 什么时候可以省略 `adapter`

只有当内置 ACPX 扩展已经针对这个**完全相同的 ID**提供了离线安全的启动命令时，才可以
省略 `adapter`。当前 Claude 和 Codex 属于这种情况。
这类条目通过 `cliCommand` 登记用户需安装的 CLI 名称，供设置页显示。

不能因为上游 ACPX “认识这个名字”就省略配置；上游默认命令可能使用 `npx` 或运行时下载，
这不满足已安装应用的交付要求。

## 5. 增加中英文文案和实际图标

### 5.1 CLI 提示与文案

设置页从目录自动生成 CLI 提示，中英文共用 `externalAgentsCliCommandLabel` 标签，
无需为每个 Agent 增加命令翻译。

- 原生 ACP CLI 直接使用 `adapter.command`；修改启动命令后，页面提示随配置更新。
- 通过内置适配器或自定义 Node/Python 包装器调用独立安装的 CLI 时，使用 `cliCommand`
  明确登记底层 CLI，例如 Claude 的 `claude`、Codex 的 `codex`。
- 托管 Node 和路径 token 属于内部启动命令；未登记底层 CLI 时省略该提示，不从 Agent ID
  猜测命令。完全内置或仅连接远程服务的适配器无需伪造用户安装命令。

产品名使用目录的 `name`，Team 自动成员可通过 `runtimeDisplayName` 指定显示名。新加的用户可见说明进入中英文翻译表。

### 5.2 图标

在 [ExternalAgentBrandIcon.tsx](../../src/renderer/features/settings/integrations/ExternalAgentBrandIcon.tsx) 中添加
`renderGlyph` 的 SVG 分支和 `AGENT_ICON_STYLES` 对应样式。设置页自动按产品目录渲染。

请使用该 Agent 的官方图标或品牌方允许使用的图标，不要用首字母临时代替。SVG 应使用
`currentColor` 以适配主题；同时确认图标许可证和商标使用要求，并在需要时补充第三方声明。

`AGENT_ICON_STYLES` 是以 `ExternalAgentId` 为键的完整映射。新增目录项后如果没有补充样式，
TypeScript 构建会失败，这是一项有意保留的完整性检查。

## 6. 实现 ACP adapter

adapter 的协议、会话／模型、权限、认证及进程生命周期合同由 [ACPX 插件](../plugins/extensions/acpx/adapters.md)维护。开发者应先核对其锁定 ACP SDK 和真实能力，再把新入口接入本指南的产品目录及构建校验；不要在宿主再定义一套 ACP 私有协议。

产品默认只读，设置页的三种权限和两种只读越权处理必须按插件合同投影并验收。实际执行只有通过 Agent／adapter 上报的受控请求才能被政策约束；不能仅通过设置保存或聊天回复证明权限有效。

## 7. MCP 工具和 Skills

设置页分别控制已启用插件工具、明确开放的内置工具和用户配置的本地 stdio MCP Server，三项默认关闭。宿主过滤 HTTP／SSE、禁用／无命令项以及保留工具桥名称后，才按保存设置发布；字段和 Agent 消费责任见 [ACPX 的 MCP 合同](../plugins/extensions/acpx/adapters.md#mcp-工具与-skills)。

应用 Skills 不自动复制给外部 Agent，工具共享也不代表技能共享。若增加新的共享方式，须先设计显式安全合同，再修改设置、配置投影和集成测试。

## 8. 依赖和离线打包

### 8.1 npm adapter

1. 在 `plugins/extensions/acpx/package.json` 中加入**精确版本**，不要使用 `^`、`~`、
   `latest` 或 git 浮动分支；
2. 使用仓库要求的 Node.js/npm 版本，在 `plugins/extensions/acpx/` 下重新生成
   `package-lock.json`；
3. 在 `plugins/extensions/acpx/THIRD_PARTY_NOTICES.md` 中补充许可证和声明；
4. 如果包包含原生文件或平台可选依赖，更新
   `scripts/openclaw/sync-openclaw-runtime-resources.cjs` 的目标依赖/必需文件检查；
5. 更新 `scripts/packaging/electron-builder-hooks.cjs` 的目录与安装包归档校验，使缺少 adapter 时构建
   直接失败；
6. 在 `tests/openclaw/runtime/` 和 `tests/packaging/` 分别覆盖运行时同步和安装包校验。

构建每个目标平台时，都应在该目标的全新 runtime 目录中安装依赖。不要把 Windows 的
`node_modules` 复制到 macOS/Linux，也不要把 x64 产物复用到 arm64。

必须人工下载到仓库 `cache/` 的资源，其下载地址、完整文件名与缓存目标统一维护在
[离线下载指南](../offline-downloads.md)；依赖安装、runtime 同步、预编译和打包命令见
[脚本说明](../../scripts/README.md)及所属扩展说明，不混入人工下载清单。这里的“离线”指不在已安装应用中
下载运行依赖；模型、认证或远端 Agent 服务所需的网络连接仍应单独说明。

### 8.2 仓库自带 adapter

将源码放在 `plugins/extensions/acpx/adapters/<agent-id>/`，确保扩展构建后生成稳定入口文件，
并把该入口加入 runtime 同步检查和安装包检查。这样缺失文件会在发布阶段暴露，而不是等用户点击
“测试”后才发现。

该目录是新增适配器的推荐组织方式，不是已有自动注册约定。还需检查
`scripts/openclaw/precompile-openclaw-extensions.cjs` 是否输出 launcher 所引用的文件；
把 `.ts` 放进目录并不保证已生成可由受管 Node.js 启动的 `.js` 入口。

### 8.3 允许依赖外部已安装 CLI 的情况

如果产品约定目标机器预先安装 Agent CLI，可以在目录中登记命令名，但必须满足：

- 安装文档明确最低兼容版本；
- 诊断能区分未安装、协议不兼容和启动超时；认证有效性需结合 Agent 的握手行为与实际任务验证；
- 命令不触发自动安装或自更新；
- 可执行文件查找不经过 shell；
- 发布验收环境与最终使用环境一致。

无法保证这些条件时，应先缩小支持范围，或为允许再分发的新 Agent 实现完整包内方案。
Claude／Codex 当前明确只分发 ACP adapter、要求用户另装 CLI，不能以此段建议绕过其平台二进制排除检查。

移除一个已交付的 Agent 时，需同时清理产品目录、adapter 包及锁文件、第三方声明、目标平台产物检查和聚焦测试。只在设置中停用会阻止调度，但不会从安装包移除文件。

## 9. 测试入口及其含义

设置页的单项“测试”和“测试全部”会调用 Gateway 的 `acpx.agent.doctor`，使用产品目录中登记的
实际命令完成 ACP 初始化探测。

已登记但未启用的内置适配器也先准备离线受管包装器；缺少随包文件时返回构建诊断，
不使用上游 registry 的默认下载命令。准备诊断命令不会把该 Agent 加入任务准入集合。
ACPX 封装与当前锁定的 OpenClaw 源码基线对齐，上游版本及本地定制见
[ACPX 来源记录](../../plugins/extensions/acpx/UPSTREAM.md)。独立运行库及适配器依赖以扩展的
`package.json` 和 `package-lock.json` 为准，安装步骤见[ACPX 扩展](../plugins/extensions/acpx/overview.md)。

测试具备以下特性：

- 未启用的 Agent 也可以测试；
- 不会保存页面设置；
- 不会因为测试成功而自动启用 Agent；
- 失败时可以展开运行时返回的错误详情；
- 使用已加载的运行配置；页面未保存的权限、超时和工具开关不会随测试请求提交；
- Gateway 尚未运行时会先准备运行环境，已运行时不会为测试主动重启。

测试 IPC 位于 [cowork/config.ts](../../src/main/ipc/cowork/config.ts)，只接受目录中登记的 ID，
通过 `window.electron.openclaw.externalAgents.test(agentId)` 调用。返回值有两层语义：

- `success: false`：调用或报告校验失败，读取 `error`。
- `success: true`：取得有效报告；还必须检查 `ready`。`ready: false` 仍是连接测试失败，
  诊断来自 `code`、`message` 和 `details`，不能只凭 `success` 显示“测试通过”。

连接测试通过只表示 adapter 能启动并完成基础 ACP 握手，不等于任务委派、权限、模型、MCP、
取消和清理已经全部正确。有些 Agent 在握手后才校验登录状态，因此也不能据此宣称认证有效。
正式接入必须继续做端到端测试，并检查错误详情中的凭据遮蔽。

## 10. 自动化测试与专项验收

产品版本验证委派与托管执行，并核对各项已声明用途。优先复用现有目录、设置和协议测试，有新增行为或回归风险时补充专项测试。

### 目录和设置

- ID、重复项、空名称和非法命令验证；
- 新 Agent 默认未启用；
- 设置页能显示真实名称与图标；
- 启用状态只通过统一保存按钮持久化；
- 单项测试与“测试全部”的成功、失败、进度和错误展开；
- 测试不改变启用状态、不保存设置。

### 运行时配置

- 产品目录、ACPX 托管目标和 manifest 公布同一组目标 ID。
- 启用后进入 `allowedAgents`，停用后移除；
- 第一个启用项成为 `defaultAgent`；
- 为新 Agent 只生成一个受管角色，确认允许列表中的目标 ID 能独立完成 ACP 委派；
- 核对实际委派的 cwd 与任务项目一致；
- 不把主 Agent 模型错误地注入外部 Agent；
- 命令 token 展开正确，包含空格和中文的路径保持为单个 argv；
- Agent 不在目录中时，IPC 测试请求被拒绝。

### ACP 行为

- 初始化、创建会话、一次完整回复，以及已声明的恢复能力；
- 取消、关闭、父进程退出和孤儿进程清理；
- 三种权限模式及两种只读越权处理；
- 模型列表与不支持模型的错误；
- MCP Server 注入与工具调用；
- 缺少登录、缺少可执行文件、协议不匹配、stdout 污染、格式错误、超时和非零退出码；
- 同一个外部任务在子任务列表中只显示一条记录，并显示实际 Agent 名称。

### 托管运行时与 Agent Team

- 用真实 CLI 验证普通会话能解析精确的原生模型并通过 Gateway 工具执行。检查取消、恢复和整轮终态。
- 交付任务协作时，验证内置来源助手发现成员、实际派发以及结果回传。
- 交付群聊时，用实际 CLI、adapter 和模型验收成员发言、停止和来源汇总。现有探针和版本记录见 [异构成员运行时验收](../plugins/extensions/agent-team/validation.md#异构成员运行时验收)。

### 构建和安装包

- 每个支持的 OS/CPU 组合选中正确依赖；
- runtime 同步后包含 adapter 入口和原生文件；
- 缺少必需文件时构建失败；
- 最终安装包归档包含所需文件；
- 在禁止在线安装运行依赖的环境中，从最终安装包完成 doctor 握手和真实任务，而不是只测试源码目录。

可优先参考并扩展这些现有测试入口：

- `src/shared/integrations/externalAgentCatalog.test.ts`
- `src/shared/integrations/externalAgents.test.ts`
- `src/main/openclaw/config/openclawConfigSync.test.ts`
- `src/main/ipc/cowork/config.test.ts`
- `src/renderer/features/settings/integrations/ExternalAgentsSettingsSection.test.tsx`
- `tests/openclaw/runtime/acpx-plugin-contract.test.ts`
- `plugins/extensions/acpx/tests/acpx-command-tokens.test.ts`
- `plugins/extensions/acpx/tests/acpx-dynamic-mcp.test.ts`
- `plugins/extensions/acpx/tests/acpx-process-reaper.test.ts`
- `plugins/extensions/acpx/tests/adapter-wrapper.test.ts`
- `plugins/extensions/acpx/src/agent-runtime-registration.test.ts`
- `src/main/openclaw/config/agents/runtimeAgentProjection.test.ts`
- `tests/openclaw/runtime/sync-openclaw-runtime-resources.test.ts`
- `tests/packaging/electron-builder-hooks-acpx.test.ts`

## 11. 本地验证和发布验收

使用仓库指定的 Node.js 24 环境安装依赖，然后依次执行：

```bash
nvm use 24
npm install
npm run lint
npm run build
npm run compile:electron
npm test
```

开发时按改动选择上述专项；提交接入实现前再执行完整检查。`npm test` 在
`build/test-dependencies/` 下准备私有 Node better-sqlite3，通过环境变量供测试使用，
结束后清理本次私有目录，不替换应用的 Electron 原生二进制。应用依赖需要修复时使用
`npm run rebuild:electron-native`，不要与依赖 SQLite 的桌面会话并行执行该修复。
若只修改本文，检查格式、链接和 `git diff --check` 即可。

按发布平台重新生成 runtime，例如 Windows x64：

```bash
npm run openclaw:runtime:win-x64
```

扩展修改后，仅刷新 Vite 不会更新 Gateway 已加载的代码。同版本构建输入改变时，按
[开发与排障](../development.md)从锁定 pristine 包重新准备 runtime；不在旧补丁产物上增加
兼容转换或手工修补。重新加载代码与连接测试的正常流程应分别处理。

根目录的常规测试不覆盖 ACPX 的全部源码测试和 Agent Team 独立测试。准备好运行时和插件依赖后，从仓库根目录用 PowerShell 运行专项测试。
以下示例使用准备脚本同步出的 `vendor/openclaw-runtime/current`。可将 `OPENCLAW_RUNTIME` 改为其它含有 `dist/plugin-sdk` 的运行时根目录。Agent Team 的测试路径相对该插件的 Vitest 配置根目录。

```powershell
$env:OPENCLAW_RUNTIME = (Resolve-Path 'vendor/openclaw-runtime/current').Path
node node_modules/vitest/vitest.mjs run --config scripts/test/openclaw/acpx.vitest.config.mts
node node_modules/vitest/vitest.mjs run --config plugins/extensions/agent-team/vitest.config.ts host/memberCandidates.test.ts tests/native/discussion-managed-service.test.ts tests/native/collaboration.test.ts
```

桌面端可参考[助手运行时验证命令](../features/assistants/profiles-and-subagents.md#执行运行时选择)。
[桌面探针](../../scripts/test/plugin-host/verify-development-application.mjs)的 `--main-runtime-*` 参数对应已实现的 CLI 场景。
新增 CLI 时按其启动方式、模型和期望请求补充[启动与模型场景](../../scripts/test/plugin-host/fixtures/main-agent-runtime-model.mjs)
和[界面操作](../../scripts/test/openclaw/fixtures/main-agent-runtime-ui.cjs)，不能只替换参数中的名称。

随后构建目标安装包，例如：

```bash
npm run dist:win
```

不能用开发目录中的成功代替安装包验收。最终至少完成以下人工流程：

1. 在一台没有源码目录、没有 npm cache、无法在线安装依赖的干净机器上安装应用；
2. 打开“设置 → 外部连接 → Agent 委派”；
3. 在未启用状态下点击新 Agent 的“测试”；
4. 检查握手结果及失败详情，再用实际任务验证登录有效性；
5. 启用 Agent，点击页面统一“保存”；
6. 在主会话中明确要求把一个任务委派给该 Agent；
7. 确认子任务只出现一次，标签显示 Agent 名称，不显示错误模型；
8. 验证读操作、写操作、命令、MCP 工具、取消和应用退出；
9. 关闭会话或应用后检查所属进程清理；取消回合后检查工作已停止以及会话是否仍可继续；
10. 重启应用后再次委派，确认保存状态、认证和会话行为正常。
11. 在“设置 → 助手”中选择该运行时并保存。新建会话，分别验证默认模型和可选的指定模型，核对实际请求。切换默认运行时后，回到旧会话续聊并确认绑定保持不变。
12. 在 Agent Team 中分别验证已声明支持的任务协作和群聊用途，确认目标只生成一个自动成员。检查存储明细、历史条数和占用合计。

预安装 CLI 方案需事先部署约定版本；远端服务方案需保留服务网络。断网依赖验收不应把这些
必要前提也移除。验收记录至少写明应用/runtime/adapter 版本、OS/CPU、交付方式、认证前提、
通过项与未验证项；一次 doctor 成功不能写成全平台接入完成。

## 12. 常见问题排查

| 现象                             | 优先检查                                                               |
| -------------------------------- | ---------------------------------------------------------------------- |
| 设置页没有新 Agent               | 目录项是否加入；是否补齐图标样式；前端是否重新构建                     |
| 点击测试提示“未登记”             | 请求的 ID 是否与目录 ID 完全一致；IPC 是否使用最新目录                 |
| 找不到可执行文件                 | 命令是否依赖 PATH；token 是否展开；安装包是否包含目标平台文件          |
| 开发环境可用，安装包不可用       | runtime 同步/归档检查是否遗漏 adapter、可选依赖或原生文件              |
| 测试通过，但委派失败             | 检查 `allowedAgents`、默认 Agent、发起助手、工作目录和会话路由 |
| 设置页能测试，Team 找不到成员    | 核对已保存的启用状态、`acpx.agentRuntimes.list` 的注册与用途、来源会话权限 |
| 能协作，选作群聊成员失败         | 核对 `acpx.agentRuntimes.resolve` 返回的精确原生模型与 `discussion` 资格 |
| 提示 `Unknown agent id`          | 检查 ACP 目标 ID 与允许列表、适配器注册名是否一致 |
| 提示 model 未被 Agent 声明       | 是否错误传入主 Agent 模型；adapter 是否正确发布自己的模型列表          |
| 未指定模型却出现主 Agent 模型    | 检查任务创建处是否把主会话模型作为 ACP fallback 注入                   |
| 认证在终端可用、应用中不可用     | 比较环境变量、用户目录、隔离状态目录和凭据文件权限                     |
| MCP 工具不可见                   | 工具开关是否保存；是否为本地 stdio Server；Agent 是否消费会话 MCP 配置 |
| 页面改了超时，但测试未变化       | 测试只发送 ID，先保存后再验证新的运行配置                              |
| 新超时仍未终止长任务             | 连接操作超时只限制启动/控制操作，任务时限由原生运行策略控制            |
| 只读设置没有阻止写操作           | adapter 是否通过 ACP 上报权限请求，是否绕过协议直接执行                |
| 取消后仍继续工作或关闭后遗留进程 | 区分回合取消与会话关闭；检查取消传播及所属进程树清理                   |
| 子任务列表出现重复记录           | 是否同时把 controller wrapper 和 ACP backing instance 当成两个可见任务 |

排查时先保留错误详情和时间点，再检查应用主日志、Gateway 日志以及 ACP adapter 的 stderr。
日志位置与原生事件检索见[开发与排障](../development.md)。只记录必要的脱敏诊断，分享前检查
凭据及用户任务内容，不提交原始日志或认证文件。

## 13. 禁止做法

- 不要让最终用户在设置中输入任意 executable、参数或脚本；
- 不要在运行时执行 `npm install`、`npx`、下载 adapter 或自更新；
- 不要把命令和参数拼成 shell 字符串；
- 不要把凭据写入目录、参数、日志、测试或安装包；
- 不要把一个平台生成的 `node_modules` 复制给另一个平台；
- 不要只验证“能回复一句话”，忽略权限、取消、清理和离线安装包；
- 不要为了一个 Agent 在通用设置 UI 或核心调度代码中增加名称判断；
- 不要默认把应用内 Skills、主 Agent 模型或全部 MCP Server 自动共享给外部 Agent；
- 不要用测试成功代替启用与保存，也不要用重启 Gateway 作为正常测试步骤。

## 14. 提交前最终清单

- [ ] ID 稳定、合法、唯一，默认未启用；
- [ ] 选择了合适的原生 ACP 或 adapter 方案；
- [ ] 目录使用结构化命令和受管路径 token；
- [ ] 中英文元数据已补齐；
- [ ] 使用实际品牌图标并核对许可证；
- [ ] 随包 adapter 的依赖使用精确版本，lockfile 与第三方声明已更新。
- [ ] 随包方案的 runtime 同步与安装包归档已验证，预装方案已记录依赖与版本。
- [ ] 认证不泄密，并覆盖未登录和过期场景；
- [ ] 权限、MCP、取消、关闭和进程树清理通过；
- [ ] 单项测试和“测试全部”不修改设置；
- [ ] 同一目标已登记产品目录、ACPX 托管目标和 Gateway 归属，两条执行路径及声明的 Team 用途均通过验收。
- [ ] lint、构建、Electron 编译和完整测试通过；
- [ ] 每个发布平台都从全新 runtime 构建；
- [ ] 最终安装包在禁止在线安装运行依赖的环境中完成真实任务验收；
- [ ] 远端 API 方案已验证会话隔离、终态、取消和不确定提交处理，并记录实际能力限制。
- [ ] [开发接入接口索引](README.md)、离线资源说明和受影响的架构文档已同步。

满足以上条件后，才能把该 Agent 视为已完成产品级接入。
