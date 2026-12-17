# DeepSeek Harness Desktop 功能迁移清单

## 对照基线

| 代码 | 本次核对版本 | 用途 |
| --- | --- | --- |
| DeepDesk | `bf723e6a895347e93b37b8262ead5baf0e4209dd`，依赖 Harness `0.3.0-rc.1` | 迁移前的功能和验收基线 |
| JustDo `dev` | `e53a1eeabccc18fcc2d8e0130e86c57e3a9d9d82` | 产品操作、界面和工程结构基准 |
| 本机 `../deepseek-harness` | `5cbf6b8d614020bb10f4c1343b0f26c61a40767f`，已合入 `0.3.0-rc.2` | 官方 Desktop 的启动组合、功能和扩展基准 |

官方 Desktop 首次启动用 `dsh-base`、`dsh-web-app` 和私有 `dsh-desktop-host` 组成 profile。Electron 负责窗口和原生能力，共享 Web 工作台负责编排界面。官方 Host 把工具、权限和持久化服务按能力装配，工具再由各会话预设选用。以下状态来自本地源码、装载声明及产品文档。本次做源码对照，干净 profile 的界面入口和外部服务可用性纳入实施前验证。 [官方架构][architecture] · [Desktop profile 入口][desktop-profile] · [共享工作台装配][web-patch] · [标准预设][standard] · [DeepDesk 功能基线](../features/capabilities.md)

## JustDo 产品回归清单

| 功能 | 交付标准 | 当前状态 |
| --- | --- | --- |
| 主会话 | 首页和左侧栏布局、会话分组、置顶、搜索、右键菜单、详情与诊断、导出。未发送草稿留在输入框。保留复制、编辑、分叉、排队与引导、浮动查找、minimap、思考和工具卡、问答和审批界面 | 已有，后续每一批均回归 |
| 工作区 | 右侧首页、可拖宽度、统一标签栏、应用图标和最近访问。保留文件树、预览和 Markdown 编辑、Git 审阅、文件操作、终端、临时侧聊、Draw.io 与 MCP Apps | 已有主路径。对照 dev 补齐独立工作区窗口、标签迁移和文件预览细节 |
| 浏览器 | 保留内置网页的搜索、标签、图标、历史、下载、录制、元素标注、审阅和人工接管。Agent 可选内置浏览器或已授权 Chrome。Chrome 扩展的侧聊、连接和任务页按现有方案单独验收 | 内置网页和基本 Agent 操作已有。双后端切换、Chrome 扩展及后台任务页见[浏览器方案](browser-backend-switching.md) |
| 设置与本机能力 | 模型、自定义助手、工作目录与工作树、三种权限、沙盒、语音、STT/TTS、代理、扩展出站请求头、用量、会话存储、日志、Python、离线安装 | 已有。保持 JustDo 的相关入口，纳入新运行时回归。各类数据及策略维持本地管理 |
| 定时和外部入口 | 保留任务页、任务记录和收件箱。核对 dev 的后台运行、Chrome 侧栏以及外部客户端能力，按正式连接协议补齐 | DeepDesk 定时任务 UI 已支持多种重复规则，当前执行依赖前台会话空闲。[定时任务](../features/schedules.md) |

现有浏览器、文件、终端、Draw.io 和语音体验继续由 DeepDesk 桌面壳提供。JustDo 自研 Agent Team、Swarm Workflow 沿用暂缓决定。下表的官方 Team、子助手和 Workflow 有独立的实现与验收范围。 [DeepDesk 桌面架构](../architecture/desktop.md)

## 官方 Desktop 迁移清单

优先级按工程依赖排列。P0 是迁移基础和发布回归，P1 是优先交付的日常功能，P2 是扩展能力与桌面完善，P3 是需要服务或部署方案的能力。

下表的现状以对照基线为准。已交付的会话预设、计划与目标、上下文压缩见[主会话](../features/chat.md)，后台执行、助手终端和定时结果见[终端](../features/terminal.md)与[定时任务](../features/schedules.md)，MCP 探测、Draw.io 和第三方应用见 [MCP Apps](../features/mcp-ui.md)及[插件管理](../plugins/README.md)。正式 MCP 连接切换到官方管理器的条件仍见下文。

### P0 运行时和会话

