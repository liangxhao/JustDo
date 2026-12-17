# Windows 离线安装包

安装包用于 Windows x64。产品名和版本取自根目录 package.json。安装后直接从开始菜单启动，应用自带 Node、Electron、Python 和绘图编辑器。模型服务由用户在设置中指定，模型权重、账户和开发机的本地配置均不随安装包分发。

## 安装和卸载

1. 从可信发布渠道获取 `<产品名>-Setup-<版本>-x64.exe` 和同名的 `.exe.sha256` 文件。使用 PowerShell 的 `Get-FileHash -Algorithm SHA256` 核对文件完整性。
2. 运行安装向导。安装范围仅为当前用户，默认位置为 `%LOCALAPPDATA%\Programs\<产品名>`。可选择有写权限且为空的目录，支持中文和空格。向导会按包内最长文件路径检查安装位置的长度。
3. 从开始菜单启动应用，按[运行说明](../README.md)连接模型。使用离线画布时，应用在本机回环地址提供内置的编辑器资源。
4. 需要移除或更换版本时，先关闭应用，再从 Windows 已安装应用列表或安装目录中的 `Uninstall.exe` 卸载。卸载器核对产品和原安装位置，按构建时的文件清单清理。手动移动安装目录会使卸载器无法核对原位置。请勿把用户文件写入安装包原有的文件路径。

