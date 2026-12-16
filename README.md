# DeepDesk

基于 DeepSeek Harness 的桌面助手。可以在同一个窗口管理会话、查看流式回复和工具执行过程、回答助手的问题、编辑和导出 Draw.io 图表。执行引擎在本机运行，模型服务由用户指定。

Windows 用户可直接阅读[安装与首次对话指南](docs/getting-started.md)。下文的 Node 和 npm 命令仅用于源码运行和开发验收。

## 在 Windows 运行

已有依赖和构建产物时，双击根目录的 **启动对话.cmd**，或在项目根目录执行 `npm start`。修改源码后用 `npm run dev` 重新构建并启动。

第一次从源码运行需要 Node.js 24 和 npm。具体版本见 [.nvmrc](.nvmrc) 和 [package.json](package.json)。按[离线资源清单](docs/offline-downloads.md)准备 Draw.io 源码包，然后在项目根目录执行以下命令。

```powershell
npm ci
npm run setup:electron
npm run dev
```

依赖安装和 Electron 二进制准备属于开发环境配置。隔离网络中应提前准备 npm 缓存和 Electron 下载缓存，或在可访问内部镜像的构建机上完成以上步骤。缓存齐全时可用 `npm ci --offline`。应用启动时不会下载插件或模型。运行源码版需要保留 Node、`node_modules`、`resources` 和 `dist`。

