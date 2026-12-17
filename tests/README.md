# 测试目录

仓库级验收按所验证的功能归档。插件自身的测试和样例跟随插件，保存在 `plugins/<类别>/<插件>/tests/`。

| 目录 | 覆盖范围 |
| --- | --- |
| `browser/` | 内置浏览器、元素标注、浏览器数据导入、录制和浏览器设置总页 |
| `chrome/` | Chrome 扩展、桌面 Chrome 设置、Native Messaging、CDP 和 Chrome 会话接入 |
| `mcp-apps/` | MCP 应用视图、消息和文件打开 |
| `plugins/drawio/` | Draw.io 离线编辑与工具审批 |
| `plugins/host/` | 扩展加载、技能发现和 MCP 连接的宿主边界 |
| `plugins/management/` | MCP OAuth 授权、令牌和插件页操作 |
| `renderer/` | 对话、会话管理及常用设置 |
| `runtime/` | 网络代理、请求头、官方工作目录工具、设备操作票据、执行权限、沙盒和语音 |
| `tooling/` | Electron 验收入口和共享的桌面验收流程 |
| `workspace-window/` | 右侧工作区、文件树、文件预览、终端和 Git 工作树 |

- `npm test` 构建应用并运行 Electron 验收。入口为 `tooling/run.ts`，模型和网络用例使用本机测试服务。
- Windows PowerShell 可通过 `$env:TEST_MCP_APPS_ONLY='1'` 后运行 `npm test` 单独验收 MCP Apps。`TEST_DRAWIO_ONLY` 对应 Draw.io 专项。
- `npm run test:workspace` 在 Node 下运行 `package.json` 列出的用例。Chromium 代理用例需要 Electron，HTTPS 用例需要 OpenSSL。
- 构建应用并将 `HARNESS_TEST_CHROMIUM` 指向独立验收用的 Chrome 可执行文件后，`npm run test:chrome` 串行验证扩展、网站接入和 Windows CDP，使用临时浏览器资料。
- `npm run test:live` 通过同一个 Electron 入口使用应用设置中已保存的本机回环模型，检查两轮真实对话与上下文恢复。
- `node --test tests/browser/browser-transport-requests.mjs tests/browser/browser-authentication-smoke.mjs` 验证认证请求范围。后一个用例在 Windows 上使用 Electron 和 OpenSSL 的临时证书验证实际通道。

截图、测试会话与导出文件写入 `build/tests/`。
