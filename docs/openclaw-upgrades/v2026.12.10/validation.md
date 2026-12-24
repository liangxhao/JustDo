# Windows x64 验证范围

## 上游原包与源码

- 通过。强制安装入口验证发布包 integrity、SHA-256、14 组原生契约和 32 项保留差异。
  按原包和独立依赖的精确字节重建 [90 个文件的指纹](../../../scripts/patches/v2026.12.10/pristine-targets.json)。
  隔离应用、校验和二次应用无新增修改。共享 SDK 状态 owner 检查通过。
- 通过。独立核对 23 个原生数据库 owner 和 14 个目录迁移 owner 的字节和导出。
  合成 schema 45 fixture、fork/rewind/compact 正反例及 WAL 争用对照见补丁总账。
- 通过。Chrome 扩展与 Goal 聚焦测试共 24 个文件、434 项。模块探针与宿主聚焦用例
  分别见[模块报告](module-api-audit.md)和[模型适配](openai.md)。不同入口存在交集，不累加。

## Windows x64 最终运行包

源码标签 v2026.12.10，提交 `0f68edcaed4adacaf1ce2df4d887bf603949b664`。
使用 Node 24.22.1 和本地已有的开发依赖副本，ACPX 独立执行 npm ci。
根目录的全新依赖安装受本地 npm 缓存缺失影响，未验证通过。

| 对象 | SHA-256 |
| --- | --- |
| 补丁集 | a070d0b2eb41eccb9baf45c3741ce1f089b298f34f9150ddee751195150d474f |
| 构建配方 | 24908a2e5b0fce4bc087ae12876ddcd0c89343a9e28ade07bb92e13b6fed54f3 |
| gateway.asar | 3758a867b917f8765ac54f274a9f10522e559b2d97ef47bc849eb1ffe11318cf |
| gateway-bundle.mjs | ccb3bdfcf1333fff1d7ae16ef2a8b2c6422223d25294ab1e0b3bec07b5a0b531 |
| runtime-patch-manifest.json | fe18fb8843dbe1843c37df37f221facf3a23f6127d2bd9e53e9619b2b3c07368 |

- 强制执行 `npm run openclaw:runtime:win-x64`，随后独立验证 32 项补丁。lint、build、compile:electron 均通过。
- 首轮模块检查发现新版拒绝旧压缩配置。移除 mode、recentTurnsPreserve、midTurnPrecheck、maxSummaryChars，配置同步与原生 schema 聚焦验证 289 项通过，随后重建运行包。

## 精简后的回归结果

- 12 组模块契约全部通过。首次与其他测试并行运行时，配置组进程超时。使用相同默认超时单独重跑整个入口通过，覆盖原生协议、配置、注册、工作区、转写、数据库升级 11 项、Electron Main 归档准入和离线会话准备。
- 手动压缩通过真实 Gateway 验证。测试历史由 chat.send 建立，避免外部写入与活跃会话争用。按新版九段检查点返回摘要。提前取消不执行、执行中取消关闭模型请求、再次压缩成功、回执重放不重复调用、跨会话拒绝均通过。缓冲工具流进度另测通过。
- 同伴任务验证自动压缩后继续执行、压缩中取消、服务端上下文溢出和压缩后模型请求失败。成功路径按同一运行的压缩事件和整轮终态核对历史。失败路径核对原生 run-failed-before-reply 通知、物理会话和运行身份，以及 sessions.describe 的 lastRunError 与整轮错误一致。历史通知可晚于终态发布，探针只对该失败场景最多等待 5 秒。模拟服务按上游 checkpoint.ts 的指令识别摘要请求，后续升级需复核该指令。
- 浏览器结果探针通过普通终答、工具前言与终答隔离、NO_REPLY 三种场景。去除非文本块引入的空行，静默响应仅核对真实终态，不以历史缺失断言成功。该探针不启动 Chrome。技能状态探针有一次回环端口占用，重新分配后 20 项均通过。
- npm test 三套分别通过 21,435、1,151、509 项，主套件跳过 241 项。首次全量有 2 项超过 5 秒，分别为无远程仓库的首次提交与 Swarm 百项分批执行。按原超时单进程复跑 sessionExecution.test.ts 57 项、swarm-workflow-batch-engine.test.ts 24 项全部通过。全量首跑的超时仍计入记录。
- 显式绑定最终运行目录，22 个文件 74 项通过、3 项跳过。覆盖凭据、模型认证、扩展装配、技能、记忆、排程、原生语音与运行进度等，与全量用例有交集。
- 使用随包 Node 运行隔离 Gateway。chat-stream-smoke --run-progress 在 69,584 字符参数接收完成前已收到进度，工具执行和历史回读通过。pending-input-smoke --steer-now 核对断线恢复、中断和单次消费。技能与 Code Mode 20 项、会话执行归属 4 项和含插件数据的跨盘搬迁通过。
- Electron 开发模式使用独立临时用户目录和本地构建页面，实测运行版本 2026.12.10。首页、三种执行权限、记忆、设置、模型、沙箱、插件、定时任务和任务看板可打开，无 Renderer 页面错误。先核对新用户看板关闭，再通过扩展接口开启。旧探针预写孤立配置会进入旧资料迁移，已去掉预写，改为等待真正的主界面。
- 删除只接受 2026.10.7 和旧分块名的重启恢复夹具与测试。上游工程原有依赖不完整，使用目标 tag 的独立源码快照、补齐的 Worker 依赖及 Vitest 4.1.9 独立配置串行运行 session-restart-resume.test.ts 和 session-restart-resume.scope.test.ts。最初 30 秒超时，单项预算调整到 180 秒后 48 项全部通过。覆盖并发归属、重启准入、队列和权限范围。物理会话替换竞态仅检查原生代码约束，未模拟该竞态。