本机设置、凭据和会话存放在 `%APPDATA%\<产品名>\`。Windows 的应用标识和登录启动项使用 `com.<产品名小写>.app`。卸载保留数据目录，也保留自行添加到安装目录且不在安装清单中的文件。通过「关于与帮助」更新时，安装程序沿用当前用户的登记位置。手动运行安装程序换版本时，先卸载现有版本。

## 构建机

使用 Windows x64、根目录 .nvmrc 指定的 Node.js 版本，以及带 LICENSE 的 Node 发行目录。按照[开发说明](../README.md)准备锁定依赖和 Electron，并下载 [Draw.io 与 Python 的离线构建输入](offline-downloads.md)。图像处理依赖 npm 的 Windows 版 sharp 与 libvips 可选依赖。

构建脚本使用本机 Windows PowerShell 和 System.Drawing 从应用图标生成 ICO。还需要两个预先准备好的工具，可从组织认可的构建机缓存中复制。默认缓存根目录为 `%LOCALAPPDATA%\electron-builder\Cache`，设置了 `ELECTRON_BUILDER_CACHE` 时用该目录代替。

| 工具 | 缓存内的相对路径 | 可指定绝对路径的环境变量 |
| --- | --- | --- |
| Unicode NSIS，包含 MUI2 等标准组件 | `nsis\nsis-3.0.4.1\makensis.exe` | `MAKENSIS` |
| Windows 资源编辑器 | `winCodeSign\winCodeSign-2.6.0\rcedit-x64.exe` | `RCEDIT` |

准备好本地构建输入后，在仓库根目录运行以下命令。

```powershell
npm run setup:python
npm run setup:computer-animations
npm run package:win
npm run verify:win
```

`setup:python` 核对缓存文件的 SHA-256，使用 Windows 自带的 `tar.exe` 解压解释器，并从锁定的本地 wheel 安装依赖，产物位于 `build/runtimes/python-win/`。Python 版本、配置或依赖变化后重新运行。`package:win` 先进行类型检查和桌面构建，再输出单文件安装程序和 SHA-256 校验文件到 `dist/`。如果已完成相同源码的桌面构建，可以直接执行 `node scripts/packaging/windows.mjs` 复用该次构建产物。构建脚本仅使用本地工具和运行时。

`setup:computer-animations` 用 .NET 10 SDK 编译官方动画程序，按锁定版本从 NuGet 缓存或配置的源还原依赖。打包时校验程序的构建记录及修复版 JSON 运行库的 SHA-256。

配置[企业自动登录](features/browser.md#windows-企业自动登录)后需重新构建桌面和安装包。配置名与主程序名相同时直接使用主程序。配置独立认证进程时，安装包附带 `resources/browser-transport/relay.cjs`，主程序只打包一份。安装时在主程序旁生成认证进程副本，卸载时一并清理。副本名称须避开安装包内已有文件名。

## 发布自动更新

在 `src/config/appUpdate.ts` 填写 `feedUrl` 并构建安装包。内网更新目录可使用 HTTP 或 HTTPS。留空时构建离线安装包。[更新配置](../src/config/appUpdate.ts)

在 `docs/releases/<版本>.md` 维护各版本说明。启用更新后，打包根据这些文件生成 `release-history.json`，并把当前版本说明写入 `latest.json`。当前版本没有说明文件时，历史清单仍记录该版本。

先把带版本号的安装包和 `release-history.json` 上传到 `feedUrl` 对应目录，确认两者可下载后再上传同一次构建生成的 `latest.json`。

应用用 `latest.json` 中的文件大小和 SHA-512 核对下载内容。使用 HTTP 时，版本清单和安装包均为明文传输，发布服务器和内网链路属于信任范围。

## 运行时布局

- 安装根目录包含应用 EXE、Electron 运行时、Electron 许可证与 Chromium 许可清单。
- `resources/node/` 包含独立的 node.exe 和许可证。打包后的 Main 固定用这里的 Node 启动 Host 和终端辅助进程 `resources/app/dist/terminal.cjs`。
- `resources/python-win/` 包含 CPython、许可证、标准库、pip、requests、PyYAML、openpyxl、pypdf 和 Beautiful Soup。应用为执行工具与终端配置解释器路径，命令使用 `python` 或 `python3`。构建时为预装包生成可重定位的 Python 字节码。解释器、预装包和字节码一并纳入安装及卸载清单。
- `resources/app/dist/` 包含 Main、preload、Host、浏览器资源和带校验索引与许可证的离线 Draw.io。Chrome 扩展的 Manifest、后台脚本和弹窗位于 `resources/app/dist/chrome-extension/`，可从浏览器设置打开目录。测试入口和测试服务不进入安装清单。
- `resources/app/node_modules/` 包含 Host 的外部模块和应用声明的 Harness 包，依据锁文件保留嵌套版本、对等依赖以及适用的原生依赖。前端模块由 Vite 构建。
- `resources/app/node_modules/node-pty/` 包含运行所需的 JavaScript、工作线程、Windows x64 预编译模块与 ConPTY 组件。构建时从锁定的 npm 包提取，不需要重新编译 Electron 原生模块。终端界面和缩放插件已打进本地前端资源。
- `resources/app/node_modules/@deepseek-ai/dsh-cua-windows/native/bin/win-x64/` 包含 DSH 官方电脑操控助手及配套 DLL。助手使用 Windows 的 .NET Framework 4.8，启用电脑操控时从安装目录启动。
- `resources/app/node_modules/@deepseek-ai/dsh-cua-animations/native/bin/win32-x64/` 包含目标窗口边框和虚拟指针动画程序及配套 DLL。动画程序使用 Windows 的 .NET Framework 4.8。
- `resources/app/LICENSE` 和 `resources/app/THIRD-PARTY-NOTICES.txt` 包含应用许可、第三方包元数据及可从这些包取得的许可和声明文本。

## 验证边界

`verify:win` 校验摘要后，以静默提取方式在仓库外的独立临时目录运行同一安装程序。该模式跳过快捷方式和注册表写入。验证目录包含中文与空格。安装版进程的 PATH 只保留 Windows 系统目录，用户数据通过 `--user-data-dir` 指向 `build/tests/` 下的独立目录。

验证调用包内 Python 检查预装模块、pip 依赖完整性和 `python3` 命令，使用包内 Node 加载 MCP 与附件模块并实际转换一张图片，启动[本地终端](features/terminal.md)辅助进程，核对伪终端行列数和中文输出。随后以空白配置启动安装版窗口，通过临时回环调试端口操作首次设置界面，保存测试模型，发送一条消息并打开离线 Draw.io。完整退出后重启同一安装版，核对已保存的模型、会话 ID、消息内容和插件管理入口，并确认没有重新发起模型请求。最后检查非空目录拒绝安装，运行卸载程序并确认清单外的测试文件得到保留。调试端口和测试模型仅用于该次验证，普通启动不启用。

安装验证会加载官方电脑操控组件，检查 Windows 助手清单中的文件，并启动动画程序验证配置应答和退出。对话中的授权与停止流程随桌面回归测试执行。

启用企业自动登录时，安装验证同时检查认证进程副本与主程序字节一致、转发脚本与构建源一致，以及卸载清理。

此验证不改动用户的安装登记和快捷方式，未验证企业终端策略、系统级断网或证书信任。桌面功能的完整回归使用 `npm test`。
