# OpenClaw Runtime Patch 操作指南

## 1. 定位

JustDo 是 OpenClaw 的桌面前端和运行时宿主，不维护 OpenClaw 核心的长期 fork。内网 OpenAI provider 使用版本锁定的本地源码替换，单独记录上游基线及升级差异。Runtime patch 只用于当前锁定 npm 版本缺失、且无法在 JustDo Adapter/UI/config 层正确补齐的兼容能力。每个 patch 必须可审计、原子、可验证并有明确删除条件。幂等只适用于当前精确补丁形态；遇到历史或部分应用标记必须失败，从锁定 pristine 包重建，不能添加就地升级兼容逻辑。

锁定版本以 [`package.json`](../package.json) 的 `openclaw.version` 为准；对应补丁位于
`scripts/patches/<version>/`。当前能力总账见 [补丁目录 README](../scripts/patches/v2026.12.10/README.md)。

升级前必须先读[OpenClaw 升级检查清单](upgrade-checklist/checklist.md)，包括补丁、SDK 共享、本地 OpenAI 源码替换与产物验收。

该目录的 `README.md` 是能力、上游原始证据、依赖关系、测试和删除条件的唯一权威总账。本文只说明工程流程，不能维护另一份逐文件行为副本。

构建 recipe 覆盖 Main 的 `openclawConfigSync.ts` 以及配置结构、校验、助手、模型、插件、语音和执行策略的投影源文件。

语音构建输入还包含纯协议 SDK 和实际消费它的插件生产源码。协议编解码或消费代码变化、删除都会改变指纹，不能仅绑定插件入口或清单。删除专用 Worker 或依赖后，资源准备整体替换插件并重新判定依赖复用，不保留旧 Worker 产物或旧依赖目录；测试和说明文档不作为这组生产源码输入。

## 2. 当前锁定供应链

目标是 `package.json.openclaw.version` 锁定的未经修改 npm 产物。目标补丁目录的
`source-lock.json` 记录精确 npm integrity 与 tarball SHA-256。开发 Node 版本由
[`.nvmrc`](../.nvmrc) 和 [`package.json`](../package.json) 的 `engines.node` 定义；
打包运行时的独立 Node 来源按 runtime 构建配置核对。

Patch 工具拒绝：

- 未通过 pristine contracts 的源码；
- npm integrity/tarball hash 不匹配的包；
- 来源未知、部分修改或旧版本 bundle；
- 已经部分应用、但没有完整证明的 runtime；
- patch 顺序、helper、source lock 或 build recipe 改变后的陈旧 manifest。

非锁定版本的补丁目录仅供历史追溯。不能从旧编号推断当前依赖，也不能复制旧 anchor 伪装成升级。

## 3. 当前补丁清单

能力、上游原生证据、补丁文件和移除条件统一见[当前版本目录 README](../scripts/patches/v2026.12.10/README.md)。这里不再维护第二份逐文件清单，避免新增补丁后留下不完整的数量和能力声明。

Thinking/history、工具发现、原生 task queue/join、审批和 compaction 等能力优先使用锁定版本的原生契约；Runtime Services 承接产品需要的受限读取和投影。新增缺口前先核对公开 plugin/Gateway API，再判断是否确实需要补丁。

可组合的 provider 行为放在普通 Extension 源码；宿主启动和配置行为放在 Main；
需要原生 actor/authority 的较大实现放在 `src/main/openclaw/runtime/native-support/`，
patch 只接入显式原生依赖。支持模块通过事务工具复制并校验精确字节，最终 bundle
校验完整实现和绑定；普通源码也必须纳入 build recipe，不能因移出补丁目录而绕过
构建证明。OpenAI 使用版本锁定的本地源码包整体替换，保留唯一插件身份，并在裁剪清单
明确禁用上游副本；不能合并目录或依赖对编译产物做文本替换。来源清单保留仍使用文件
的原始上游 hash，不要求分发已经删除的专属语音模块。重新准备资源时也不得从上游目录
补回这些源码、Worker 或依赖。

## 4. 何时允许增加 Patch

只有以下类型通常成立：

- OpenClaw 当前版本缺少 JustDo 必需的 Gateway/API 语义；
- 平台或打包 runtime 兼容缺口只能在上游生成物处修正；
- 已证实的 upstream race 需要窄范围 guard；
- 产品短期不能等待上游发布，但已有可删除条件。

以下情况应改 JustDo，而非 patch runtime：

