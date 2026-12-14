# 清单复核与补丁取舍

针对 v2026.12.6 到 v2026.12.10 的变化，按用户操作、应用调用方、原生执行点和失败后果复核。
源码路径以目标 tag 为基准，宿主路径以本工作树为基准。
以下记录区分静态证据、聚焦测试和实际发行验收。各次产物的测试范围以[验证记录](validation.md)为准。

## 按升级清单定位

| 清单 | 检查结果和边界 |
| --- | --- |
| 1 基线 | 核对源码提交、npm 发布包、依赖和构建配方。应用自身版本独立。 |
| 2 Gateway 与 SDK | [接口索引](interface-index.md)记录方法和符号，[模块对照](module-api-audit.md)记录字段与调用方。无需为新增的连接内视频上传引入额外调用。 |
| 3 对话 | chat.history 不再接受 restoreRange，生产调用未传。保留按会话订阅与身份恢复。工具参数、前言、正文、思考分流对应 028、029、032、034。 |
| 4 压缩 | 清除新版拒绝的四项配置。手动停止合并同一连接代次、同一操作的并发请求。收到处理中回执后等待原请求或结束事件，30 秒后只读复查。未知结果保留操作身份。 |
| 5 摘要、任务和出处 | 使用原生进度、资源、画板和会话消息。窗口隐藏暂停列表、活动抽屉和详情周期读取。恢复时立即刷新，原生通知及用户动作继续生效。 |
| 6 执行 | 子任务状态需展示已完成项，不能用 subagentView=working 代替完整列表。审批与 Goal 继续以原生归属和提交回执为准。Code Mode 取消核对整轮结算及未提交值不可见。 |
| 7 工程 | worktrees.restore 继续按 id 恢复。没有可信会话绑定时不推断 sessionKey。终端重连 attach，记忆按已选插件读取。 |
| 8 定时任务 | 原生只读 scriptOffer、pendingOwnerProfileId 不回写。016 复用同一次同步权限读取，提交点仍复查。 |
| 9 插件 | plugins.list 和 skills.status 的 names 投影缺少启用状态、来源、路径和权限。保留完整状态，删除旧 SDK 外部依赖别名。清单、缓存和技能扫描见 009、010、037、049。 |
| 10 浏览器 | 对齐 Chrome 标签访问暂停和扩展摘要。逐跳请求路由仍需 054，真实浏览器配对单列。 |
| 11 设置 | 完整、最小、认证同步均移除旧压缩字段。认证状态与语音、图像、视频凭据分别验证。 |
| 12 导航与工作区 | 复核临时会话提升、首次发送、隐藏与恢复、独立窗口所属 document。物理多屏与真实设备仍需实测。 |
| 13 模型 | [本地 OpenAI](openai.md)按五个装配入口和公开 api.ts 追溯。删除十个不可达文件、订阅图像路径及 jose、zod 直接依赖，保留有调用契约的公开导出。 |
| 14 补丁 | 旧版 33 项逐项追溯。024 由原生接管，未新增补丁。其余差异涉及原生提交、权限、传输或离线部署，保留理由见下文。历史版本目录仅供追溯，当前构建只加载锁定版本。 |
| 15 构建 | 从锁定原包重建，校验补丁和模块契约。专项和全量测试有交集，分别记录。 |
| 16 发布 | 开发环境和模拟模型不能覆盖安装版、真实模型与设备、长任务和跨版本真实数据。详见验证记录。 |

## 逐项复核

### 001 受管 Python 环境

上游 src/infra/host-env-security-policy.json:184,207 仍阻止 PIP_CONFIG_FILE 和 PYTHONUSERBASE。应用 src/main/core/runtime/{dependencyManagerConfig,pythonRuntime}.ts 生成受管值及证明。仅在父进程设置无法穿过普通 shell 与 native-hook-relay 的 sanitizeHostExecEnvWithDiagnostics。保留两个原生 owner 的选择性恢复，来源值不等、空值和非自有属性不恢复。清理证明键包括不同大小写，不能把宿主的私有来源证据交给子进程。无轮询。

### 002 最终系统提示

上游 src/agents/embedded-agent-runner/run/attempt-system-prompt.ts:50 的 provider transform 先执行，attempt-prompt-build.ts:292–313 在旧 hook 后组合提示并追加模型身份。普通插件无法保证替换覆盖最后追加部分。保留安装点，规则、匹配和缓存已在应用 native-support/final-system-prompt.mjs。没有配置路径直接返回，启用时每次组装按文件签名复用规则，非定时读取。对已标记源码只执行一次来源检查。

