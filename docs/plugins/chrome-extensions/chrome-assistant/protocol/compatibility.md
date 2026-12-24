# Chrome 扩展兼容性与测试

Chrome、CLI 与通用本机 WebSocket 共用基础 app-server 协议、模型／线程／历史投影、
分页与标准 Item 处理。基础支持范围见[宿主接入要求](../protocol-contract.md)，
本页只列服务端策略与浏览器附加能力。

## 对照依据

字段对照以本机 `codex-cli 0.166.0-alpha.5.1` 导出的 JSON Schema 为开发验证基线，适用范围限于此 alpha 版本和已验证的接口。公开接口见 [Codex app-server](https://learn.chatgpt.com/docs/app-server)。

使用该基线 CLI 执行下列命令即可导出定义，无需实验开关。

```sh
codex app-server generate-json-schema --out ./schemas
```

导出仅供开发核验，无需启动模型任务，客户端运行时也无需下载这些定义。
相同方法使用相同必需字段，核心 Thread／Turn／Item 字段与客户端名称无关。
Chrome app-server 发现版本为 4，Native Messaging 版本为 2。旧私有 wire 名称没有静默降级。

## 已统一的基础能力

| 能力                   | 当前行为                                                                                    |
| ---------------------- | ------------------------------------------------------------------------------------------- |
| 初始化、ID、参数与错误 | 相同 Codex 策略；安全整数／字符串 ID、对象参数、initialized、通知 opt-out；无 ID 业务不执行 |
| 模型目录               | 标准 model/list 与公共字段／分页；只使用真实可用目录                                        |
| Thread                 | 同一 wire projector；source 值保留各入口真实来源                                            |
| 创建、恢复、元数据读取 | 相同必需配置与结果；read 不隐式订阅，resume 显式观察                                        |
| 列表、加载、改名       | 公共分页／筛选、真实加载集合、真实标题持久化与标准改名通知                                  |
| 线程状态／卸载通知     | 标准 status/changed／closed；只在真实卸载时通知退订方，旧运行状态不覆盖新运行               |
| 历史 Turn／Item        | 共用原生快照投影与游标；无独立终态证据的浏览器计时行保留 EXECUTION_UNKNOWN                  |
| 发送与停止             | 标准 input／model／threadId／turnId；未适配覆盖项明确拒绝，停止 ACK 返回空结果              |
| 标准实时 Item          | 正文、reasoning、工具生命周期；只采用 Main 精确归属的原生事件                               |
| 结束事件               | Chrome 仍须精确 executionSettled；不从 final、idle 或展示分组补造终态                       |
| 客户端审批             | 标准命令及实验插件确认界面；精确发送 owner、会话命令授权和原生明示的 App 持久选择           |
| 标准图片               | 共享真实字节解析；data URL 图片、纯图片及图文输入，文档仍保留专属字段                       |

## 必须保留的边界

- 入口凭据、Origin／capability 校验和会话来源范围独立；通用协议不意味着跨来源访问。
  发现版本和身份常量见[协议分层](README.md#chrome-发现协议版本与身份常量)，鉴权和浏览器输入范围见[app-server 协议](app-server.md)。
- Chrome 是可断开的观察者，断线不取消工作；通用原生连接仍清理自己拥有的运行。
  这是服务端拥有关系，不能由 clientInfo／capabilities 自行提升。
- 当前标准 Item 无法完整表达组件、待处理输入、问答结构、压缩和原生展示信息；
  这些事实保留在显式 chrome 富视图中，不伪装成新的标准 Item。
- 页面上下文、截图／附件、授权图片与 relay 配对继续使用浏览器权限边界。
  不能为接口外形统一而放开任意文件、桌面或 CLI 会话。

## 显式浏览器附加能力

- 标准方法的 `params.chrome` 包含 `turn/start` 的 `clientTurnId`、`pageContext`、
  `attachments`、`permissionMode` 和协商后的 `interpretSlashCommands`，`thread/read`／
  `thread/resume` 的 `includeDisplay` 和 `turnId`，`thread/start` 的 `title` 和目录选择凭据，
  以及 `thread/list` 的 `excludePendingFirstSend` 和 `selectedThreadId`。
- 标准 Thread 的 `chrome.display` 和 `chrome.activeTurn`。
  display 的本地分组只含 id／items，不是标准 Turn，也没有合成 completed／final 状态。
- `chrome/composer/options` 返回模型选择和权限，`chrome/composer/catalog` 返回命令和技能。
- `chrome/thread/compact` 启动原生压缩，`chrome/thread/compaction/status` 核对同一操作回执。
- `chrome/thread/image`、`chrome/thread/openDelivery` 和 `chrome/thread/openMessageFile` 处理已授权的媒体读取与文件打开。
- `chrome/workspace/select`、`chrome/thread/workspace/set` 与 `chrome/thread/workspace/changed`；新建目录凭据位于 `thread/start.chrome`。
- `chrome/questions/list`、`chrome/questions/respond` 与 `chrome/questions/changed`；普通 Chrome 会话原生问答复用桌面向导与回答入口。
- `chrome/thread/stream` 与 `chrome/thread/updated`。
- `chrome/extension/pair` 和 `chrome/browser/*` 用于独立的自动化连接，`chrome/webLaunch/*` 用于网页关联；发现仍经 Native Host。

方法的完整参数、回执和身份要求见[浏览器方法与通知](app-server.md#浏览器方法与通知)。

富侧栏以增强 reducer／快照作为正文显示的单一来源，不再把标准 Item 第二次追加。
增强流保留稀疏片段、组件与交互信息；核心历史保持认证 Gateway 权威，不建立 Main 正文缓存。

## 尚未完成的适配

当前原生命令和插件审批已有真实界面，标准图片输入也已接入。
原生未提供的独立文件变更审批、策略修订、插件或子执行问答、音频、fileId、
账户／配置／MCP 管理及 fork／archive／delete 等仍未实现。
不以空成功结果冒充支持，观察者和新连接也不能继承原审批 owner 或命令授权。

## 兼容性规则

基础 wire 跟随公共 Schema；浏览器附加字段必须留在 chrome 命名空间。
扩展版本变化不能提升权限或重发未知输入；标准历史无法完整转换的可见原生类型明确报错。
应用与扩展更新须配套，保留已准入运行的身份、代次、停止与恢复围栏。

## 自动化验证

- **Schema 基线。** 协议统一及审批／图片适配后，开发核验对两种 binding 的实际响应和通知执行了 53 项 JSON Schema 校验断言。
  涵盖 loaded／卸载状态、图文归一化、真实图片字节传递和受管历史图片 `localImage` 引用。
  断言只验证消息形状和已实现适配，浏览器的本机图片路径输入权限仍受自身边界限制。
- **包内测试。** `tests/` 覆盖连接、协议、侧栏交互、网页 SDK 与标准图片输入。
- **宿主测试。** 集成宿主另行验证 Native Host、身份围栏、SQLite 事务和原生执行。构建测试须显式提供兼容宿主及依赖，独立源码包不包含宿主脚本。

### 隔离 Chromium 夹具

从仓库根目录运行 `node plugins/chrome-extensions/chrome-assistant/tests/chromium-browser-actions.cjs <playwright-core 路径>`。夹具在全新 Chrome profile 和本地 HTTP 页面上加载生产浏览器动作模块，验证普通侧栏和共享调试连接的真实 DOM 值、旧引用和模态框边界、位移、PNG、新页及同源导航。入口使用测试扩展的回环地址权限，Native Messaging 与实际安装状态由独立流程验证。

本机 HTTP／WebSocket 夹具验证组装后的真实侧栏，页面错误为 0。覆盖模型目录、显式恢复、标准 Item 与增强流并存时正文不重复、精确 logical turn 停止，以及原有动画和阅读交互。

夹具还验证命令选择只回一次、服务端给出的 App 选项、Secret 密码输入、撤回后旧按钮不能回复、标准图片／文档扩展字段、图片显示及历史接管不重复。
单元测试覆盖纯附件发送、未协商或未提供的授权选项、旧 socket／重复请求、超时、Stop 和提交响应返回时的 Secret 焦点保留。

该夹具的连接止于本机 HTTP／WebSocket。Native Host 另有真实 C# 定向测试。原生授权持久化、真实模型理解图片和最终 Chrome + 已打包 Electron 的完整链路仍须人工验收。

## 发布前人工验收

### 安装与发现

1. 安装最终产品包，确认 Native Messaging 注册表和 manifest 路径有效。
2. 在 Chrome 加载签名匹配固定 extension id 的扩展。
3. 分别验证桌面应用已启动和未启动两种连接路径。

### 侧栏操作与重连

4. 新建会话、继续历史会话、发送消息、停止生成。
5. 分别验证不附带和附带页面上下文。
6. 生成期间关闭/重开 Side Panel，确认重连和历史恢复。
7. 强制 app-server restart，确认客户端重新发现动态 URL。
8. 同时打开多个浏览器窗口，确认线程通知不会串到未订阅连接。
9. 验证浏览器受限页面不会导致发送失败。

### 升级与环境差异

10. 卸载或升级应用时检查 Native Host 注册和旧 rendezvous 的清理策略。
11. 开发态运行宿主的开发启动流程，确认注册表指向 build helper，工具栏点击直接打开对话侧栏。
12. 点击侧栏右上角的「扩展设置」，核对「连接与权限」「网站授权」「外观」以及扩展和配套桌面版本。
13. 在中文/空格安装路径及无额外网页授权的全新扩展资料中验证侧栏连接；保持公网阻断。

### 运行展示、审批与输入

14. 长思考与仅工具运行时验证活动条、独立折叠、手动阅读和返回最新消息；断线或 Stop ACK 不显示完成。
15. 在真实需要审批的运行中验证允许、拒绝、取消和服务端明确提供的会话命令授权；更换连接或会话后不得沿用旧选择。
16. 仅在原生确实提供 App 持久 action 时核对选项及原生权限管理结果，不将夹具中的标签回复当作持久化已验证。
17. 用真实视觉模型验证图文及纯图片，用纯文本模型验证发送前拒绝；文档、页面上下文与网页 SDK 的边界分别核对。