- Renderer 显示或 i18n bug；
- Preload/IPC/SQLite/Adapter 映射错误；
- JustDo 自己的配置生成不正确；
- 想在 Gateway 深处硬编码产品 UI policy；
- 通过另一套 session/run/task 数据库弥补设计问题。

新增 patch 前须取得用户明确批准，记录应用层和 Runtime Services 为什么无法通过受支持的原生 API 满足需求，并由多个 Agent 独立交叉评审。提交时附复现、pristine 上游控制流、最小修改点、安全围栏及上游替代后的删除条件。

## 5. 必需文件头

每个 `.cjs` 在前 16 行必须包含：

```js
// Capability: Independently removable user-visible behavior.
// Target: Exact pristine OpenClaw npm version and missing native behavior.
// Scope: Files, request paths, sessions and platforms affected.
// Safety: Fail-closed boundaries and native paths preserved.
// Remove when: Concrete upstream condition that makes this unnecessary.
```

`Remove when` 不能写“以后上游修复”。应指出可验证的 API/行为，例如“上游所有 context-engine recovery 入口都发布带 session id 的 start/update/end/failed 生命周期”。

## 6. Patch 模块契约

模块至少提供 `applyPatch(runtimeDir, options)` 与 `verifyPatch(runtimeDir, options)`。实现要求：

1. 原始 anchor 唯一；0 个或多个都失败；
2. 已完整 patch 时再次应用不改任何字节；
3. 混合 pristine/patched 状态失败，不尝试猜测修复；
4. 多文件能力先完成全部内存变换和验证，再写入；
5. source pass 与 bundle pass 分别验证；
6. 所有 runtime JavaScript 写入通过 `_patch-utils.js` 的 `writeIfChanged()`；
7. `verifyPatch` 对最终行为 marker/控制流做只读验证，而不是只看注释；
8. 不使用过宽 regex 只为让新上游版本“也能匹配”。

当前 patch phase 使用原子快照建立文件/内容索引，同一文件只解码一次，搜索结果按写入增量更新。绕过 `writeIfChanged` 会让索引和实际文件分叉，因此禁止直接 `fs.writeFile` 修改 runtime JS。

原生支持模块的 bundle 校验按完整源码内容复用最近一次顶层声明索引，仅保留声明范围、绑定次数和惰性初始化摘要，不保留整个 AST。不同 helper/owner 的查询仍分别验证完整语义、声明唯一性和初始化顺序；源码任一字节变化都重新解析，每次查询的声明记录独立，不能复用“校验通过”结论。Cron permission 的应用阶段每个 seam 只变换一次，仍先验证全部目标及混合状态再统一写入。

Gateway bundle 构建会输出伴随文件检查、来源证明、快照、每个补丁的应用/校验、语法检查和 manifest 写入的阶段及耗时。`Copied bundle assets` 只表示资源复制完成，后续补丁校验仍属于构建流程。

## 7. Pristine 验证

`verify-openclaw-pristine-contracts.cjs` 在任何写入前运行。它需要同时证明：

- npm 包确实是目标原始产物；
- 已被上游吸收并从本地删除的能力仍存在；
- 所有保留 patch 的 `verifyPatch` 在 pristine runtime 上失败；
- 每个 anchor 与预期上游控制流一致。

最后一点很重要：若 `verifyPatch` 在原始包上已经成功，说明 patch 可能已经上游化或验证过弱，应停止升级审计，而不是继续应用。

## 8. 原子应用与回滚

`scripts/openclaw/patch-openclaw-runtime.cjs`：

1. 验证 runtime provenance；
2. 列出按编号排序的 patch；
3. 创建所有 JS 目标的事务快照；
4. 顺序运行 `applyPatch`；
5. 对 source 与最终 bundle 运行每个 `verifyPatch`；
6. 全部成功后才写 manifest format 2；
7. 任一 apply/verify 失败时恢复整个快照。

回滚不是“删除 marker”，而是 byte-for-byte 恢复。若回滚自身不完整，runtime 被视为不可用，必须从锁定 tarball 重建。

## 9. Manifest Format 2

`runtime-patch-manifest.json` 是打包证明，不只是 patch 文件名列表。它绑定：

- npm integrity 与 tarball hash；
- platform/architecture；
- 有序 patch 内容哈希；
- patch helper 与 source-lock 哈希；
- build recipe fingerprint；
- package/dependency lock；
- immutable runtime artifacts；
- 最终 bundle/package/companion 文件字节。

