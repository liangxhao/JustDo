# 系统架构：产品宿主与执行运行时

桌面可选业务使用独立 Native/Main/Browser 插件包；通用 SDK、可信代码审核、冷包变更和历史清理所有权见 [应用插件宿主](../plugins/sdk/app-plugin-runtime.md)。

本文描述产品宿主与运行时的组合、依赖和生命周期。产品概念见[总览](01-overview.md)，具体跨进程接口见[进程模型](03-process-model.md)。这里的核心问题是：一次产品操作如何跨组件完成，以及组件失败后谁负责恢复。

## 1. 两个状态所有者，一个桌面产品

应用由 Electron 产品宿主和 OpenClaw 执行运行时组成。Main 持有产品配置、会话索引、权限期望、运行回执和系统资源；Gateway 持有原生会话、消息、工具、任务与 cron。两者通过身份映射和明确的准备/确认过程协作，不能互相复制成第二套权威。

Renderer 同时接收两类数据：preload 提供产品命令与系统能力；集中式聊天控制器连接 loopback Gateway，接收消息与执行流。React 负责页面和工作区，Lit 负责高频聊天渲染，Redux 负责产品 UI 状态。

安装版 Renderer 由 Main 持有的只读静态宿主加载：每个主窗口在随机 `127.0.0.1` 端口读取打包的 `dist/index.html`，替代 `file:` 页面，使原生 Widget sandbox 能核对 HTTP(S) 父页面来源。该服务只提供构建资源及固定预览、工作区和 Widget viewer 入口，不提供产品 API、任意文件访问或 Gateway 凭据。

桌面 Widget 在独立内存 guest session 中跟随浏览器代理，固定 viewer 的最小 preload 不含应用桥；原生 sandbox 和认证读取归属保持不变。窗口关闭、加载失败或应用退出时撤销入口并关闭服务；开发环境仍使用 Vite。

