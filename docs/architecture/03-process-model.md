# 进程模型、通信与请求生命周期

桌面可选业务使用独立 Native/Main/Browser 插件包；通用 SDK、可信代码审核、冷包变更和历史清理所有权见 [应用插件宿主](../plugins/sdk/app-plugin-runtime.md)。

本页按当前 preload、Main 注册入口和共享合约描述通信机制。接口常量及 payload 以 `src/shared/` 为准；这里解释为什么不同通道分开、请求如何结束、旧响应如何失效。

Main 处理器按能力归入 `ipc/app`、`cowork`、`openclaw`、`plugins`、`speech`、`security`、`providers` 和 `scheduledTask`。插件安装与管理、语音、权限和媒体模型配置由各自领域直接注册，不通过 OpenClaw 或 app 目录转发。目录归属不改变 preload 方法、IPC 字符串、处理器注册顺序或 Gateway 请求协议。

本页按“信任域 → 通道 → 请求寿命 → 各类资源 → 失败”的顺序阅读。产品流程见[Cowork](04-cowork-system.md)，用户可见操作见[功能索引](../features/README.md)。同一个资源即使在多个窗口展示，执行和删除 owner 仍保持唯一。

跨进程的助手档案与 MCP 公共输入、配置分别引用 `shared/agents/agents.ts` 和
`shared/plugins/mcp.ts` 的同一份类型。Renderer 桥接声明不从界面功能目录导入这些契约；
Main 可在公共类型之上保留自己的存储字段，不能借此扩大公共输入或替代入站验证。

会话复制和分支通道在 IPC 层归一化并验证输入后，调用 `main/cowork/sessions/` 的领域操作。
领域操作按每次调用取得当前 Store 与 Router，并在异步边界继续核验插件管理归属；
创建是否发出、是否收到原生响应及恢复判断保持请求局部，不由 IPC 响应或当前空闲状态推断成功。

## 1. 运行实体和信任范围

| 实体                          | 可访问资源                                  | 通信边界                                                                                     |
| ----------------------------- | ------------------------------------------- | -------------------------------------------------------------------------------------------- |
| 主 Renderer                   | React/Lit UI、浏览器 API、显式 preload 能力 | 不能直接访问 Node/Electron/SQLite                                                            |
| Browser guest                 | 外部网页及对应 profile partition            | 内置浏览器专用 preload；普通 URL embed 无 preload，均不获得 window.electron 或 Gateway token |
| 企业认证辅助进程（Windows）    | 固定 SPES 回环连接                           | Main 核验 Chromium TCP 所有者，经父子进程私有 IPC 交接套接字                                  |
| 图片预览窗口                  | 同 origin 的独立图片展示                    | 独立最小 preload、沙箱窗口与受限参数                                                         |
| Preload                       | contextBridge 与 Electron IPC               | 固定方法和可取消订阅                                                                         |
| Main                          | 文件、数据库、网络、子进程、窗口            | 校验来自所有客户端的输入                                                                     |
| Gateway（独立随包 Node）      | 原生执行与 transcript                       | 本地认证 RPC/event 和受控插件桥                                                              |
| Chrome 扩展                   | Side Panel、用户浏览器上下文                | Native Messaging 发现产品 app-server                                                         |
| CLI / ACP / app-server client | 当前用户与产品 profile                      | 默认可用的受认证本机桥；共用会话及精确 run 执行权威                                          |

主 Renderer、图片预览与工作区 HTML 分别由 `src/renderer/index.html`、`image-preview.html` 和 `workspace.html` 构建。开发由 Vite 提供，安装版由 Main 的本机只读静态宿主提供打包 `dist` 资源。外部 guest 始终是另一权限域，即使视觉上位于同一侧栏。

主窗口禁用浏览器原生 JavaScript 弹窗。需要用户确认的操作由 Renderer 在实际承载操作的窗口内展示确认框，收到确认后才调用原有操作入口。

### Preload 源码与独立入口

所有应用 preload 源码、桥接辅助模块及单元测试集中在 `src/main/preload/`。`index.ts` 是主应用入口，不是导入其余桥的聚合模块。

| 源码入口                  | 使用范围                                 |
| ------------------------- | ---------------------------------------- |
| `index.ts`                | 主 Renderer 与受控初始化窗口的应用桥     |
| `imagePreviewPreload.ts`  | 图片预览窗口的最小图片操作桥             |
| `mediaPlaybackPreload.ts` | 已授权工作区的媒体 prepare/release       |
| `browserGuestPreload.ts`  | 内置网页的受控检查、录制、凭据及缩放交互 |
| `widgetViewerPreload.ts`  | 固定 Widget 外壳的 viewer 桥             |
| `webpageEmbedPreload.ts`  | 固定托管网页外壳的 viewer 桥             |
| `repairModePreload.ts`    | 独立修复窗口的诊断、授权和重开桥         |

各入口分别构建为独立单文件；主入口在 Vite 中以 `preload` 显式命名，产物仍为 `dist-electron/preload.js`，其余保留各自基名及许可证 scope。Main 的窗口加载路径使用这些 Vite 产物，不加载 TypeScript 分模块输出。辅助模块与入口同目录，不改变各窗口的 context isolation、sandbox、CSP、会话或 frame 准入；普通外部网页和内部原生 sandbox 不继承应用桥。

### 安装版页面的本机静态宿主

页面宿主、生产加载生命周期和页面 CSP 由 `src/main/core/window/renderer/` 共同负责。
窗口 factory 只组合这一能力与原生窗口策略；该模块不接管浏览器 guest 或 Gateway 执行。

主窗口使用 `http://127.0.0.1:<随机端口>/index.html`，不再从 `file:` 加载。宿主只绑定 IPv4 loopback，校验精确 Host、请求来源及 GET/HEAD 方法；启动时建立固定入口和受限类型构建资源的只读清单。路径解码、真实路径、链接和文件版本均须通过校验，拒绝目录穿越、符号链接/目录联接、启动后新增或改变的资源。它不服务源码、凭据、工程文件或 IPC/RPC，也不向外部页面开放 CORS。

HTTP 响应携带生产 CSP、`no-store`、`nosniff` 与同源资源策略。脚本只允许自身资源、WASM 及可信打包入口的内联脚本哈希，不开放普通内联脚本或 `eval`；表单、插件对象和外部父页面嵌入被禁止。主窗口保留显式 preload、context isolation、sandbox、webSecurity，并关闭窗口及子 frame 的 Node 集成。导航和重定向只能进入当前宿主的主入口；应用 origin 的新窗口请求仅允许 Main 授予的精确工作区 URL 与 frameName，其他请求被拒绝。允许的外部 HTTP(S) 链接交给系统浏览器。

图片窗口只加载当前主窗口 origin 的 `/image-preview.html`，使用独立最小图片 preload，不继承完整 `window.electron`。同 origin 使主窗口创建的 Blob 图片可读；主窗口 origin 不可用时预览失败关闭，origin 改变时重建预览窗口。静态宿主在主窗口关闭、加载失败或 `before-quit` 时撤销导航准入、关闭连接并移除监听器；启动途中发生关闭也不会留下服务。

