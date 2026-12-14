# 浏览器共存与同页宿主迁移（候选设计）

**零新增、零调整 OpenClaw patch 是硬约束。** 设置页的默认浏览器、单一 `browser`
工具和 Chrome 按轮路由已接入，现行行为见[浏览器设置](../features/browser/browser-settings-design.md)。
本文保留统一同页宿主和后续 Chrome 能力的候选设计。

内置前后台执行已有实现，当前契约和验证限制见[浏览器设置](../features/browser/browser-settings-design.md#内置浏览器的前台与后台执行)
与[定时任务](../architecture/08-scheduled-tasks.md#定时任务的浏览器选择)。前台 webview 与后台离屏
BrowserWindow 继续承载实际页面，同一 WCV 的前后台迁移仍待实施。

## 阅读与决策入口

本计划分成两层：本页说明交付范围、现状差异、验证门槛与回退；
[候选技术设计](browser-runtime-design.md)说明工具权限、页面宿主和精确资源协议。
两篇都属于未实施方案，不能代替现行功能文档。

| 要回答的问题                     | 阅读入口                                                                                                              |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| 为什么改、保留哪些能力           | 下方“决策与目标”及“与当前实现的差异”                                                                                  |
| 怎样在对话中指定 Chrome          | [路由决策与提示词](browser-runtime-design.md#产品场景和路由规则)                                                        |
| 设置页有哪些连接状态             | [设置页与任务反馈](#设置页与任务反馈)                                                                                  |
| 下一步先证明什么                 | “分阶段实施与验证门槛”；先做 G0–G5，再切换能力                                                                        |
| 怎样沿用现有浏览器权限           | [工具门面与权限](browser-runtime-design.md#工具门面原生服务与权限)                                                    |
| 怎样保证同页前后台、停止后再接管 | [页面宿主](browser-runtime-design.md#main-owned-页面宿主)与[人工接管](browser-runtime-design.md#查看人工接管与继续)   |
| Chrome 能否安全调用公开 RPC      | [Chrome 调用](browser-runtime-design.md#chrome-调用公开-sdk-与窄动作适配)；原始调用者、signal 和真实 drain 必须可证明 |

尚待 POC 决定的参数包括 carrier 类型、后台 scope/内存上限、viewport 和资源 TTL。
文中的建议值不作为已批准的默认配置；任何门槛失败都不能通过新增原生 patch 或自动降级绕过。

## 决策与目标

由应用浏览器插件统一提供 `browser`。Chrome 扩展的桌面 relay 独立运行。

1. 普通桌面对话与定时任务使用相同的浏览器选择规则。定时任务选中内置浏览器时使用无头模式。用户通过自然语言指定 Chrome 时，宿主优先使用已连接的扩展，未检测到连接时可使用日常 Chrome。扩展侧栏始终按当前轮授权的 Chrome 标签操作。
2. 模型使用 `browser`，可在首次用页动作声明 Chrome 意图。宿主结合连接状态和授权选后端。UI 显示「浏览器」，`@Chrome` 显式选页仍是候选。
3. Gateway 由应用浏览器插件注册工具，沿用现有原生权限。桌面 Chrome 扩展沿用随包独立 relay，侧栏页使用 Chrome 提供的当页访问能力。
4. 内置分支复用当前 BrowserAgentBridge 和真实页面能力。Chrome 通过扩展授权的标签或随包 Chrome DevTools MCP 执行。用 WCV 统一前后台宿主、以及经公开 `browser.request` 扩展原生操作覆盖仍是候选。
5. Chrome 扩展继续当前 Main backend 的产品发送、会话和私有上下文链路，控制绑定由应用核验。无需为了调用原生模型工具引入 copilot 发送或改 014。
6. 不引入第二 Gateway、第二 Agent loop、另一份 transcript、Chrome 窗口嵌入或首次使用公网下载。

后续扩大 Chrome 动作覆盖时需重新验证原调用权限和动作排空。

侧栏用户操作保持现有的真实页面、地址栏、标签、登录、下载、录制标注、介入和分离窗口。工具名继续使用 `browser`，已有自定义权限名单继续生效。

### 后续完整方案的交付范围

- 桌面聊天的内置浏览器保持真实网页、历史、登录、下载、PDF、查找、标注、录制、人工介入和侧栏分离能力。
- 符合[定时任务后台执行范围](../architecture/08-scheduled-tasks.md#定时任务的浏览器选择)的助手任务按普通桌面对话的规则选择浏览器。内置分支使用无头模式，迁移校验须覆盖原生任务权限与实际 driver。
- 正在运行的后台页面可在侧栏只读查看；需要操作时先停止并取得精确终态，再人工接管。
- Chrome 扩展会话只操作本轮授权并核验的标签。定时任务使用独立授权。

## 设置页与任务反馈

设置页用于管理连接。任务目标由对话中的意图或输入框选页决定，连接状态变化只影响新准入。
界面沿用现有 `BrowserSettingsTab` 的独立卡片、灰底分区标题、小型描边按钮和主题变量。
Chrome 卡片仍位于顶部，消息链接和内置浏览器设置继续使用现有行式控件。

| 页面分区 | 内容 |
| --- | --- |
| Chrome 连接 | 按实际状态展示一个主操作。详情列出侧栏连接、自动化 relay、标签共享范围，提供安装或更新入口，版本标为「随包扩展版本」 |
| 默认浏览器 | 在内置浏览器和 Chrome 中选一个默认值，明确指定时按对话中的意图 |
| 点击消息链接 | 保留普通消息链接和 HTML 链接各自的打开偏好 |
| 内置浏览器 | 保留搜索、代理、标签页上限、历史和下载设置 |

| Chrome 状态 | 设置可见文案 | 主要操作 |
| --- | --- | --- |
| 无法确认扩展是否安装 | 未检测到扩展连接 | 「测试连接」，同时提供「安装或更新」和「我未使用扩展」 |
| 已知扩展离线或认证过期 | 扩展未连接 | 「在 Chrome 中重新连接」 |
| 当前 relay 已连接，零共享标签 | 已连接 · 未共享标签 | 「在 Chrome 中共享标签」 |
| 当前 relay 已连接，有共享标签 | 已连接 · 可选已共享标签 | 「管理共享标签」 |
| 明确未使用扩展，日常 Chrome 可用 | 使用日常 Chrome | 「测试并授权」 |
| 当前构建的日常 Chrome 校验失败 | 日常 Chrome 暂不可用 | 展开具体诊断。用户仍可安装或连接扩展 |
| 本机没有检测到 Google Chrome | 未检测到 Google Chrome | 展示安装入口，普通网页任务继续用内置 |

打开设置只读状态。「测试连接」刷新证据；触发 Chrome 调试授权用单独的主动操作。断线重连复用现有
扩展入口。查看到「全部标签」时按实际状态展示；首次自动连接拟默认「所选标签」。无论 relay 分享几个，
一次任务的网页操作都限于已授权且绑定到本轮的标签。

用户指定 Chrome、选中了标签或需要完成连接时，在对话中展示目标和恢复操作，例如「Chrome · 需要共享标签」。
连接恢复后只准备尚未提交的动作，已发出且结果未知的操作保留回执。

### “后台”和“无头”的边界

| 方案                     | 能否不显示窗口        | 是否仍排版、执行脚本和绘制         | 同一页面直接放回侧栏                 | 本期选择                            |
| ------------------------ | --------------------- | ---------------------------------- | ------------------------------------ | ----------------------------------- |
| Main WCV + 隐藏 carrier  | 可以，待 Windows 实测 | 需要；根据页面和截图发生绘制       | 拟通过移动同一个 View 实现           | 首选                                |
| Electron offscreen       | 可以                  | 需要，输出位图或 GPU 纹理          | 不是仅切换一个显示开关，需另行验证   | 不作为前提                          |
| 独立 Chromium headless   | 可以                  | 仍需要 DOM/layout/JS，截图也要绘制 | 不能直接变成应用 WCV；需另做可视接管 | POC 失败后的独立备选                |
| CSS 隐藏现有 `<webview>` | 可以隐藏 UI           | guest 可能继续工作                 | 页面已在 UI 中                       | 不能解决创建与生命周期依赖 Renderer |

Electron 的 offscreen 文档描述的是绘制输出方式，不能据此推导“没有渲染”。本方案对用户展示“后台内置浏览器”，内部状态保留准确宿主信息，不把 `show:false` 伪装为 Chromium `headless:true`。[Electron offscreen](https://www.electronjs.org/docs/latest/tutorial/offscreen-rendering)

## 与当前实现的差异

现行能力由[浏览器设置](../features/browser/browser-settings-design.md)维护，以下仅保留迁移差异：

- 后续 Chrome 动作扩展需独立验证调用身份、取消和排空。
- 前台仍由 `BrowserPanel.tsx` 的 webview 管理，后台为 `backgroundBrowserHost.ts` 的离屏 BrowserWindow；统一 WCV、同实例展示与接管仍待实现。工作区已有 WCV 只承载侧栏壳，不代表真实网页已迁移。
- exact-run/toolCall、v2 live guard、prepare/commit/取消撤权和[定时任务浏览器准入](../architecture/08-scheduled-tasks.md#定时任务的浏览器选择)已经实现（`browserRunAdmission.ts`、`embeddedBrowserGatewayBridge.ts`）。剩余是迁移后的通道、身份、未知回执与 Chrome 分支证明，不重建旧桥。

统一页面 registry 和 presentation lease 仍是候选设计。
全运行终态、ACK、final 与 idle 的边界继续遵循[引擎](../architecture/05-agent-engine.md)；只读任务不因迁移自动获得浏览器权限。

## 分阶段实施与验证门槛

现有内置后台实现不等于未来统一门面通过验收。以下门槛专门覆盖剩余差异；失败只能改应用适配或缩小已验证范围，不能悄悄新增原生 patch。
网页任务路由和设置页可以沿用当前内置页面宿主验证。G1、G2 专用于统一 WCV 与同页接管。

| 阶段      | 交付                            | 放行条件                                                                                                                                                          |
| --------- | ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P0-A / G0 | 现有准入与命令协议              | 复用精确执行及 prepare/commit，验证通道范围、代次、未知回执查询及迟到提交 |
| P0-B / G1 | Windows 统一 WCV 隐藏宿主 POC   | 对照现有后台 BrowserWindow，复核无焦点中文输入、快捷键、iframe、canvas、文件、截图及锁屏/睡眠行为                                                                 |
| P0-C / G2 | 同实例侧栏与 overlay            | WCV/表单/history 保留，DPI/viewport 正确，不穿透、不盖审批，崩溃/陈旧 bounds 安全                                                                                 |
| P0-D / G3 | 后续 Chrome 操作能力            | 独立证明操作目标、现有权限、取消和真实排空 |
| P0-E / G4 | 扩展现有 backend 上下文回归     | 当前 014 字节不变，24k 边界/并发/关闭采集/停止/迟到响应与历史正确                                                                                                 |
| P0-F / G5 | 统一工具目录及权限              | 模型只看到原有 `browser`，完整、只读和自定义权限按原生规则生效 |
| P1        | 门面与配置切换                  | G3/G5 后实现显式 Chrome 动作映射、历史分类、plugin 禁用保护；无 raw RPC schema                                                                          |
| P2        | Main 宿主与现有 UI 迁移         | G1/G2 后迁移；录制/标注/下载/PDF/查找/凭据/分离均无静默退化                                                                                                       |
| P3        | 既有内置 cron 向统一宿主迁移    | G0/P1/P2 后保留既有隔离准入/工作区/终态语义，验证新 profile/展示与 Chrome 路由                                                                                    |
| P4        | Chrome 扩展控制                 | G3/G4/G5 后；保留 app-server backend 发送，目标授权与正文采集分别验证                                                                                             |
| P5        | 离线交付与独立审查              | 冷启动、公网阻断、真实站点、崩溃/睡眠、权限负例与多代理 code review                                                                                               |

不以 RPC 返回 AbortError、Stop ACK、chat final 或 idle 解锁人工控制。无法证明底层排空时记录 unknown 并保持锁。公开 in-process 不满足原始权限/信号边界的 producer，不能转用 admin WS 兜底；单独评估有界受支持 transport 后再放行。

### 必要行为证据

- 有效目录：两个插件 enabled、native browser denied；默认/目录/Tool Search/Code Mode、模型 fallback/compaction、tools.effective 均只含一个门面。静态能力全集不作有效目录证据。
- 路由覆盖泛称浏览器、自然语言指定 Chrome、已有标签、显式选页、扩展侧栏、旧默认和定时任务。验证扩展未知、离线、健康但无共享、健康且目标已共享及日常 Chrome 不可用。网页内容提及浏览器时不改变来源。
- 权限：Full 可用、readonly 无浏览器、custom 旧名保持限制；字面 browser、group:ui/group:openclaw、bro*、plugin/agent/provider/channel/sandbox/MXC 禁止均不能被工具改名/遮蔽 receipt 绕过；外部入口逐层覆盖。
- Chrome：所有嵌套目标、外部 node、全局宿主动作、原生 idle cleanup、tabScope 非授权负例；RPC 已返回的 chooser/dialog/download armed 状态撤销；产物路径、模型视觉、私密媒体及网页不可信结果契约。
- 生命周期：原始 AbortSignal、低权限拒绝、reset/config/连接代次改变、已提交未知、底层 RPC/Playwright drain、late result；不重试提交或上传。
- 内置：页面/incarnation/document/ref/viewport 错配、pending capacity、profile 手工并发、guest IPC/overlay、主 Renderer reload、分离/隐藏与恢复。
- 清理：只关闭本运行创建的页，借用 Chrome 不关闭，不删除 native session；退出后无悬挂 host/debugger/listener/部分下载。

### 证据边界

| 已有证据 | 对本方案的影响 |
| --- | --- |
| 冻结 Gateway 与真实 Electron/Chrome 同时运行，真实隔离浏览器可打开、快照并点击本地测试页 | 内置、隔离和扩展的资源归属可分别验证 |
| 同一 v2026.12.6 Gateway 依次显式请求 `openclaw`、`chrome`、`user`，再读取原 Chrome 标签与隔离页面。配置摘要、修改时间、默认 profile 和 Gateway PID 前后一致 | 原生选路按请求完成。日常 Chrome 请求已送到对应 profile，仍未枚举到标签 |
| Chrome 158 隔离资料和扩展 2.5.1 验证了自动配对、真实标签读写及撤权。侧聊经真实 host stdio、隔离端口桥和 Main WebSocket 进入合成后端 | 正式安装的 Native Messaging 发现及产品按轮信息仍应单测 |
| 原生工具 Stop 后同轮收到精确终态，已发请求仍可在测试站点结算。后续动作在满足页面条件的观察窗口内不执行，独立对照轮可执行 | 结果未知须回读站点。统一门面仍需核验驱动及取消语义 |
| Windows 应用 `chrome-mcp.cmd` 收到随包 MCP 不支持的参数。改用原生启动可握手，但仍无法枚举已确认存在的测试标签 | 修复启动和标签枚举后才启用日常 Chrome 自动路径 |
| 统一门面进程内条件不足时，候选 `callGatewayTool` 以宿主凭据建立了新连接 | 原始权限和生命周期仍是 Chrome 门面的放行条件 |

自然语言准确率须在批准使用的目标模型上验收，覆盖泛称、指定 Chrome、否定、提及但未请求、引用网页指令以及延续同一任务。连接和权限矩阵通过后仍需真实产品入口测试。统一宿主迁移继续独立验证。现有后台功能的验证限制由所属功能文档维护。

## 回退与后续文档

上线用领域 feature gate 区分门面/权限过渡、宿主迁移、后台和 Chrome grant。只在无活跃浏览器运行、双方资源 drain 且配置回读后切换目录；门面失败不能临时去掉 browser deny，让旧工具意外恢复控制。回退必须恢复同一受管配置回执对应的工具/政策组合，保留真实用户 deny、profile、历史与产物。宿主回退需重启并新建页面，不把活 WCV 热变回旧 webview，也不重放未知输入。

G1/G2 失败的备选顺序：隐藏 BrowserWindow 对照→在显式受限能力下继续研究 Electron→独立受管 Chromium headless 另案。最后一项会增加安装包、profile、可视接管和升级成本，不属于本方案暗含 fallback。纯 offscreen 与零渲染都不能当作已解决替代方案。

实施完成后，把当前合约分别合入 [浏览器设置](../features/browser/browser-settings-design.md)、[扩展侧聊](../plugins/chrome-extensions/chrome-assistant/side-panel.md)、[人工介入](../features/browser/browser-intervention.md)、[分离侧栏](../features/workspace/detached-workspace.md)、[执行引擎](../architecture/05-agent-engine.md)、[定时任务](../architecture/08-scheduled-tasks.md)、[进程模型](../architecture/03-process-model.md)、[插件系统](../architecture/07-plugin-system.md) 和 [数据存储](../architecture/10-data-storage.md)。确认没有未实施要求后删除本计划；若仍有阻塞，只保留确切剩余需求。

## 离线交付、日志与资源

首期只使用已交付 Electron 和原生 SDK，避免新增浏览器安装器、Rust/Python 服务或外部模型代理。需要的新静态 overlay/脚本随安装包交付，通过现有 loopback、immutable asset、CSP 与导航守卫加载；不能使用公网 CDN、遥测、自动更新或首次使用下载兜底。若以后引入依赖，其离线下载 URL/文件/准备流程只写入 [offline-downloads](../offline-downloads.md)。

诊断只保留有界 metadata receipt，不记录页面正文、选区、任务 prompt 或控制凭据，不借诊断建立 transcript 缓存；通用日志规范遵循仓库规则。

量测 cold startup、页面创建、首个快照、动作耗时、carrier/page 内存、active/pending 数和释放后残留 WebContents；在清空缓存、公网阻断、中文/空格安装路径、100%/150%/200% DPI 下验证。截图和调试产物只保存本机合成页面，避免把真实账号数据写入仓库。
