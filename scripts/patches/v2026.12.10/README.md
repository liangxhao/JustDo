# OpenClaw v2026.12.10 运行时补丁

[源包锁](source-lock.json)绑定官方 `openclaw@2026.12.10` tarball。其 `dist/build-info.json` 的提交与本地 `v2026.12.10` 标签一致，均为 `0f68edcaed4adacaf1ce2df4d887bf603949b664`。依赖补丁使用上游定版的 `@openclaw/ai@2026.12.10` 和 `@openclaw/fs-safe@0.28.2`。补丁编号沿用能力编号，便于对应功能文档和旧版回归记录。

[原始目标清单](pristine-targets.json)记录已保留补丁改动前的文件与 SHA-256。构建在同一事务内应用全部补丁，语法校验覆盖产物中的原生执行文件。完整升级证据和验证限制见[升级记录](../../../docs/openclaw-upgrades/v2026.12.10/README.md)。

## 保留的能力

本版由原生 Windows 插件恢复接管 024，现有 34 项补丁覆盖 92 个原包及依赖文件。

每项复查原生入口、现有产品调用及应用侧替代方案。「行为」是产品或部署差异，「接点」是需要原生所有者提供的接口，「缺陷」是目标仍有的具体错误。实测证据见下文及升级验证记录。

