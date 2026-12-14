# Windows 原生任务沙盒：准入、配置与失效边界

Windows 可选命令沙盒使用官方 mxc 后端及短生命周期 ProcessContainer。它限制 Gateway 发起的命令与文件工具，不限制整个 Main、模型网络请求或应用内浏览器；它也不替代 Electron Renderer sandbox。

## 1. 用户选择如何变成执行策略

默认 executionMode=local，旧 container/auto 归一化到 local。选择 sandbox 之前，WindowsSandboxService 检查平台、插件、固定二进制、执行器宿主能力与真实隔离进程；失败不降级到 host exec。

```mermaid
flowchart LR
  UI[安全设置] --> IPC[WindowsSandbox IPC]
  IPC --> Probe[二进制 / 执行器宿主探测 / 真实探针]
  Probe --> Config[受管配置同步]
  Config --> Gateway[Gateway]
  Gateway --> MXC[mxc 插件]
  MXC --> PC[短生命周期 ProcessContainer]
  PC --> Result[原生命令 / 文件结果]
```

本机模式显式关闭 mxc，不要求所有 Windows 机器具有可用 ProcessContainer。状态获取、初始化、修复和打开诊断是不同操作，查询状态本身不应默默提权修复系统。

## 2. 就绪状态的含义

判断顺序是宿主能力 → 插件和二进制完整性 → 真实隔离启动 → 必需文件能力。任何一步失败都保留具体原因；元数据 ACE 的建议准备不能替代真实启动成功。

共享状态包括 unsupported_platform、plugin_missing、host_preparation_recommended、ready、check_failed，并附 supported/helperAvailable/initialized/ready 等字段。自检失败时，设置页显示原生错误、处理提示和已有诊断目录的打开按钮；组件缺失时说明重新安装的处理方式。刷新失败也应显示错误并允许重试。

插件目录存在只通过第一层检查。服务验证 wxc-exec 和 wxc-host-prep 的 SHA-256，再运行该执行器的 `--probe`，只接受 base-container、appcontainer-bfs 或 appcontainer-dacl 隔离层级，随后实际运行无网络 ProcessContainer；两项成功探针按执行器 hash 缓存。更换二进制不能复用旧成功结果。

真实探针只授命令处理器所在 System32 目录只读与单次独立临时目录读写，将工作目录和 TEMP/TMP 指向该临时目录，并在成功或失败后清理。显式环境只传必要 Windows 路径变量；BaseContainer API 需要 LOCALAPPDATA，但此变量不增加文件授权。不能将整个系统盘设为只读，或授整个用户临时目录读写：DACL 兼容隔离可能因此要求普通用户修改系统盘根目录的 ACL，造成错误拒绝。设置页保留有界的原生错误摘要，不显示执行参数中的配置编码及请求 envelope。

IsoEnvBroker 属于 Windows 的实验性 IsolationSession，不能作为 ProcessContainer 的准入条件。OpenClaw 2026.10.7 插件原生通过同一个实际执行器的 `--probe` 核对就绪状态，旧构建替换已删除，同时保留层级警告与探测失败拒绝注册的边界。显式 mxcBinaryPath 覆盖也必须探测该覆盖路径。这个后端不要求启用 Windows 可选功能中的 Windows Sandbox，不能提供安装无关服务的按钮来处理误判。

系统盘准备仅针对 appcontainer-dacl 隔离层级，通过沙盒内读取根目录属性判断，不解析本地化 icacls 字符串。属性探针不额外授权系统盘根目录，不枚举目录内容，也不重定向到 NUL：原生 helper 仅授元数据 ACE，不授 FILE_LIST_DIRECTORY，NUL 则有独立的准备要求。base-container 和 appcontainer-bfs 无须系统盘 ACL 准备。缺少相关 ACE 可以是建议准备而不是完全不可用；UI 应区别“可运行但元数据访问受限”和“无法创建隔离进程”。

## 3. 文件与网络能力

工作区可读写，物化 Skill 与必要系统路径只读，未授权宿主路径不可见。命令结束销毁容器，不创建长期本地沙盒账号。SDK 0.9.0 使用原生 `destroyOnExit:true`、`preservePolicy:false`，不再保留重复生命周期 build patch。取消、超时和子进程清理必须作用到原生隔离执行，不能只关闭等待 Promise。

默认 network=none。用户显式允许联网后使用 default 和 internetClient capability；当前没有域名白名单。开启网络不改变文件系统授权，也不等于允许访问所有宿主文件。

MXC SDK 的请求 envelope 仍可能进入原生进程 argv，具备宿主进程检查权限的同用户可能观察。长期密钥不应作为沙盒命令/env 参数；不能把 AppContainer 描述成对宿主管理员保密的边界。