### 003 私有上下文与真实输入

上游 packages/gateway-protocol/src/schema/logs-chat.ts:440–480 有 appContext、workContext 和 systemInputProvenance，未提供独立的用户触发消费凭据。src/gateway/server-methods/chat-send-user-turn.ts:238–239 将正文分别投影到模型与命令。应用 openclawRuntimeAdapter.ts:1767–1769 提交私有内容，只有本地 backend 管理员能通过 native-support/agent-request-metadata.mjs 的投影。普通聊天及引导走各自输入，followup 交接时 run 可能改变。必须绑定准入时的 source、物理会话和代次，不能按最近文字推断。非内置模型请求形成后也消费该标记，避免后来的 fallback 重复归因。现有表上限 4096，弱引用，不轮询。去掉同一个原包字符串重复的 contract 扫描。

### 008 本地下载与历史附件

上游 src/gateway/managed-image-attachments.ts:984–990 缺 MIME 或不支持的类型仍失败。chat-display-projection.helpers.ts:92 起会剥离 openclawDelivery.mediaUrls。应用 docs/architecture/15-chat-rendering.md 的交付摘要需要同条消息的原始 MEDIA 才能无歧义关联，不允许跨消息猜文件路径。保留本地受信文件的通用类型和原始引用，不替代认证下载和路径检查。主线程及独立 worker 均删除无效果的 Object.hasOwn 分支，保留原生角色判断和字符串过滤，只返回一次 changed:false。两种原生 owner 使用各自精确源码，打包后比对完整 owner。读取复用本轮补丁索引。无轮询。

### 009 离线官方清单

上游 src/plugins/management-service.ts:202、management-catalog.ts:304–339 中 cachedOnly 只影响等待，仍会发起 hosted 读取。official-external-plugin-catalog-hosted.ts:361 的 offline 分支才会阻止远程加载。应用停止读取列表不能管住原生其他入口。保留原生 loader 参数，不更改明确的市场安装。每个目标使用同一份内容核对来源、唯一调用和标记，移除文件预扫描、重复匹配和重新读盘。错位、旧版、重复标记均失败。

### 010 配置项不触发自动修复

上游 src/commands/doctor/shared/missing-configured-plugin-install.repair.ts:235–252 的只读计划可能进入租约，529–657 可修复或安装包。配置过滤无法统一控制 Doctor 和生命周期调用，保留 repairMissingPluginInstallsWithLease 入口。missing-configured-plugin-install.candidates.ts:208–209,361–363,421–422 明确 persistedRecords 是 baselineRecords 或原生持久化读取，effectiveRecords 才应用候选移除。已传入基线时直接用同一对象，不扫描 manifest、目录、渠道和依赖。无基线仍委托同一原生读取器，只返回已保存记录。保留 cohort 延后发布、beforePersistentEffect 的差异检查、租约和原生写入；lease 丢失不得写入。去掉重复前置扫描。原生预租约判断仍有避免不必要数据库写入的作用。

### 012 按指定会话和助手节点创建分支

上游 packages/gateway-protocol/src/schema/sessions.ts:529–536 复用 rewind 字段，原包 resolveForkPrefix 只接受用户消息。应用 src/main/cowork/sessions/sessionBranchOperations.ts:329–334 需要预留目标键并保留选中助手消息。先 fork 再改名会拆开原生事务。保留 handler 的授权与作用域核对、锁内重读、事务中对 session_nodes 和 session_windows 的碰撞检查。后者能覆盖只有窗口记录的目标；两次检查跨越等待并服务不同目的。复用构建阶段索引，不改变运行中查询。

### 013 MXC 外部技能路径

上游 src/agents/embedded-agent-runner/sandbox-skills.ts:102–131 在 rw 模式将提示目录拼到 containerWorkdir，readOnlyResourceMounts 另走已交付资源目录。Windows MXC 要读取已物化的实际 skillsWorkspaceDir。仅改变宿主挂载无法同时改变原生提示路径与工具读取。保留仅 MXC、rw 且已存在物化目录的路径投影，其他后端和未启用沙箱保持原样。无新探测或轮询。

### 015 显式任务目录

上游 src/gateway/server-methods/session-create-root.ts:31 起检查绝对路径和管理员作用域。sessions-create.ts:359–414 随后将普通本地 cwd 再传入 sandbox containment。非项目的显式管理员目录应保留原准入，普通调用、远程目录和项目根仍按原生边界处理。把助手角色目录改成工程目录会破坏角色隔离。仅复用构建校验已读取的源码，保留独立 bundle 检查。