## 首轮升级记录（补丁精简前）

- 在修正宿主配置前的同补丁集、同 gateway.asar 构建上，原生数据库升级 11 项通过，覆盖占用、取消、回滚和复检。跨盘搬迁分别在无插件夹具和含插件数据时通过，核对历史、凭据、技能链接和源目录清理。
- 首轮运行包的 12 组模块契约全部通过，包含原生协议、配置、扩展注册、工作区、转写、数据库升级 11 项、Electron Main 归档准入和离线会话准备。原生 OpenAI 组合另测 2 项通过。
- 隔离 Gateway 使用本地模拟模型，技能发现和 Code Mode 状态 20 项通过。取消探针按新版整轮终态检查 executionSettled=true、aborted=true、stopReason=stop，并验证取消后写入不可见和已提交数据跨重启保留。
- npm test 的三个套件分别通过 21,428、1,151、510 项，主套件跳过 245 项。专项检查与默认套件有重叠。

## 验收边界

尚未验收真实企业服务、真实模型与设备、物理多屏和长任务。
新装、覆盖安装、断公网冷启动、历史附件完整性及真实 Chrome 配对需独立验收。
未取得可比的旧版首响数据。以上源码和合成验证不能替代安装版验证。

## 合入后的 Windows 安装包体积复核

以已验证的 OpenClaw 2026.12.6 Windows x64 产物为基线。该 EXE 为 336,490,179 字节，
运行时归档为 220,195,502 字节。对照归档成员与精简前 2026.12.10 中选入 Windows
归档的 OpenClaw 源文件，未压缩文件数据增加 19,481,007 字节。其中约 11.9 MB 来自
Smart Canvas 源目录残留的开发依赖。完整组装改用与复用路径相同的源码筛选，生产依赖
继续通过现有的锁定安装交付。Electron 生产构建清理共享输出目录后再生成 Main 和 preload，
避免历史哈希分块叠加到安装包。

Windows 归档同时精简了旧 npm 更新器使用的重复修复数据和 MXC 附带的 Linux ELF 文件。
两类文件在两个运行时版本中均存在。归档保留原始捆绑依赖、上游文件清单和 Windows 沙箱资源。
筛选及校验范围见[安装器资源选择](../../windows-installer.md#release-resource-selection)。

两份 Windows x64 对照包以提交 `b04320801` 的应用源码和同一 OpenClaw 锁定版本构建，
运行时归档均使用 Zstandard 19 和 64 MiB 窗口。旧脚本一侧复现了原工作区实际存在的
Smart Canvas 开发依赖和 Electron 导出分块。

| 产物 | 旧脚本（字节） | 优化后（字节） | 减少（字节） |
| --- | ---: | ---: | ---: |
| Windows EXE | 339,113,611 | 326,665,313 | 12,448,298 |
| `win-resources.tar.zst` | 222,482,333 | 210,285,564 | 12,196,769 |
| 未压缩运行时 tar | 1,107,766,784 | 1,077,009,920 | 30,756,864 |
| `app.asar` | 43,237,499 | 41,654,404 | 1,583,095 |

两份安装包均通过随包 Node/npm/npx、OpenClaw 补丁、Chrome 扩展、Electron ABI 和
NSIS 解码与 CRC 校验。优化版核对了 17 个随包依赖的 `package.json`，并用打包后的 Electron 加载
`tar`，验证五项应用生产依赖可解析。安装包的 SHA-256 为
`ef77b8e5ffaa47451a772574fd1f2a37cfb073807c3275c93acc9b71a0a8d8cd`。
