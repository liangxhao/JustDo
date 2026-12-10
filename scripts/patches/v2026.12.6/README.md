# OpenClaw v2026.12.6 运行时补丁

[源包锁](source-lock.json)绑定官方 `openclaw@2026.12.6` tarball。其 `dist/build-info.json` 的提交与本地 `v2026.12.6` 标签一致，均为 `d2bdde99bd3e4ff2907e70c001901982f83492ce`。依赖补丁使用上游定版的 `@openclaw/ai@2026.12.6` 和 `@openclaw/fs-safe@0.28.2`。补丁编号沿用能力编号，便于对应功能文档和旧版回归记录。

[原始目标清单](pristine-targets.json)记录已保留补丁改动前的文件与 SHA-256。构建在同一事务内应用全部补丁，语法校验覆盖产物中的原生执行文件。完整升级证据和验证限制见[升级记录](../../../docs/openclaw-upgrades/v2026.12.6/README.md)。

## 保留的能力

首次移植后保留 39 项。两轮复核合并 014，退役 007、017、018、021，剩余 34 项覆盖 93 个原包文件。007 和 021 的原包目标与其他现役补丁共用。025 缩减了八个原包目标。

每项复查原生入口、现有产品调用及应用侧替代方案。「行为」是产品或部署差异，「接点」是需要原生所有者提供的接口，「缺陷」是目标仍有的具体错误。实测证据见下文及升级验证记录。