| 补丁 | 当前作用 | v2026.12.10 保留理由 |
| --- | --- | --- |
| [001](001-managed-pip-config-environment.cjs) | 接点。按受管来源传递 Python 配置。 | 配置和值由 JustDo 持有。普通执行和 hook relay 的原生环境仍过滤 `PIP_CONFIG_FILE`、`PYTHONUSERBASE`。 |
| [002](002-final-system-prompt-replacements.cjs) | 接点。应用替换最终系统提示。 | `before_prompt_build` 可贡献上下文，`ProviderPlugin.transformSystemPrompt` 可调整当前 provider 的提示。两者发生在最终模型相关提示组装之前。规则、限域和缓存已在 JustDo。 |
| [003](003-agent-request-metadata.cjs) | 接点。绑定用户触发证据和私有模型上下文。 | 普通聊天的 `workContext`、`appContext` 随用户轮次持久化。旧 014 已合并。 |
| [008](008-trusted-local-file-media.cjs) | 接点。受信通用附件下载与历史引用。 | 原生转换仍要求可识别 MIME，历史会清理本地源引用。桌面恢复和 Chrome 侧栏仍消费原引用。改用稳定的原生附件身份后，可先移出历史投影部分。 |
| [009](009-offline-official-plugin-catalog.cjs) | 行为。管理清单使用离线目录。 | 即使桌面停止调用 `plugins.list`，Gateway 启动仍预热清单。`cachedOnly` 会启动托管目录刷新，补丁只传递现有 loader 的 `offline` 选项。 |
| [010](010-disable-configured-plugin-auto-install.cjs) | 行为。安装依赖由显式操作触发。 | Doctor、运行时按需修复和更新仍有安装路径。上游的 defer 环境开关只在包交换阶段生效。 |
| [012](012-managed-session-fork-target-key.cjs) | 接点。向预留会话原子复制选定分支。 | 原生 `sessions.fork` 按 rewind 截取，缺少预留 target key 和纳入选定助手 entry 的边界。创建后重命名会拆开原生事务。 |
| [013](013-mxc-external-skill-paths.cjs) | 接点。本地 MXC 物化已批准的外部只读技能。 | 新 `readOnlyResourceMounts` 属于 Cloud 交付。本地 MXC 的提示路径与实际文件读取仍依赖原生投影。 |
| [015](015-admin-session-cwd.cjs) | 接点。保留已通过管理员准入的任务目录。 | 普通本地 `sessions.create` 在准备沙箱助手时，仍会再次拒绝工作区外显式 `cwd`。产品在该入口保留已准入的用户目录。 |
| [016](016-cron-session-permission.cjs) | 接点。持久化、清除并应用任务权限。 | 新 cron `toolsAllow` 可限制工具清单。正常 `cron.add` 和手动执行仍需原生保存并应用完整会话权限模式。 |
| [019](019-plugin-owned-execution.cjs) | 接点。精确控制扩展拥有的执行及取得回执。 | SDK 子代理 API 有 run、wait、messages、delete。Agent Team 和 Swarm 仍需精确 Stop、整轮终结及工具清理回执。归属和收据实现已在 JustDo。 |
| [020](020-shared-terminal-launch.cjs) | 接点。指定工程目录及本地 Shell，按同一身份终止 PTY。 | `terminal.open` 缺少 `cwd`、`shell`、`args`。接管后的 `terminal.close` 将浏览器移出 viewer，产品关闭标签时需要结束该 PTY。原生执行策略和 viewer 检查继续适用。 |
| [022](022-native-compaction-lifecycle.cjs) | 接点。按原生物理会话观察、取消和结算压缩。 | 原生手动压缩只返回 RPC 执行结果，自动压缩也缺少同一操作的查询、取消及可恢复回执。 |
| [023](023-computer-overlay-activity.cjs) | 接点。显示本机已准入电脑操作的活动。 | 新 `registerComputerUseProvider` 面向节点执行器。本机 Windows driver 尚无等价的订阅事件，覆盖层状态已由应用负责。 |
| [025](025-nonblocking-sqlite-retirement.cjs) | 缺陷。最终 WAL checkpoint 尽快释放写入边界。 | 新版核心 Agent 和共享状态库已修复原报告的关闭争用。通用 WAL 最终 `TRUNCATE` 仍继承写入等待时间，读快照持有时可让并发写入报 `SQLITE_BUSY`。见下文。 |
| [026](026-scoped-finalize-hook-admission.cjs) | 接点。按已准入的单次尝试冻结 finalize 参与资格。 | 原生 `hasHooks(hook, ctx)` 只对部分 hook 按上下文筛选。应用回调里再过滤已晚于普通聊天开始缓冲。现接点保留 `prepareAttemptCompletionCheck` 的原生工具义务。 |
| [028](028-reasoning-completions-streaming.cjs) | 缺陷。补足 Completions 推理及正文的流和回放归属。 | 新版已有原生 thinking/text 分轨和旧 `function_call` 规整。仍需处理跨片段标签、临时正文纠正和带工具的重连快照。 |
| [029](029-tool-call-format-recovery.cjs) | 接点。对确认零派发的错误批次按运行配置进行有界纠错，默认 5 次，支持 0–10。 | 新版能识别部分无执行结果的错误并发出诊断。Completions 解析异常仍可能失去类型证明，原生末态兜底只恢复一次。产品需要整批零派发及独立的同轮额度。 |
| [030](030-mcp-app-session-workspace.cjs) | 缺陷。手动开启 MCP App 使用当前会话工作区。 | 手动 prepare 识别 `spawnedWorkspaceDir` 和助手默认目录，漏用普通聊天确认后的 `spawnedCwd`。开放参数没有当前目录。历史重建走另一条原生路径。 |
| [031](031-goal-continuation-admission.cjs) | 接点。按精确前驱原子接收 Goal 后续。 | 条件请求在 `agent` 协议校验器校验组合字段，原生已有会话约束负责后端授权。最终接纳按请求者会话的原生索引核对持久子任务，保持实时交接、会话身份和累计额度的原子写入。可恢复失败同事务保留 active Goal 及精确前驱。准入和写入使用原生输入所有权、Gateway 工作准入和已保留运行权限的撤销信号。 |
| [032](032-run-progress-observations.cjs) | 接点。实时及有界快照展示请求活动和长参数。 | 目标已有 idle 与诊断计数，原生订阅及快照仍缺长参数片段和同一运行的请求活动。限流和合并算法已在 JustDo。 |
| [033](033-windows-plugin-directory-publication.cjs) | 缺陷。Windows 插件发布处理临时 rename 失败。 | 锁定的 fs-safe 缺少核对 source/stage/backup 身份的有界恢复。恢复算法已在 JustDo，保留原生发布事务接点。 |
| [034](034-commentary-block-ownership.cjs) | 缺陷。普通消息的工具前说明在实时与快照中一致。 | 原生按签名块处理，快照会跳过空块，导致同一消息无法正确累积或撤回。上游 Responses 逐项归属继续适用。 |
| [036](036-acp-completion-lineage.cjs) | 缺陷。普通 ACP 入口保存子会话的结构血缘。 | 原生部分入口已携带请求者 run ID。无需 subagent envelope 的普通 ACP 分支仍跳过 `childSessionPatch`，缺少完成发布需要的持久化深度、角色和控制信息。 |
| [037](037-project-skill-precedence.cjs) | 行为。当前项目的技能优先。 | 实时 loader 和发现 worker 都按上游优先级采用助手或远程层。产品要求同名冲突时优先选择 cwd 技能。 |
| [038](038-subagent-model-inventory.cjs) | 接点。按实际子会话清单及父子准入选模。 | 默认模型解析已改用原生 API。只读 fallback 仍可复用父工作区插件快照。实际子会话配置、代次和准入在原生 spawn 时确定。 |
| [040](040-plugin-recovery-missing-source.cjs) | 行为。明确安装、停用、卸载时跳过确切目标旧运行体的额外副本。 | 上游已处理指定来源缺失错误。健康旧代码仍会被复制，`EPERM` 等其他 I/O 错误仍会中断。补丁保留目标 stop hook 与其他插件备份。 |
| [041](041-mcp-app-view-keepalive.cjs) | 接点。由当前视图 owner 续租同一交互视图。 | 读取、订阅和历史恢复均不延长原生视图固定的十分钟有效期。产品仅续租已加载的当前视图。 |
| [049](049-manual-skill-status-refresh.cjs) | 行为。显式刷新受管理员权限约束。 | 上游 `skills.status(refresh:true)` 会重新发现，访问级别仍为 `operator.read`。手动导入使用一次管理员刷新，市场异步发布仍需等待原生生效。 |
| [050](050-harness-workspace-file-access.cjs) | 接点。提供精确证明的外部 harness 使用工作区文件能力。 | 默认 host-only 执行仍被 workspace-only 规则拒绝。当前 ACPX 提供精确的会话策略和文件访问能力，原生 sandbox、remote 和撤权检查继续适用。 |
| [053](053-model-transport-bridge.cjs) | 接点。取得编码前运行事实和受控传输响应。 | `before_model_request` 可修改 provider payload，缺少产品使用的精确执行用途、来源归属及响应检查。运行内缓存复用摘要沿用普通流，只有原生摘要调用点知道实际用途。原生提供对应事实后，可先迁出元数据部分。 |
| [054](054-browser-web-fetch-route.cjs) | 接点。让 `web_fetch` 每跳使用当前浏览器代理路由。 | 原生插件 fetch 仅为受条件限制的回退，不能接管受限域名的重定向。产品桥复用原生 URI、DNS pin、取消及授权。 |
| [055](055-personal-skill-discovery.cjs) | 接点。随受管 Gateway 与 CLI 启用用户级 `~/.agents/skills`。 | 原生个人层受默认状态目录限制。`skills.load.extraDirs` 和扩展声明使用额外来源层，扩展的 `agentSkillsDir` 使用工坊层，均无法提供个人层的来源身份与同名优先级。 |
| [056](056-mcp-list-extension-servers.cjs) | 缺陷。`openclaw mcp list`、`show` 和 `status` 查询扩展声明的 MCP。 | 锁定源包的三个命令只读取显式配置。三个命令共用原生发现和工作区选择，保留显式覆盖及 JSON 结构。 |

