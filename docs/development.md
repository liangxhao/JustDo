# 开发、打包与排障

日常命令统一放在这里。使用 npm 和 Node.js 24，具体版本见 [`.nvmrc`](../.nvmrc)；脚本、引擎要求及开发端口以 [`package.json`](../package.json) 为准。

## 开发启动

在仓库根目录执行：

```bash
nvm use 24
npm install
npm run electron:dev:openclaw
```

在 PowerShell 中，可用 `nvm use (Get-Content .nvmrc -Raw).Trim()` 选中仓库指定的完整版本。Electron 开发脚本优先使用 `package.json` 的 `devServer.port`，端口被占用时会选择空闲端口，并在终端打印实际值。

首次启动会准备当前平台的 OpenClaw runtime 和开发资源。只修改应用代码时，可直接运行 `npm run electron:dev`，它会沿用已准备运行时中的原生扩展和默认启用声明。更新运行时补丁、原生扩展或其包元数据后，按[重新准备运行时](#重新准备运行时)更新，再启动应用。

Windows 普通开发启动与安装版共用固定 AppData 下的 `storage-location.json` 和单实例锁。安装版完成迁移后，运行 `npm run electron:dev` 即使用同一数据目录。数据位置暂不可用时，开发启动直接退出。

需要独立测试数据时，继续使用 `electron:dev:isolated` 或显式设置 `JUSTDO_DEV_USER_DATA_DIR`。同生产 profile 的旧根或目标路径不视为独立目录，仍读取实际活动位置。数据目录搬迁及其离线阶段由 Windows 安装版发起，见[数据目录管理](features/app/data-directory.md)。

Windows Electron 开发版可从「设置 → 应用管理 → 关于与帮助」的更新区下方点击「运行诊断」。使用独立测试数据目录验证实际修复写入。开发进程接管和可修复范围见[修复模式](features/app/repair-mode.md)。

`electron:dev` 和隔离开发入口都会先构建独立 App 插件，首次检出无需手工生成 `build/app-plugins/catalog.json`。修改插件源码后重新运行对应启动命令即可生成当前产物；运行中的应用仍遵守插件代次与重启契约。

| 命令                                                                     | 用途                                        |
| ------------------------------------------------------------------------ | ------------------------------------------- |
| `npm run electron:dev:openclaw`                                          | 准备 host runtime 并启动完整桌面应用        |
| `npm run electron:dev`                                                   | 使用已准备的 runtime，编译并启动桌面应用    |
| `npm run dev`                                                            | 只启动 Vite，调试前端                       |
| `npm run electron:dev:isolated`                                          | 使用独立数据目录启动；需先准备 host runtime |
| `npm run startup:preview -- --route upgrade --language zh --theme light` | 单独预览启动界面，不连接用户数据或 Gateway  |

退出开发会话时按 Ctrl+C，等待应用和 Gateway 清理完成。已有应用实例时，先从托盘彻底退出，再启动开发版。进程监督机制见[进程模型](architecture/03-process-model.md)，退出预算由 [`shutdownPolicy.json`](../src/shared/app/shutdownPolicy.json) 统一定义。

## 打包

| 命令                     | 产物 / 用途                                    |
| ------------------------ | ---------------------------------------------- |
| `npm run dist:win`       | Windows x64 安装包（NSIS）                     |
| `npm run dist:mac`       | macOS 打包入口；前置脚本准备 arm64 runtime     |
| `npm run dist:mac:arm64` | Apple Silicon 安装包（DMG），显式指定 arm64    |
| `npm run dist:mac:x64`   | Intel Mac 安装包（DMG），显式指定 x64          |
| `npm run dist:linux`     | Linux AppImage / deb；前置脚本准备 x64 runtime |
| `npm run pack`           | 生成应用目录包，不生成安装器                   |
| `npm run dist`           | 按 Electron Builder 默认平台配置生成安装包     |

产物统一输出到 `release/`。`dist:win` 验证版本和品牌元数据、准备插件声明的离线资源后，**清空 `release/`**，再校验并复用或重建 Windows runtime。Builder 的打包 hook 准备 MinGit、Python 和本地语音引擎。正常重复打包无需设置 `OPENCLAW_FORCE_INSTALL`。

`pack` / `dist` 需要事先准备匹配目标平台的 runtime；发布时优先使用对应平台命令。macOS 建议使用显式架构命令，确保应用与 runtime 架构一致。

构建机无法访问资源下载地址时，按[离线下载清单](offline-downloads.md)预置仓库缓存。npm 依赖、OpenClaw 原包及其注册表元数据由 npm 准备，构建机需配置可访问的注册表或具备对应的 npm 缓存。Windows 从零准备 Python 还需获取 pip 和锁定的依赖包，也可复用已通过检查的 Python 产物。安装版使用随包运行时。打包机制见[工程构建与发布](architecture/12-tech-stack.md)，Windows 资源准备见[安装器说明](windows-installer.md#startup-resource-ownership)。

## 重新准备运行时

只准备当前平台 runtime、不启动应用：

```bash
npm run openclaw:runtime:host
```

首次准备声明了 `bundledAssets` 的内置扩展时，可先运行 `npm run plugins:assets:prepare -- --ensure --download`。`electron:dev:openclaw` 已包含这一步。`openclaw:runtime:host` 在切换运行时前会请求已登记的开发实例退出。

运行时资源布局变化或增删声明 `bundledAssets` 的内置扩展都会改变 runtime 构建配方。开发准备遇到旧配方的冻结快照时，从锁定的原始包完整重建。PowerShell：

```powershell
$env:OPENCLAW_FORCE_INSTALL = '1'
try {
  npm run openclaw:runtime:host
} finally {
  Remove-Item Env:OPENCLAW_FORCE_INSTALL -ErrorAction SilentlyContinue
}
```

macOS / Linux：

```bash
OPENCLAW_FORCE_INSTALL=1 npm run openclaw:runtime:host
```

升级 OpenClaw 版本前阅读[升级检查清单](upgrade-checklist/checklist.md)；补丁规则与验证见[运行时补丁指南](openclaw-runtime-patches.md)。

修改随包桌面使用说明后，重新准备运行时再验证助手读取结果。同步步骤和产物校验见[运行时文档](architecture/runtime-documentation.md)。

## 检查与测试

代码变更按影响范围运行检查；发布前通常执行：

```bash
npm run lint
npm run build
npm run compile:electron
npm test
```

`npm test` 先应用仓库已有的依赖补丁，再为本次测试准备独立的 Node SQLite 模块；
不替换应用的 Electron 原生二进制，因此运行中的桌面实例不会与测试争用该文件。
模块在真实 Node 子进程中创建内存数据库验证，通过后传入主工程和独立插件测试，
全部子进程退出后只清理本次拥有的目录。实现见[测试依赖准备脚本](../scripts/test/sqlite-test-module.cjs)。
显式设置 `SQLITE_TEST_MODULE` 可以使用已经准备好的兼容模块；运行器仍验证它，但不删除外部模块。
需要修复应用的 Electron 原生依赖时运行 `npm run rebuild:electron-native`。

默认全量运行会执行主工程和所有独立 App 插件测试，即使其中某个套件失败也继续收集其余结果，
最终只要存在失败就返回失败。使用 `npm test -- <测试文件>` 只执行指定范围。

原生 reasoning 测试优先选择已准备的锁定版本构建目录，其次选择
`vendor/openclaw-runtime/current`。显式的 `JUSTDO_EXECUTION_PRISTINE_DIR` 或
`OPENCLAW_TEST_NATIVE_RUNTIME_DIR` 不可用、选中的产物不完整或版本不匹配时明确失败，
不会悄悄改用另一份运行时或跳过必需覆盖。当前补丁形态继续由实际转换与原生行为测试核验。

仅修改文档时运行 `git diff --check`，并检查改动 Markdown 的格式和本地链接；不需要构建或运行全量测试。

## 日志与排障

先查看故障时间段的 Main 和 Gateway 日志，再按 `sessionId`、`runId` 和时间戳关联。

| 日志                    | Windows 默认位置                                    |
| ----------------------- | --------------------------------------------------- |
| Main                    | `%APPDATA%/<productName>/logs/main-YYYY-MM-DD.log`  |
| Cowork                  | `%APPDATA%/<productName>/logs/cowork.log`           |
| Gateway 摘要            | `%APPDATA%/<productName>/openclaw/logs/gateway.log` |
| OpenClaw 完整 JSON 日志 | 以 `[gateway] log file:` 输出的路径为准             |

`productName` 来自 `package.json`；隔离开发会话使用独立数据目录。Gateway 摘要会省略部分事件，缺少记录不能证明事件未发生；终端重定向文件只是控制台捕获。

Main 逐行接收 Gateway 的 stdout 和 stderr。单行最多 65,536 个 UTF-16 码元，超限行以固定标记替代，
到下一个换行后继续记录。超长的原生重载记录仍按固定前缀识别事件，配置生效沿用原生回执与核对流程。
stdout 按运行保留高频传输流首尾，最多暂存 128 个运行。超过容量时先写出
最早暂存的尾条，防止结束事件缺失时累积诊断内容。

`cowork.log` 的新记录每条占一行，消息和附加字段中的换行写为 `\r`、`\n`，
可用 `rg` 按标签或字段查找整条记录。

### Windows 长时间运行后的内存排查

安装版的 OpenClaw Gateway 和部分工具或 MCP 服务以 `node.exe` 运行。开发时还会有
Vite 的 Node 进程。在故障电脑正常使用时和出现卡顿时各执行一次以下只读采样，
保留时间、进程 ID、父进程 ID、进程创建时间、工作集和私有提交内存。

```powershell
Get-Date -Format o
Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" -Property Name,ProcessId,ParentProcessId,CreationDate,WorkingSetSize,PrivatePageCount |
  Sort-Object PrivatePageCount -Descending |
  Select-Object ProcessId,ParentProcessId,CreationDate,
    @{n='WorkingSetMiB';e={[math]::Round($_.WorkingSetSize / 1MB)}},
    @{n='PrivateCommitMiB';e={[math]::Round($_.PrivatePageCount / 1MB)}} |
  Format-Table -AutoSize | Out-String -Width 160
```

用 Main 日志的 `gateway process spawned` 识别本次 Gateway PID。结合父 PID 与创建时间，
观察同一 Gateway 的直接 Node 子进程是否持续累积。其他父进程可按 PID 在任务管理器的
“详细信息”中查找，再用“打开文件所在的位置”核对归属。
分享排查数据时保留上表与故障时间即可，命令行可能含有凭据。
关窗口会将安装版留在托盘，需要立即释放应用内存时，先保存工作并等正在执行的任务结束，
再从托盘菜单退出或重启应用。设置中的引擎重启通常复用原 Gateway 进程。

### 日志采集与保留

收到用户日志后，需要分享小体积认证证据时，可运行
[`collect-model-auth-evidence.ps1`](../scripts/diagnostics/collect-model-auth-evidence.ps1)：

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -STA -File .\scripts\diagnostics\collect-model-auth-evidence.ps1
```

弹窗中多选收到的 Main、Gateway 或原生 JSON 日志，脚本自动定位最近一次认证故障，
默认提取前 30 分钟和后 5 分钟的受控字段，桌面生成最多 16 KiB 的单行事件 TXT。
`-ErrorTime '2026-11-04T21:30:00+08:00'` 可指定故障时间，`-MaxKiB 4` 可进一步缩小。
报告仅保留事件、固定原因码、数值／布尔状态和源文件别名行号，不复制日志原文、
文件名／路径、账号、凭据或聊天内容。未知字段与未识别的记录会被丢弃；
报告缺少某事件不能证明它未发生，需结合读取／截断统计和原日志范围判断。
重复统计表示日志记录数，不能据此推算故障次数。提取不修改原文件，
也不读取本机登录配置或启动 Gateway。

Main 统一维护应用写入的 Main、Cowork 和 Gateway 摘要日志。单文件上限分别为
80 MiB、5 MiB 和 20 MiB；写入前检查本条记录是否会超限，必要时先轮转，每个
文件只保留一个备份，名称分别为 `main-YYYY-MM-DD.old.log`、`cowork.log.old`
和 `gateway.log.old`。单条记录本身超过所属文件上限时，保留有界 UTF-8 内容和
明确的截断标记。Main 仍按 UTC 日期分文件。

首次真实日志写入后执行维护，运行期间每 5 分钟再次执行，不要求重启。超过
7 天未修改的日志会被清理，包括空闲的 Cowork、Gateway 当前文件；受管日志在
用户日志目录和 `openclaw/logs` 中共享 500 MiB 的总容量预算。
写入即将超过预算时也会触发清理，按修改
时间优先删除最旧的非活动文件。macOS 的 Main 日志目录同样计入预算。已有
超大文件也纳入轮转与容量维护。维护只匹配明确的日志文件名，不递归扫描或
跟随符号链接、目录联接，不清理数据库、会话记录或其他文件。

用户目录中的当日日志写入失败时，Main 依次尝试同目录的 `main-YYYY-MM-DD.1.log`、
`main-YYYY-MM-DD.2.log`、`main-YYYY-MM-DD.3.log`，并在写入成功后记录原始错误。
Main 优先写入当天最后成功的文件，下一个 UTC 日期恢复尝试正常日文件。
编号文件遵循相同的大小、保留期和共享容量限制，轮转备份如
`main-YYYY-MM-DD.1.old.log`。已有的 `.recovery.log` 和 `.recovery.old.log`
继续纳入保留、导出和诊断。
轮转或容量回收失败时，不向已超限文件继续追加。用户目录的写入位置都失败时，
Main 保留控制台输出。Main 运行日志的写入、维护和导出均使用用户日志目录。
若任一受管目录无法枚举、总容量无法确认，暂停后续磁盘日志写入，保留控制台
输出，待后续盘点恢复；无法删除的既有超额文件不能强制回收，也不继续扩大占用。
清理、轮转及导出失败不阻断应用启动。日志导出与诊断包含仍保留的轮转备份；
达到保留期或容量预算后删除的历史不能恢复。上述 500 MiB 预算仅覆盖应用受管
日志，OpenClaw 完整 JSON 日志的写入与保留仍由 OpenClaw 负责。

启动失败先查 Main 初始化、原生模块和 runtime；聊天执行异常再对照 Gateway 日志与[会话诊断](features/execution/session-diagnostics.md)。分享日志前脱敏，不提交原始日志、数据库或完整配置。

侧边栏网页加载失败时，在 Main 日志按 `[BrowserNetworkDiagnostics]` 筛选即可提取单行 JSON
证据；`load-failed` 和 `proxy-check` 通过 `diagnosticId` 关联。普通“导出日志”已包含这些记录。
路由与 TCP 检查的含义、频控及取消边界见[浏览器网络故障日志](features/browser/browser-settings-design.md#浏览器网络故障日志)。

代码职责与协作约定见根目录 [AGENTS.md](../AGENTS.md)；按领域查阅[功能索引](features/README.md)，脚本实现见 [`scripts/README.md`](../scripts/README.md)。
