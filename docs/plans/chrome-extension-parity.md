# Chrome 扩展迁移与验收矩阵

本表覆盖 JustDo `dev` `39ee9a204` 的随包 Chrome Assistant。对照文件均在该提交。发布前使用两档 Chrome、两份独立安装和等效本机模型配置复测 dev 与 DeepDesk。两档为基线 manifest 的最低 Chrome 125，以及支持完整侧栏切换的 Chrome 142 或更新版本。当前实测见下方发布证据。 [总体设计](external-connections.md)

## 盘点与逐项销账

- 从 dev 的 `plugins/chrome-extensions/chrome-assistant/scripts/prepare.cjs` 构建实际扩展。保存包内 manifest、脚本、图标、HTML、设置页、网页 SDK 及第三方声明清单。结合 `conversation-overlay/`、relay 对照源、`src/renderer/chrome/`、`src/main/chrome/`、`scripts/chrome/`、桌面设置和 `docs/plugins/chrome-extensions/chrome-assistant/` 逐项核验。
- 以 `chromeAppServerProtocol.ts`、`contracts/webLaunch.ts` 与扩展的 service worker / runtime 入口提取方法、通知和用户操作清单。对照真实组装产物走查可达菜单、按钮、设置、失败提示、CLI 与网站 SDK。仅在源码出现、构建后不可达的占位项按原有能力边界记录。
- 每条证据记录基线用例、DeepDesk 用例、自动或人工、实际结果及截图/日志位置。同一条有多个操作时逐个验收。所有行通过才完成迁移，任何新增发现的正式能力补进矩阵。重复利用现有测试，新增仅覆盖 DSH 接缝及已有测试未覆盖的回归。真实证据遵守产品的日志脱敏，录屏和用户网页资料放本地测试目录。

## 一、安装、连接、设置和窗口行为