Windows 安装版内置 Python。源码版需要使用内置 Python 时，按[离线资源清单](docs/offline-downloads.md#windows-x64-python)准备缓存，运行 `npm run setup:python` 并重新启动。解释器准备在 `build/runtimes/python-win/`。正常启动源码版可以跳过这一步。

助手的命令工具和右侧终端可以运行 `python` 或 `python3`。可以使用 `python -B -m pip list` 查看预装库，运行脚本时使用 `python -B 脚本.py` 可跳过字节码缓存写入。内置解释器使用独立的模块搜索路径。项目专用依赖可以用 `python -B -m pip install --no-index --find-links <wheel目录> --target <项目依赖目录> <包名>` 安装，再由脚本显式加入 `sys.path`。

源码版需要显示电脑操控动画时，准备 .NET 10 SDK，运行 `npm run setup:computer-animations` 并重新启动。安装版随附动画程序。[Windows 电脑操控](docs/plugins/extensions/computer/integration.md)

## 开始对话

1. 在设置中填写兼容 Chat Completions 的服务基址和模型 ID。基址包含版本路径，如 `http://127.0.0.1:1234/v1`，省略末尾的 `/chat/completions`。请按实际服务修改端口。
2. 本机回环服务允许密钥留空。其他地址需提供密钥，建议使用受信任的内网 HTTPS 服务。保存后等输入框就绪。
3. 按 Enter 发送，Shift+Enter 换行。侧边栏可新建、搜索和切换对话。需要补充信息时，可以直接在问题卡片里选择或输入答案。
4. 模型返回可展示的推理时，窗口显示 Thinking。支持工具调用的模型可以发起交互问答或创建图表。在插件页可分别开关交互问答和绘图、查看实际注册工具，也可以直接打开空白画布。
5. 主会话启动后使用默认工作目录。可以直接说“创建一份 summary.md，写入本周计划”。也可通过工作目录按钮切换项目。读取内容和搜索结果会传给模型服务。输入框下方可切换[会话权限模式](docs/features/chat.md#会话权限)，默认对新建文件、精确编辑和命令逐次审批。命令默认使用当前用户权限，Windows 可在[沙箱与隔离](docs/features/settings.md#沙箱与隔离)中开启写入隔离。
6. 在首页用 Ctrl+N 新建对话，用 Ctrl+K 搜索标题和历史内容。点“对话分组”右侧的加号新建分组，拖动对话即可归组。最近对话可以按时间或当前工作区查看。
7. 右键对话或点击悬停时的省略号，可重命名、置顶、移动、复制、导出 Markdown、查看会话详情、复制 ID 或批量删除。删除后可在“最近删除”恢复，原生记录仍会保留。
8. 左侧时钟管理当前对话的[定时任务](docs/features/schedules.md)，只有原会话打开且空闲时才能发送。更多菜单可固定工作区和绘图入口。插件页支持安装本地 Harness 插件、导入和更新技能以及连接 MCP 服务。

工作目录选择器可切回默认目录、打开最近使用的目录，或选择「不使用工作目录」进入无目录的会话列表。自选目录和「不使用工作目录」在本次运行中有效。重新选择相同目录可恢复对应会话。已读取的内容可能保留在本机会话历史和模型服务中。详见[文件工具](docs/plugins/extensions/workspace/README.md)。

模型由服务端提供，实际支持的推理和工具能力取决于服务。更换服务地址、模型或密钥会切换对应的会话列表。

## 设置

左下角齿轮或默认快捷键 Ctrl+, 打开[设置中心](docs/features/settings.md)。在搜索框输入“字号”“上下文”或“MCP”可快速定位。通用和快捷键选项自动保存在本机。外观更改可即时预览，点击「保存」后保留。模型和运行设置共用一份草稿，点击「保存」一起生效。助手管理可以创建独立的角色和会话列表。

可以通过进程环境指定 `HARNESS_BASE_URL`、`HARNESS_MODEL` 以及需要时的 `HARNESS_API_KEY`。配置环境变量后启动的窗口使用只读连接配置。对于明确支持图片输入的环境模型，可同时设置 `HARNESS_IMAGE_INPUT=1`。请勿将密钥写入脚本、源码或测试数据。

在对话内按 Ctrl+F 可[查找消息、思考和工具结果](docs/features/chat.md)。可复制思考片段、展开全部过程、引用消息到草稿。在[语音设置](docs/features/speech.md)配置服务后，还可录音转写和朗读助手回复。

## 右侧工作区

点主对话右上角的面板按钮打开右侧工作区。用右侧加号返回工具列表，已有标签会保留。拖动分隔条调整宽度，右上角可展开和还原。收起工作区仍会保留终端进程和侧边聊天。点标签上的叉号关闭工具。

- 在主窗口按 Ctrl+Shift+B 聚焦地址栏，输入 HTTP(S) 地址打开[内置浏览器](docs/features/browser.md)。网页可以多标签并存，默认上限 20 个。最近访问最多列出 8 项，可以重新打开、固定或删除。
- 选择本地 Git 仓库根目录后，在「设置 → [Git 工作树](docs/features/worktrees.md)」查看或创建检出、切换工作目录。需要本机已安装 Git。
- 新建模型时默认勾选“浏览器操作”。打开网页并保持标签可见，即可让助手读取、导航、滚动、点击、填写、按键或选择下拉项，每次都需确认。地址栏右侧星光按钮可打开插件页，已有模型保留原开关。
- Ctrl+Shift+G 打开审阅，Ctrl+P 打开文件，Ctrl 加反引号打开终端，Ctrl+Alt+S 打开侧边聊天。
- 选择工作目录后，可在“文件”浏览目录和预览内容，在“审阅”核对选择目录以来的文件差异，在“终端”手动启动本地 shell。终端具有当前用户权限，请仅输入可信命令。
- “侧边聊天”使用当前模型，保留独立的临时上下文。关闭标签、切换主会话或重新配置模型和插件前，请复制需要保留的内容。
- “应用”提供 Draw.io、插件管理和已连接的 MCP 服务。选择服务中的工具会将工具名称加入主对话草稿，可补充要求再发送。支持 MCP Apps 的工具还可以打开隔离的交互界面，每次调用服务都需要审批。

## 开发和验收

| 命令 | 用途 |
| --- | --- |
| `npm run check` | 严格 TypeScript 检查 |
| `npm run lint` | 检查应用、插件、脚本和测试 |
| `npm run build` | 构建桌面应用、执行主机和离线编辑器 |
| `npm run setup:python` | 从本地缓存准备并校验 Windows x64 Python 运行时 |
| `npm run setup:computer-animations` | 在开发机编译官方电脑操控动画程序 |
| `npm test` | 重新构建，在隔离目录中运行 Electron 和本机测试模型服务，验证完整对话与绘图流程 |
| `npm run test:workspace` | 检查应用代理和 HTTPS、MCP OAuth、插件目录、浏览器工具票据、工作目录权限及写入安全 |
| `npm run test:live` | 用设置中保存的本机回环模型验证两轮对话与上下文恢复，使用独立测试会话 |

验收截图、测试会话与导出文件保存在 `build/tests/`，不要提交这些文件。代理用例使用独立 Chromium 分区及本机测试服务。没有 Electron 或 OpenSSL 时，对应用例会注明跳过原因。Windows 开发机可使用 `npm run package:win` 构建安装包，并通过 `npm run verify:win` 验收。详见[安装程序说明](docs/windows-installer.md)。

- [测试目录与运行入口](tests/README.md)
- [功能入口、服务依赖和验收范围](docs/features/capabilities.md)
- [架构、会话数据和运行状态](docs/architecture/desktop.md)
- [管理多个模型、发送图片和文本附件](docs/features/models-and-attachments.md)
- [安装和接入 DeepSeek Harness 插件](docs/plugins/README.md)
- [Draw.io 资源与文件边界](docs/plugins/extensions/drawio/offline-editor.md)
- [开发约定](AGENTS.md)