## 已退役的能力

| 原编号 | v2026.12.10 依据 |
| --- | --- |
| 006 | 原生 Goal 继续流程接纳暂停后的空闲会话，产品条件续跑仍由 031 证明。 |
| 007 | 原生模型回放在提示和请求边界排除五类助手展示块。Widget 已走工具结果投影，敏感配对二维码不进入持久化助手正文。目标原包直接运行回放过滤后只保留原文本，源历史内容保持完整。 |
| 014 | 私有模型上下文并入 003，三个桌面入参共用同一原生 schema、闭合校验器和请求边界。 |
| 017 | 当前登录只写入私有目录中的随包 Node SecretRef。用未应用此补丁的目标原生 resolver 验证合法启动、外部路径拒绝及 ACL 拒绝。 |
| 018 | 持久和内存会话创建路径都提交原生数据库身份。用未应用此补丁的实际 Windows Gateway 验证首次写入、续聊和历史回读。 |
| 021 | 欢迎语移至 [JustDo 终端转发](../../../src/main/ipc/app/terminal.ts)。首次实时帧和原生起点回放共用展示逻辑，产品品牌移出原生构建配方。 |
| 024 | 原生 `src/plugins/plugin-recovery-source-copy.ts` 在引用检查后识别目录链接。外部目录保留原目标，内部目标重定位到恢复目录，均通过 junction 创建。用目标发布包的 recovery owner 及 Windows 真实目录验证，修改源和外部目录后，内部链接读取副本，外部链接读取更新。 |
| 027 | 原生 prepared history 的 async-ready 路径负责等待准备并发布。 |
| 039 | 采用目标原生 MCP App 模型切换契约，保活依然由 041 持有。 |
| 042 | `subagent-announce.requester-settle-wake.ts` 在重唤之前分出已交付的批次，`needsRequesterSettleFindings` 过滤已交付发现并保留中断恢复。 |
| 043 | 按升级清单接受目标原生压缩结果。分段摘要为空时先走请求级重试，压缩由原生 checkpoint 验证与错误路径决定。 |
| 044 | `attempt-setup.ts` 区分主动维护触发条件与 `decideContextPressure` 的完整上下文窗口限制。 |
| 045 | `attempt-prompt-preflight.ts` 仅在持久工具结果确实缩短时返回成功，零变更进入 `compact_only`。 |