| 能力 | DeepDesk 现状 | 迁入内容与验收 |
| --- | --- | --- |
| 官方依赖与装配 | 锁定 rc.1，Host 用代码依次注册插件 | 在隔离数据目录核验 rc.2 和原生包。将 Host 服务、会话预设和可选组合包变成可检查的启动清单。验证内网模型、离线启动、原生依赖与插件启停。 [官方架构][architecture] |
| 运行与原生会话 | 已用 DSH Agent Loop 和 JSONL，活跃会话主要发全量快照 | 接入原生会话控制和投影。实现历史分页、带游标的增量事件、断线补读、后台会话状态和准确的运行终态。排队撤回与引导沿用现有语义。原生文件仍是会话正文权威。 [会话控制][session-controller] |
| 工具/审批/权限 | 官方工作目录工具、交互问答和 Windows CUA 已接入，桌面审批与工具卡已实现 | 把官方图像、文件、Diff、终端、任务和问答元数据投影到现有卡片。保留只读、工作区、完全权限和 Windows 沙盒，允许选择「不使用工作目录」。切换会话、拒绝、停止、恢复时对齐原生调用标识。 [官方工具目录][tool-catalog] · [现有工作目录工具](../plugins/extensions/workspace/README.md) |
| 文件媒体安全 | 文件预览绑定当前工作区和文件身份 | 官方 Session/Workspace 服务接入当前预览桥和 MCP 沙箱。应用渲染端只拿授权引用，附件、文件、子助手输出分别按所属会话与工作区校验。上游通用媒体路由的范围需按桌面授权收窄。 [官方会话控制][session-controller] · [现有文件预览](../features/files.md) |
| Chrome 切换 | 已有内置浏览器和操作插件，外部 Chrome 配对和会话路由待实施 | 作为 JustDo 回归项独立推进。内置手动浏览、录制、标注继续可用，Agent 按所选后端和已授权页面操作。验证切换时会话与标签保持、断线回收和明确的切回入口。 [浏览器方案](browser-backend-switching.md) |

### P1 日常操作

| 能力 | DeepDesk 现状 | 迁入内容与验收 |
| --- | --- | --- |
| 会话模式和预设 | 可切助手、模型和权限，尚无官方会话预设 | 接入 Standard、Chat、Minimal、PTC、Creator/Cordis 的默认、可见、按会话选择和自定义。权限、助手角色和预设各自独立。先交付 Standard、Chat；Minimal 随持久命令，PTC/Creator 随 P2。 [预设目录][presets] |
| 计划模式、目标模式 | 任务清单已有 | 接入 Plan 的草案、提交计划、反馈、批准后进入执行，以及 Goal 的创建/查看/暂停/继续/完成。停止、并发和重启从真实回执恢复，保留计划与目标自己的状态入口。 [标准预设][standard] |
| 上下文和长会话 | 已有 Token 圆环和用量，显示实际服务数据 | 接入官方手动 `/compact`、自动压缩、工具结果清理与失败显示。历史展示继续读取原文，模型上下文使用压缩结果。验证大工具结果和多轮重启。 [标准预设][standard] |
| 快捷命令与引用 | 有文件链接、附件、助手和快捷键 | 增加 `/` 命令、`@` 文件/会话/技能/插件引用、引用回跳、命令发现和默认入口配置。保留现有气泡、输入框和键盘布局。 [共享工作台装配][web-patch] |
| 会话和工作区导航 | 分组、置顶、标题和正文搜索、会话导出已具备 | 接入工作区实体、跨工作区近况、归档、未读、活动视图、上下文路径和来源引用。维持 JustDo 分组与正文搜索的可达性。 [官方工作区][workspace] · [官方会话面板][session-panel] |
| 并行会话与作业 | 主要操作活跃主会话，官方命令前台执行 | 接入官方后台作业和会话状态，展示输出、退出、失败和停止。支持后台会话继续运行并按身份回到对应会话。窗口退出时统一显示待处理运行。 [作业控制][job-controller] · [原生桌面][desktop] |
| 模型可用终端 | 右侧用户 PTY 与 Agent 一次性命令已具备 | 先接 Minimal 预设的持久 Shell 和后台作业，再评估默认关闭的 Agent 终端工具组合。Agent 自有终端支持用户接管及交还。经授权的用户终端按官方只读语义接入。关闭、重连和停止使用原始 PTY 身份。 [预设目录][presets] · [终端控制][terminal-controller] |
| 官方调度 | 有任务页、收件箱、手动运行及重复规则，执行依赖活跃会话 | 将任务和投递交给官方 Schedule。支持 Agent 创建和编辑、带时区的 Cron/RRULE、投递已有会话、新建后复用或每次新建、Host 后台运行。保留 DeepDesk 的触发去重与原会话记录。分别验收权限、收件箱接纳、真正执行及进程退出后的恢复。 [官方定时任务][schedule] · [现有定时任务](../features/schedules.md) |
| 交付文件与审阅 | 文件预览、修改 Diff、Git 审阅和 Draw.io 已有 | 接入官方 `present`、成品卡、改动文件列表、文件路径引用、打开/下载/拖出和一键定位审阅。按作用域复用现有右侧标签。 [交付界面][deliverables] |
| 插件目录和管理 | 7 张系统内置卡片加离线导入。本机技能与 MCP 各有独立页 | 在现有插件页面接入官方组合包清单、版本、来源、状态、启停/重启、依赖、安装和移除。展示系统内置、随包可选和已安装的组合包，另提供按当前会话查看实际可用工具的入口。验证禁用第三方组合包后启动恢复。 [官方插件管理][plugin-manager] |
| MCP 和技能 | 技能发现复用了官方目录服务，刷新和模型加载工具由 DeepDesk 接入。MCP 有 stdio/HTTP/OAuth/凭据/Apps/出站规则 | 逐步复用官方 MCP 管理服务、`skill` 工具和标准技能根、来源优先级。保留既有凭据存储、OAuth 刷新、MCP Apps 和策略匹配。统一启停与实际注册结果。 [官方 MCP 管理器][mcp-manager] · [现有插件说明](../plugins/README.md) |
| 运行与模型设置 | 已有语言模型、权限、运行设置、代理和语音 | 对齐官方的会话预设、供应商/模型能力、默认与独立子助手模型、Shell/Agent Loop/Web 搜索设置。保留显式内网地址、原有密钥和出站策略。 [共享工作台装配][web-patch] |

