# DeepSeek Harness 插件

## 当前能力

| 插件页 | Host 注册 | 行为 |
| --- | --- | --- |
| 交互问答 | `@deepseek-ai/dsh-user-questions` 和 `@deepseek-ai/dsh-tool-ask-user` | 模型调用 `ask_user_question`，窗口收集选择项或自由输入，再交还原工具执行 |
| [浏览器操作](browser.md) | [本地工具](../../plugins/browser/tool.ts) | 新建模型时默认勾选。读取、导航、滚动、点击、填写、按键和下拉选择均逐次审批 |
| [电脑操控](computer.md) | [本地工具](../../plugins/computer/tool.ts) | Windows 主会话可选。设置中单独授权，逐次批准窗口截图和键鼠操作 |
| Draw.io | [本地工具](../../plugins/drawio/tool.ts) | 模型调用 `create_diagram`，校验完成后，用户可从会话打开图表。插件页也可直接新建空白画布 |
| [工作目录](workspace.md) | [本地工具](../../plugins/workspace/tool.ts) | 选择目录后可列目录、读取和搜索。新建文件、修改已有文件和执行命令都需要逐次审批 |

`@deepseek-ai/dsh-tools` 提供工具服务，`@deepseek-ai/dsh-tool-registry-native` 负责原生工具注册。模型服务需支持流式工具调用。发送答案时校验当前执行、问题批次、选项和单选或多选约束。插件页收到问答时提供返回对话入口。每道题可以回答或显式跳过，未处理的题目会阻止提交。主动跳过按 Harness 空选项约定返回。停止执行会取消待回答的问题。

支持界面资源的 MCP 工具可从工作区应用列表打开，详见 [MCP Apps](../features/mcp-ui.md)。

## 管理工具

勾选状态表示已保存的配置。每次创建或恢复会话后，Host 通过 `ctx.tools.getAll(handle.agent)` 获取当前 Agent 作用域中的工具名称。插件页按实际结果标注注册状态，并列出没有专用卡片的其他已注册工具。列表在会话打开时更新。

在设置中连接模型后，可在空闲时独立切换交互问答和绘图。应用保存配置并重启 Host，恢复同一会话。关闭插件同时移除相应的工具注册和系统提示。关闭绘图前会检查未保存的画布。由环境变量指定模型时，开关随连接配置只读。

## 桌面端管理

在插件页或[工具集成设置](../features/tool-settings.md#工具集成)使用“安装插件”“导入技能”或“添加 MCP 服务”。更改会重新加载 Host。工具名称以重新连接后的会话为准。停用或移除后，该扩展的工具从后续请求中退出，已产生的会话记录保留。扩展配置由 Main 保存到应用数据目录的 `extensions.json`，所有模型配置共用。

| 类型 | 输入 | 如何生效 |
| --- | --- | --- |
| Harness 插件 | 自包含 UTF-8 单文件 `.mjs`，最大 4 MiB | 确认信任后在 Host 里使用 Cordis 加载默认导出或具名 `apply`。可以使用随应用提供的 `@deepseek-ai/` 包，其他第三方依赖应打入单文件。相对文件导入不可用 |
| 技能 | UTF-8 `SKILL.md`，最大 128 KiB | 解析文件开头的单行 name 和 description 字段。模型可通过 `load_skill` 按名称读取全文。只导入正文，关联脚本和资料需另行准备 |
| MCP | Streamable HTTP 服务名和完整端点 | 连接后列举工具，按服务名生成带前缀的工具。每次调用先展示服务、工具和 JSON 参数，用户允许后才向端点送出参数。结果以 JSON 返回，上限 65536 字符 |

**本地插件具有 Node 进程权限，可访问文件、模型凭据和网络。** 仅安装可信来源的代码。更新时选择替换文件并重新确认。MCP 适用于不要求登录的内部服务，请使用受信任的 HTTPS 或本机回环端点。地址不接受内嵌凭据、查询串或片段。暂不提供 OAuth、stdio 和远程插件市场。

每个 MCP 端点最多接入 64 个工具，工具目录最多 16 页，定义合计不超过 64 KiB。超限时本次连接不注册任何工具。停止调用不保证远程服务回滚。Host 启动长时间无响应时，应用会结束该进程以便用户从插件页停用有问题的扩展。

安装列表可以按名称、描述或地址搜索，也可以按类型筛选。MCP 服务可通过「编辑连接」修改名称和地址，保存后沿用原有身份和启停状态。服务名称影响工具前缀。加载失败时可点「重新连接」重新加载服务。重新连接不会重放工具调用。请在修改服务前确认目标地址可信。

## 在项目中安装 Harness 插件

需要随应用预装的插件可在开发阶段通过 npm 接入，应用启动时不下载包。

1. 核对目标包的 Harness 和 Cordis 对等依赖、所需服务、文件与网络权限。执行 `npm install --save-exact <包名>@<版本>`，保存根目录的 package.json 和 package-lock.json。仅在开发环境准备依赖。
2. 在 [runtime.ts](../../src/host/runtime.ts) 中按包的实际导出方式导入，在依赖的服务注册后执行 `await ctx.plugin(plugin, options)`。必要时把配置通过 Main 的配置和 Host 启动边界传入。可选能力关闭时同步移除注册与相关系统提示。
3. 本地工具按 [Draw.io 示例](../../plugins/drawio/tool.ts) 的方式声明 `inject` 和 `apply`，用 `ctx.tools.register(defineTool(...))` 注册。响应取消信号。插件内部保持独立，避免直接访问桌面组件。
4. 普通工具沿用统一的 Tool 展示。需要专用交互时，明确从事件中提取可公开的数据，在 `src/protocol.ts` 和 Renderer 增加对应契约与中英文界面。需要插件卡片时更新 [catalog.tsx](../../src/renderer/catalog.tsx)。系统服务无需添加卡片。
5. 执行 `npm run lint` 和 `npm test`，验证启用、禁用、停止、恢复和默认对话。新增工具需检查模型能看到正确的工具集合，界面不会泄露私有参数。

[Draw.io 编辑器与文件处理](drawio/editor.md)