### 016 定时任务权限

上游 packages/gateway-protocol/src/schema/cron.ts 的 toolsAllow 只控制工具清单。src/gateway/server-methods/cron-add.ts 处理个人授权、模型和 owner，并不提供任务级权限模式。应用 src/main/scheduler/cronJobService.ts 和 docs/architecture/08-scheduled-tasks.md 需要 agentTurn 对 read-only/full 及 null 清除的持久化，重启后的执行必须应用已保存权限。matchesExisting 内相邻的两项权限判断同步且针对同一连接，改为只读一次当前 scope。声明任务和已有任务均继续校验。cron-caller-scope.ts:219 起读取时限和授权，异步更新与入队提交仍需重新取证。去掉同一源码的二次标记扫描，保留部分补丁拒绝和真实 bundle 调用参数校验。

### 019 插件执行回执

上游 src/plugins/runtime/types.ts:279–305 有 complete、forkSession、runForkedTurn、run、waitForRun、getSessionMessages、deleteSession 和限 reply_dispatch 的 native 子项，缺少按插件所有者查询和精确取消的等价接口。应用 plugins/extensions/runtime-services/execution/prepared-profile.ts 强制绑定 run/describeRun/cancelRun。native-support/plugin-owned-execution-controller.mjs:122–173 将 executionSettled 与 cleanupSettled 分开，工具清理对原 scope 逐一结清。应用 ACK 和定时查询不能证明工具释放。该补丁无独立定时轮询，不改 019 或其 profile 哈希。Agent Team 的 teamDiscussionCoordinator.ts:188–202,235–361 有单独 3 秒调度，筛选活动房间并协调待发队列，连接解除即清理，不能依据当前没有讨论就停掉队列恢复。若另做节电优化，应先确保新增房间、待发输入、重连和停用都能可靠唤醒。

### 020 共享终端

上游 packages/gateway-protocol/src/schema/terminal.ts:23–34,75 未接受 cwd、shell、args 或主动终止，src/gateway/methods/core-descriptors.ts:348,351 要求 operator.admin。src/gateway/server-methods/terminal.ts:406–479 在刷新 launch 后决定节点与实际启动。应用 src/main/ipc/app/terminal.ts 复查工程绑定，关闭时传 terminate:true。原生已接管会话的关闭只移除 viewer。保留普通本地启动和精确关闭，不改变目录型 catalog、远程通路及 viewer 检查。重连仍需 attach。去掉无状态变化的重复标记校验。

### 022–039