#### MCP 后端切换的接口要求

MCP 页面继续使用现有的连接表单、启停、重新连接、单项与批量测试和应用入口。Electron Main 提供系统凭据存储、OAuth 浏览器交互与 MCP Apps 沙箱。「测试」和「全部测试」已调用 Harness 的 `McpClientHost.probe`，使用独立探测连接和官方超时、清理语义。HTTP 探测沿用正式连接的出站策略。正式连接仍由现有 Host 客户端持有，切换后由官方管理器负责服务实例、连接状态、工具发布和停用清理。

当前核对的上游 Desktop 默认装配 `dsh-mcp-manager`，可根据配置启动、停用、重启和探测服务。官方 MCP 客户端支持普通资源读取，连接时尚未声明 MCP Apps 能力。社区已有为 Web profile 提供 Apps 渲染的插件，上游讨论也提出了在原生连接上保留 UI 元数据并复用凭据的方案。DeepDesk 保留现有右侧应用和授权流程，通过以下接口接入官方连接。[上游 MCP Apps 讨论](https://github.com/deepseek-ai/deepseek-harness/discussions/15345) · [社区插件](https://github.com/deepseek-ai/deepseek-harness/discussions/2104)

| 必须接入的接口 | 现有桌面能力 |
| --- | --- |
| 在原生连接上声明 MCP Apps 能力，并获取服务器图标、工具 `_meta`、原始结果和资源读取接口 | 插件和应用分别显示正确图标。模型与 App 各自只看到获准的工具。文件扩展名匹配、对话结果重开及右栏沙箱沿用现有入口 |
| 接入指定 MCP 服务的 HTTP 请求处理和凭据提供器 | 扩展出站请求头自动注入是切换必需项。按精确端点匹配规则，显式认证头优先，并维持拒绝重定向、应用代理和系统安全存储中的凭据绑定 |
| 由同一原生连接处理工具调用、取消和超时，禁用自动重放 | 普通聊天直接调用已启用的工具。保留 MCP Apps 页面调用的单独授权。会话失效后由用户决定是否重新发起操作 |

通过现有 IPC 将配置与状态接到管理器，待请求头策略和 MCP Apps 通过等效验收后删除旧客户端的连接与工具注册代码。验收覆盖本地 Node/Python stdio、扩展自动注入请求头及 OAuth、官方单项与批量探测、应用内拒绝后零调用、切换连接时的工具撤回，以及从消息结果和文件入口打开 MCP Apps。参见 [MCP Apps](../features/mcp-ui.md)、[Host 插件验收](../../tests/plugins/host/extensions.mjs)、[桌面 OAuth 验收](../../tests/plugins/management/mcp-oauth.ts)。

### P2 扩展能力与桌面

| 能力 | DeepDesk 现状 | 迁入内容与验收 |
| --- | --- | --- |
| 官方子助手与 Team | 已有手动选角色的助手库 | 接入 spawn/fork、子助手模型路由、进度、消息、停止和查看轨迹。官方 Team 的任务板在独立会话开关下接入，复用现有问答和审批投影。 [标准预设][standard] · [共享工作台装配][web-patch] |
| 官方 Workflow、PTC、Creator | 当前调用单个工具 | 接入官方 Workflow、程序化工具调用和 Creator 入口。按各预设真实开关装配。安装或预览第三方插件经过现有信任、版本和隔离边界。 [预设目录][presets] |
| Office 和文档工具 | Markdown、PDF、静态网页、图片等已浏览，Office 主要走外部应用或 MCP | 接入官方 Office 预览、Excel 查看、文档转换/重算/渲染、Office 技能与可下载成品。按目标平台验证随包运行时。Office 原生帧转发按官方可选包处理。 [Office 预览][office-preview] · [共享工作台装配][web-patch] |
| 联网搜索和网页读取 | 浏览器地址栏支持搜索，Agent 已可操作授权的内置页面。`web_fetch` 默认通过官方 HTTP 获取插件从本机读取，`web_search` 在配置服务后启用 | 对齐官方网页来源引用。上游默认侧栏浏览器是人工入口，Playwright MCP、Chrome DevTools MCP 和 Stagehand 属于实验 Agent provider。DeepDesk 的浏览器插件、Chrome 路由和手动录制继续共用现有产品边界。 [标准预设][standard] · [官方浏览器子系统][browser-use] |
| Windows 与 macOS 电脑操控 | 已使用官方 Windows CUA 和逐次审批 | rc.2 的 Desktop 经共享 Web bundle 加载 CUA 卡片，平台 provider 由开关激活。核对应用/窗口授权、画面投影和 PTC 接入。Windows 优先维持现路径。建设 macOS 包时同步核对系统权限。 [官方电脑操控组合][cua] |
| 可停靠面板和原生文件动作 | 已有右栏、原生预览、多标签和拖宽；独立工作区窗口待补 | 接入停靠、双分栏、浮层、会话活动与布局恢复。在现有快捷键体系内校验原文件保存、复制图片、拖入/拖出、系统打开、文件夹选择与窗口焦点。 [官方会话面板][session-panel] · [原生桌面][desktop] |
| 首页与消息扩展 | JustDo 式首页、会话指令与工具卡已具备 | 逐项接入官方动作卡、内容创建建议、可配置的入口和使用条件满足时的插件推荐。首页原有布局继续作为产品入口。 [共享工作台装配][web-patch] |
| 原生启动、退出和诊断 | 有本地启动、配置、日志和会话诊断 | 补启动等待与错误恢复、第三方插件禁用、一键诊断包、托盘、关闭与退出区分、退出前后台任务确认、CLI 注册/修复/移除。Windows 优先，macOS/Linux 独立验证。 [原生桌面][desktop] · [诊断][diagnostics] |
| 可选增强包 | 部分能力已有产品路径 | 逐项对照时间线、增强搜索/标题、品牌徽章技能、思考翻译、语音输入/朗读、自动审查、Inspector、Ralph、可选终端、自动恢复、Forge、工作树。对已有语音/搜索/工作树功能补实际差距。 [官方可选清单][official-bundles] |

### P3 扩展分发、外部连接和发布

| 能力 | 交付限制与实施项 | 依据 |
| --- | --- | --- |
| 官方市场和连接器 | 支持可离线发现的本地目录、内网镜像或已批准地址安装。官方 Discover 是默认关闭的实验组合包，索引由部署配置。Connectors 界面也是可选组合，飞书、企业微信、钉钉、腾讯会议、Notion、腾讯文档、Linear 按需安装 | [官方组合包清单][official-bundles] · [市场说明][market] |
| 外部 Agent 与执行主机 | Codex/Claude Code 子助手按需装配。LiveShare、远端 Exec Host 和 SSH 等放到单独验收批次，核对身份、工作目录、文件路径、工具权限和退出时回收 | [官方组合包清单][official-bundles] · [官方远端访问][remote] |
| API、设备和跨客户端 | 官方 Web、Headless、ACP、SDK 和 CUA MCP 有各自启动 profile，远程配对界面归普通 Web。DeepDesk 提供官方 DSH CLI/ACP、Codex app-server、Chrome 扩展侧栏会话和网页 SDK。外部提交服从同一会话与执行权威。交付按[外部连接设计](external-connections.md)和[Chrome 验收矩阵](chrome-extension-parity.md)核验。Remote Access 使用部署明确批准的地址和认证策略 | [官方 CLI 和 API 架构][architecture] · [官方远端访问][remote] |
| 账户与平台服务 | 保留内网模型 URL、API key 和既有凭据入口。官方欢迎页、账户、连接器、历史导入、反馈、远端配置及设备配对，按明确部署能力提供；失效、取消和离线使用单独验收 | [原生桌面][desktop] · [共享工作台装配][web-patch] |
| 安装、签名和更新 | 先验证 Windows 独立安装、离线资源和卸载；再接签名、版本完整性、更新下载与重启排空。更新源由部署配置，保留包内 Python、Draw.io 及原生工作区工具。macOS/Linux 跟随产品交付范围 | [官方 Desktop 打包][packaging] · [当前 Windows 安装](../windows-installer.md) |

#### 外部客户端接入计划

- 为 CLI 和 ACP 提供可独立于桌面启动的入口，遵循 DSH 命令和标准 ACP。为通用 Codex app-server 接入客户端按需启动的 stdio 及显式启动的本机 WebSocket。计划通过左栏「更多 → 外部会话」只读查看这些入口创建的会话。
- 通用 app-server 的 stdio、本机 WebSocket 和 Chrome 侧栏共用从 dev 迁移的协议引擎及 DSH 会话执行接口。Chrome 延续 Native Messaging 自动发现运行中的桌面端，并使用专属的回环连接、扩展来源校验和会话权限。该入口独立于通用 WebSocket 的端口和凭据。
- 同批移植 dev 的 Chrome 侧栏界面及新建、恢复、流式历史、附件、模型、工作目录、工具审批、结构化问答和停止。Chrome 侧栏发起的轮次把浏览器工具绑定到本轮授权的 Chrome 标签与文档。桌面按 Chrome 来源显示这些会话，保留 dev 从桌面继续对话的入口。[Chrome 独立对话及网站入口](browser-backend-switching.md#chrome-独立对话及网站入口)
- 用真实 Chrome 和本机模型验收配对、发起与恢复、工具审批和停止、授权标签操作及重连。断开侧栏先撤回观察及交互，依据 DSH 原生回执核对运行结果。同批检验通用 app-server 的两种传输、不同来源的会话隔离和现有 Chrome 浏览器控制回归。

## 代码结构调整

| 位置 | 调整方向 |
| --- | --- |
| `src/main/` | 沿用 JustDo 按领域的 Main 布局。保留窗口、浏览器/Chrome、系统文件、设备、本机凭据、`preload/` 和桌面生命周期。把窗口或服务专属逻辑从入口移回各自领域 |
| `src/host/runtime/` | 逐步承接现有 `src/host/runtime.ts` 的装配逻辑。按启动、依赖、profile 和会话预设分责任。官方能力由受版本控制的声明选择 |
| `src/host/session/`、`src/host/execution/` | 延续已用目录。前者持有会话控制、游标和原生投影，后者持有审批、工具和作业生命周期。调度和工作区等具备独立状态的模块按各自领域落位 |
| `src/renderer/features/` | 保留与 JustDo 对齐的 Cowork、浏览器、插件和设置目录。参考官方使用可贡献的面板、命令和工具展示接口，按现有组件结构逐项接入 |
| `src/shared/`、`src/node/` | Shared 放纯的跨进程契约，Node 放 Main/Host 真实共用的实现。UI 通过现有 preload 或经批准新增的窄接口访问桌面能力 |
| `resources/harness/profiles/`、`plugins/` | 新的 profile 清单及默认配置放运行时资源。官方插件作为锁定依赖接入。产品自有扩展继续按 extensions、skills、MCP、Chrome 扩展等分类 |
| 构建与仓库拆分 | 保持现有 npm、Windows 入口和测试目录。参考官方 `apps/desktop`、`apps/desktop-host`、`packages/` 的所有权拆分；当 Host 或插件 SDK 确有独立发布或复用需求时再建立工作区包 |

Main 是桌面权限和系统资源入口，Host 是模型执行与原生会话入口。现有窗口 IPC 随产品 UI 保留。官方 Web 工作台可在独立验证环境作基准。外部连接按 DSH CLI、ACP 和 Codex app-server 的现有协议接入。工具调用、定时调度、终端缓冲和会话历史分别由单一服务负责。 [官方架构][architecture] · [DeepDesk 目录与进程](../architecture/desktop.md#源码目录)

## 推荐交付顺序

1. **锁版本和建立验收基线。** 固定上游快照，核验 Windows 离线启动、真实本机模型对话、已有工作目录和原生会话。并行验证 Chrome 与内置浏览器的选路原型。记录跨阶段都要执行的 JustDo 主流程。
2. **先铺 Host 基础，再做第一批可见功能。** 完成 profile 装配、增量会话和权限投影后，交付 Standard/Chat、计划/目标、官方压缩、命令与引用、交付文件和插件目录。确认每项卡片实际由可调用能力驱动。
3. **补 Windows 日常工作流。** 交付官方作业/定时、持久终端、Office、官方 MCP 管理和子助手。并行完成 Chrome/内置浏览器切换以及 dev 的桌面工作区回归。
4. **接可选和联网能力。** 按优先级处理 Workflow/PTC/Creator、可选官方包、市场/连接器、外部客户端和更新。每项同时验证关闭时的本地模型和工作区流程。

每批以可操作的验收场景关闭。必测首次启动、真实模型对话、历史恢复、停止和拒绝、处理中重启或断线、插件禁用、本机文件/浏览器/Draw.io/语音回归。涉及安装或原生依赖的批次再做 Windows 安装与冷启动。线上或外部连接功能用已批准的服务单独验收。

调度交付时要明确日历和恢复策略。当前 DeepDesk 遇缺失月日会跳过，官方日历按该月最后一天触发。官方 Host 停止后暂停调度，重启会尝试补投；进程在收件箱写入前后退出仍可能丢失或重复。迁入时以当前产品的任务规则为准，补投策略单独配置。未知提交通过原生回执核对。 [官方定时任务][schedule] · [现有定时任务](../features/schedules.md)

[architecture]: https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/docs/architecture.zh.md
[desktop-profile]: https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/apps/desktop/src/project-manager.ts#L31
[desktop]: https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/apps/desktop/README.zh.md
[web-patch]: https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/packages/bundle/web-app/cordis.patch.yml
[standard]: https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/packages/bundle/web-app/presets/standard.patch.yml
[presets]: https://github.com/deepseek-ai/deepseek-harness/tree/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/packages/bundle/web-app/presets
[tool-catalog]: https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/docs/tool-catalog.zh.md
[session-controller]: https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/packages/api/session-controller/README.zh.md
[session-panel]: https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/packages/client/ui-session-panel/README.zh.md
[workspace]: https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/docs/subsystems/workspace.zh.md
[job-controller]: https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/packages/api/job-controller/README.zh.md
[terminal-controller]: https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/packages/api/terminal-controller/README.zh.md
[schedule]: https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/docs/user/guide/schedule.zh.md
[deliverables]: https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/packages/client/ui-deliverables/README.zh.md
[office-preview]: https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/packages/client/ui-sidebar-documentpreview/README.zh.md
[plugin-manager]: https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/packages/boot/plugin-manager/README.zh.md
[mcp-manager]: https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/packages/mcp/mcp-manager/README.zh.md
[browser-use]: https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/docs/subsystems/browser-use.zh.md
[cua]: https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/packages/bundle/web-app/cua.patch.yml
[diagnostics]: https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/apps/desktop/docs/diagnostics/README.md
[official-bundles]: https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/packages/util/official-bundles/src/bundles.ts
[market]: https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/docs/user/guide/plugin-market.zh.md
[remote]: https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/packages/api/remote-access/README.zh.md
[packaging]: https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/apps/desktop/packaging/README.md