## 交叉检查

目标 npm 包的 facade 转发到原生 owner。通过产物里的 import 和源码标注选择具体 owner，worker 和原生资源索引另行核对。`026` 保留 `prepareAttemptCompletionCheck` 的原生延后交付条件。`028` 和 `034` 使用目标版实际快照结构，保留审批清理及工具前正文边界。034 在 `emitAssistantCommentaryStreamData` 统一处理有签名的非 Responses 消息，并通过原生可见文本回调更新节流和诊断。`054` 在独立 `web-fetch` owner 安装可选路由，在该 owner 使用的 guarded fetch dispatcher 保留新引入的 `withOutboundHttpFamily`、原有 stream timeout 及响应释放。默认路径继续通过原生网络策略和已有 dispatcher pool。

### 025 的实际争用和退役范围

025 最初随 Agent Team 结果交接修复加入，旧编号为 043。旧故障出在连接退役时的 `wal_checkpoint(TRUNCATE)` 等待读快照，期间另一个 SQLite 连接的写入可以报 `SQLITE_BUSY`。
核心 Agent 和共享状态库由原生关闭路径控制等待。025 只改通用 WAL owner 的最终 checkpoint，保留 stop/join、失效拒绝、返回值及原连接等待设置。

Windows x64、开发 Node 24.22.1 上用[SQLite 对照探针](../../test/openclaw/probe-sqlite-retirement.mjs)加载本版 npm 原包的 WAL 模块。旧读快照持有期间，原包关闭耗时 546 ms，前台写入超过 250 ms 后失败。仅在内存中应用 025 后关闭耗时 3 ms，前台写入成功，读者仍见原快照，checkpoint 返回未完成，连接等待设置恢复为 2000 ms。本次通过加载钩子解析单独准备的 fs-safe、tslog、chalk，未覆盖冻结包或 Workboard、Logbook 实例。两个独立扩展库的历史对照见[前版记录](../../../docs/openclaw-upgrades/v2026.12.6/validation.md)。

### 012 和 022 的协议与压缩回执

本版生成的 fork 与 rewind 谓词共用原生参数检查。012 只扩展 fork，022 独立扩展 compact。对锁定的生成模块同时应用两个补丁，已验证普通 fork、rewind、compact、带目标的 fork 和带操作 ID 的 compact 可用，rewind 不接受 fork 字段，错误类型、空目标、错误操作 ID 和多余字段被拒绝。

上游在直接压缩成功路径移除了 server endpoint 和视图结果分支，返回客户端提交的摘要与首个保留条目。022 只在该路径标记预期有摘要，并由队列透传。恢复压缩保留前置内存检查点及其异常处理。其他引擎仍需各自的提交证据。