应用外壳和设置页持有导航、布局及设置草稿；这些 UI 细节不改变进程边界。启动展示及功能准入统一见[启动与历史升级](../features/app/startup-and-history-upgrade.md)，会话目录与摘要查询见[数据存储](10-data-storage.md#会话目录与按需摘要查询)，外壳导航、会话列表及设置交互见[应用导航与会话列表](../features/app/navigation-and-session-list.md)。

```mermaid
flowchart TB
  subgraph Desktop[Electron 产品宿主]
    Static[只读 dist HTTP 宿主] --> UI
    Static --> Preview[图片预览 / 最小 preload]
    UI[React 页面 / Redux] --> Chat[Lit 聊天控制器]
    UI --> Preload[contextBridge]
    Preload --> IPC[领域 IPC]
    IPC --> Product[产品服务与协调器]
    Product --> DB[(产品 SQLite)]
    Product --> Policy[文件 / 网络 / 系统权限]
    Product --> Adapter[运行适配器]
    Manager[Gateway Manager] --> Process[受管 Gateway 子进程]
    Adapter <--> Process
  end
  Chat <-->|本地认证 WS / HTTP| Process
  Process --> Native[(原生 transcript / 会话执行 / cron)]
  Process --> Runtime[模型 / 工具 / Extension]
```

数据面直连只属于聊天库，不允许普通页面自行读取 token、创建任意 Gateway client 或调用 Node。Gateway 的进程独立性也不代表它不受产品权限约束：每次任务发送仍要先准备并核对原生 session mode/root。

静态页面仍保留显式 preload、context isolation、sandbox 与无 Node 的窗口边界。生产 CSP 只允许自身脚本和打包入口中可信内联脚本的 SHA-256 哈希，禁止表单提交、插件对象及被其他页面嵌入；网络连接继续受配置端点和原生策略约束。主窗口导航只接受当前宿主的主入口，图片预览使用同一 origin 的固定入口和独立最小 preload，因此可以读取主窗口创建的图片 Blob，不能获得主窗口桥接能力。

## 2. 组合根与依赖注入

`src/main/main.ts` 是轻量启动入口，先解析数据定位和维护路由；`src/main/application.ts` 负责普通应用的服务创建、依赖注入、handler 注册、运行事件和资源关闭。数据库及重型服务通过 getter 延迟访问，避免模块加载期间使用未就绪的 app 路径或 SQLite。领域逻辑留在所属模块，不能把所有恢复与业务分支放回 main.ts。

| 组件                         | 输入与职责                                    | 不负责的事实           |
| ---------------------------- | --------------------------------------------- | ---------------------- |
| SqliteStore / 领域 Store     | schema、同步事务、产品查询                    | 原生消息与执行结论     |
| CoworkEngineService / Router | 产品 session 到原生运行的路由和生命周期       | UI timeline            |
| OpenClawEngineManager        | runtime 资源、端口、token、进程、readiness    | 单条工具的业务结果     |
| ConfigSyncService            | 受管配置投影、串行写入、reload/restart 与验证 | 会话级权限的即时修改   |
| Permission coordinator       | session 权限/root 写入和回读                  | 扩大其他会话权限       |
| Goal coordinator             | 根据原生 Goal 决定续跑、等待和重试            | 原生目标内容与预算     |
| AppPluginManager / Registry  | 按清单加载插件、校验产物和注册寿命、撤回贡献  | 插件业务协调与消息正文 |
| Cron/result sync             | 原生任务映射与本地结果收件箱                  | 第二套时钟或 cron 引擎 |

协调器不是通用事件总线。它们各自保留必要状态，并通过窄接口协作；同一产品状态不能被多个模块独立判定和反复写回。

## 3. 源码按责任组织

### 外部客户端接入

入站 CLI、ACP 和 app-server 统一归 `src/main/clients/`。`cli/` 拥有启动器、认证本地桥、命令和 ACP；`appServer/` 拥有本机 WebSocket 入口，并以 `protocol/` 维护不含客户端业务的标准协议，以 `client/` 维护外部线程能力与连接会话管理。实际跨入口复用的会话映射、模型、原生执行和资源契约放在 `shared/`，不在两个入口各维护一份。

Main 只创建一个 app-server 会话管理器，再注入 CLI stdio 与本机 WebSocket。连接集合、加载线程集合和事件订阅由该管理器统一持有；单个传输退出仍沿原有逐连接关闭与 drain 完成，不能顺便关闭其他入口的会话。共享执行层可以复用纯协议历史投影，协议层不能反向加载客户端执行或连接管理。

Chrome 适配继续在 `src/main/chrome/`，只复用 `appServer/protocol/`；出站 Agent 委派配置及 ACPX 插件保留原有归属。入口细节见[外部客户端](../features/external-clients/README.md)。

### 资源、构建和运行时目录

应用资源按用途组织：`resources/icons/` 聚合标志、平台图标和托盘素材，`pages/` 保存开发错误页与偏好恢复空白页，`python/` 保存受管依赖清单和路径初始化源码。离线下载放在仓库根目录下忽略提交的 `cache/<capability>/`；工具运行时准备和打包中间产物使用根目录的 `build/`，其中 `runtimes/`、`tar/`、`speech-models/v1/`、`chrome-extension/` 分别承载工具运行时、Windows 运行时归档、模型发布包和浏览器扩展组装产物。OpenClaw 冻结运行包目前仍由安装脚本写入 `vendor/openclaw-runtime/<target>/` 并同步 `current/`，不能把目录规范当作这条既有构建链已迁入 `build/` 的事实；消费与打包映射见[工程构建](12-tech-stack.md#5-openclaw-供应链)。

开发环境和打包从 `build/runtimes/{mingit,python-win,local-tts}/` 读取准备产物；安装资源沿用各运行时的既有名称，托盘映射到安装资源的 `tray/`。macOS 签名权限、安装器许可证及宠物素材分别由 `mac/`、`licenses/`、`pets/` 管理。完整归属见[资源说明](../../resources/README.md)。

`resources/package-manager-config/` 保存应用级 npm、pip 可选配置，打包后位于安装资源目录下同名的 `package-manager-config/`。Main 从该位置读取并设置应用、Gateway 和 MCP 子进程的环境变量，配置文件直接随安装资源使用；环境专属的 `.npmrc`、`pip.ini` 不提交到 Git。

`resources/openclaw/docs/` 保存随 OpenClaw 运行时组装的资源：`reference/templates/` 提供角色初始化模板，`channels/` 和 `gateway/config-channels.md` 提供当前产品支持范围的渠道说明。资源同步脚本将这些文件写入运行时原生的 `docs/` 对应位置，模板沿用复制覆盖、渠道目录完整替换、Gateway 说明单文件覆盖的既有行为。这里的文档和 `AGENTS.md` 模板是运行时资产；仓库架构、功能和维护说明继续位于根 `docs/`。

内置插件集中在仓库根目录 `plugins/`，按 `extensions/`、`skills/`、`mcp-servers/`、`hooks/`、`chrome-extensions/` 分类。OpenClaw 扩展和独立技能分别由前两类承载，`mcp-servers/` 与 `hooks/` 预留；Chrome 加载的 Chrome Assistant 位于 `plugins/chrome-extensions/chrome-assistant/`，独立于 Gateway 插件加载流程。

扩展自带技能保留在扩展内部，宿主管理代码仍在 `src/main/plugins/`、`src/renderer/features/plugins/` 和 `src/shared/plugins/`，OpenClaw 构建产物沿用原生目录。具体约定见[插件系统](07-plugin-system.md)。

公开 App SDK 与配套构建工具源码位于 `plugins/sdk/`，由根 npm workspace 和独立制品发布流程管理；运行时扩展发现继续读取 `plugins/extensions/`。SDK 契约与编写方式见[应用插件宿主](../plugins/sdk/app-plugin-runtime.md)。

### Main 领域和原生配置投影

Main 的 `core/` 分为 app、window、network、runtime、filesystem、development、logging。日志写入、轮转、维护和脱敏入口集中在 `core/logging/`，保留启动时的同一个日志实例与初始化顺序。浏览器、语音、外部集成和 Windows 沙盒有自己的领域，不塞入通用工具文件。

`providers/` 管理产品模型配置、认证、凭据清理政策及通用 API 解析和可用性探测；`modelApi.ts`、`modelReadiness.ts` 不属于 Cowork 会话状态。数据层通过直接导入 `appConfigCredentials.ts` 应用凭据清理政策，继续拥有原有 SQLite 连接、读写和事务。会话标题生成等会话业务仍归 `cowork/`；`openclaw/config/` 管理产品配置向原生配置的投影。

会话复制、分支、继承 Goal 清理及创建失败恢复归 `main/cowork/sessions/`，
`sessionBranchOperations.ts` 通过窄类型的实时依赖执行操作，分支与删除辅助及其单元测试
随领域实现维护。`main/ipc/cowork/sessions.ts` 保留通道注册、输入归一化与验证，
以及既有发送／停止协调状态；领域提取不建立第二份会话或执行状态。

原生可见子会话发现同属 `main/cowork/sessions/`，IPC 注册时创建唯一的发现器，
并发扫描与尾随重扫继续由该实例协调。差异读取、文件归属及路径授权归
`main/cowork/review/sessionReviewService.ts`；IPC 保留窗口来源准入并注入系统编辑器
选择能力，领域服务不反向依赖 IPC 或 shell 处理器。

应用启动在 Main 的 `startup/` 下分为 `routing`、`history`、`upgrade`、`initialization`：分别拥有四路判定、历史迁移、正常升级的原生数据库维护和应用初始化。Renderer 的 `app/shell/startup/` 保留路由、历史结果和初始化展示，窗口与 preload 保留安全创建和窄桥接职责。流程见[启动与历史升级](../features/app/startup-and-history-upgrade.md)。

`openclaw/config/` 内按 agents、models、speech、plugins、policies 组织原生配置投影；配置结构整理、校验与同步协调器留在根目录。配置同步器和其他消费者直接从所属模块导入投影函数。一次配置投影共用本次扫描得到的插件清单及各来源的完整性标记。模型 SecretRef 投影仍归原生配置，产品凭据获取和轮换仍归 `main/providers/`。

`openclaw/runtime/launch/` 管理运行包定位、启动参数、端口和进程辅助；EngineManager 继续持有 Gateway 的实例状态、启动和关闭生命周期，原生支持源码仍保留在 `runtime/native-support/`。

### Renderer 组合与领域组件

桌面 Renderer 与 Chrome 扩展是不同客户端。Chrome 客户端主体归
`plugins/chrome-extensions/chrome-assistant/`；必须复用应用聊天库、桌面问答组件或
领域字典的浏览器侧宿主适配集中在 `src/renderer/chrome/`，不归入桌面 `features/`。
其中 `chat/` 管理侧栏流、活动、显示、时间线和富内容适配，`questions/` 管理问答
挂载与专属样式；测试随实现维护。通用聊天归约、过程折叠和展示组件继续由
`libs/openclaw-chat/` 提供，构建脚本在 `scripts/chrome/` 组装为扩展的离线模块。
侧栏和 Main 共同使用的 Chrome 附件解析与选择规则归 `src/shared/chrome/`，
本地附件引用的通用校验由桌面和 Chrome 共享。
扩展包不能反向导入应用 `src`。

桌面上的扩展安装说明、版本、配对和连接测试属于桌面设置功能，继续位于
`features/settings/browser/`，相应文案留在 `services/i18n/chromeTranslations.ts`。
会话来源分组、消息链接打开动作和 preload 类型声明同样保留在所属桌面消费领域。

Renderer 的 feature 负责页面行为，settings 内按 models/browser/speech/integrations/runtime 等领域组织。插件按 skills/mcp/hooks/extensions/marketplace 组织。Cowork 组件按领域组织：chat/composer/sessions/goals/subagents/approvals/questions/display/preview/terminal/review/status；跨领域组合仍由 CoworkView 承担。较大的领域内部按实际能力划分子模块，测试与实现同行，文件数量只作为审查提示，不作为强制拆并配额。

composer 的 attachments、draft、selection、speech、submission 分别管理附件、草稿与媒体指令、模型及运行选项选择、语音输入、提交与停止辅助。输入框入口继续组合这些能力并持有界面状态；模型切换模块保留跨输入框挂载的同一串行队列，Redux 继续拥有已确认选择与待确认状态，发送和停止的生命周期不另建状态所有者。「+」菜单负责浏览功能目录，输入框拥有草稿标签和提交回调。

Core 引用草稿只使用公开 SDK 的原生消息引用和通用扩展引用，保留通用大小限制、
附件和发送快照处理。业务引用的定位结构、校验、去重、序列化及历史展示由所属插件
拥有，不在 Core reducer、卡片、字典或兼容解析器中保留副本。插件缺席时原始历史
仍可见；通用插件发起保护使用宿主自己的中性错误，不依赖某个业务插件的错误名。

display 管理标签组合与选择：tabs 组织标签状态、菜单和浏览器/MCP Apps 等标签适配，summary 组织会话摘要与插件贡献导航，workspace 组织稳定文档 portal、遮挡和窗口控制。业务组合界面由独立插件通过 SDK 插槽注册，Core 不持有插件业务组件。preview 管理文件展示和工作区浏览，terminal 管理终端界面，review 管理工作区变更审核，执行审批归 approvals。原生子任务图归 subagents，业务界面归所属插件，复用样式与连接辅助放在 shared，不增加执行状态所有者。

跨功能复用的弹窗焦点与拖动 hooks 位于 `renderer/shared/hooks/`，按所属 OwnerDocument 工作；各功能直接消费它们，避免通过 Cowork 反向引用通用 UI 能力。离线 Monaco 初始化集中在 `renderer/shared/editor/monaco.ts`，主启动继续在原位置等待初始化，差异视图继续按需加载同一模块。子任务图样式随 `subagents/` 维护。模型导入导出的密码加密只服务设置中的 provider 转移流程，归 `settings/models/providerTransferCrypto.ts`，数据格式和加密参数保持原契约。

Monaco 初始化通过 `MonacoEnvironment.getWorker` 按标签加载基础编辑器或对应语言服务的 Worker。
Vite 将它们构建为同源静态资源，安装版由现有 loopback 宿主提供，用于离线文件编辑和差异计算。

浏览器操作演示的可复用文字投影和公共展示样式归聊天库
`components/message/browser-recording-presentation.*`，消息卡片继续由同目录渲染；桌面录制编辑器、草稿控制及其专属
样式继续归 `features/browser/recording/`。图片预览请求事件由聊天库 `message-actions.ts`
定义，桌面文件预览保留路径处理和监听生命周期，聊天库不为读取事件名导入桌面预览实现。

### 国际化和浏览器边界

Renderer 国际化入口保留在 `services/i18n.ts`，`services/i18n/translations.ts` 只组合领域字典。`appTranslations` 管理外壳与通用操作；助手、协作、记忆、浏览器和 Workboard 分别使用独立字典。

Main 的 `core/i18n.ts` 保留同一个语言状态与翻译、跨语言匹配入口，并组合领域文案。
网页授权、外部协议、浏览器资料导入与页面菜单的文案归 `main/core/translations/browserTranslations.ts`，
浏览器消费者仍通过原翻译服务读取，不另建语言状态。

主题生命周期服务位于 `renderer/theme/themeService.ts`，与浏览器主题解析和 CSS 引擎同域。内置配色数据位于 `shared/theme/`，供桌面与 HTML 会话导出共用。入口直接导入主题服务，不经主题聚合入口反向导出；`rendererPreferences` 完成水合后再加载 App 和主题消费者，保持每个 Renderer 的单例与原有初始化时序。

桌面外壳和输入框的区域配色在 `renderer/theme/css/base.css` 中从当前主题派生。彩色深色主题的窗口边缘沿用聊天底色，侧栏与输入框外框使用更接近底色的过渡色，编辑区保持独立的表面色。经典深色使用专门的区域配色。

定时任务字典仅包含调度、任务表单和结果收件箱，插件管理文案归 `pluginsTranslations`；文件树与文件编辑归 `filePreviewTranslations`，侧栏与标签组合归 `workspaceDisplayTranslations`，终端归 `terminalTranslations`。聊天、侧聊和审批文案归 `chatTranslations`，通用设置、执行配置、沙箱与引擎端口归 `settingsTranslations`。

每个翻译键只有一个所属字典，`zh`/`en` 成对维护；移动词条保留既有键和值，不依赖组合顺序覆盖不同文案。

`browser-control` 注册 `browser` 工具。Main 的 `BrowserControlGatewayBridge` 核对原生执行与页面归属并选择路由，由 `BrowserAgentBridge` 管理内置页面操作，`main/chrome/` 管理 Chrome 配对、中继和侧栏发送。Renderer 的 `BrowserPanel` 负责工作区内置页面、人机交接、标注和录制。设置与路由详见[浏览器设置](../features/browser/browser-settings-design.md)。

### IPC、设置和 Shared 合约

IPC 同样按产品能力组织：插件管理归 plugins，语音归 speech，权限和桌面控制准入归 security，媒体模型配置归 providers；原生引擎、历史、模型查询、记忆和命令入口继续归 openclaw。main.ts 从各领域直接注册处理器，原有 IPC 常量、注册顺序和校验语义保持一致。公共 UI 基础组件统一放在 Renderer shared/components/ui；启动展示属于应用外壳，插件操作结果属于插件公共界面。仅服务 Cowork 或 Markdown 的路径辅助与实际消费领域相邻，不建立通用 utils 汇集目录。

入站客户端的设置桥集中在 `main/ipc/clients/`：CLI 状态和 app-server 设置各自是窄处理器，业务实现仍在 `main/clients/`。移动处理器不改变 IPC 字符串、主窗口 frame 校验、退出围栏或服务的惰性获取方式。

设置目录按页面领域组织；`settingsCatalog.ts` 声明页面和检索信息，`Settings.tsx` 持有统一草稿、离开保护和保存流程。领域页面保留各自即时保存或统一保存语义，页面重排不能改变 Main/IPC 的持久化边界。

Shared 只放可序列化合约、常量、校验和纯函数。不能依赖 Node、Electron、DOM 或进程环境。主题运行时在 Renderer，离线生成和 Tailwind 插件在 `scripts/theme/`。

跨进程传输的助手档案 `Agent` 统一定义在 `shared/agents/agents.ts`；MCP 的公共配置、
传输方式和表单输入统一定义在 `shared/plugins/mcp.ts`。Main 和 Renderer 可保留原有
类型导出入口，但不重复声明传输字段；Main 的原生配置保留字段与 Renderer 的界面状态
由各自实现扩展。preload 的 Renderer 声明直接引用 Shared，不依赖功能页面的类型。

只供 Renderer 使用的语音设置事件、审查标签标识和历史消息显示辅助不属于跨进程
Shared：语音导航归 `features/speech/`，审查标签归 Cowork `review/`，聊天触发的审查
入口事件归聊天库的 `components/timeline/review-navigation.ts`。原生 Swarm 的 IPC 与
快照继续留在 Shared。

Shared 按契约所属领域组织，不能因为实现经由 OpenClaw 就把所有契约放入 `openclaw/`。助手身份与执行设置由 `agents/` 共享，模型引用和选择身份由 `providers/` 共享，外部 Agent 目录与设置属于 `integrations/`，权限审批和桌面控制准入属于 `security/`，提示词替换规则属于 `prompts/`。插件标识、扩展管理、MCP、Hooks 和出站 Header 策略由 `plugins/` 提供；内置浏览器的插件事件契约仍归浏览器领域。`openclaw/` 保留原生 Gateway 事件、消息准入、待发送输入、历史、连接、原生能力和运行时清单等契约。

`cowork/interactions/` 共享结构化问题和回答契约。原生工具标识及审批合约也由 Shared 持有。`cowork/diagnostics/` 共享诊断报告、错误分类和证据投影；采集、扫描和导出由 Main 拥有，建议文案与界面操作投影归 Renderer 会话诊断组件。

技能启用、删除和配置的授权政策归 `main/plugins/skills/skillManagement.ts`，Renderer 只消费管理能力 DTO；定时任务运行元数据的入库筛选与大小限制归 `main/scheduler/runMetadata.ts`，共享结果结构保持在 `shared/scheduledTask/`。跨进程复用的模型请求头归 `shared/providers/modelRequestHeaders.ts`。这些归属依据职责而定，不能仅因消费者数量少就移动原生协议或共享 DTO，也不增加交互、诊断或执行状态权威。测试继续与所属模块相邻。

### 控制器状态与模块上下文

大控制器入口持有实例状态和生命周期，领域模块接收显式类型上下文。`src/shared/app/propertyContext.ts` 提供实时访问器，使异步分支读取当前连接、会话和取消状态；不能用对象展开复制状态，也不能把整个控制器交给子模块。拆文件不意味着新增独立状态机。

## 4. 启动：从本地资源到可执行任务

启动不是“窗口出现即运行就绪”。关键依赖关系如下：

```mermaid
flowchart LR
  Entry[启动参数 / 单实例 / 路径] --> Ready[app ready]
  Ready --> Route[轻量交付信息与启动记录分流]
  Route -->|已完成安装且原生版本相同| Stores
  Route --> Admission{版本和数据兼容?}
  Admission -->|拒绝| Blocked[保留数据并显示原因]
  Admission -->|降级待确认| Confirmation[提示并提供仍然启动]
  Confirmation -->|用户确认| Prepare
  Admission -->|允许| Prepare[相应四路准备与原生维护复验]
  Prepare --> Stores[数据库与产品 Store]
  Stores --> Network[有效请求头策略 / 代理]
  Stores --> Identity[认证与模型准备]
  Network --> Sync[原生配置同步]
  Identity --> Sync
  Sync --> Gateway[Gateway 启动与验证]
  Sync --> Integrations[本机集成异步连接]
  Gateway --> Poll[cron 与运行事件]
  Stores --> Window[窗口 / 系统集成]
  Window --> Static[安装版只读静态宿主]
  Static --> Renderer[主 Renderer / 图片预览]
```

通用 Agent bridge client 模式在普通 UI 初始化之前处理。启动设置产品 userData、日志、依赖管理器环境和系统 CA；ready 后读取轻量版本信息与启动记录分流。已有完成记录、原生版本相同且无降级或未完成升级时，直接打开产品 Store、加载必要配置并启动 Gateway，不额外进行产品数据库预检、原生会话扫描、完整运行包哈希或离线会话规范校验。正常启动同时跳过 Python 资源健康检查，本机集成服务与 Gateway 启动并行。升级、迁移、首次采用及恢复继续经过详细数据分类和必要的原生维护；降级等待用户确认“仍然启动”。实际数据打开失败仍显示错误，不清空重建。

有效请求头策略由手工配置和已启用、验证通过的 Extension 声明合成，不能等 Gateway 已发出请求后才切换代理 generation。配置同步失败会记录原因，后续执行准入不得把失败状态当可用。

浏览器侧栏 app-server、Native Messaging 发现文件、Agent CLI 本机桥和托盘属于产品生命周期。它们有各自凭据和清理逻辑，不共用 Gateway token。UI 可显示启动或配置错误；窗口存在本身不证明模型可用。

### 本机集成和独立凭据

Chrome、通用本机 WebSocket 与 CLI stdio 的 app-server 共用 `main/clients/appServer/protocol/` 中唯一的协议连接实现，统一解析、握手、方法路由及响应/通知；两类 WebSocket 入口也复用同一传输实现。连接由 Main 注入浏览器或外部线程的显式能力；浏览器仅访问扩展创建的会话，通用 WebSocket 与 stdio 使用相同的外部线程 binding。

`main/clients/appServer/protocol/` 不包含浏览器协议、业务分支或跨浏览器集成测试。浏览器附加方法、通知和
网页关联错误映射由 `main/chrome/` 拥有，只通过通用 `extensions` 注册契约接入；
标准路由不可覆盖。浏览器依赖通用协议，通用协议及其生产运行时传递依赖不得引用浏览器领域。

标准输入、wire 元数据、历史投影／分页和审批 presenter 也由通用模块提供；浏览器只组合这些能力与自身来源、页面上下文和发送 owner。共享输入把文本合并并保留图片相对顺序后交给原生附件通道，不承诺保留文本与图片的任意交错。图片必须由真实模型目录明确声明支持；Chrome 还在原生发送前固定并回读实际模型，普通文档附件不因此要求视觉模型。准入与原生 RPC 的不同原子性见[执行引擎](05-agent-engine.md#13-外部客户端执行)。

共享审批路由持有原生身份和期限，客户端只提交已提供的选择；连接内命令授权与原生 App 持久授权有不同的存储和撤销边界。恢复观察不能取得另一发送方的审批权，关闭 Chrome viewer 也不取消借用执行。完整授权关系见[会话权限](../features/execution/openclaw-permission-management.md#app-server-客户端审批)。

通用服务随应用启动，独立 Bearer 凭据仅由主 frame 的复制配置 IPC 按需读取，不进入状态查询或 CLI 输出。各入口保留独立鉴权和断连权限。见[统一 app-server](../features/external-clients/app-server.md)。

Agent CLI、ACP 与已实现的 Codex app-server 协议共用受认证本机桥和发现文件，随桌面后台启动即提供服务，没有客户端专用总开关或环境鉴权。
控制台进程只拥有 stdio，Main 外部会话服务负责映射、模型与权限准备，OpenClaw 继续拥有执行和历史。
ACP 会话 MCP 由 Runtime Services 通过公开工具与审批接口按原生身份租约提供，不改全局配置。
详见[通用 CLI / ACP](../features/external-clients/agent-cli.md)。

### Renderer 身份与启动交接

随机静态端口会改变浏览器 origin。桌面聊天的 Ed25519 Gateway 连接身份通过既有 preload Store 保存到 Main 的 SQLite `kv`，不依赖该 origin 的 `localStorage`，因而重建窗口和重新启动仍可复用身份。此记录不新增 Redux 状态或消息缓存；存储不可用时只保留当前 Renderer 生命周期内的内存身份。

启动路由、临时窗口交接、首屏主题、两种启动展示和失败诊断统一维护在[启动与历史升级](../features/app/startup-and-history-upgrade.md)。架构上只保留以下准入关系：Renderer 先恢复 Main 持久化的 UI 偏好，再导入初始化 Gate；Main shell ready 后才加载 App/Redux。普通启动在 App 和首个工作区就绪后开放主页，引擎及本机服务可继续后台准备；首次安装与升级仍遵守各自维护门禁。当前进程代次的认证和权限核对成功之前，不允许发送；`running` 或窗口出现都不能代替执行准入。

## 5. 三条核心操作链

### 发送任务

产品会话先确定 main 身份、cwd、模型和权限。Main 等待配置更新、确认 Gateway readiness，并建立 clientTurnId/run receipt。原生会话准备核对 mode/root；发送后 Gateway 产生消息与运行事件。Main 更新生命周期，Renderer 合并实时与历史。发送超时需要确认原生是否接收，不能通过重复创建会话消除不确定性。

### 保存设置

Renderer 提交产品期望 → Main 校验并持久化 → 配置同步器生成受管字段 → 原生 reload 或必要的 restart → 回读验证 → UI 展示结果。不是所有字段都需要重启；会话权限走独立 RPC。可选扩展的显式关闭状态必须保留，不能被“补齐默认配置”覆盖。

### 安装插件

安装器先验证来源和格式，再在受管目录协调进程占用及文件变更，随后交原生管理接口应用，最后重新读取 inventory。下载成功、目录存在和运行注册成功是三个不同阶段。跨文件、SQLite、Gateway 的失败需要清理或明确补偿，不能用单个 SQLite transaction 声称全部原子。

## 6. 退出与更新安装

`registerAppShutdown` 保证 cleanup 只进入一次。锁定退出状态后先隐藏所有窗口并撤销托盘，
让关闭操作立即得到视觉响应；迟到的窗口 ready/activate 不得重新显示界面或启动轮询。
后台仍等待原生资源实际退休，隐藏窗口不代表进程已退出。main.ts 的清理顺序具有依赖：

1. 撤销新工作准入，等待原生启动资源及后台本机集成准备 owner 收尾；停止开发服务监控、凭据监控与活动上报，失效内存认证。
2. 立即撤销通用 WebSocket 的地址、凭据及新连接准入，并等待所属任务清理；清理浏览器 app-server 发现信息并关闭服务，销毁托盘，停止 Agent bridge。
3. 停止 cron 轮询，防止关闭过程中再启动后台工作。
4. 停止 Cowork 会话，再停止 Gateway。
5. 关闭 browser agent bridge、出站代理，最后关闭 SQLite。

更新安装复用同一清理过程。开发模式有 10 秒清理期限，超时独立尝试停止 Gateway 并最终退出；安装版不能照搬开发兜底为业务成功。先停数据库或代理会使仍工作的运行时失去依赖。

Windows 安装器通过既有打包 Main 的 PID 绑定命名管道请求退出，Main 只接纳有界固定请求，
返回接收确认后调用同一 `app.quit()` 清理入口；清理中只确认重复请求，不重复派发退出，
管道随进程退休，避免重试安装时把正在清理的新版误判为旧版。安装器不通过
再次执行旧版 EXE 传递退出请求。管道确认与真实进程退出分别判断，等待预算来自共享
退出策略；不支持管道的旧版和明确仍存活的进程处理见 [Windows 安装器](../windows-installer.md#process-handling)。

## 7. 故障按所有者恢复

| 故障                    | 恢复者                                  | 不能采取的捷径                 |
| ----------------------- | --------------------------------------- | ------------------------------ |
| Renderer 重载或会话切换 | UI 重订阅、查询产品索引并加载原生历史   | 从 Main 消息副本恢复           |
| Gateway 连接中断        | Adapter/client 新 generation 与状态对账 | 无条件重发最后一次写操作       |
| 配置应用失败            | ConfigSyncService 报错或按领域回滚      | UI 只显示“已保存”              |
| 整任务删除部分完成      | 持久删除进度继续补偿                    | 先隐藏全部本地行再丢失原生身份 |
| 原生接收结果未知        | 保留 unknown，按协议确认                | 将超时认定为未执行             |
| 文件被其他进程修改      | 文件授权版本校验拒绝或用户重载          | 覆盖冲突版本                   |

完整应用重启和同进程 Gateway 重启后的普通主会话均允许原生自动恢复；Goal 与产品回执保留各自恢复边界，见[执行引擎](05-agent-engine.md)。产品数据库也可能需要迁移，但运行时补丁不支持旧修订就地升级。

## 8. 验证与修改范围

架构变更应从共享合约追到实际注册、服务、消费方及测试。重点验证启动配置失败、快速停止、重连、卸载和部分删除，不能只跑首次成功发送。

入口测试包括 `core/app/appShutdown.test.ts`、运行时 manager 测试、cowork handler/adapter 测试和 config sync 测试，均位于 `src/main/` 相应领域。本页说明现有责任和检查范围，不把测试文件存在等同于当前平台已通过验收。