| 补丁 | 当前作用 | v2026.12.6 保留理由 |
| --- | --- | --- |
| [001](001-managed-pip-config-environment.cjs) | 接点。按受管来源传递 Python 配置。 | 配置和值由 JustDo 持有。普通执行和 hook relay 的原生环境仍过滤 `PIP_CONFIG_FILE`、`PYTHONUSERBASE`。 |
| [002](002-final-system-prompt-replacements.cjs) | 接点。应用替换最终系统提示。 | `before_prompt_build` 可贡献上下文，`ProviderPlugin.transformSystemPrompt` 可调整当前 provider 的提示。两者发生在最终模型相关提示组装之前。规则、限域和缓存已在 JustDo。 |
| [003](003-agent-request-metadata.cjs) | 接点。绑定用户触发证据、隐藏输入和私有模型上下文。 | 普通聊天的 `workContext`、`appContext` 随用户轮次持久化。计划确认等当前入口仍需独立的当轮上下文和触发归属。旧 014 已合并。 |
| [008](008-trusted-local-file-media.cjs) | 接点。受信通用附件下载与历史引用。 | 原生转换仍要求可识别 MIME，历史会清理本地源引用。桌面恢复和 Chrome 侧栏仍消费原引用。改用稳定的原生附件身份后，可先移出历史投影部分。 |
| [009](009-offline-official-plugin-catalog.cjs) | 行为。管理清单使用离线目录。 | 即使桌面停止调用 `plugins.list`，Gateway 启动仍预热清单。`cachedOnly` 会启动托管目录刷新，补丁只传递现有 loader 的 `offline` 选项。 |
| [010](010-disable-configured-plugin-auto-install.cjs) | 行为。安装依赖由显式操作触发。 | Doctor、运行时按需修复和更新仍有安装路径。上游的 defer 环境开关只在包交换阶段生效。 |
| [011](011-reset-display-history.cjs) | 行为。上下文重置后继续显示已交付历史。 | `chat.history.restoreRange` 延续当前原生可见范围的旧页游标。受管聊天仍需读取 reset 前的已交付历史，模型上下文继续执行原生 reset。 |
| [012](012-managed-session-fork-target-key.cjs) | 接点。向预留会话原子复制选定分支。 | 原生 `sessions.fork` 按 rewind 截取，缺少预留 target key 和纳入选定助手 entry 的边界。创建后重命名会拆开原生事务。 |
| [013](013-mxc-external-skill-paths.cjs) | 接点。本地 MXC 物化已批准的外部只读技能。 | 新 `readOnlyResourceMounts` 属于 Cloud 交付。本地 MXC 的提示路径与实际文件读取仍依赖原生投影。 |
| [015](015-admin-session-cwd.cjs) | 接点。保留已通过管理员准入的任务目录。 | 普通本地 `sessions.create` 在准备沙箱助手时，仍会再次拒绝工作区外显式 `cwd`。产品在该入口保留已准入的用户目录。 |
| [016](016-cron-session-permission.cjs) | 接点。持久化、清除并应用任务权限。 | 新 cron `toolsAllow` 可限制工具清单。正常 `cron.add` 和手动执行仍需原生保存并应用完整会话权限模式。 |
| [019](019-plugin-owned-execution.cjs) | 接点。精确控制扩展拥有的执行及取得回执。 | SDK 子代理 API 有 run、wait、messages、delete。Agent Team 和 Swarm 仍需精确 Stop、整轮终结及工具清理回执。归属和收据实现已在 JustDo。 |
| [020](020-shared-terminal-launch.cjs) | 接点。指定工程目录及本地 Shell，按同一身份终止 PTY。 | `terminal.open` 缺少 `cwd`、`shell`、`args`。接管后的 `terminal.close` 将浏览器移出 viewer，产品关闭标签时需要结束该 PTY。原生执行策略和 viewer 检查继续适用。 |
| [022](022-native-compaction-lifecycle.cjs) | 接点。按原生物理会话观察、取消和结算压缩。 | 原生手动压缩只返回 RPC 执行结果，自动压缩也缺少同一操作的查询、取消及可恢复回执。 |
| [023](023-computer-overlay-activity.cjs) | 接点。显示本机已准入电脑操作的活动。 | 新 `registerComputerUseProvider` 面向节点执行器。本机 Windows driver 尚无等价的订阅事件，覆盖层状态已由应用负责。 |
| [024](024-windows-plugin-recovery-junctions.cjs) | 缺陷。原生恢复保留获准的外部 junction。 | Windows 对照中，原生 `fs.cp` 将外部目标恢复成普通目录，后续更新失去关联。补丁在原生筛选之后保留 junction 类型。 |
| [025](025-nonblocking-sqlite-retirement.cjs) | 缺陷。最终 WAL checkpoint 尽快释放写入边界。 | 新版核心 Agent 和共享状态库已修复原报告的关闭争用。通用 WAL 最终 `TRUNCATE` 仍继承写入等待时间，读快照持有时可让并发写入报 `SQLITE_BUSY`。见下文。 |
| [026](026-scoped-finalize-hook-admission.cjs) | 接点。按已准入的单次尝试冻结 finalize 参与资格。 | 原生 `hasHooks(hook, ctx)` 只对部分 hook 按上下文筛选。应用回调里再过滤已晚于普通聊天开始缓冲。现接点保留 `prepareAttemptCompletionCheck` 的原生工具义务。 |
| [028](028-reasoning-completions-streaming.cjs) | 缺陷。补足 Completions 推理及正文的流和回放归属。 | 新版已有原生 thinking/text 分轨和旧 `function_call` 规整。仍需处理跨片段标签、临时正文纠正和带工具的重连快照。 |
| [029](029-tool-call-format-recovery.cjs) | 接点。对确认零派发的错误批次进行有界纠错。 | 新版能识别部分无执行结果的错误并发出诊断。Completions 解析异常仍可能失去类型证明，原生末态兜底只恢复一次。产品需要整批零派发及同轮额度。 |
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
| [053](053-model-transport-bridge.cjs) | 接点。取得编码前运行事实和受控传输响应。 | 新 `before_model_request` 可修改 provider payload，缺少产品使用的精确执行用途、来源归属及响应检查。原生提供对应事实后，可先迁出元数据部分。 |
| [054](054-browser-web-fetch-route.cjs) | 接点。让 `web_fetch` 每跳使用当前浏览器代理路由。 | 原生插件 fetch 仅为受条件限制的回退，不能接管受限域名的重定向。产品桥复用原生 URI、DNS pin、取消及授权。 |

## 已退役的能力

