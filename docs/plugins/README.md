# DeepSeek Harness 插件

本仓库维护的扩展按插件名称归档，见[扩展插件索引](extensions/README.md)。

扩展目录拥有工具、界面、格式契约和资源。Electron 或 DSH Host 通过扩展的入口传入审批、文件访问或画布桥接。浏览器录制、网页标签和下载由桌面浏览器提供，浏览器扩展负责 Agent 调用。Draw.io 画布及图标由扩展提供，桌面宿主负责打开与保存对话框。[源码目录](../architecture/desktop.md#源码目录)

## 系统内置

| 插件页 | 来源与 Host 注册 | 行为 |
| --- | --- | --- |
| 交互问答 | `@deepseek-ai/dsh-user-questions` 和 `@deepseek-ai/dsh-tool-ask-user` | 模型调用 `ask_user_question`，窗口收集选择项或自由输入，再交还原工具执行 |
| 任务清单 | DeepSeek Harness 官方 `@deepseek-ai/dsh-tool-todo` | 随安装包提供。在插件页按模型开启后，`todo_write` 记录多步骤任务及状态，结果在对话工具卡片显示 |
| 本机技能发现 | DeepSeek Harness 官方 `@deepseek-ai/dsh-skill`、`@deepseek-ai/dsh-skill-filesystem` 和 `@deepseek-ai/dsh-tool-skill` | 打开主会话时发现本机和当前工作目录的技能。助手通过 `skill` 读取正文，并按需读取配套资料 |
| [Browser Control](extensions/browser-control/README.md) | [本地工具](../../plugins/extensions/browser-control/index.ts) | 默认启用，开关对所有模型生效。统一注册 `browser` 和浏览器自动化技能，支持内置、Chrome 扩展和远程调试。网页动作逐次审批 |
| [自动电脑操作](extensions/computer/integration.md) | DeepSeek Harness 官方 `@deepseek-ai/dsh-computer-use`、`@deepseek-ai/dsh-cua` 和 `@deepseek-ai/dsh-cua-windows` | Windows 主会话可选。逐次确认 `cua` 调用，首次访问应用时授权当前会话 |
| [网页搜索与获取](extensions/web-search/README.md) | DeepSeek Harness 官方 `dsh-tool-web` 和 `dsh-web-fetch-http` | 默认从本机读取给定网页，关键词搜索由用户配置服务 |
| [Draw.io](extensions/drawio/offline-editor.md) | [内置 MCP App](../../plugins/extensions/drawio/server.ts) | 在消息和侧栏编辑图表，处理工作目录的 `.drawio` 文件。读取和修改当前画布分别通过 `read_diagram`、`update_diagram` 逐次审批 |
| [工作目录](extensions/workspace/README.md) | DeepSeek Harness 官方 `dsh-tool-fs`、`dsh-tool-fs-search`、`dsh-tool-pwsh` 或 `dsh-tool-bash` | 选择目录后可读文件、匹配路径和搜索内容。文件改动与命令遵循会话权限模式，默认逐次审批 |
| [助手终端](../features/terminal.md#助手终端) | DeepSeek Harness 官方 Terminal Controller、Terminal Panel 和 Terminal Tools | 有工作目录且启用命令工具时，主会话可经授权创建独立终端。用户可在右侧「终端」查看、接管或交还 |

`@deepseek-ai/dsh-tools` 提供工具服务，`@deepseek-ai/dsh-tool-registry-native` 负责原生工具注册。模型服务需支持流式工具调用。发送答案时校验当前执行、问题批次、选项和单选或多选约束。插件页收到问答时提供返回对话入口。每道题可以回答或显式跳过，未处理的题目会阻止提交。主动跳过按 Harness 空选项约定返回。停止执行会取消待回答的问题。

支持界面资源的 MCP 工具可从工作区应用列表打开，详见 [MCP Apps](../features/mcp-ui.md)。

DeepDesk 通过宿主提供工作目录、审批界面和 MCP 接入。随本应用装配的官方能力以插件页的系统内置项为准。[锁定版官方 Standard 预设](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/bundle/web-app/presets/standard.patch.yml)

## 管理工具

勾选状态表示已保存的配置。每次创建或恢复会话后，Host 通过 `ctx.tools.getAll(handle.agent)` 获取当前 Agent 作用域中的工具名称。插件页按实际结果标注注册状态，并列出没有专用卡片的其他已注册工具。列表在会话打开时更新。

在设置中连接模型后，可在空闲时切换交互问答、任务清单和绘图。Browser Control 的开关对所有模型生效。应用保存配置并重启 Host，恢复同一会话。关闭插件同时移除相应的工具注册和系统提示。关闭绘图前会检查未保存的画布。由环境变量指定模型时，模型级开关随连接配置只读。

「子智能体」「网页搜索与获取」「Agent 循环」「终端」和「自动电脑操作」的卡片都位于「系统内置」。点击卡片查看详情，点击齿轮打开对应参数。Windows 的「自动电脑操作」还提供快捷开关，与设置页共用状态。

## 桌面端管理

侧栏「插件」按扩展、技能和 MCP 分类，统一搜索名称、说明和工具。展开「系统内置」可管理内置能力。点击扩展或技能卡片查看名称和说明，已安装项目可在详情中移除。目录扩展可用左下角的文件夹图标打开本机安装目录。Draw.io、交互问答和任务清单的文件夹图标打开随应用提供的资源或工具包。Draw.io 编辑器从右侧工作区的「应用」打开。

「用户安装」右侧可「导入扩展」「导入技能」或为 MCP 添加「自定义」连接。这些入口也可从[工具集成设置](../features/tool-settings.md#工具集成)进入。更改会重新加载 Host。工具名称以重新连接后的会话为准。停用或移除后，该扩展的工具从后续请求中退出，已产生的会话记录保留。扩展配置由 Main 保存到应用数据目录的 `plugins/extensions.json`，所有模型配置共用。

打开或新建主会话时，官方技能发现组件依次读取所选工作目录下的 `.dsh/skills`、`.agents/skills`，以及用户目录的 `~/.dsh/skills` 和 `~/.agents/skills`。无工作目录时读取用户目录。支持包含 `SKILL.md` 的技能目录和顶层 Markdown 文件。扫描逐个跳过超过 128 KiB 或指向扫描范围外的技能文件。技能页的「本机发现」与模型使用同一份目录，只列出允许模型调用的技能。手动导入的同名技能优先生效。模型通过官方 `skill` 获得正文。打开另一条主会话时重新扫描。

MCP 卡片右侧和已保存连接的编辑窗口提供测试入口。结果显示连接状态、延迟、版本和失败阶段。结果按 Tools、Prompts 和 Resources 分组展示服务目录。展开可查看工具入参和返回结构、Prompt 参数以及资源 URI 和类型。关闭结果后回到卡片或保留草稿的编辑窗口。「全部测试」依次检查当前可测试的用户服务和内置服务，显示进度和通过、失败数，已完成的条目可打开同一份详情。

Harness Host 从当前原生配置建立临时测试连接，完成握手后读取服务声明的工具、提示词和资源目录，再释放连接。每种目录最多预览 16 页、64 条、64 KiB 的条目数据，超限时标记为部分结果。点击 Resources 中某一项的 Show 时，Host 为已列出的 URI 建立临时连接并读取该资源。详情分别展示 Metadata 和 Content，文本、JSON 和 Base64 都以纯文本显示，预览数据上限为 2 MiB。测试或全部测试仅查询目录。HTTP 使用和正式连接相同的端点、凭据、代理和出站请求头策略。停用或等待授权的服务在恢复后可测试。运行中的连接断开后，Host 撤回其工具与应用入口，插件页显示重新连接入口。

「导入 / 导出」支持 HTTP 端点的 JSON。导出包含名称和地址，导入逐项核对并补填凭据后保存。

| 类型 | 输入 | 如何生效 |
| --- | --- | --- |
| Harness 插件 | 自包含 UTF-8 单文件 `.mjs`，最大 4 MiB | 确认信任后在 Host 里使用 Cordis 加载默认导出或具名 `apply`。可以使用随应用提供的 `@deepseek-ai/` 包，其他第三方依赖应打入单文件。相对文件导入不可用 |
| Harness 插件目录 | 选择包含 `package.json` 的离线目录 | 读取 `name`、`version`、`description` 和 `main`，入口默认为 `index.mjs`。确认后保存文件快照，支持相对模块和资源 |
| Harness 组合包 | 选择声明 `dsh.bundle.patch` 的离线目录 | 按清单与补丁的原顺序加载支持的 Host 组件。详情展示版本和组件。组合包可以更新、停用或移除 |
| 技能 | UTF-8 `SKILL.md` 单文件或所在目录 | 读取开头的单行 name 和 description 字段。模型通过官方 `skill` 读取正文，通过 `read_skill_file` 按相对文件名读取资料 |
| MCP | Streamable HTTP 服务或本地 stdio 程序 | 连接后列举工具，按服务名生成带前缀的工具。助手直接调用已启用的工具。返回给模型的文本上限为 65,536 字符 |

**本地插件具有 Node 进程权限，可访问文件、模型凭据和网络。** 仅安装可信来源的代码。目录扩展可以在详情页选择同名的新目录更新，启用状态与插件 ID 保留。单文件扩展可以移除后重新导入。技能可从详情页选择同类文件或目录更新。停用保留安装内容，移除会在原 Host 退出后清理插件目录。

上游的 Discover 使用独立插件索引。DeepDesk 在现有离线导入入口读取组合包清单并装配 Host 组件。[上游插件索引与安装](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/docs/user/guide/plugin-market.zh.md)

### 离线目录

使用「导入扩展 → 选择文件夹」选择已构建的插件根目录。入口可以是 `.mjs`、`.js` 或 `.cjs`，按 Node 的模块规则加载。入口需导出 Cordis 插件函数或含 `apply` 的对象。可以相对导入模块并读取随包资源，`@deepseek-ai/` 依赖使用应用提供的版本。其它依赖需预先打包或放入包内。不会运行安装脚本、下载依赖或编译 TypeScript。插件目录最多 512 个文件，每个文件最大 4 MiB，合计最大 16 MiB。

单入口目录扩展可以在 `package.json` 的 `configSchema` 中声明参数，并在 `uiHints` 中逐项标为 `configurable: true`。卡片齿轮据此生成表单。例如下面的声明会显示一个整数输入框。

```json
{
  "configSchema": {
    "type": "object",
    "properties": { "maxItems": { "type": "integer", "minimum": 1, "default": 10 } }
  },
  "uiHints": { "maxItems": { "configurable": true, "label": "最大条数" } }
}
```

通用表单支持固定路径下的字符串、数字、整数、布尔值及其枚举。Main 只读取已安装快照的清单，验证可编辑字段并将覆盖值保存到对应的 `extensions.json` 条目。敏感、隐藏及只读字段不进入通用表单。停用时可编辑，保存后保持停用。启用时由 Host 将受支持的默认值与用户覆盖传给插件入口。更新扩展时保留符合新声明的已配置值。

对于组合包，`package.json` 中的 `dsh.bundle.patch` 可声明一条路径或按应用顺序排列的路径数组。各 YAML 补丁使用 `insert` 添加 Host 组件，组件可指定 `id`、`name`、`disabled` 和 `config`。组件名可指向包内 JavaScript 模块、包自身的入口或应用随附的 Harness 模块。声明的 Harness 版本范围在导入和启动时检查。此入口支持新增 Host 组件，不处理上游 profile 覆盖、浏览器侧组件、运行时安装依赖或动态 YAML 表达式。启用或停用组合包会重新加载 Host。任一组件加载失败则撤回本次已经加载的组件。

插件根目录可用 `outbound-header-policy.json` 声明目标地址和请求头。修改已安装目录中的声明后，在插件页停用再启用插件即可加载新策略。全局注入开启时应用这些规则，开发者模式可以查看生效情况。见[扩展声明](../features/outbound-headers.md#扩展声明)。

使用「导入技能 → 选择文件夹」选择根目录含 `SKILL.md` 的文件夹。技能最多 128 个 UTF-8 文本文件，每个文件最大 128 KiB，合计最大 2 MiB。支持 Markdown、纯文本、JSON、CSV、YAML 及常用脚本源码，完整后缀见[目录读取规则](../../src/node/plugins/bundle.ts)。例如 `read_skill_file({"name":"invoice","file":"examples/sample.csv"})` 只读取已导入的该项内容。脚本仅作为文本，工具不会自动执行。导入前请检查有无敏感资料，读取的内容可能进入模型上下文。

两种目录都限制为 16 层、1,024 个目录项，拒绝软链接和待读取的硬链接。跳过 `.git`、`.bin`、`.npmrc`、`.env` 和 `.env.*`。源目录后续修改不会自动覆盖已安装内容。

### MCP 传输与认证

在 MCP 分类的「+ 自定义」中选择传输方式。HTTP 需完整端点，不接受 URL 中的凭据、查询串或片段。使用可信 HTTPS 或本机回环地址。可选择 OAuth 2.1、Bearer、完整 Authorization 值或自定义 `X-` 请求头。只向配置的精确地址发送服务凭据，不跟随重定向。手动填写的凭据由用户自行更新。

stdio 可使用已安装程序的绝对路径（Windows 下为 `.exe`）。填 `node` 可使用随应用提供的 Node，参数数组首项为 `.js`、`.mjs` 或 `.cjs` 脚本的绝对路径。Windows 也可填 `python` 调用内置 Python，首项为 `.py` 脚本的绝对路径，例如 `["C:/tools/reports/server.py","--stdio"]`。默认工作目录为脚本或程序所在目录，可填写其他绝对目录。程序启动前显示信任确认，启用后会随主 Host 启动。服务以当前用户权限运行，程序本身可能访问文件和网络。请使用受信任的本地服务，配置后不会自动安装软件。

程序路径、参数和工作目录会明文保存。秘密应在「环境变量」栏以 JSON 对象提供，值为字符串。HTTP 凭据和 stdio 环境变量使用系统安全存储加密，编辑时不回显。手动填写的凭据在连接、端点或启动参数、认证方式都未变时可以留空沿用。切换地址、启动参数或认证方式需重新填写。选择「无」保存会移除该项凭据。安全存储不可用时不能保存新凭据。

每个 MCP 端点最多接入 64 个工具，工具目录最多 16 页，定义合计不超过 64 KiB。超限时本次连接不注册任何工具。停止调用不保证远程服务回滚。Host 启动长时间无响应时，应用会结束该进程以便用户从插件页停用有问题的扩展。

安装列表可以按名称、描述或地址搜索，也可以按类型筛选。MCP 服务可通过「编辑连接」修改名称和地址，保存后沿用原有身份和启停状态。服务名称影响工具前缀。加载失败时可点「重新连接」重新加载服务。重新连接不会重放工具调用。请在修改服务前确认目标地址可信。

`node --test tests/plugins/host/extensions.mjs` 用独立目录、真实 Harness 注册表和本机服务验证目录快照、组合包组件装配、原生技能加载、配套资料边界、stdio 工具直接调用、断开后撤回工具及 HTTP 凭据作用域。桌面验收还覆盖安装入口、扩展启停及策略刷新、凭据不回显，以及从消息打开应用。

### OAuth 浏览器授权

1. 向服务管理员取得完整的 MCP 地址和授权服务器的 Issuer URL。预先注册公共客户端，允许回调 `http://127.0.0.1:<端口>/oauth/callback`。可使用随机端口，若服务需要固定地址，请在注册和应用中填写同一端口。
2. 选择 HTTP 和「OAuth 2.1 · PKCE」，填写 Issuer URL、公共客户端 ID 和按空格分隔的权限范围。只申请必要权限。若服务规定取得刷新令牌需要 `offline_access`，请一并填写。客户端 ID 会公开保存，不能填写客户端密钥。
3. 点击「在浏览器授权并保存」，在系统浏览器核对账户、服务和权限。应用只等待两分钟，可在界面取消。取消或授权失败会保留原连接。
4. 停用可保留授权。若服务声明撤销地址，点击「撤销授权」将向该地址撤销已有刷新令牌和访问令牌。无法确认撤销结果时保留本机连接，可重试或到服务端检查。没有撤销地址时，「清除本机授权」仅清理本机。成功撤销或清除后连接停用，再次编辑授权后需手动启用。直接移除连接或替换授权只清理本机旧凭据，若需远端撤销请在操作前完成。

应用通过 MCP SDK 发现受保护资源的元数据，优先使用标准 `.well-known` 路径，也可根据 `WWW-Authenticate` 中的同源地址发现。资源标识必须匹配完整 MCP 端点，授权服务器清单须包含用户填写的 Issuer。Issuer 可包含租户路径，可与 MCP 服务不同源。服务器元数据的 Issuer 必须相符，授权、换取令牌和撤销端点必须与 Issuer 同源。仅接受 HTTPS 或本机回环 HTTP。要求服务声明 S256。应用校验回调的来源地址、路径、随机 state 和返回的 Issuer，使用 PKCE 交换授权码。授权和刷新都指定完整的 MCP 资源地址。当前不做动态客户端注册，不支持要求客户端密钥的机密客户端。

Main 在本机系统安全存储保护下管理令牌。刷新令牌可用时，应用在访问令牌临近到期后的首次请求或服务拒绝旧版本时续期。并发请求共享刷新结果。服务轮换刷新令牌时更新密文，响应省略刷新令牌时沿用原值。若收到 401，握手、查询工具、提示词、资源目录及读取资源可以在刷新后自动重试一次。工具调用不会自动重放，请先核实执行结果再决定是否重新发起。无法续期时请编辑连接并重新授权。

`node --test tests/plugins/management/oauth.mjs` 只连接本机回环服务，覆盖资源和服务器校验、回调、取消、令牌轮换、并发请求、禁止重放工具以及撤销。桌面验收通过插件界面连接本机授权服务，用模拟浏览器回调验证工具注册、实际调用、重启和撤销，不触发真实登录。

## 在项目中安装 Harness 插件

需要随应用预装的插件可在开发阶段通过 npm 接入，应用启动时不下载包。

1. 核对目标包的 Harness 和 Cordis 对等依赖、所需服务、文件与网络权限。执行 `npm install --save-exact <包名>@<版本>`，保存根目录的 package.json 和 package-lock.json。仅在开发环境准备依赖。
2. 在 [runtime.ts](../../src/host/runtime.ts) 中按包的实际导出方式导入，在依赖的服务注册后执行 `await ctx.plugin(plugin, options)`。必要时把配置通过 Main 的配置和 Host 启动边界传入。可选能力关闭时同步移除注册与相关系统提示。
3. 本地工具按 [Draw.io 示例](../../plugins/extensions/drawio/index.ts) 的方式声明 `inject` 和 `apply`，用 `ctx.tools.register(defineTool(...))` 注册。响应取消信号。插件内部保持独立，避免直接访问桌面组件。
4. 普通工具沿用统一的 Tool 展示。需要专用交互时，明确从事件中提取可公开的数据，在 `src/shared/protocol.ts` 和 Renderer 增加对应契约与中英文界面。需要插件卡片时更新 [PluginsView.tsx](../../src/renderer/features/plugins/PluginsView.tsx)。系统服务无需添加卡片。
5. 执行 `npm run lint` 和 `npm test`，验证启用、禁用、停止、恢复和默认对话。新增工具需检查模型能看到正确的工具集合，界面不会泄露私有参数。

[Draw.io 编辑器与文件处理](extensions/drawio/offline-editor.md)