会话导出归 `main/cowork/sessionExport/`，IPC 适配器负责校验发送方、会话身份并选择保存位置。
导出模块读取固定来源的历史，JSON 与 HTML 使用各自的序列化器，复用私有暂存和原子发布。
Renderer 的格式弹窗和隔离页源码归 `features/cowork/sessionExport/`，共享层保留 `cowork:session:export` 请求与返回契约。
进度只返回发起导出的窗口和 frame。Preload 按本次请求标识转发进度，调用结束后清理订阅。结果以目标文件发布为准。

HTML 导出由 Main 读取目标会话的整轮终态回执。HTML 生成器按精确原生运行身份将可确认的回执关联到处理过程和答复，只写入状态及耗时文案。回执缺失、无法关联或过程标题已随长批次写出时使用中性标题。

HTML 附件由 Main 的导出模块读取。工作区链接只读取选定会话 `cwd` 下明确引用的普通文件，打开前后核对物理路径及文件身份。
原生托管交付复用带会话身份的 Gateway 下载，入站图片读取仅使用原生用户消息的媒体元数据。网页只写入随附文件的相对链接。
工具结果中仅含引用的图片按原生 artifact ID 和消息序号读取，并核对返回的会话、序号及媒体类型。
每次导出使用独立的附件文件夹。临时网页写完后，发布前核对原生历史和本次写入的附件，再原子替换目标网页。
失败时只清理仍属于本次导出的文件和空目录，保留保存途中放入的其他文件。
工作区身份校验作用于本地文件读取和含该工作区副本的发布。文件复制期间变化时丢弃该项暂存，网页保留附件标签。

HTML 会话导出需要绘制 Mermaid 或整理内嵌网页时，Main 按需打开同源 `/session-diagram.html` 沙箱窗口。
独立临时 session 仅允许加载该入口及其受管同源资源。渲染页没有 preload，按次接收图定义或待清理的 HTML。
隔离页将绘图结果的样式写入 SVG 表现属性，并重写图内 ID 和引用。Main 校验元素、属性和同图引用后将其内联到网页。
其余可展示的图使用 SVG 图片加载，渲染窗口随该笔导出结束而销毁。
Widget 预览使用与成功结果精确配对的历史调用源码。托管网页使用当前 Gateway 配置档案的 Canvas 租约读取可见助手消息引用的文档和同文档静态资源，复用桌面入口解析。无需建立显示挂载。
隔离页整理 HTML 和资源引用，保留原有页面结构和作者 CSS。Main 将文档写入无脚本沙箱 iframe。预览不可用时保留原有卡片。普通网页提供手动打开的链接。
导出网页通过 CSP 哈希许可固定的本地披露脚本，用于批量切换过程分组及测量和展开可折叠长文本。

应用插件的历史展示规则在另一实例中执行。Main 从已安装且获批的插件快照固定展示产物，
仅准入对应哈希的不可变 `presentation` 模块图。窗口逐批读取会话记录并只返回隐藏判定，
Main 在暂存前过滤 HTML 历史，发布前核对产物身份。JSON 导出沿用原生历史读取。

聊天托管音视频使用独立的 prepare/release IPC：仅当前主窗口及受管工作区窗口的主
frame 可申请随机 `localmedia://gateway/` 地址。工作区通过独立的 `mediaPlaybackPreload`
只取得 prepare/release 两个方法，不安装完整 `window.electron`；实际媒体请求与申请
来自同一目标窗口和 frame。

Main 的媒体 owner 持有原生会话、
固定 outgoing route、窗口/frame 和 Gateway process/lifecycle generation；defaultSession
唯一的窄媒体 WebRequest listener 验证每次请求的精确 owner/frame，原生浏览器 partition
继续由各自策略管理。流式响应通过 Main 内部 Gateway 认证读取原始字节，Renderer 仅
持有可撤销地址，不取得 token 或整个文件正文。

桌面主窗口的「另存附件」通过独立 IPC 核对主 frame 和 canonical outgoing route 的
会话参数。Main 限量读取 Gateway 原始字节，用户通过系统对话框选择目标后才写入；写入前
复核窗口和 Gateway 代次。工作区媒体 preload 保持 prepare/release 的权限范围。

生命周期、Range 与摘要复用规则见
[聊天渲染](15-chat-rendering.md)。

### 浏览器与非浏览器的代理范围

网页 embed 同样使用 `browserProxy` 的 session 配置队列及设置代次，默认系统代理。
普通 URL 使用无 preload 的顶层 webview，共享默认侧栏浏览器的站点存储；托管 ref 保留
独立内存 session、固定 shell/iframe 与认证静态转发。Main 单一 session policy owner
按精确 guest 分派准入；释放普通 URL 只关闭自身页面，不清共享登录、worker 或连接。

无法归属页面的 worker 遵循 profile 基线政策，不获得 mount、转发、工具或工作区权限。
网页代理准备可独立重试而不重建文档，详见[独立网页契约](../features/chat/webpage-embeds.md)。

产品配置为两类请求保留独立代理偏好。`proxy`（以及既有 `useSystemProxy` 标志）用于 Main、默认 Electron session 与 Gateway 进程环境，默认直连。`browserProxy` 用于应用持有的浏览器 guest sessions、桌面管理的原生 `web_fetch`，以及原生 Widget 和侧栏 Markdown 远程图片各自的专用内存 session，默认系统代理。专用会话不共享浏览器 profile 存储。浏览器模式与用户 Chrome 自身的网络配置独立于该偏好。

```mermaid
flowchart LR
  AP[非浏览器代理设置] --> Default[Main / 默认 session]
  AP --> Header[Gateway outbound-header 上游]
  BP[浏览器代理设置] --> Guest[内置浏览器 guest sessions]
  BP --> Widget[Widget 独立内存 session]
  BP --> Markdown[Markdown 远程图片独立内存 session]
  Gateway[Gateway] --> Inject[本地 Header 注入代理] --> Header
```

非浏览器代理变化先更新 Main、默认 session 与动态上游选择；当前 Gateway 子进程仍使用匹配的受控本地代理环境时无需重启，只有不可复用该启动环境时才走空闲完整重启。浏览器代理变化在独立队列中更新已登记的浏览器代理会话并关闭旧连接。新会话注册也使用该队列，避免快速切换时旧偏好覆盖新配置。默认 session、Main 代理状态和 Gateway 环境遵循非浏览器代理设置。自定义浏览器代理认证只取 `browserProxy` 中与挑战匹配的凭据。详见[浏览器设置](../features/browser/browser-settings-design.md)。

桌面 Gateway 的 `web_fetch` 通过现有父子进程私有 IPC 向 Main 查询每个 HTTP(S) 跳转的路由。Main 的专用内存 session 仅解析路由，目标校验、重定向、正文处理仍由 Gateway 持有。需要自定义代理认证或命中出站请求头策略的跳转，以及对应的受限直连，使用 Main 的单跳 GET 转发。转发不自动处理重定向，响应受原生抓取的大小和取消边界约束。

普通 Widget 的专用内存 session 继续通过浏览器代理队列装载原生 sandbox，不共享浏览器
存储或提供业务下载 IPC。非联网 pinned HTML 的当前身份与 ticket 由 Renderer 的认证
loader 核对，完整页面使用独立网页承载。具体边界见[交互式回答](../features/chat/interactive-answers.md)。

