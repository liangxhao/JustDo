# Browser Control

`browser-control` 是默认启用的随包 OpenClaw 扩展，注册 `browser` 工具和 `browser-automation` 技能。在插件中心停用后，助手的内置浏览器和 Chrome 网页操作一同停用。手动浏览、Chrome 扩展配对及侧栏聊天各有独立入口。

## 工具与宿主

- 插件持有工具 schema、按轮准入和结果封装。原生 hook 与 V2 调用上下文提供会话、运行、工具调用及权限证据；工具参数表达用户期望的动作和浏览器类型。
- 插件通过受管 Gateway 事件和响应方法连接 Main。Main 结合当前调用权限、设置和执行来源选择页面，核对页面、文件和连接归属。动作由内置浏览器、已授权的 Chrome 扩展或日常 Chrome 执行，Chrome 的标签访问权限由扩展核验。
- `status` 的能力清单随当前连接返回。普通对话和定时任务可在首次用页时显式选择浏览器；扩展侧栏绑定本轮获授权的 Chrome 文档。动作与选路细则见[浏览器设置](../../../features/browser/browser-settings-design.md#1-默认选择与本轮路由)。
- `/tools verbose` 从当前会话的有效工具清单显示 Browser。清单查询只发现工具，实际操作须通过本轮精确的原生会话和工具调用授权。配置同步在替代原应用的 `embedded-browser` 时沿用其明确的允许、拒绝和关闭选择，已配置的 Browser Control 策略优先。已丢失旧允许项的配置可在插件中心重新启用 Browser Control，Gateway 会为该扩展更新允许列表。
- 插件把网页观察作为不可信内容处理。用户要求获得截图时，工具可暂存图片，由 Gateway 作为原生媒体附件交付。页面动作回执与整轮执行结果分别记录，后者以精确的原生整轮终态为准。

## 来源与验证

插件源与测试在 [`plugins/extensions/browser-control/`](../../../../plugins/extensions/browser-control/)，Main 的 Gateway 适配在 [`browserControlGatewayBridge.ts`](../../../../src/main/browser/browserControlGatewayBridge.ts)。锁定运行时裁剪上游 `browser` 扩展；Chrome 配对与 relay 由[独立的随包入口](../../chrome-extensions/chrome-assistant/integration.md#配对与中继)提供。前后台页面、定时任务及真实 Chrome 的验证边界见[浏览器功能](../../../features/browser/browser-settings-design.md#上游基线与验证边界)和[扩展兼容性测试](../../chrome-extensions/chrome-assistant/protocol/compatibility.md)。

[返回扩展插件索引](../README.md)