| 验收项 | 保留的行为与对照源 | 实测 |
| --- | --- | --- |
| C01 安装入口与资源 | 浏览器设置可打开扩展管理页、复制地址、打开正确的打包目录。保留图标、产品名、脱网加载、扩展实际版本、配套桌面构建版本和查询或修复指引。区分随包版本、Chrome 正在加载的版本以及发现协议。参照 `overview.md`、`integration.md`、`prepare-chrome-extension.test.ts` | 新安装、重新加载、版本不同、找不到 helper、中文/空格路径、网络受限 |
| C02 本机发现与重连 | dev 的 Native Messaging `hello/ensure` 协商及失败状态。应用未启动时提示手动打开，重试不启动或重启另一份桌面。动态端口、实例 token、固定 Origin、权限与旧实例清理。迁移兼容能力，使用 DeepDesk 自己的扩展和安装身份。参照 `app-server-discovery.test.ts`、`chrome-extension-native-host.test.ts` | 原生启动、关闭再打开、旧 rendezvous、扩展或宿主版本不配、固定端口冲突、通用 WS 停止、开发/安装/JustDo 并存及卸载 |
| C03 浏览器控制连接 | 原有自动/手动连接、重试和断开，手动连接保有优先级，撤销迟到的自动配对结果。Tab Access 的选定/全部允许的标签、共享和暂停、工具栏 ON 只显示真实 relay 连接。聊天发现独立于自动配对及 Browser Control 工具开关。参照 `relay-bootstrap.test.ts`、`options.test.ts`、`chromeExtensionRelay.test.ts` | 断网、权限拒绝、自动失败回手动、手动连接时发起自动、撤回后晚到、启停插件时普通聊天 |
| C04 扩展设置 | 自动和手动连接、配对与 Tab Access、站点发送方式、已连接网站与撤销、浅色/深色/暖色/蓝色与系统模式、恢复偏好，错误中显示扩展和配套版本。参照 `appearance.test.ts`、`options.test.ts`、`web-launch-options.test.ts` | 中英和不同 Chrome 窗口，改变主题、浏览宽度和系统动画，重开保留相应偏好 |
| C05 侧栏开合和模式 | 工具栏开关、旧 Chrome 的侧栏关闭按钮。跟随当前标签及适用版本的全局模式，模式切换保留当时选的会话和页面上下文偏好，运行、草稿和附件按原面板保护。网页发起走对应标签的入口。参照 `tab-side-panel.js`、`sidepanel-interactions.test.ts`、`side-panel.md` 第 1 节 | 两窗口多个标签，模式双向切、不重载当前页，旧 Chrome 回退、保护其他窗口、目标已有草稿或读附件时阻止覆盖。 [Chrome Side Panel API](https://developer.chrome.com/docs/extensions/reference/api/sidePanel) |

## 二、会话、输入、审批和历史

| 验收项 | 保留的行为与对照源 | 实测 |
| --- | --- | --- |
| C06 会话导航与桌面续接 | 新对话、历史列表及恢复、手动刷新、真实标题和来源，首条成功接纳才显示正式会话，草稿不污染列表。保留标准改名协议及桌面改名后侧栏正确刷新。手动刷新更新会话列表、输入选项及历史，运行结算时定点刷新所属历史。在桌面 Chrome 来源组和搜索可找到并继续同一会话。侧栏无需读取桌面或通用外部会话。参照 `chromeExtensionChatController.appServer.test.ts`、`chromeExtensionChatScope.test.ts`、`sidepanel-state.test.ts`、`sidepanel-workspace.test.ts` | 同文连续发送产生两个正确身份的条目。空草稿、表单失败和有回执未完成的首轮各自表现正确。桌面续聊后来源组不变 |
| C07 输入框与键盘 | 沿用侧栏输入布局、附件/页面上下文/权限/模型/发送停止工具栏，窄栏长模型名省略。普通侧栏的输入按原文发送，含斜杠前缀的请求仍符合 dev 合同。Enter 发送、Shift+Enter 换行，输入法确认不发送。保持焦点、读屏标签、剪贴板/文件相关操作和会话切换时的草稿归属。参照 `sidepanel-interactions.test.ts`、`sidepanel-state.test.ts` | 中文 IME、键盘操作、长模型、运行期间切换、发送失败保留原输入、迟到回执不能写入下一会话 |
| C08 模型与权限 | 真实可用模型列表、供应商分组、默认值和已保存值、图像能力及模型身份。保留 dev `ask/auto/full` 用户语义、Chrome 新会话和网页发起默认的 Full 语义及切换 Full 的确认。将三种交互逐项映射到 DSH 实际沙盒、应用批准策略与原生工具审批。宿主设置约束当前可选能力，保持清楚提示。参照 `side-panel.md` 第 5 节及 `chromeAppServerCompatibility.test.ts` | 逐模式实测只读、写文件、命令与独立 App 授权。同一会话不同轮次可选模型，已接纳的轮次保留原模型。验证不可用模型失败和恢复已存权限。以真工具行为检验映射，补齐原生能力差距后才验收 |
| C09 目录和授权引用 | 「+」的当前目录、系统文件夹对话框、默认和来自 Chrome 会话的近期目录。保存发生在正确草稿或当前会话，单次选择凭据失效后无法重复使用。在原会话内改变后续工作区，原历史、文件和既有终端保持。参照 `sidepanel-workspace.test.ts`、`chromeAppServerWorkspace.test.ts` | 跨两个目录实际读写，取消选择、迟到确认、旧目录不符、运行中或未知时变更、并行会话及工作树既有流程 |
| C10 附件与媒体输入 | 文件、文档和图片及纯附件发送。沿用 dev 的最多 5 件附件、原始总大小 4 MiB、8 MiB WebSocket 入站约束、真实图片格式及模型能力判定。保留原附件名称与归属，切换会话清除不应带入的附件。参照 `chromeExtensionChatController.media.test.ts`、`chromeExtensionImage.test.ts`、`sidepanel-interactions.test.ts` | 用真实视觉模型验收原生图片及纯图文，超限、伪造 MIME、失效引用、切换会话。对照 GIF/PDF/Office 端到端可用边界，分开验证上传、模型可读取、展示和系统打开。用 DSH 原生附件引用补当前仅 UTF-8 / 部分图片路径，显式验证支持格式 |
| C11 命令与插件审批 | 保留模态、命令和目录、原因、允许/拒绝/取消及 dev 提供的会话或持久 App 选项。草稿保留，只有正确发送者拥有审批，观察者不能代答。确认前尚未关联原生 run 时暂扣。撤回、超时、停止、断线和切换关闭相应表单。参照 `sidepanel-approvals.test.ts`、`chromeAppServerApprovals.test.ts`、`chromeExtensionChatController.approvals.test.ts` | 真实原生命令与 App 授权。允许一次、拒绝、取消、迟到、重复、第二观察者、ACK 早晚顺序，确认后真的执行或被阻止 |
| C12 结构化问答 | 复用桌面向导与历史只读组件，选择、文本、跳过、秘密输入、每题结果及可证实的超时默认。暂停与恢复稳定，权限弹窗优先。保留 dev 的共享可见/答题规则并只结算一次。参照 `src/renderer/chrome/questions/`、`chromeAppServerQuestions.test.ts`、`chromeExtensionQuestions.test.ts` | 真实 `ask_user_question`，侧栏/桌面竞争、重连查询原问题、秘密清除、超时和撤回，历史无假活动控件 |
| C13 运行、停止及断线 | 同一原生输入和 run 的发送接纳、进行中、停止等待、确认完成、缺证据时的未知状态。面板关闭后可以重连查看，原生状态与历史对账。保留 dev 重试用户可见语义及取消等待中重试，未知派发不重复。参照 `protocol/lifecycle-errors.md`、`sidepanel-stream-dom.test.ts`、`chromeAppServerLiveProjection.test.ts` | 同文多轮、早终态/晚 ACK、迟到图片/交付件、发后断线、Host 与浏览器重启、Stop 早 ACK、旧运行或旧连接不能结束新轮，外部关闭只取消精确所属轮次 |

## 三、成熟的侧栏显示与浏览器实用功能

| 验收项 | 保留的行为与对照源 | 实测 |
| --- | --- | --- |
| C14 聊天排版、富内容及复制 | 复用侧栏 CSS/DOM。用户气泡自适应，助手阅读布局、Markdown、代码/表格独立横向滚动、安全链接、折叠段落、现有富内容与离线资源。最后答复复制、代码独立复制，回复页脚用原生真实模型和时间，有正确的键盘和反馈。参照 `sidepanel-markdown.test.ts`、`sidepanel-messages.test.ts`、`sidepanel-copy.test.ts`、`sidepanel-metadata.test.ts` | 四主题和窄栏截图对照，中文、长链接、代码、正在更新时复制与切换、非法 HTML 仍以文本处理 |
| C15 Thinking、Tool 与过程 | 保留 Thinking/Tool 过程摘要、展开所有/折叠所有、逐项展开、问答历史、已存在的压缩及进度卡呈现。工具标题优先真实 title，工具输入输出独立，缺终态、仅工具参数增量、失败和结束边界按 dev 渲染。实时与原生历史按来源身份归并，显示一次，最终正文持续可读。参照 `sidepanel-process-content.test.ts`、`sidepanel-activity.test.ts`、`sidepanel-stream-dom.test.ts`、`sidepanel-rich-content.test.ts` | 卡片外观、过程嵌套、受保护活动文案、部分取消、正在流更新时保留展开态和阅读位置、刷新后原历史一致 |
| C16 活动与阅读位置 | 阶段、耗时与计数来自真实状态。单行活动条、动画和系统关闭动画时的既有反馈、时间和光标行为。向上阅读暂停跟随，「返回最新消息」恢复，更新时保持阅读锚、工具内滚动、焦点和选中内容。参照 `sidepanel-activity.test.ts`、`sidepanel-stream-dom.test.ts` | 键盘、触摸、鼠标、快速流、失败与复用 DOM。新阶段到来时旧快照不能造成状态倒退 |
| C17 文件与交付 | 原生图片、延迟到达媒体、文件交付卡、真实文件类型图标、会话目录相对或允许的绝对路径、打开交付件和打开消息文件分路径。验证原生身份、工作区、许可载体和受限尺寸。参照 `chromeExtensionDelivery.test.ts`、`chromeExtensionImage.test.ts`、`chromeExtensionHistoryDisplay.test.ts` | 打开真实交付和普通文档路径，文件不可用、路径变化、大图刷新、只允许实际订阅的会话来源，终态前后展示一致 |
| C18 页面快照与授权 | 保留页面上下文界面和初始偏好。显式按发送时的绑定页/全局活动页采标题、URL、有授权时的选中文字和可见摘要。关闭、刷新、导航、切标签或权限失效时依法调整，不把旧文档内容夹到新消息。局部快照是当前轮次的不可信附加上下文；持久用户文本保留原文。运行中使用工具阅读网页遵循独立授权。参照 `sidepanel-browser.test.ts`、`desktop-browser-document.test.ts` | 普通页、受限页、无正文或超限页、全局切页和发送竞争。核对传给模型的原用户输入与页面附加内容分别保留 |
| C19 Chrome 页面操作 | 保留当前标签侧栏的临时访问和 dev 的同页共享授权路径。快照、读、点击、输入、选择、滚动、键盘、等待、同源导航、视口截图、新标签观察均按 dev 条件。保留精确引用、可访问控件名、筛选、报告实际结果、在允许条件下的回退与失败提示。禁止借用旧文档权限或把 Chrome 动作改派内置浏览器。浏览器关闭工具不影响普通聊天。参照 `chromium-browser-actions.cjs`、`desktop-browser-authority.test.ts`、`chromeExtensionRelay.test.ts` | 真实 Chrome 的普通和共享两条路径。表单、长页、遮罩、过期引用、导航、截图以原生图片交付、撤权、新标签独立授权。并回归桌面内置 ⇄ Chrome 目标切换、现有下载/文件交互和插件关闭 |

## 四、业务网页 SDK 与结果回传

| 验收项 | 保留的行为与对照源 | 实测 |
| --- | --- | --- |
| C20 公开接口及设置 | 组装产物提供独立 `chrome-assistant.js` 和本地示例。保留 `window.chromeAssistant.bind`、`update/unbind`、请求句柄 `read/cancel`、连接与队列、请求、状态、结果、待操作等回调，以及原有错误通知。保留网页模式与扩展的跟随网页/直接发送/打开草稿，精确站点列表及撤销。参照 `website-sdk.md`、`web-launch-bridge.test.ts`、`web-launch-connections.test.ts`、`web-connection-panel.test.ts` | 原接口示例首访、刷新再连、两站点不同 origin、HTTP 内网和非默认端口、设置修改仅影响后续，独立站点脚本脱网可加载。并存环境中旧站点脚本继续连 JustDo，替换为 DeepDesk 随包 SDK 后按精确来源重新授权且只连 DeepDesk |
| C21 首次授权、草稿和排队 | 真实顶层网页按钮和 Chrome 手势，首次精确站点来源授权与浏览器访问确认，首次任务仍手动发送。可展开、复制及编辑附加上下文，普通输入与附件存在时保护原草稿。同页连续点击各生成独立请求，界面按原定顺序处理并保留前一轮的运行与回传。参照 `website-launch.md`、`web-launch-panel.test.ts`、`web-launch-background.test.ts`、`chromeWebLaunchService.test.ts` | 用真实浏览器权限提示走首次同意/拒绝，连续真实点击、手动草稿、并发运行、清空、切换、关闭重开。自动事件和错误来源不能创建请求 |
| C22 回执、回传和隐私 | 完整验证 `draft/send × none/final`。保留已确认的实际发送文本规则，回传该请求首轮的授权正文和交付件描述，后续追问与其他会话不会带出。保留每窗口有界等待、有效期、撤销观察、取消与停止的区分。回执保存身份和状态，运行与投递分别表示，缺 ACK 时只读核对。参照 `protocol/webpage-launch.md`、`chromeWebLaunchResult.test.ts`、`web-launch-security.test.ts`、`web-launch-context.test.ts` | 真实权限与模型，收件原文档、允许/禁止回传、刷新/导航/页恢复/解绑、撤回与超时、篡改或过期的文档/请求、崩溃重启及断线后的明确状态。平台侧、扩展侧和网页侧三处核对 |
| C23 浏览器网站方法 | 迁移 `contracts/webLaunch.ts` 的 12 项方法和变更通知。保留 `chrome/webLaunch/sites/read`、`chrome/webLaunch/sites/write`、`chrome/webLaunch/sites/send-mode`、`chrome/webLaunch/prepare`、`chrome/webLaunch/revise`、`chrome/webLaunch/submit`、`chrome/webLaunch/read`、`chrome/webLaunch/cancel`、`chrome/webLaunch/stop`、`chrome/webLaunch/abandon`、`chrome/webLaunch/observations`、`chrome/webLaunch/revokeDocument` 相应范围和权限。公开错误维持过滤。参照 `chromeAppServerProtocol.ts`、`chromeWebLaunchValidation.test.ts`、`verify-webpage-launch.cjs` | 基于真实顶层页面与原始文档身份驱动方法。校验已接纳、未接纳、不可确认、已退出观察和已完成的区分。普通原生 app-server 连接不可调用这些扩展方法 |

## 五、协议和发布回归

| 验收项 | 保留的合同 | 实测 |
| --- | --- | --- |
| C24 公共方法与增强流 | dev 的 `initialize/initialized`、`model/list`，`thread/start`、`thread/resume`、`thread/list`、`thread/read`、`thread/loaded/list`、`thread/name/set`、`thread/turns/list`、`thread/items/list`、`thread/unsubscribe`、`turn/start`、`turn/interrupt` 及标准 Item/Turn、增量、审批回传。Chrome 保留 `params.chrome`、增强显示/活跃运行、`chrome/thread/updated` 和 `chrome/thread/stream`。读取本身不订阅；同一原生条目只绘制一次 | `appServerConnection.test.ts`、`chromeAppServerBinding.test.ts`、`chromeAppServerProjection.test.ts`；真实 Chrome 和 Codex 协议客户端同时查看和发送 |
| C25 Chrome 专有方法覆盖 | 核验 `chrome/composer/options`、`chrome/thread/image`、`chrome/thread/openDelivery`、`chrome/thread/openMessageFile`、`chrome/workspace/select`、`chrome/thread/workspace/set`、`chrome/questions/list`、`chrome/questions/respond`、`chrome/extension/pair`、`chrome/browser/action`、`chrome/browser/register`、`chrome/browser/claim`、`chrome/browser/release` 及 C23。保留 `chrome/thread/workspace/changed`、`chrome/questions/changed` 和 `chrome/webLaunch/changed` 通知。区分扩展向宿主的 register 与宿主向扩展的 action、claim、release。按已认证连接和原请求取回执 | `chromeAppServerProtocol.test.ts`、`chromeAppServerCompatibility.test.ts`、`chromeAppServerBinding.test.ts`、架构边界测试。逐方法有成功、非法来源、错会话及失效连接用例 |
| C26 性能与容量 | 采用现有上限和可证明的背压语义，Chrome 独立使用 32 MiB 出站单帧和 64 MiB 待发容量，对照通用协议的 8 MiB 出站单帧。持久记录保持唯一，流使用原生事件和有界重同步。Chrome 增强流、图片通知与状态受所属连接和订阅容量约束 | 慢消费者、多线程、多面板、批量展开长历史、20 MiB 量级的合法原生图片响应和超限失败。确定一次工具/会话事件只发布预期更新。重连后恢复且未出现待处理请求泄漏 |
| C27 构建和并存 | 便携入口、Native Messaging manifest、service worker、侧栏资源、离线构建适配、网页 SDK、示例和授权声明齐全。处理 Windows 安装与开发身份、JustDo 并行、禁止自动配对时仍可聊天、卸载只清理自身注册。在同一 Chrome profile 验收 JustDo 和 DeepDesk 的不同 ID，在隔离 profile 验收生产和开发的明确实例选择。用实际资源而非版本号判断齐备 | `prepare-chrome-extension*.test.ts`、`chrome-extension-native-host.test.ts`、`chromium-offline-smoke.cjs` 以及 DeepDesk `tests/browser/chrome-{native,extension,connector,cdp}.mjs`。先生成 Markdown、stream、问答三个共享模块，再组装产物并对照生成模块复现性。最后用真实安装包、真实 Chrome、本机模型、隔离 Profile 与普通无外部连接桌面运行 |

## 发布证据

基线已在 Windows 上用 dev 自带的隔离 SQLite 测试入口运行。扩展、Native Host、Chrome 宿主、app-server 与架构边界合计 78 个测试文件通过，1204 个用例通过，1 个非 Windows 专属标记路径用例按原条件跳过。

DeepDesk 在隔离 Chromium、Electron 与 DSH 上验证了普通侧栏聊天、授权页面快照、流式历史、结构化问答和停止。网站入口覆盖手动草稿和授权直发，各自验证回传正文或仅回执。运行中的 Chrome 会话可在桌面只读查看并收到原生完成事件。Windows 本机 Chrome 通过临时注册的 Native Messaging 别名启动实际助手进程，测试结束后删除本次注册。提供已组装的 JustDo 扩展路径 `HARNESS_TEST_JUSTDO_EXTENSION` 时，两份扩展在同一隔离 Chrome profile 加载并验证 DeepDesk 网页请求仍到达 DeepDesk。JustDo 的验证副本关闭 Native Messaging，正式安装的双宿主联调仍待验收。可重复的测试入口见[外部连接](../features/external-connections.md)。

切换桌面默认工作目录后，Chrome 在原生会话中继续对话，原 Host 的浏览器工具实际连接同一 Chrome 标签。用本机模型协议夹具发出的真实 HTTP 429 验证原轮次只提交一条原生用户消息。等待时停止后，即使超过服务商要求的等待时间也未发起下一次请求。

1. dev 对照测试通过后按原测试意图迁移，前端/协议测试用真实扩展产物，Host 用 DSH 原生工具及会话记录核验。不用替身协议响应代替通过原生命令审批或模型实际处理图片。
2. 离线扩展三条探针分别验证最终组装产物、实际页面动作及网站真实点击入口。使用 dev 的 `tests/plugins/chrome-assistant/chromium-offline-smoke.cjs`、`plugins/chrome-extensions/chrome-assistant/tests/chromium-browser-actions.cjs` 和 `scripts/verify-webpage-launch.cjs` 的对照行为。安装态复跑网站首次授权和四种请求组合。
3. 一个发布包必须同时通过 Chrome 对话、Chrome 工具、业务网页 SDK、桌面 Chrome 来源续聊、既有内置浏览器及只读外部会话。安装例要覆盖使用已保存加密模型凭据的无窗口 stdio、端口占用、断线、重启、卸载和旧产品共存。
4. 只记录实际已支持的 dev 能力边界。原来就未提供的右键提问、YouTube transcript、tab mention 或桌面专属互动卡维持原有提示，不拿计划中的能力计算完成度。