| 原编号 | v2026.12.6 依据 |
| --- | --- |
| 006 | 原生 Goal 继续流程接纳暂停后的空闲会话，产品条件续跑仍由 031 证明。 |
| 007 | 原生模型回放在提示和请求边界排除五类助手展示块。Widget 已走工具结果投影，敏感配对二维码不进入持久化助手正文。目标原包直接运行回放过滤后只保留原文本，源历史内容保持完整。 |
| 014 | 私有模型上下文并入 003，三个桌面入参共用同一原生 schema、闭合校验器和请求边界。 |
| 017 | 当前登录只写入私有目录中的随包 Node SecretRef。用未应用此补丁的目标原生 resolver 验证合法启动、外部路径拒绝及 ACL 拒绝。 |
| 018 | 持久和内存会话创建路径都提交原生数据库身份。用未应用此补丁的实际 Windows Gateway 验证首次写入、续聊和历史回读。 |
| 021 | 欢迎语移至 [JustDo 终端转发](../../../src/main/ipc/app/terminal.ts)。首次实时帧和原生起点回放共用展示逻辑，产品品牌移出原生构建配方。 |
| 027 | 原生 prepared history 的 async-ready 路径负责等待准备并发布。 |
| 039 | 采用目标原生 MCP App 模型切换契约，保活依然由 041 持有。 |
| 042 | `subagent-announce.requester-settle-wake.ts` 在重唤之前分出已交付的批次，`needsRequesterSettleFindings` 过滤已交付发现并保留中断恢复。 |
| 043 | 按升级清单接受目标原生压缩结果。分段摘要为空时先走请求级重试，压缩由原生质量审计与错误路径决定。 |
| 044 | `attempt-setup.ts` 区分主动维护触发条件与 `decideContextPressure` 的完整上下文窗口限制。 |
| 045 | `attempt-prompt-preflight.ts` 仅在持久工具结果确实缩短时返回成功，零变更进入 `compact_only`。 |

## 交叉检查

目标 npm 包的 facade 转发到原生 owner。通过产物里的 import 和源码标注选择具体 owner，worker 和原生资源索引另行核对。`026` 保留 `prepareAttemptCompletionCheck` 的原生延后交付条件。`028` 和 `034` 使用新增审批生命周期后的实际快照结构，保留审批清理及工具前正文边界。`054` 在独立 `web-fetch` owner 安装可选路由，在该 owner 使用的 guarded fetch dispatcher 保留目标版新增的 stream timeout 及响应释放。默认路径继续通过原生网络策略和已有 dispatcher pool。

### 025 的实际争用和退役范围

025 最初随 Agent Team 结果交接修复加入，旧编号为 043。旧故障出在连接退役时的 `wal_checkpoint(TRUNCATE)` 等待读快照，期间另一个 SQLite 连接的写入可以报 `SQLITE_BUSY`。
v2026.12.6 的核心 Agent 数据库关闭和共享状态库关闭会先把该连接的 `busy_timeout` 置零，委派维护走自己的关闭路径。会话清理、存储交接、更新激活恢复、只读 worker 和 hook relay 所有可达的数据库关闭路径已逐一追到这些原生所有者。它们的八份 WAL 副本恢复为原包字节。

原生可选工作看板和 Logbook 各自关闭数据库。Windows 对锁定原包的 `createWorkboardDatabase().close()` 和 `createLogbookDatabase().close()` 做对照。在持有旧读快照、前台写入等待上限为 250 ms 的夹具中，两个库的原包关闭分别耗时 551 ms 和 539 ms，前台写入均返回 `SQLITE_BUSY`。只为同一个 WAL owner 加上 025 后，关闭分别耗时 3 ms 和 4 ms，写入均提交成功，旧读快照内容正确。025 因此保留在主 WAL 模块及其 Gateway bundle 副本，只覆盖最后一次 checkpoint。

可直接核对通用 WAL 的读、关闭、写入并发及 timeout 恢复行为。[SQLite 对照探针](../../test/openclaw/probe-sqlite-retirement.mjs)

### 其他具体故障证据

- 031 自动后续进入原生 `prepareAgentRunDispatch` 时，`retainAgentTurnOperatorRun` 返回的权限对象通过 `signal` 表达撤销。旧接点调用了该对象上不存在的方法，后续在写入前失败。回归通过打补丁后的入口执行本次接纳和 worker 写入守卫，验证正常接受及撤销后无写入、无接纳回执。[Goal 接纳回归](../../../tests/openclaw/patches/v2026.12.6/goal-continuation-admission.test.ts)

- 024 在 Windows 复制夹具中验证了普通目录和外部 junction 恢复后的目标更新差异。
- 029 对实际 v2026.12.6 Completions 传输输入相同的完整错误批次。原包和补丁均确认零个工具事件，只有补丁提供可供运行时策略消费的完整证明，并实际得到三次纠错后终止。该对照覆盖传输和纠错策略。
- 040 对锁定原包的 recovery owner 注入确定的 I/O 结果。原生上游已捕获指定来源缺失，`EPERM` 仍中止。带补丁的显式生命周期跳过确切目标的旧副本，保留 stop hook、其他插件备份、普通 reload 的异常处理。产品激活失败后的持久状态见[扩展管理](../../../docs/features/plugins/plugin-hub.md)。