- 022 保留。src/gateway/server-methods/sessions-compact.ts:50,252,305 准备后生成随机 ID，仅持本地取消信号。排队前取消、按物理会话和操作查证及跨连接恢复需原生接点。compaction-session-execution.ts:402 成功分支以 summary 和 firstKeptEntryId 证明压缩。宿主已合并同连接同代同操作的取消，等原事件或 RPC 终态，超时再查一次。明确拒绝和失败及时唤醒，未知提交保留未知。原生 5 秒心跳发布进度，非查询。
- 023 保留。src/gateway/desktop/computer-service.ts:311,400 在 owner 与幂等准入后执行本地驱动。registerComputerUseProvider 面向节点，缺本机起止事件。活动心跳仅 Windows 驱动占用期间发出，配合宿主丢终态过期回收。退出、取消及释放均有清理路径。
- 024 退役。src/plugins/plugin-recovery-source-copy.ts:49–61 原生判定内外目录，重映射内部链接并对外部目录保留绝对 junction。当前清单与测试无旧补丁引用，仅历史版本保留。040 的恢复备份筛选另有用途。
- 025 缩至通用 WAL。共享和 Agent 核心库已自行归零等待。src/infra/sqlite-wal.ts 最终 TRUNCATE 仍继承 busy_timeout。旧读事务持有时本地探针测得并发写原生约 546ms、补丁约 3ms，未完成 checkpoint 后超时恢复至 2000ms。
- 026 保留。src/agents/embedded-agent-runner/run/attempt-stream-prepare.ts:104,395 先决定缓冲。src/plugins/hook-context-eligibility.ts:5,13 仅按上下文过滤另两类 hook。插件内部跳过已太晚，须冻结尝试参与者并按注册身份调度。原生 completionCheck 独立保留。
- 027 维持退役。src/gateway/server-methods/chat-history-handler.ts:134,164 已等准备读取并检查当前会话后发布历史。
- 028 保留。packages/ai/src/transports/openai-completions-stream.ts:143 已分轨并规范 function_call，仍需跨片段标签和临时正文纠正。embedded-agent-subscribe.handlers.messages.update.ts:63 与 server-chat-progress-snapshot.ts:229 需要同步保留带工具前言，客户端无法补回传输层丢失的块。
- 029 保留。packages/ai/src/providers/openai-completions-tool-calls.ts:244–296 解析失败可拒绝整批，缺确认零派发的类型证据和可配置同轮纠错额度。已部分执行或拒绝不得重发。宿主重提会跨轮。
- 030 保留。src/gateway/mcp-app-extension-runtime.ts:76–95 手动准备只取 spawnedWorkspaceDir 或助手目录，漏 spawnedCwd。沿用 spawned-context.ts:94 原生目录解析。重新核对当前工作区是为防止持有期间切换。
- 031 保留原生提交接点。src/config/sessions/session-entry-patch.ts:139–167 需要在会话写入边界检查前驱、额度及子任务。已移除同一回调嵌套的重复 owner 检查。worker 的独立 mutation guard 仍须检查 owner 和阻塞状态，回放只验证身份。
- 032 保留。run/llm-idle-timeout.ts:176 及 embedded-agent-subscribe.handlers.messages.update.ts:63 原生仅超时与诊断，无长参数活动快照。run-progress.mjs 在宿主按事件限流合并，250ms/1s 节流，最多 64 个调用，无状态轮询。
- 033 保留。@openclaw/fs-safe 0.28.2 原生 rename 和备份恢复缺少带目录身份核对的重试。plugin-directory-publication.mjs 仅 Windows 本地 NTFS 指定发布步骤 EPERM/EBUSY 后重试，40–500ms 退避，总预算 5 秒。长扫描期间授权可撤销，重试前后核对有用。
- 034 保留。embedded-agent-subscribe.handlers.messages.stream.ts:250 按签名块过滤，server-chat-progress-snapshot.ts:229 跳过空替换。普通消息需要跨块累积和撤回，Responses 原生逐项归属不改。
- 035 两个相邻版本均无此编号的活跃补丁。
- 036 保留。src/agents/spawn-plan.ts:292 普通 ACP 不需 envelope 时提前通过。subagents/spawn/acp-spawn.ts:498,513 缺 childSessionPatch，请求者 runId 无法代替深度、角色与控制信息的持久化。
- 037 保留并精简。src/skills/loading/workspace-skill-loader.ts:183 与 runtime/discovery.worker.ts:314 必须一致。复用 skill-precedence.ts:105,128 的稳定排序和按名去重，无存活项目技能时直接复用助手层结果。保留助手、远程、Library 顺序与冲突报告。
- 038 保留。src/agents/subagents/spawn/subagent-spawn-plan.ts:48 经 model-runtime-choice.ts:56 读模型。prepared-model-runtime-lease.ts:288–299 仍可借用上代元数据。借用原生 generation-scope.ts:45 只在子会话选模预检脱离父代，父子准入均保留。
- 039 维持退役。src/gateway/mcp-app-extension-runtime.ts:76–95 原生当前性已区分配置、共享、会话身份、认证和沙箱，未按会话模型锁死。配置变化仍需重新打开。041 租约独立。

### 040 插件源码恢复
src/gateway/server-plugin-reload.ts:89,257,348–352,557 在排空前 capture(changedPluginIds)。server-plugin-reload-recovery.ts:10–46,56–99 跳过先前失败、已销毁的状态，仅捕获 PluginSourceRecoveryUnavailableError。健康目标即使 Windows 文件复制会遇到 EPERM 也会先复制。宿主不能从 SDK 指定跳过。保留仅针对精确卸载、禁用、安装目标在登记 previousHookIds 后标记 unavailable 的处理。目标失去旧代码自动恢复能力，其余插件快照、回滚预检、hook 登记均需保留。无轮询。

### 041 MCP App
src/gateway/server-methods/mcp-app.ts:200–262 的 retainSessionScopedRead、assertRequestCurrent 确认请求人及会话，session-mutation-guards.ts:52 起检查当前变更授权及请求寿命。src/gateway/mcp-app-operations.ts:146–202 校验 view、请求人及运行时，还可恢复 view。withMcpAppActiveView 只持有在途使用权，原生 view 的 600 秒 TTL 不能靠宿主自行续期。保留 keepAlive 禁止恢复、交互授权 await 后再校验请求并重新查找 view、核实仍为同一未过期对象和定时器的条件。否则可能延长被替换对象或错误重启。src/renderer/libs/openclaw-chat/gateway/mcp-app/mcp-app-session.ts:606–680 仅当前已加载、未释放且匹配 generation 与 presentation owner 的会话续期，单次在途，60 秒一次，三次失败后 120 秒。不改租约。