### 其他具体故障证据

**056 · 扩展 MCP 清单。** 同一份 Windows 测试配置中，原命令 `mcp list --json`
只有直接配置的对照服务，`plugins inspect --all --json` 能读到仅由扩展声明的服务，
会话工具运行时也能调用扩展服务。锁定原包的 `dist/mcp-cli-DzqbQq4a.mjs` 将
`list`、`show` 和 `status` 都接到 `mcp.servers`。Agent 实际执行 `mcp status --verbose` 时，
只覆盖 `list` 和 `show` 的补丁仍漏列扩展服务。公开插件 CLI 注册在内置 `mcp` 命令之后，Main、
插件中心和会话工具也无法改变此原生命令的读取结果。把扩展声明复制到
`mcp.servers` 会将扩展所有权改成显式配置，改变启停和覆盖语义。经独立交叉评审，
三个命令共用原生 `resolvePluginControlPlaneWorkspace` 和
`loadEnabledBundleMcpConfig`，沿用原生 JSON 脱敏、输出形状和未知名称错误。同名显式配置优先，
显式停用仍显示，扩展只参与当前作用域内的有效声明发现。具名 `show` 可直接读取同名显式配置。
`status` 继续使用原生状态格式，只解析传输配置并查询本地已保存的认证状态。
扩展状态行只投影受支持的 OAuth 和工具筛选字段。`doctor`、`probe` 和配置变更仍由各自的原生路径处理。
随包 CLI 和 bundle 的覆盖见 `tests/openclaw/runtime/mcp-cli-list.native-smoke.mjs`。
当上游 `mcp list`、`mcp show [name]` 和 `mcp status` 都发现扩展服务、保留显式禁用和覆盖，并通过此测试时，
删除本补丁。[上游问题 #165951](https://github.com/openclaw/openclaw/issues/165951)

- 055 锁定原包的 `resolveWorkspaceSkillSourcePlan` 仅在 `isDefaultStateDir()` 成立时加入个人层。保留
  独立状态目录时，即便 `~/.agents/skills` 中有有效技能，原生也不会选择它。显式配置 `extraDirs`
  只会得到 `openclaw-extra`，同名时让位于 `state/skills`。Main 仅为应用受管进程设置启动环境，
  补丁在该原生条件增加显式启用分支并复用用户目录解析。发现 worker 与本地 loader 共用此计划，监听
  从计划取得目录。上游支持独立状态目录显式启用相同个人层时移除。验证覆盖启用与未启用时的来源选择、
  助手和会话工程覆盖、文件删除后的同名回退。[原生技能优先级测试](../../../tests/openclaw/runtime/project-skill-precedence-contract.test.ts)

- 031 自动后续进入原生 `prepareAgentRunDispatch` 时，`retainAgentTurnOperatorRun` 返回的权限对象通过 `signal` 表达撤销。旧接点调用了该对象上不存在的方法，后续在写入前失败。回归通过打补丁后的入口执行本次接纳和 worker 写入守卫，验证正常接受及撤销后无写入、无接纳回执。[Goal 接纳回归](../../../tests/openclaw/patches/v2026.12.10/goal-continuation-admission.test.ts)

- 029 前版对实际 v2026.12.6 Completions 传输输入相同的完整错误批次。原包和补丁均确认零个工具事件，只有补丁提供可供运行时策略消费的完整证明，并实际得到三次纠错后终止。该对照覆盖传输和纠错策略。
  源码接点使用锁定函数的唯一替换，复验反向还原并核对整个原生 owner，再重做替换验证位置和产物。最终校验比较打补丁的源码与 Gateway bundle 中的完整函数和 Agent 类，并核对辅助模块绑定。019、028、031 在共同 owner 内的更新也纳入比较。
- 040 前版对锁定原包的 recovery owner 注入确定的 I/O 结果。原生上游已捕获指定来源缺失，`EPERM` 仍中止。带补丁的显式生命周期跳过确切目标的旧副本，保留 stop hook、其他插件备份、普通 reload 的异常处理。产品激活失败后的持久状态见[扩展管理](../../../docs/features/plugins/plugin-hub.md)。