当前精确补丁还会修改锁定的 `@openclaw/ai` transport 和 reasoning partitioner。这两个依赖目标与
根 `dist/` 一样进入事务快照、索引、语法检查和回滚；依赖入口及 package 身份
写入 manifest 的 `patchDependencyArtifacts`，冻结产物与 Windows 归档验证均核对。
不能扩大为对任意 `node_modules` 文件进行无界搜索或写入。旧 manifest 缺少这些
字节证明时，须从 pristine 包重建，不能给旧运行时补写证明。

028 的原生部分保留公开正文增量、消息归属及真实 message_end 的 commentary 保留集合，
并将这些事实带入现有有界 in-flight 快照。预览交接、工具回滚后的显示协调以及
重连时避免累计文字重复追加均在 Renderer 完成。原生 assistant itemId 与 preamble
signature 没有可推导的共同消息身份，公开 provider wrapper 又拿不到尚未解析的 SSE，
因此这两处事实缺口仍需精确补丁。不得重新引入原生发布回执表、私有批量发布方法或 FIFO。
当前契约和撤除条件见[补丁 028](../scripts/patches/v2026.12.10/028-reasoning-completions-streaming.cjs)。

034 补充通用 commentary 的整消息累计范围事实，在现有 delivery 入口对有精确消息
身份的非 Responses 说明使用完整 source message 的原生提取。028 仅在既有 scope
中传递事实，Renderer 负责快照显示。不得拆块清洗正文或通过相似文字猜测覆盖关系；
完成集合、原生身份、Responses、无消息身份的旧路径及 durable 交付保持原契约。
原生缺口见[当前补丁总账](../scripts/patches/v2026.12.10/README.md#保留的能力)，删除条件见[补丁 034](../scripts/patches/v2026.12.10/034-commentary-block-ownership.cjs)。

任何 patch 重排、helper 改动、bundle 重建、cache 污染或打包遗漏都会使 manifest 失效。Electron Builder 在打包前和 staged product 上再次验证；Windows 还会流式解码并验证 `win-resources.tar.zst`。分发包按设计省略重复的 `gateway.asar` 和独立 Worker 部署归档 `dist/worker-artifacts/`，保留全部本机 Worker；原始 runtime、inventory 和来源证明保持完整，不改写哈希隐藏打包裁剪。

## 10. 常用命令

为当前开发平台准备 runtime：

```bash
npm run openclaw:runtime:host
```

显式平台 runtime：

```bash
npm run openclaw:runtime:win-x64
npm run openclaw:runtime:win-arm64
npm run openclaw:runtime:mac-x64
npm run openclaw:runtime:mac-arm64
npm run openclaw:runtime:linux-x64
npm run openclaw:runtime:linux-arm64
```

只验证已准备 runtime：

```bash
npm run openclaw:patches:verify
```

完整平台命令依次安装/同步 runtime、bundle Gateway、同步 plugins/resources、预编译 extensions 并 prune。不要把仅运行 patch 单元测试当作 platform runtime 已准备完成。

同步 `current` 时，每次都检查归档中的入口与 `dist/` 文件，只解出缺失文件，保留已有文件；不能以 CLI 主入口存在推断 native worker 已完整解包。解包必须区分目录与文件，文件读取或写入失败应立即中止，不能当作目录跳过。冻结 bundle 的复用检查与打包 manifest 检查也验证所有被 bundle 引用的 worker/module companion 均为磁盘上的普通文件，避免会话或定时任务启动后才发现缺失。

## 11. 变更验证

Patch 修改至少执行：

1. 对锁定 pristine runtime 的首次应用；
2. 对已 patch runtime 的第二次应用，确认零字节变化；
3. `npm run openclaw:patches:verify`；
4. 当前目标版本总账列出的单项回归测试；
5. 受影响 Main Adapter/Renderer tests；
6. 真实 runtime smoke；
7. 若涉及平台兼容，至少目标平台的打包/启动 smoke；
8. `git diff --check` 和文档同步。

目标 README 的测试表是能力到 test 的权威映射。测试要同时覆盖 pristine failure、patched behavior、idempotence、source/bundle 原子性和安全负例。

## 12. OpenClaw 升级流程

升级 `package.json.openclaw.version` 时：

1. 获取新 npm tarball，记录 integrity/hash/schema/Node 要求；
2. 在完全未修改产物上复现每个旧能力缺口；
3. 标记“上游已吸收、仍缺失、语义变化、JustDo 已不需要”；
4. 先删除已吸收 patch 及只为其存在的 Adapter 兼容；
5. 新建 `scripts/patches/<new-version>/`，不要复制旧目录后逐个修到能跑；
6. 为仍缺失能力重新定位唯一 anchor、重写 pristine evidence；
7. 保留沿用能力的编号，更新执行顺序和依赖图；
8. 更新 source lock、build recipe、manifest 验证与 focused tests；
9. 运行全部目标平台 runtime/packaging 验证；
10. 更新目标 README、本指南及相关 feature/architecture 文档。

Generated bundle 的变量名、顺序和文本随版本变化。Anchor 改变应被视为重新审计信号，禁止把 regex 放宽到“差不多匹配”。

## 13. 删除 Patch

删除是一项完整迁移：

- 用 pristine 新版本证明上游行为等价；
- 删除当前版本 patch 或在新版本不再创建；
- 删除依赖该 patch 的事件兼容、feature flag 或测试假设；
- 更新依赖 patch 的编号/顺序；
- 添加“上游承担能力”的 pristine test；
- 重跑原故障场景，尤其是竞态、重启和负例；
- 更新 README 的 upstream disposition。

如果上游只覆盖 happy path，而缺失持久恢复、权限 fence 或错误归因，不能因为名称相似就删除。

## 14. 能力族升级重点

### Thinking/history/tasks

用 pristine contract 测试核对实时 reasoning、history display projection、tool directory、原生子代理会话、决策工具与完成通知，不能以旧 patch 名称或 UI 表象代替上游证据。

### Subagent

核对 `maxConcurrent=1` 时多 child 均被接受、超额 child queued、父 agent 等待所有 required child，以及 Gateway restart 后的原生子任务恢复。完整应用重启也允许普通主会话按原生规则自动恢复；已移除额外的 005 宿主退休策略。分别核对主会话与子任务的原生恢复结果，保留精确身份、并发 owner 与状态竞争保护。

### Approvals

验证可信 ancestry、exec 原生审批时限、automation-permission 的 2/5/10 分钟原生 `timeoutMs`、run suspension、隐藏恢复、stop/failure 清理。其他 plugin/native channel 的上游 timeout 必须保持。

### Compaction

验证 retained user originals、首次/重复/split compaction、90% trigger、provider overflow convergence、emergency handoff、进度 publication 和真实错误归因。至少连续压缩两次并测试 auth/timeout/no-op/abort。

### Platform/MCP

在实际打包运行时验证 Windows `.cmd`、随包 npm/npx 与扩展 stdio MCP。`mcp list/show/status` 以原生合并后的清单核对扩展声明和显式配置覆盖，实际连接与当前会话工具准入分别验证。命令入口和复验范围见[升级检查清单](upgrade-checklist/checklist.md#91-管理安装与有效清单)。

## 15. 禁止事项

- 手工编辑已经安装的 runtime 作为最终修复；
- 在历史版本目录上继续叠加当前能力；
- 直接写 generated JS 绕过 patch transaction；
- 用总 marker 代替各子修改验证；
- 在 patch 中读取 SQLite/UI label 决定 Gateway 事实；
- 打印 prompt、reasoning、凭证或原生日志敏感内容；
- 为赶上游升级而接受部分 patch 状态；
- 未更新目标 README 就合并 patch 变更。

## 16. 故障处理

Patch 失败时保留完整错误中的 patch label、target file、anchor count 与 phase，但分享日志前检查敏感内容。不要在未知 runtime 上继续试探性修改。正确恢复路径是删除/隔离该构建产物，从锁定 tarball 重新安装，再用修正后的 patch pass 完整应用。

打包验证失败时区分：provenance、manifest stale、artifact hash、platform mismatch、patch verify 或 staged package omission。不要通过跳过 Electron Builder hook 生成安装包。

## 17. 文档责任

- `scripts/patches/v2026.12.10/README.md`：当前能力事实与逐 patch 总账；
- 本文：通用生命周期与操作规范；
- `docs/architecture/openclaw-gateway-capability-matrix.md`：App 与 Gateway 能力边界；
- feature docs：用户可见行为与维护约束；
- 本指南不保存旧 patch 清单副本。

任何 patch 增删、编号、职责或删除条件变化，都必须在同一变更中同步这些受影响文档。

## 18. 工具链代码地图

| 阶段                  | 实现入口                                                         | 证明内容                                          |
| --------------------- | ---------------------------------------------------------------- | ------------------------------------------------- |
| Pristine contract     | `scripts/openclaw/verify-openclaw-pristine-contracts.cjs`        | provenance、上游已吸收能力、保留patch在原包未生效 |
| Patch transaction     | `scripts/openclaw/patch-openclaw-runtime.cjs`                    | 顺序、快照、apply/verify、失败回滚、manifest写入  |
| Patch utilities       | `scripts/patches/v2026.12.10/_patch-utils.js`                     | 唯一anchor、write-if-changed、索引一致性          |
| Runtime install/stage | `install-openclaw-runtime.cjs`、`openclaw-runtime-staging.cjs`   | 固定source到目标platform staging                  |
| Gateway bundle        | `bundle-openclaw-gateway.cjs`、`openclaw-runtime-companions.cjs` | 固定 worker/module companion URL 并验证产物完整性 |
| Runtime docs          | `sync-openclaw-runtime-resources.cjs` 调用 `sync-managed-docs.cjs` | 同步产品指南、角色模板与原生配置参考，校验随包文档布局 |
| Freeze                | `openclaw-runtime-freeze.cjs`                                    | 构建输入和immutable artifact指纹                  |
| Package verify        | `verify-openclaw-runtime-patches.cjs`                            | prepared/staged runtime与manifest一致             |
| Prune                 | `prune-openclaw-runtime.cjs`                                     | 删除非运行文件且保留allowlisted capability资源    |

## 19. 失败分类与恢复

| 失败                 | 含义                                 | 正确恢复                            |
| -------------------- | ------------------------------------ | ----------------------------------- |
| Provenance/hash不符  | 输入不是锁定pristine npm产物         | 丢弃构建目录，从锁定tarball重装     |
| Anchor 0/multiple    | 上游控制流变化或匹配过宽             | 重新审计源码并重写唯一anchor        |
| Verify在pristine成功 | 能力可能已上游化或验证器太弱         | 停止应用，确认upstream disposition  |
| Apply中途失败        | transaction未完成                    | 自动字节回滚；回滚异常则重建runtime |
| Idempotence改变字节  | patch检测/写入不稳定                 | 修复完整patched-state识别           |
| Manifest stale       | patch/helper/recipe/artifact发生变化 | 从合法输入完整重建，不手改manifest  |
| Staged package遗漏   | builder/prune/archive配置错误        | 修正pack pipeline并重新生成产物     |

不要通过跳过verify、删除manifest或手工补generated bundle“救活”发布目录。这会让源码、bundle和证明永久分叉。

## 20. 测试层级与不能互相替代的证据

1. `tests/openclaw/runtime/pristine-contracts.test.ts`：证明锁定原包与原生契约。
2. `tests/openclaw/patches/` 下目标版本的用例及该版本总账列出的其他测试覆盖单项能力、负例和补丁安全。旧版本的夹具及原生探针只提供对应版本的证据。
3. 当前版本 `_patch-utils.js` 的写入/索引回归：证明唯一 anchor、幂等及事务约束，具体入口以总账为准。
4. `tests/openclaw/runtime/runtime-patch-manifest.test.ts`：证明 manifest 绑定与篡改检测。
5. Runtime staging/freeze/prune tests：证明供应链与最终文件集。
6. Main adapter/shared/Renderer tests：证明JustDo consumer理解patched wire contract。
7. Packaged runtime smoke：证明目标OS、Node、bundle、child process和真实Gateway协作。

前五层通过但consumer失败，能力仍不可用；mock consumer通过但packaged smoke失败，也不能发布。

## 21. Patch Review 模板

每个新增或重写patch的审查描述应回答：

- 用户可见故障和最小复现是什么？
- pristine目标文件、函数、控制流和唯一anchor证据是什么？
- 为什么Gateway公共RPC/event/config或JustDo adapter无法承担？
- 修改哪些source/bundle文件，跨文件写入是否原子？
- 正常、重复应用、partial state、错误输入和竞态如何处理？
- 是否改变权限、credential、prompt/history、文件/命令或外部投递边界？
- consumer如何检测/使用能力，wire contract是什么？
- upstream issue/等价能力与可删除条件是什么？
- 需要更新哪些feature、architecture、matrix、manifest和platform测试？

## 22. Patch 变更完成条件

锁定输入可验证；pristine缺口可复现；首次应用成功且二次零字节变化；任一失败全量回滚；source/bundle verify均检查真实控制流；manifest format 2更新；focused、consumer、staging/freeze/prune与目标平台smoke通过；README记录能力/关系/删除条件；release构建没有使用历史或手工修改runtime。