Windows 企业认证启用后，品牌主进程继续持有原有 WebContents、Session 和 Chromium 代理。Main 在正常启动取得单实例锁后为 SPES 回环连接建立监听，核验 TCP 连接属于当前 Chromium Network Service，再经私有父子进程 IPC 交给配置文件名的同版本 EXE。辅助进程只连接固定回环目标并透传字节。功能与验收边界见[企业自动登录](../features/browser/browser-settings-design.md#企业自动登录)。

## 2. 四类通道不能混用

```mermaid
flowchart LR
  Static[Main 只读 dist HTTP] -->|打包资源| UI
  Static --> Preview[图片 Renderer / 最小 preload]
  UI[桌面 Renderer] -->|invoke / event| P[Preload] --> M[Main]
  Chat[集中式聊天 client] <-->|loopback WS / HTTP| G[Gateway]
  M <-->|受认证 RPC / event| G
  Extension[Chrome Side Panel] -->|Native Messaging 发现| Host[独立 helper]
  Host --> Server[Main app-server]
  Extension <-->|专用 capability URL| Server
  Console[通用控制台 launcher] <-->|本机认证管道| M
```

### 产品命令与查询

`ipcRenderer.invoke`/`ipcMain.handle` 用于会话管理、设置、文件预览、插件和定时任务。handler 负责边界校验，service 负责业务并发和资源生命周期。返回可序列化数据，不返回 Error、数据库对象或完整凭据。

同一名称的“成功”必须明确阶段。例如会话创建成功可能仅意味着产品行存在；原生运行接收与执行完成仍有各自回执。接口不能把这几个阶段压成一个无说明的布尔值。

### 产品通知

Main 通过 webContents 事件通知会话变化、目标执行、审批、结果和更新状态。preload 为监听器返回 unsubscribe。通知可以丢失或重复，消费者重连后应查询权威状态，而不是假设收到过全部历史事件。

`extensions:changed` 在每个窗口的 preload 中共用一个底层 IPC 监听器，再分发给扩展卡片和页面，避免正常的多组件订阅触发 EventEmitter 监听器数量警告。首次订阅时注册，最后一个订阅释放时移除；各订阅独立取消，单个回调异常不阻断其余订阅。不缓存或重放通知，扩展清单仍由 Main/Gateway 查询提供。

账号入口通过 `auth` 的四个显式操作查询、登录、退出和重试服务同步，仅主窗口 main frame
可调用。Main 的 LoginService 持有账号操作队列与 SDK 取消身份；SDK 在 Main 确认身份后
返回凭据，产品原子写入登录文件，再 await 现有模型与 Header 生命周期入口。
Renderer 仅接收含 revision 的显示资料、闭合错误码、弹窗提交阶段和独立账号/同步状态，先订阅再读取快照，
不接收 token、Cookie 或 SDK 原始结果。

文件导入只恢复 local-credentials 显示，不门禁原有
模型启动；SDK 确认后才显示 signed-in。见[登录模板](../features/account/login-sdk-template.md)。

### 聊天数据

桌面聊天 wrapper 从 preload 取得 Main 管理的本地连接信息，集中式 GatewayClient/ChatController 消费原生事件和历史。分页历史还使用 Main history bridge，必要时走认证 loopback REST fallback。token 只用于受控聊天连接，不进入 Redux、导出或外部网页。

Gateway 的 Ed25519 连接身份通过既有 preload Store 读写 Main SQLite `kv` 的 `openclaw.gateway-renderer-device-identity.v1`，避免随机 HTTP 端口造成 `localStorage` 身份丢失。读取时核验已保存身份；无有效记录时生成并保存，存储失败时只维持当前 Renderer 的内存身份。该记录不是 transcript 缓存，也不交给 Widget iframe 或外部 guest。

桌面主聊天的 Thinking/Tool/Content 由集中式聊天 client 直接消费，Main 只处理该链路的生命周期、身份、审批和 Goal 等产品所需事件。Chrome 与外部 app-server 是独立入口：所属 Main adapter 可将认证原生流和按需历史投影成协议消息，但不建立持久正文或 Redux transcript 缓存。聊天 wire 校验与 Renderer timeline 的职责见[聊天渲染](15-chat-rendering.md)。

### 扩展与外部客户端

Chrome Side Panel 不取得 Gateway token。Native host 在开发版和安装版均只发现已运行的桌面进程，返回动态 app-server URL；实例未运行时提示手动启动，扩展不能启动或重启应用。Main 校验 capability、精确 Origin、path 和消息大小。初始化完成后只接受已实现的标准模型、线程、历史和轮次方法，以及浏览器模块明确注册的 `chrome/*` 扩展方法，不提供通配 Gateway RPC。

自动配对确认 Gateway 已运行后调用锁定 CLI 的本地 Gateway 唤醒入口，仅向扩展后台返回 relay pairing；不经过聊天 Controller，不将凭据交给桌面 Renderer 或写入发现文件／日志。协议详见[Chrome 接口](../plugins/chrome-extensions/chrome-assistant/protocol/README.md)。

Agent CLI launcher 通过当前用户管道提交白名单命令。Main 验证 token、frame、cwd、argv 与生命周期后，按 CLI、ACP 或 Codex app-server 协议进入同一会话与执行后端。只有 app-server 可传入可选 CODEX_HOME 标记目录；其他环境变量不转发。外部 CLI stdout 只返回约定可见结果，不透出运行凭据。它不复用 Chrome 的 URL capability。

stdio、通用本机 WebSocket 和 Chrome 入口共用每连接一实例的 `AppServerConnection`，不再分别实现 RPC dispatcher；两类 WebSocket 复用 `AppServerWebSocketServer` 的连接、帧和背压处理。Main 在完成传输认证后注入固定能力 binding；客户端握手不能提升能力。

通用协议目录只处理标准方法和领域无关的扩展注册。浏览器的额外方法／通知、配对和网页关联
错误脱敏全部位于浏览器模块，注册的扩展方法必须带 ID，不能覆盖标准方法。
通用引擎只传递适配器明确构造的公开 RPC 错误数据，不识别网页关联的错误码或文案键。

Chrome binding 仅访问扩展来源会话，断开撤销该 viewer 的订阅与审批交互，不取消其已发送或借用观察的原生执行；未结算 owner 保留以拒绝迟到授权。stdio 与通用 WebSocket 复用 CLI binding，限制外部线程归属，断开请求精确取消。通用服务固定监听 loopback，要求独立 Bearer 凭据且不接受网页 Origin；主 frame 可只读查询无凭据状态，复制时按需取当前生效配置。自动分配的端口可能随重启变化，显式端口或令牌变更生效后需重新复制；固定端口和持久令牌未变时，不能笼统认定重启使旧配置失效。公共协议关闭后丢弃迟到响应与通知，领域服务继续核对原生身份和整轮结算，不从连接状态推断结果。

双向审批请求属于当前连接，使用独立请求 ID，与客户端 RPC 响应分开匹配。原生 resolved、到期、撤回和断线都会终止等待；关闭先使响应失效，再进行所属领域清理，不等待用户交互阻塞连接结束。Chrome 发送前的短期 metadata token 只串行化本会话的准备，不能替代原生运行身份或结算。原生 ACK 前的 prepared approval owner 有界等待实际 run 身份，不能按审批内容或最新消息认领；详细选择和 scope 生命周期见[会话权限](../features/execution/openclaw-permission-management.md#app-server-客户端审批)。

见[能力与生命周期矩阵](../features/external-clients/app-server.md)。

## 3. 一次 IPC 请求必须有完整生命期

```mermaid
sequenceDiagram
  participant R as Renderer
  participant P as Preload
  participant H as Main handler
  participant S as Service / Gateway
  R->>P: 方法(payload, requestId)
  P->>H: invoke
  H->>H: 类型、范围、来源与权限校验
  H->>S: 领域操作
  alt 成功
    S-->>H: 约定结果 / 回执
    H-->>R: 可序列化响应
  else 取消、超时或销毁
    H->>S: 撤销等待及资源
    H-->>R: 明确失败或取消
  end
```

请求 ID、clientTurnId、原生 runId 有不同用途，不能相互替代。对有副作用的调用，取消等待也不必然撤销远端副作用；handler 必须知道原生是否已接收，再决定停止、查询或返回未知。

文件编辑 grant、PDF 读取和网络请求按调用者绑定；窗口销毁清理其资源。会话切换不应取消属于另一后台任务的原生执行，但应使旧 UI 请求结果失效。确认按钮或 modal 被卸载也不是审批允许。

## 4. Cowork 通道的关键契约

首轮 `cowork:session:start` 校验消息、助手切换设置及助手可用性、工作目录与 clientTurnId，等待配置和引擎准备后创建会话及运行绑定。`SessionStartIpc.Cancel` 可取消准入前等待；已经产生 session 时走停止；迟到取消必须匹配当前 turn，不能停止后续新运行。

后续直接发送仍需 Main 准备会话权限。run begin/bind/fail/unknown 等产品回执区别本地意图与原生接收，UI 不能从“invoke 已返回”推断模型完成。批量运行状态需合并原生主运行、子任务和 Goal 续跑阶段。

interaction response/replay 使用固定请求身份。`ask_user_question` 的待答状态由扩展维护，审批请求由原生机制拥有。Main 转接并验证，Renderer 展示、提交选择和恢复待处理交互。

## 5. 注册、订阅与重连

`main.ts` 先完成数据位置的轻量引导，正常路由才加载 `application.ts` 组合并注册 app/cowork/openclaw/scheduledTask 等 handler；preload 与 `src/renderer/types/electron.d.ts` 必须同步。IPC 兼容入口也只能允许白名单 channel，不能演变成任意 invoke。

订阅建立时捕获的 session、连接 generation 和请求代次必须参与响应准入。页面卸载移除 listener；Gateway 重启刷新连接与待处理交互；系统唤醒触发连接恢复。不会因为网络恢复而重放所有未完成写请求。

开发窗口跟随其 loopback Vite 服务：周期探测连续失败后进入正常退出，开发 URL 交接使旧探测结果失效。该行为不依赖终端父子进程关系，也不应影响安装版生命周期。

进入退出状态时立即隐藏窗口并销毁托盘，后台清理继续执行；迟到的显示回调不恢复界面。
Main 与开发启动器共享关闭监督预算，Gateway 关闭同一 child 的重复调用共享首次 deadline，
实际正常 close/exit 才证明退休。原生清理允许 330 秒，强制后观察 15 秒；超时、信号或
非零退出保留失败并阻止本进程重启 Gateway。Main 的启动资源、其他服务和 Gateway 分阶段
退休，阶段超时只允许继续尝试其他清理，不代表原任务已 join；迟到结果不能进入成功分支。

仅全部 owner 退休后关闭现存产品 Store，失败退出不继续安装更新。完整预算与开发监督边界见
[开发说明](../development.md)和[启动与升级](../features/app/startup-and-history-upgrade.md)。

### 应用快捷键

Main 使用已提交的应用配置处理原生网页输入和 Windows 系统快捷键。主窗口主 frame 通过收窄的 preload 接口读取状态、保存键位及开始或结束录制。配置仅保存当前定义的操作和键位格式。应用配置写入与注册更新使用同一串行提交路径，换键时保留旧注册直到新键与配置提交成功。录制期间只释放本服务持有的系统键位，失焦、窗口销毁或主文档更换时重新取得，退出清理时释放。

Main 只向当前主窗口发送已解析的操作，唤起主窗口由窗口生命周期处理。Renderer 应用外壳合并原生操作与主文档、独立工作区的键盘输入，按可见性、审批和导航条件调用既有入口。发送消息由输入框及其现有提交规则处理。参见[快捷键设置](../features/app/navigation-and-session-list.md#快捷键)。

## 6. 启动文档与数据准入

### 启动只读桥与路由

Renderer 启动先通过既有 store bridge 恢复有界界面偏好，完成后才导入 App/Redux。
这避免随机 HTTP origin 使主题和过滤设置在重启时失效；不同步浏览器完整 storage 或聊天正文。

普通窗口在每次文档 preload 执行时，通过 `window:appearance:get` 同步读取 Main 已打开 Store 中的
`mode` / `themeId`，形成只读 `initialization.appearance`；该读取只接受所属 WebContents 的主 frame，
销毁后移除监听。读取发生在既有偏好导入之后，reload 也取得最新值。入口 HTML 在首屏绘制前使用
该快照和现有主题 CSS，不读取 origin 的配置、不启动配置服务或网络工作。

首次临时窗口不发送该 IPC，
使用与产品一致的默认浅色；主题快照不包含模型配置、凭据或其他持久偏好，不新增存储记录。

Main 的 `startup/` 在打开产品 Store 前只读判定首次安装、已发布 JSONL 历史的迁移升级、
当前代际的正常升级和正常启动，先冻结路由。真实路由文档首次 preload 时通过窗口专属
`app:initialization:getEntryClock` 只读同步通道取得 Main 惰性设置的视觉时钟；只接受所属
WebContents 主 frame，销毁即撤销。临时窗口、主窗口与 reload 沿用同一值，总耗时起点独立保留。

路由判定前可显示无 preload、无用户数据读取能力的独立中性启动窗口；它只加载受校验的
本地单页，不参与 Store、配置或引擎准入。独立窗口交接 owner 在 Windows 对齐无边框窗口的
几何位置，后继 ready-to-show 后用 240ms 原生透明度淡入，旧窗口保持不透明直至退休；
退出、销毁或迟到的 ready 回调不能重新显示窗口，后台自启继续隐藏；用户已最小化的
启动窗口交给仍最小化的后继，不主动恢复到前台，并保留最大化状态；已主动显示的后继
以用户的新窗口状态为准，不由旧窗口覆盖。

无人操作的隐藏自启不通过最大化隐式显示窗口。
已有完成记录且原生版本相同的普通启动在详细数据分类前直接分流，不打开数据库做
预检、不扫描会话目录、不执行原生维护子进程；必要配置就绪后立即启动 Gateway，
本机集成服务与其并行准备。引擎实际就绪仍由受认证连接与当前进程代次确认。
普通启动的 Main `tasks` 仅投影数据、配置和本机集成的真实起止状态，Gateway 与 Renderer
继续各自报告就绪。

核心外壳 Ready 后可以加载工作区，本机集成的唯一后台 Promise
继续运行；普通启动的 Gate 在 App 和首个工作区就绪后即揭幕，不等待引擎与本机集成。
Renderer 通过共享只读订阅同时观察 Main 的准备 pending/failure 和引擎状态；只有当前
代次认证与执行权限均获 Main 确认后才允许发送。未知或尚在准备的请求立即拒绝，不排队。
引擎或可选集成的后台失败保留主页与领域提示，关键 Main/Renderer 初始化失败仍阻塞。

退出先等待该 owner
收尾，之后才关闭服务及 Store，不把异步任务超时当完成。
Renderer 不能凭展示标记改变路由。历史升级先做选择性备份与旧环境隔离，再准备当前环境；
在离线原生导入、身份校验、产品映射和历史身份投影完成之前，Gateway 及外部聊天入口不开放。
临时引导不查询运行管理器；初始化 IPC 由 Main 的 `startup/initialization` 拥有，原入口为薄转发。

详见[启动与历史升级](../features/app/startup-and-history-upgrade.md)。

历史工作目录选择使用显式 `initialization.selectHistoryWorkspace` bridge，Renderer 只提交产品会话 ID。
Main 只接受当前主窗口主 frame，校验确实为目录缺失的历史会话且没有运行或开放回执；
系统选择器返回后再次核对窗口、frame、会话原生身份、目录和运行状态，再更新为用户选中的现存目录。
切换窗口、开始运行或退出过程中不能提交迟到结果，也不会自动创建旧机器上的目录。

### Gateway 启动与数据边界

Gateway 启动由 Main 管理运行包准备、配置与进程生命周期。启动链不包含已撤回的旧原生 SQLite 代际迁移桥或其独立门禁。

原生数据库继续由 OpenClaw 管理。正常升级在 Gateway 停止且产品 Store 尚未打开时，调用目标版本的原生 owner 完成备份、维护和复验。可接纳的来源与目标 schema 由[原生数据库契约](../../src/main/startup/upgrade/nativeDatabaseContract.json)声明。维护子进程实际关闭数据库并退出后才能准入 Gateway。未知结果保留恢复阶段并重新检查。产品数据库初始化及已发布 JSONL 历史导入的独立流程见[数据存储](10-data-storage.md#2-初始化与兼容规则)。

热加载必须等待原生 applied／failed 回执，不能把 detected 当作成功。原生 coordinator 已接受的 deferred/coalesced 热重启保持其所有权，不竞争启动另一个进程。Windows 启动环境及两个 CJS 启动器都执行长编译缓存路径保护。

### Windows 首次启动初始化

安装器只把应用和运行资源写入安装目录，AppData 中只追加安装日志。用户数据目录准备、SQLite 打开、本地运行环境及 Gateway 启动属于 Main 的启动流程。

安装版在导入普通应用模块前，先于固定 AppData 引导根取得 singleton，重新读取数据 locator，并在 Electron ready 前设置活动 `userData/sessionData`。未完成迁移或坏定位进入隔离维护 profile，只加载受限维护页，不打开完整产品 Store 或 Gateway，不自动回到旧位置或建立空环境。确认迁移后复用正常退出监督，旧写入者和 Gateway 退出后进入离线迁移，核对目标并清理已确认的旧副本后再启动应用。离线迁移及恢复合同见[数据目录](../features/app/data-directory.md)。

Windows 启动先显示安装包内的独立启动文档。需要初始化时使用不持久化的引导窗口，避免用户目录不可用时先打开 Chromium profile。引导窗口与正常窗口都从应用拥有的随机本地 HTTP origin 读取安装目录的不可变 dist，保留静态资源校验、CSP 和页面导航限制。引导页面与真实目录、数据库准备并行，降级确认仍要求可用的引导页面及用户确认。真实目录创建及数据库打开成功后交接到正常窗口。Renderer 先订阅初始化事件再读取快照，在 Main 就绪前不启动配置和业务服务。正式窗口保持 UI 偏好先恢复、App/Redux 再导入的顺序。首次启动首页显示四个实际阶段的完成数，不估算耗时百分比。失败保留阶段、目录和原始错误，允许重启重试。

初始化窗口通过专用 preload 参数声明 `initialization.isTransientWindow` 只读上下文。其 UI 偏好只使用该不持久化 partition 的页面存储，不访问尚未打开的产品 Store，也不导入或写回持久化偏好。正常主窗口不携带此参数，仍在 App/Redux 导入前等待 Main 偏好快照；读取失败时保留未知基线保护，不能用初始化窗口的默认值覆盖已保存偏好。

`app:initialization:getState/changed/relaunch` 只提供产品初始化快照与失败后的重启入口，不启动 Gateway 或缓存会话。标记表示本地应用壳已初始化；标记写入失败仅记录日志。Python、默认项目目录、配置同步和 Gateway 的可恢复故障不阻止进入首页和设置，运行能力仍遵守原有配置/权限失败关闭规则。真实用户目录或 SQLite 无法使用时保留失败页；快照暂时读取失败后，可由后续有效事件恢复。

```mermaid
sequenceDiagram
  participant UI as 初始化首页
  participant Main as Main
  participant Data as 用户目录/SQLite
  participant Gateway as Gateway
  UI->>Main: 订阅进度并读取快照
  Main->>Data: 创建真实目录并打开数据库
  Main-->>UI: 用户数据已完成
  Main-->>UI: 本地环境与配置阶段
  Main->>Gateway: 尝试启动，失败记录并保留运行状态
  Main-->>UI: 完成，进入首页
```

主进程、初始化窗口和正常窗口的实际加载/预加载/Renderer 异常进入详细日志；普通消息与外部网页不纳入此窗口观察器。
Main 在用户日志目录尝试实际追加。当日日志无法写入时依次尝试三个编号文件，全部失败时保留控制台输出。
日志维护失败不阻断应用；失败页显示当前日志位置。

初始化失败快照的可选 `failure` 保留来源、发生时间、有界异常字段和 Main 的实际活动/日志路径。
Renderer 通过同一快照读取详情，不增加任意日志路径读取或启动 Gateway 的权限。界面模块异常在浏览器内
捕获；桥接或整页失效则由 Main 的窗口诊断弹出原生报错。主页面取消导航（ERR_ABORTED）及子 frame 加载
失败不弹出应用启动错误。错误展示和复制统一遮盖常见凭据。引擎诊断仍使用原主窗口主 frame 准入、
请求取消及精确故障身份检查，不另设启动专用采集通道。

## 7. 工作区文档与审阅

### 可分离的完整侧边栏

侧边栏从首次展示起就使用固定的 `workspace.html` 文档承载。主 Renderer
与工作区文档在开发和安装版均同 origin，安装版共享上述只读 HTTP 宿主。
静态请求仅允许工作区入口携带单个 UUID 格式的 `generation` 或 `surface` 参数，以及 Widget viewer
和独立网页 viewer 入口携带单个 UUID 格式的 `mount` 参数；其他入口或额外参数均拒绝。静态读取不授予
原生窗口能力，窗口创建仍须匹配 Main 的当前授予。

主 Renderer
通过 React portal 渲染完整工具区；该文档没有应用入口脚本、完整应用 preload 或
`window.electron`，只通过媒体最小 preload 提供当前文档的 prepare/release，
也不创建第二个 Redux store。其它源组件闭包仍调用主 Renderer
的显式 bridge。Main 用通用原生 `View` 组拥有整个侧边栏：工作区的 WebContentsView
与已固定的消息卡片载体是组内的并列子视图。

停靠时整组放入主窗口 contentView，
分离时将同一组移入普通 BrowserWindow；所有侧栏内容统一跟随该组，不按内容类型
另设主窗口表面。拆出和收回均不改变 portal 目标，不重建浏览器 guest、终端或编辑器。
Main 对已创建的 WebContents 显式设置后台调度策略，确保视图收回后动画帧继续执行。

主聊天中可固定的 MCP App 和 Widget 在首次 iframe、webview 或 AppBridge 创建之前，
先取得独立的同源被动 `workspace.html?surface=<UUID>` 载体。载体同样没有应用 preload、
独立 store 或 Gateway 连接；原组件和捕获的认证上下文仍由主 Renderer 所有。

每个载体有稳定的 WebContentsView 和裁切 View；消息与侧栏之间只改变原生父视图及
几何位置，不跨 Document 搬动 DOM、不重读原生视图或重建运行实例。裁切仅改变外层
可见矩形及内层偏移，不缩小原文档的逻辑视口。固定后的载体进入完整侧栏组，因而
消息、侧栏、独立窗口和返回停靠之间保留同一文档、输入、选择与本地运行状态。
没有原生载体 API 的浏览器环境继续采用同 Document 的稳定容器。

摘要需要覆盖原生 MCP App 时，源 Renderer 把原 React 面板 portal 到同类被动工作区文档，
Main 把同面板大小的原生视图放在主窗口的内容视图上层。该授予只允许主窗口目标，
关闭 webview 能力；位置和尺寸以源窗口的锚点与视口为准。原 App 继续在原载体渲染和接收输入，
其它原生内容按下鼠标时沿窗口桥通知摘要关闭。
消息 App 最大化时，Main 将展开的载体放到摘要上方；停靠侧栏最大化时提升整个侧栏组。
恢复原尺寸后，仍打开的摘要回到普通内容上方。阻塞式弹层继续拥有原有优先级。

```mermaid
flowchart LR
  Renderer[主 Renderer：React / Redux / bridge] -->|稳定 portal| Document[workspace.html：无应用 preload]
  Document --> View[固定工作区 WebContentsView]
  Renderer -->|首次挂载前准备| Carrier[消息卡片：固定无 preload 载体]
  View --> Group[完整侧栏 View 组]
  Carrier -->|固定到侧栏：原生父视图| Group
  Carrier -->|返回消息：原生父视图| MainWindow[主窗口 contentView]
  Group -->|停靠| MainWindow
  Group -->|分离| WorkspaceWindow[独立 BrowserWindow]
  Renderer -->|窗口 IPC / generation| Manager[Main：窗口与原生视图管理]
  Manager --> Group
  Manager --> Carrier
```

创建文档须匹配一次性授予的 URL、frameName 和当前 generation；frameName 包含
generation，同一存活文档重用名称，异常重建使用新名称，避免拿回正在销毁的旧文档。窗口打开的
override preferences 在 Chromium 创建 WebContents 之前清除继承的应用
preload。后续页面导航及新原生窗口被拒绝；未被消息交互接管的 `_blank` 外链
共用主窗口的 URL 安全规则，由系统浏览器打开。

聊天消息链接仍由源 Renderer
按打开偏好进入内置网页 Tab 或 Chrome，本地 HTML 保留会话路径上下文。
窗口 IPC 仅接受已登记主 Renderer 的
主框架，浏览器 guest 注册仍保留主 Renderer 的 operator 身份，只额外接受
该 operator 当前登记的精确 workspace host。浏览器 partition、固定 guest
preload、权限、PDF、下载及导航策略由原有 factory 同时应用到两种 host。

卡片载体使用独立的一次性精确 URL / frameName 授予；其展示回执 ID 只定位 Main 的
原生承载资源，与 App viewId、Widget docId、会话或工具调用身份分开。位置更新与释放
仅接受原主 Renderer 的主框架；侧栏目标还须匹配当前工作区 generation。载体不因此
成为浏览器 operator 或获得任意 IPC。卡片的原生准入、client、generation、sessionKey、
物理 sessionId 和权限继续由所属聊天验证，展示回执不能恢复失效授权或代替执行回执。

Main 仅保存窗口位置、generation、展示回执、父视图、裁切及显示状态，不接收工具正文、终端输出
或编辑草稿。源 Renderer 导航、reload 或进程丢失会撤销 generation、销毁
旧 host 并取消其 browser host 授权。关闭独立窗口先收回视图；主窗口收起
到托盘时隐藏独立窗口，恢复时重新显示；主窗口最小化不隐藏独立窗口。
窗口恢复选择相交面积最大的显示器，屏幕移除后使用最近的可用工作区。

两种窗口共用平台标题栏策略；独立窗口保持空标题，Windows 共用 Renderer
窗口按钮。按钮通过主框架和当前 generation 校验后的专用 IPC 操作当前独立
shell，窗口状态回传同一个 owner；不使用主窗口按钮的控制通道，也不向子文档
暴露 preload。外观配置更新同时应用原生背景与标题栏 overlay，Renderer 框架和
主题沿用主界面。标题栏框架始终保留工具树位置，不能因显示切换而重新挂载工具。

非预期的子文档销毁或渲染进程退出使用同一失效处理：撤销旧 host/generation，
只向仍可运行的源 Renderer 发出 Invalidated。Renderer 核对被撤销的 generation
后重新取得被动文档，恢复原先的分离状态；旧通知重放无效。Main 导航、重载和
退出的主动清理不触发这个恢复。真实进程丢失或文档销毁可能丢失页面未保存状态，
界面明确提示这一点；它与正常拆出、收回时保留同一文档的语义不同。

卡片载体自身失效时撤销该展示回执及交互，不因位置变化静默创建替代运行实例；
恢复须由用户明确重试并沿原有认证读取流程处理，不重放工具。单独重建工作区框架时，
仍存活的卡片载体先隐藏脱离旧组，待新 generation 的真实目标就绪后继续使用。

原生视图高于主文档的 CSS 层。主文档的阻塞弹窗明确标记并暂停停靠视图；
独立窗口使用后加入的顶层 modal dialog 引导用户返回主窗口，覆盖已有工具
展开对话框。非阻塞菜单仅在与停靠视图相交时暂时遮挡它，不锁定独立窗口。
通知和底部状态卡进入当前可见文档，宠物（包括悬浮模式）始终留在主窗口。
宠物节点、状态、位置和拖动范围始终由主文档拥有，不随侧边栏切换文档。

停靠原生视图会盖住主文档，因此在该视图中绘制同状态、主窗口坐标的局部投影，
指针输入转换回主窗口坐标；收起、遮挡或分离时移除投影，不移动原宠物节点。
独立窗口的阻塞提示也保留该窗口的控制按钮。系统音频授权仍由源主框架
发起，并限定到本次选择的主框架或精确 workspace 框架，不能授权任意页面。

### 工作区审阅 IPC

IPC 入口只在原有窗口来源检查通过后调用 `main/cowork/review/sessionReviewService.ts`。
服务持有差异读取与文件授权逻辑，通过实时 session/runtime 访问器核验身份；系统
编辑器选择作为显式能力由入口注入，文件校验与最终身份复核完成后才调用。

审查标签标识和聊天触发的打开事件只属于 Renderer，分别由 Cowork `review/` 与聊天库
`components/timeline/review-navigation.ts` 维护；`shared/cowork/sessionReview.ts` 保留
IPC、差异数据和文件动作契约，不承担界面导航。

`cowork:sessionReview:load` 和 `cowork:sessionReview:file` 由主窗口 preload 的
`cowork.review` 暴露。Renderer 仅提交产品 session ID、比较范围、可选 commit
及文件相对路径/动作，不提交原生 key、repo root 或任意 Git 命令。

Main 校验来源为窗口、产品会话存在、参数合法后，由 Runtime Adapter 解析
受管原生 key；`sessions.describe` 在 Diff 前后核对 instance，客户端或会话映射
变化即失败。读取直接调用原生 `sessions.diff`，沿用原生会话基线过滤和比较范围；
Main 不执行 Git、不采集或存储 Git 快照。

文件动作重新读取差异验证文件归属，拒绝删除文件、缺失远程 root、绝对路径、
越界、Git 元数据和 Windows ADS 路径。对仓库 root、产品 cwd、目标 realpath
做包含关系校验，防止链接/目录联接逃逸；完成路径解析后再核对原生 instance。
文件打开仅允许单链接的普通文件，避免通过硬链接绕过原生 Diff 的内容保护。
预览/Files 只返回核验过的路径，编辑器动作在 Main 调用现有 Windows 系统
Open With 选择器。Renderer 不把原生远程路径交给本机 shell。

## 8. Browser guest 是单独的资源边界

Main 在 will-attach-webview 中为内置浏览器覆盖固定 preload；普通 URL embed 不安装 preload，托管 ref 仅在固定 shell 使用最小桥。各类 guest 强制 sandbox、context isolation、无 Node 和合法导航。tab 注册同时验证主窗口归属、webContents 类型、profile partition 与存储路径，不能只相信 Renderer 提交的数字 ID。

普通人工点击由 Chromium 直接处理；Agent 操作通过 browser-control 的受控插件事件到 Main，再定位真实 guest。同一 guest 命令串行。截图、DOM、页面文本是外部不可信输入；文件上传和下载输出还要经过任务工作区校验。

Tab 图标同样属于对应 guest 的网络边界。Main 从原生 favicon 事件选择候选，在该 guest session 中按浏览器代理、Cookie 与资源保护读取受限图片，经单向 `browser:panelFaviconUpdated` 事件发送 data URL；Renderer 按 guest ID 和当前页面匹配，只负责展示及解码失败回退。主文档导航与 guest 销毁取消旧读取，主界面默认 session 不再重新请求网站图标。详细限制见[浏览器设计](../features/browser/browser-settings-design.md)。

最近访问由 Main 保存并复用历史记录对应的已加载图标图片；`browser:loadHistoryFavicon` 只允许主窗口主 frame 按已存在页面读取，缺图时通过默认浏览器 partition 补取，不开放任意 Renderer URL 读取。列表元数据与单张图片分开返回，避免历史列表批量携带图片正文。图片与历史记录一起删除，缓存清理则仅清空图片。字段与初始化规则见[数据存储](10-data-storage.md)。

用户标注、操作演示与 Agent 控制存在互斥 lease。操作步骤、输入和截图走 guest → Renderer。Main 在录制 lease 下从已登记的活动 guest 被动观察网络事件，只在停止时向受信主 frame 返回有界明细。暂停、切页与停止按区间截止，窗口导航、崩溃和销毁释放资源。字段及覆盖范围见[操作演示](../features/browser/browser-operation-recording.md)。

HTTP 登录请求、媒体权限、PDF 读取各有独立超时和销毁语义，不能共用一个页面全局授权布尔值。详细 guest 行为在[浏览器设计](../features/browser/browser-settings-design.md)，不再散放到通用 IPC 清单。

网页表单密码通过已登记侧栏 guest 的专用 IPC 进入 Main。Main 验证顶层文档来源，负责保存确认和加密；侧栏只收到填充提示的临时标识，用户确认后密码直接返回仍匹配原表单的 guest preload。

### 原生子任务查询与精确操作

Renderer 通过显式 preload 方法 `listSubTaskChildren(sessionId, parentTaskId?, cursor?)` 和 `controlSubTask(sessionId, taskId, action)` 访问子任务。shared 合约只开放 `cancel`；Main 调用 `sessions.abort({ key, clearQueued: true })`，不提供任意 Gateway 方法转发。OpenClaw v2026.9.8 移除了任务账本 RPC 与结果重新投递/忽略操作，因此产品同步移除这两个操作入口，不重建旧任务账本。

Main 先检查产品会话仍存在，再用 `sessions.describe` 读取精确原生 session key。子任务产品 ID 就是该 key，`spawnedBy` 表示原生执行控制归属；`parentSessionKey` 仅为导航关系，不能用于授权。嵌套任务最多逐级核对 64 层控制归属，并拒绝循环、跨产品会话、缺失节点或已删除会话。Renderer 提交的 ID、显示名称及 session key 不能单独充当归属证明。

子树读取使用 `sessions.list({ archived: 'all', limit: 50, offset })`，按返回行的 `spawnedBy` 精确筛选当前层；原生请求的 spawnedBy 过滤依赖有保留期限的控制关系，不能用于完整历史发现。游标绑定当前根集合，不匹配的原生页面可继续跳读，直到找到成员或读取结束。分页不前进、缺少继续偏移量或归属验证失败按错误返回，不伪装为空列表。取消只接受原生明确的 aborted/no-active-run 回执；超时不自动重发。

UI 在后续操作前重新核对精确子会话状态，取消 ACK 不补造执行结论。执行、完成通知与持久化仍由 OpenClaw 管理，不新增 SQLite 任务或 transcript 缓存。

### 人工介入与停止确认

主窗口通过显式 `browser:intervention` IPC 请求 begin/read/confirmStop/resume/complete。Main 校验主 frame 和窗口所有权，首次介入要求真实注册 guest；既有介入绑定窗口，网页关闭后仍允许原窗口恢复。原窗口销毁后，只有持有同会话真实 guest 的新可信窗口可接管。BrowserAgentBridge 的会话级介入状态阻止新 browser 调用；取消信号与实际操作结束分别跟踪。

Renderer 复用任务停止与运行状态核对，不能仅凭取消 RPC 返回开放人工输入。介入 token 限制重复或过期的继续请求，状态保留于 Main 内存，Renderer 重载不会自动释放。没有 SQLite 迁移或消息缓存。真实网页和会话回执仍由既有系统负责。

停止回执与运行状态更新可以先后到达。Renderer 在介入 `stopping` 且 `stopConfirmed=false` 时每两秒复查会话及子任务的权威运行状态，并等待待发送任务取消完成；确认空闲后以原 token 补交停止确认。Main 分别保留停止确认和原始浏览器动作收尾状态，后者未完成时继续阻止人工交互。面板重新打开会恢复核对，过期异步结果不能更新新介入，不自动重发停止或继续请求。

## 9. 共享终端 IPC

终端面板的 xterm 仍由 Renderer 渲染；`terminal:create/write/resize/close`
通过 preload 调用 Main 的受限终端服务。Main 只保存标签、窗口所有权、原生
PTY ID、连接身份和输出偏移，不再创建或持有 node-pty 进程。OpenClaw Gateway
统一拥有终端进程、输出环形缓冲区和助手共享权限。

```mermaid
flowchart LR
  UI[终端面板 xterm] --> IPC[Preload / Main 终端服务]
  IPC -->|terminal.open/input/resize/close| G[Gateway 原生终端管理器]
  G -->|terminal.data/exit| IPC
  IPC --> UI
  Tool[助手 terminal 工具] --> G
  G --> PTY[原生 Shell / PTY]
```

聊天中创建终端时，Renderer 仅提供产品会话 ID；Main 从产品会话读取工程目录
和助手身份，准备原生会话并将 canonical sessionKey 传给 `terminal.open`。
绑定由 Gateway 核对原生 session ID，助手的 `terminal.list/read/input` 使用同一
PTY。首页终端显式使用 `main` 助手的启动策略，避免多助手配置的身份歧义，
但仍归属操作连接，不创建聊天；首页已有终端随工作区延续时保留该
归属，进入聊天后新建的终端才共享给该聊天的助手。切换聊天或助手不会转移
既有终端归属。用户输入走 operator RPC，助手输入仍走原生执行策略和审批。

Gateway 连接替换后，只通过 `terminal.attach` 接回仍存活的已知 PTY，重播原生缓冲区；
输出偏移用于去重和发现缺口，补齐期间的并发输出使用有界临时队列。Renderer
重绘历史输出期间抑制 xterm 的自动输入，避免重新回答历史控制查询。终端或
Gateway 进程丢失时显示本地化提示，不创建替代进程，不自动重发未知结果的
输入。标签关闭、窗口销毁和创建途中取消结束对应的原生 PTY；暂时断线时保留
关闭意图，接回同一 PTY 后完成关闭。Main 不保存终端输出到 SQLite。

创建回复前的事件队列溢出时，首次显示也通过原生 `terminal.attach` 获取权威快照，
避免没有后续输出可暴露缺口时遗漏唯一输出或退出状态。旧连接迟到的请求失败不能
覆盖新连接的恢复状态。标签卸载在保留 StrictMode 的一任务延迟后立即取消创建；
已有原生 PTY 的关闭超时保留其身份和关闭意图，不将未知结果视为进程已结束。

原生 Gateway 仍控制断线时的进程保留：尚未交互/采用的聊天终端可能被清理，
首页终端受原生 detachedSessionTimeoutSeconds 配置约束；Gateway 重启会结束全部
PTY。附着失败会提示终端不可用，需要用户新开标签，不会自动创建替代终端。

当前原生接口缺少指定工程目录/PowerShell 参数和明确结束已共享 PTY的能力，
由当前版本的[共享终端补丁](../../scripts/patches/v2026.12.10/020-shared-terminal-launch.cjs)补齐 operator.admin 的 launch 和 terminate 参数。沙箱全隔离
会话仍由原生终端策略拒绝，不通过主进程另建宿主终端绕过它。构建契约见
[运行时补丁总账](../../scripts/patches/v2026.12.10/README.md)。

新操作终端的欢迎句由 Main 转发给桌面界面时生成，使用应用语言和
`package.json.productName`。只有从原生偏移零开始且包含完整 OpenClaw 欢迎块的输出
会替换为简洁的欢迎句。首个实时帧和 `terminal.attach` 回放都使用这一显示规则，
保留相邻的 Shell 输出、主题色和换行。原生 Gateway 按原始内容和偏移管理缓冲区。

Gateway 未就绪时，工作区侧栏的「终端」和终端快捷键打开独立的系统终端。
Main 通过 `openclaw:engine:openTerminal` 为该终端配置随包 OpenClaw CLI、当前数据目录和配置路径。
准备命令时只读取现有的 Gateway 端口和令牌。系统终端由用户操作，独立于聊天会话。
手动维护步骤见[修复模式](../features/app/repair-mode.md#从侧栏打开终端)。

### 多个终端的选择歧义

状态：已知限制，待处理。

同一聊天可以拥有多个共享终端。OpenClaw 原生 `terminal` 工具不能创建终端；
它通过 `action=list` 返回当前原生会话所属、仍存活的终端，按创建时间升序排列，
随后以明确的原生 `sessionId` 执行 read/input/resize/close。列表顺序不代表默认
操作对象，也不会自动选择最新终端或当前可见标签。其他聊天和首页连接所属的
终端不在该聊天助手的列表中。

当前接入沿用原生机制：列表包含终端 ID、目录、Shell、创建时间等信息，助手
可以读取输出辅助判断；侧边栏的标签名称和选中状态没有传给助手。原生 Control UI
同样只在界面中保存标签选择。因此，多个终端使用相同目录和 Shell 时，用户说
“操作当前选中的终端”或“操作终端 2”，助手无法可靠地将其对应到具体 PTY。

后续需要建立用户可见标签与原生终端 ID 的明确关联，并在用户指定终端或发送
相关请求时携带选定对象。具体交互和协议尚未实现；设计需明确选择的捕获时点，
在执行前核对原生会话与终端归属，标签关闭或会话变化后提示重新选择，避免
将原目标静默替换为另一终端。继续保留原生会话隔离与输入审批。

## 10. 插件业务的进程边界

Team/Workflow 的 Browser 通过通用 App SDK 调用所属 Main 命令，Main 再经绑定当前 Native 注册收据的请求桥调用原生业务方法。Core preload 不提供专属 `teamDiscussion` 或 Workflow API。宿主校验产物、epoch、窗口及调用权限；业务身份、队列和数据事务由插件核验。Renderer 卸载撤销视图与订阅，不能推断后台执行结束。详见[应用插件宿主](../plugins/sdk/app-plugin-runtime.md)与[Agent Team](../plugins/extensions/agent-team/guide.md)。

## 11. 错误要保留可操作的区别

| 错误             | 通信层结果           | 消费方处理                             |
| ---------------- | -------------------- | -------------------------------------- |
| payload 不合法   | 拒绝，领域操作不开始 | 修正输入，不重试原样请求               |
| 引擎未就绪       | 状态/错误随响应返回  | 展示配置或启动问题                     |
| 明确原生拒绝     | failed               | 展示拒绝原因                           |
| 超时且可能已接收 | unknown 或查询结果   | 不盲目再次发送                         |
| 旧请求结果       | 丢弃 UI 更新         | 不覆盖当前会话                         |
| 审批过期/已解决  | 审批交互结束         | 关闭交互，不推断执行终态或提交默认允许 |
| 窗口销毁         | 撤销该窗口交互与资源 | 后台执行按其任务生命周期处理           |

## 12. 新增能力如何检查

先在 shared 定义 channel、请求和返回契约；Main 边界验证并调用领域服务；preload 暴露最小方法；Renderer 声明与消费方同步；最后覆盖不合法参数、取消、销毁、迟到响应和重复请求。

高风险接口还要验证来源身份和资源归属。不能只给 TypeScript interface 加字段就认定运行时边界成立。已有测试可从 `ipc/cowork/sessionExecution`、`ipc/app`、browser server 和聊天 controller 的领域测试开始定位。