## 4. 原生配置投影

sandbox 模式生成 agents.defaults.sandbox 的 mode=all、backend=mxc、scope=session、workspaceAccess=rw，tools.exec.host=sandbox 与 fs.workspaceOnly=true，并启用 mxc 的 processcontainer containment。

这些是全局后端选择与基础策略；会话 mode/root 仍按每次准入核对。单个会话失败不能悄悄切到 local 或全局 full。手动修改生成后的 JSON 也不是产品设置的长期权威。

OpenClaw 的 Docker 风格 Skill 物化默认可能形成“可写工作区内嵌只读目录”，ProcessContainer 无法安全表达该重叠。当前版本补丁为 mxc 使用工作区外物化路径并授只读，Docker/SSH 语义不受改写。

## 5. 显式系统准备

用户可在设置页触发带 UAC 的 wxc-host-prep prepare-system-drive。提权前和提权后的 helper 都重新验证固定 hash 与 Microsoft Authenticode，防止安装文件被替换后执行。

### 提权请求和双重校验

UAC 可以重建目标进程环境。经验证的 helper 路径、固定 hash、签名指纹和系统盘根目录以 Base64 JSON 数据嵌入提权 EncodedCommand，不依赖临时环境变量继承，也不将路径拼成可执行脚本。helper 使用固定子命令和显式 `--target`。校验只加载 Windows PowerShell 自带模块，诊断输出固定为 UTF-8。两层 PowerShell 均将错误作为终止失败；外层读取结构化结果，缺失退出码、UAC 取消、提权后校验失败和 helper 非零退出都不能当作成功。helper 成功后仍重新运行沙盒探针；根目录元数据依然不可读时显示复查原因。

### 何时允许显示准备入口

DACL 根目录属性探针失败时，Main 以只读 PowerShell/.NET ACL 检查确认原生 helper 的两项元数据 ACE 缺失且无拒绝或冲突规则，才提供显式准备入口。无法读取或确认 ACL 时不能据此提权。即使真实启动也失败，仍可准备；沙盒保持不可选，只有准备后重新执行宿主探测与真实启动检查也通过才可准入。宿主能力探测或二进制完整性错误不能打开此入口。

### 失败与复验

系统准备不是每轮工具执行的隐式前置，更不能为普通状态查询弹提权。拒绝 UAC、helper 缺失或签名验证失败应返回明确错误，保留 local 模式的选择。

## 6. 构建和升级责任

Windows runtime 携带锁定的 `@openclaw/mxc-sandbox` 和 SDK。需检查插件 ID、backend 注册、执行器、host-prep、launcher、目标架构 node-pty 和第三方许可证。插件与 SDK 版本见[二进制清单](../../src/shared/security/mxcNativeBinaries.json)，本版验证范围见[升级验证](../openclaw-upgrades/v2026.12.10/validation.md)。

裁剪按 SDK 的实际 Node 依赖解析定位 node-pty，允许 npm 将其提升到同一插件的
node_modules。解析后的包、prebuild 目录和选中架构均核对 realpath，必须仍位于该
插件内；缺失选中架构或通过 junction 越界时在删除任何资产前拒绝。

Windows 合并资源归档保留 MXC 插件及依赖的 LICENSE/NOTICE/README 等法律信息，与 ACPX 使用相同保留规则；打包阶段核对归档内实际存在 SDK 的 `LICENSE.md`，不能仅以源目录文件存在为证据。

运行时从 pristine 包构建并应用当前 skill path 补丁；不能在历史补丁产物上补字符串。macOS/Linux 不携带或启用 mxc，文档和 UI 不应显示跨平台通用沙盒承诺。

## 7. 验证矩阵与排障

| 场景                                        | 预期                          |
| ------------------------------------------- | ----------------------------- |
| workspace 内读写                            | 按 session 权限正常执行       |
| workspace 外路径                            | 拒绝，不回退 host             |
| bundled/managed/project Skill 副本          | 只读可用，来源路径正确        |
| read/write/edit/apply_patch/stat 等文件工具 | 走有效后端，不漏回宿主        |
| network=none                                | 连接失败，子进程继承隔离      |
| 取消/超时                                   | 原生进程结束，无残留执行      |
| 执行器宿主探测/插件/二进制损坏              | fail closed，显示原因并可诊断 |
| 缺少 IsoEnvBroker、原生探针成功             | 正常准入 ProcessContainer     |
| 中文、空格和自定义安装路径                  | 正确解析，不依赖 shell 拼接   |

先看 WindowsSandboxService 的具体 status 和 diagnostics，再查原生 backend 注册与 Gateway 日志。服务测试可验证策略分支，真实隔离验收需在目标 Windows/架构上运行，不能用 mock 探针替代。