### 049 技能发现
src/gateway/methods/core-descriptors.ts:183 的 skills.status 只要求 operator.read。server-methods/skills-status.ts:45–85 在 withSessionDiscoveryAccess 中 await ensureSkillsWatcher 后才调用 refreshSkillsDiscovery。该副作用见 src/skills/runtime/refresh.ts:543。普通会话读取权不能代表全局刷新权。刷新前置检查拒绝不合规请求，异步安装 watcher 后连接、取消信号和授权可能变化（gateway/server/ws-connection/authenticated-request-dispatch.ts:291–336）。单独拆出不变的 sessionKey 条件不能删除后置检查，保留共用谓词。Main 无法代替 Gateway 约束所有调用方。src/main/ipc/plugins/skills.ts:153 手动刷新一次，src/main/plugins/skills/openclawSkillService.ts:108–197 安装时首次成功刷新后转只读确认，开关变更只读确认。异步发布需核对来源、路径及启用值，受截止时间、退避与取消约束，无常驻刷新。

### 050 ACPX
src/agents/harness/execution-environment.ts:77–130 在 permission mode 前拒绝无 consent 的 workspaceOnly 主机执行。nativeRuntimeConsent 同时绕过沙箱、权限和工具限制，不能作为宿主方案。保留 workspaceOnlyFileAccessSupport 和 conversationToolPolicySupport 同时声明的窄条件与类型，声明在 plugins/extensions/acpx/src/harness/runtime-support.ts:6–7。准备与调用期间策略可以变化，保留两处判定。无轮询。

### 053 传输
src/agents/provider-transport-fetch.ts:301,498–506 将受控请求交给 buildManagedResponse，附带 release、refreshTimeout 与 signal，再交给 prepareOpenAISdkSseResponse。原生 before_model_request 只有载荷，无法读取 SSE 处理前的原始响应。src/agents/sessions/agent-session-compaction.ts:329 与 src/agents/embedded-agent-runner/run/request-boundary-compaction.ts:107 的热摘要回调跨越 helper。保留原生请求接点和摘要用途标识。src/main/openclaw/runtime/native-support/model-transport-bridge.mjs:17–145 提供用途、执行身份及父会话，withModelTransportCall 和派发时分别绑定取消范围。会话与单次请求身份不可混用。策略在 runtime-services，空响应有限重试受 AbortSignal 约束，无独立轮询。

### 054 Web Fetch
src/agents/tools/web-fetch.ts:558,620–656,760 起的提供商回退发生在原生请求之后。src/infra/net/fetch-guard.ts:65,346,369,679 的同步 beforeRequest 拒绝 Promise，逐跳重定向在原生保护层内部处理。宿主无法通过这一回调异步解析每跳代理。保留逐跳接点、直连固定 DNS、响应流超时和 dispatcher 清理。src/main/openclaw/runtime/native-support/web-fetch-browser-route.mjs:116–174 仅显式开启时创建路由，异步 IPC 处理断连、取消、generation 和候选序号，响应不确定时不重发。无轮询。

## 局部验证

- 隔离原包探针 对 12 项 41 个目标顺序应用、verify、二次幂等，JS 解析成功。探针直接读取目标原包和锁定包字节，TypeScript 声明不当作 JS 解析。
- 行为探针 执行主线程和 worker 真实投影函数，断言助手仅保留字符串、用户和缺字段为空、原记录不变、变造拒绝。016 提取真实 matchesExisting 回调，注入调用者和原生依赖，确认管理员合法、受限调用者不能接管已有 full 或声明 full；esbuild 转换后检查完整权限表达式和变造拒绝。分项预验不等于最终 bundle。
- 009/010 对原包和 esbuild 转换校验，旧版及重复标记拒绝。新增 offline-plugin-management.test.ts 验证离线、错位标记、直接基线、无基线、延后发布及租约失效。
- Vitest 聚焦离线插件管理、chromeExtensionChatController.media、assistantMedia、managedMediaDownload、chat-controller.media、shared/scheduledTask/permissions、ipc/scheduledTask/handlers 共 7 文件 58 项通过。新增测试 ESLint、修改补丁 git diff --check 通过。冻结运行包由主流程单独核验。

压缩目录 105 例、Goal 18 例通过。037 在目标 pristine 的 loader 和 worker 与改动前运行时对比 6 组等价。025 为开发 Node 单独对照。其余项目上述证据均按静态复核记录。
