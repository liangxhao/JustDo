# v2026.12.10 逐模块接口审计

应用基线 `ba8c4774d6e6016e732abfb79918faaaf4adf931`，Windows x64，开发 Node `24.22.1`。
比较上游 `v2026.12.6`（`d2bdde99bd3e4ff2907e70c001901982f83492ce`）到
`v2026.12.10`（`0f68edcaed4adacaf1ce2df4d887bf603949b664`）的源码、
`CHANGELOG/2026.12.9.md`、`CHANGELOG/2026.12.10.md` 和目标 npm 包。
`dist/build-info.json` 的 commit 与目标 tag 一致，tarball SHA-256 为
`9f7d224c872741831c35ea0c8b72294c5d061dc2348081bfb23d267dcf63abc8`。
[源包锁](../../../scripts/patches/v2026.12.10/source-lock.json)记录 integrity。
下述源码证据独立于[本版验证记录](README.md)中的运行包身份和发行验收。

## 压缩配置

原生 zod-schema.agent-defaults-base.ts 的严格 schema 不再接受 mode、recentTurnsPreserve、midTurnPrecheck 和 maxSummaryChars。首次运行原生配置探针有 7 项因旧字段失败。完整、最小和仅认证同步改为只写 timeoutSeconds、keepRecentTokens 和 memoryFlush.enabled。保留 8,000 token 切点预算与半小时请求超时，近期轮数交给原生选择。配置单测与真实 schema 组合复验 289 项通过。

## 审计方法与实测边界

- 在应用 `src`、`plugins/extensions` 和 `plugins/chrome-extensions` 的跟踪文件中扫描
  JS/TS 字符串，排除测试及 fixture 目录和 test/spec 文件。2,277 个文件中有 130 个不同字面量
  与目标 `src/gateway/methods/core-descriptors.ts` 的方法表相交。包含脚本、配置引用和能力名，
  仅供定位。另查插件的动态注册、manifest 与调用者，不能用 core 名单判定扩展方法可用。
  89 个不同的 `openclaw/plugin-sdk` 子路径在目标源码和原包的 package exports 中均有声明。
- 用 esbuild 加载目标 tag 的 `packages/gateway-protocol/src/schema/`，以目标依赖
  `typebox/schema` 的 `Compile(schema).Check` 验证下表 **S** 的 13 对正反请求，
  全部符合预期。此检查仅覆盖原生请求形态，未注入 handler 结果。例中 k、s、r 分别指
  非空会话键、物理会话 ID 和运行 ID。

| S 对照文件 | 接受 | 拒绝 |
| --- | --- | --- |
| `logs-chat.ts` | `chat.send` 的 k、message 和 idempotencyKey，`chat.startup` 的 k 和 limit 30，`chat.steerNow` 的 k、s、r | 分别缺幂等键、limit 0、缺 s |
| `logs-chat.ts` | `chat.history` 的 k 加 cursor 与 offset 0，或 k 加非空 resumeToolEventsForRun | k 加旧 restoreRange 对象，或空串 resumeToolEventsForRun |
| `sessions-list.ts`、`questions.ts` | `sessions.list` 的 spawnedBy 配 working，`question.get` 的 id | running 枚举，或 get 传 requesterSessionKey 为 null |
| `plugins.ts`、`agents-models-skills.ts` | `plugins.list` 空对象、`skills.status` 指定 agentId，两者均可单独传 projection 为 names | 分别传 all 或 null |
| `worktrees.ts` | `worktrees.restore` 只传 id，或同时传 id 与 k | sessionKey 为 null，或只有 k |

详见[方法、权限和 SDK 符号索引](interface-index.md)。最终冻结包分项执行结果见[验证记录](validation.md)。

## 模块对照

下表原生 handler 文件名相对于上游 `src/gateway/server-methods/`。
“未验证”指未在本次审计中证实整条产品链路。各行列出可单独复核的证据、测试入口和限制。
协议层通过只对 S 覆盖的字段成立。

| 模块 | 目标变化、调用方和取舍 | 证据与待验收 |
| --- | --- | --- |
| 连接与认证 | `frames.ts` 增加可选的 shutdown.updateRunId 和 maxVideoUploadBytes。核心表增加 `chat.videoUpload`，`web.login.start/wait` 调整启动可用性。Renderer `gateway/client.ts` 原设备身份和 scope 不扩张。 | 未验证。用 `module-api-protocol.native-smoke.mjs` 和换代连接检查订阅恢复、拒绝旧事件。 |
| 发送、历史、完整消息 | `chat-history-handler.ts` 移除 restoreRange，`chat-controller-history.ts` 未发送该字段。新增 pendingFailure 检查和可选补订阅。`chat-history-recovery.ts` 对设备、profile、活动 source、信号和物理会话做关联，单有 runId 不足。应用沿用会话订阅与 inFlightRun 对账。 | S 请求无需适配并验证。实际断线后工具流、Thinking/正文交错、`chat.message.get` 截断补读未验证。复验 `agent-event-reducer*`、`chunked-message-history.test.ts` 和真实断线。 |
| 引导和临时侧聊 | `chat-steer-now-handler.ts` 延续精确 s 和 r，不能以 interrupted 推断结算。`gateway/session-companion.ts` 仍调 `sessions.companion.state/ask/reset`。 | S 验证引导请求。未验证重连去重和双击，入口 `pending-input-smoke.cjs --steer-now`、`session-companion.test.ts`。 |
| 会话和角色 | `sessions-list.ts` 新增 subagentView，`sessions-row.ts` 可带 waitingForBackgroundProcess 和工作树 unavailable。保留原 describe 点读与 create/patch/reset/fork/delete 的身份检查。角色用 `agents-files.ts` 管理，删除配置不调用 agents.delete。 | S 验证列表枚举。未验证权限变化和迟到 changed，入口 `runtimeSessionStatus.targeted.native-contract.test.ts`、`openclawSessionDetails.test.ts`。 |
| 执行、Goal 与压缩 | `sessions-compaction-runner.ts`、`chat-abort-handler.ts` 与 `packages/normalization-core/src/agent-run-terminal-outcome.ts` 分开处理。应用仍要求整轮 executionSettled，同身份、同代次。重启读失败的原生恢复不能授权重发。 | 未验证真实准入和取消。复验 `goal-point-read.native-contract.test.ts` 与压缩回放，包括排队、失败、超时、Stop ACK。 |
| 审批和提问 | `question.ts` 按能力与可见性计算 requesterSessionKey，null 表示隐藏归属。审批 reviewer 可带 conversationId。Main 继续按请求身份处理。 | S 验证 get。未验证跨窗口迟到，复验 `openclawRuntimeAdapter.questions.test.ts` 和 `openclawRuntimeAdapter.approvals.test.ts`。 |
| Agent Team | `src/plugins/registry-runtime-session-ownership.ts` 增加 sessionId，读取转到 worker。协作、讨论主聊均走 chat.send，工具建批和成员交接仍需真实回执，holding 不能把未知活动当作结束。 | 未验证。运行 `main-send-admission.native-probe.mjs`、`hot-reenable.native-probe.mjs`，覆盖新旧会话、错 SID、停用后收尾及未知提交。 |
| Swarm Workflow | `swarm-workflow/index.ts` 的 dispatchGatewayMethod 与 `service/hooks.ts` 的提示贡献依赖原 scope 和会话 owner。保留 DAG 节点与批次回执分离。 | 未验证。用 `swarm-workflow-batch.native-smoke.cjs` 分别验证并发、停用、恢复、补充及关闭工具后的交付。 |
| 定时任务 | `cron-add.ts` 引入模型选择复查、creatorProfileId 和提交前 mutationAccepted 标记。`cron.ts` schema 中 scriptOffer 与 pendingOwnerProfileId 是只读信息。`cronJobService.ts` 不据此重放未知提交。 | 未验证。复验 `cronJobService.test.ts`、`scheduledTaskResultSyncService.test.ts`、`scheduled-task-permissions.test.ts`，覆盖无权、分页与实际触发。 |
| Workboard、资源和进度 | `board-handler-context.ts`、`artifacts-session-resolution.ts` 继续由原生解析上下文。卡片、评论、派发与 artifacts、progressCard 各自读取。 | 未验证。用 `workboard-upstream.vitest.config.mts`、`progressCard.test.ts` 检查真实 handler、SQLite、失效游标和错误归属。 |
| 记忆、Knowledge、Wiki | `memory-search.ts` 新增 refuseAgentOutsideRole。`ipc/openclaw/memory.ts` 保留 memory.search v2 和 memory.status 的助手范围。 | 未验证。用 `memory.test.ts`、`memoryLibrary.test.ts` 区分越权、分页空结果和读取失败。 |
| Skill 与 Workshop | `skills-status.ts` 新增 names 投影，完整状态仍用于启停。Workshop 保留 list/changes/read/archive/restore 和版本归属，拒绝旧 proposals。 | S 验证 status。未验证真实归档和审核，入口 `management-protocol-native.test.ts` 与 `workshop-library.native-probe.mjs`。 |
| 扩展生命周期 | `plugins.ts` 与 `plugins-install-chat.ts` 增加 names 和聊天安装关联。保持应用预提交确认、App 信任和 required 保护，不自动恢复聊天。 | S 验证 list。未验证实际安装，复验 `plugin-management.native-smoke.mjs`、`plugin-capability-consent.native-smoke.mjs` 的声明变化与拒绝。 |
| SDK、hooks、worker | `src/plugin-sdk/session-store-runtime.ts` 新增 listSessionEntriesByKeyAsync，同步兼容期截至 2026-12-31。保留调用方精确 owner 复查。ACPX `agent-runtime-registration.ts` 的 runAttempt 清理独立于启动截止时间。 | 路径存在性已验证。未验证全部注册。用 `local-extension-registration.native-smoke.mjs` 和 `agent-runtime-registration.test.ts` 检查过期、null、缺失 deadline、跨插件 scope、冻结 transcript 与停用。 |
| Tool Search | `src/agents/tool-search-protocol.ts` 将 include/exclude 设为运行所有的只读选择。仍由 dispatch_action 调用，保留工具身份和结果预算。 | 未验证。按[工具检索专项](../../upgrade-checklist/checklist.md#94-tool-search-结果交付)核对实际模型候选、截断和无法解析的工具。 |
| 模型、登录与认证 | `models-list-result.ts` 投影和 OpenAI `responses-stream.runtime.ts` 的显式服务层约束改变。保留内部 provider 与私有 SecretRef，快慢模式不能扩大显式可用层。 | 本地 `upstream-source.json` 记录的 40 个文件逐项比对目标 Git blob SHA-256 通过。登录、退出、续签及模型保存的实际生效未验证，入口 `managed-config-native-schema.test.ts`。 |
| 使用统计与活动 | `usage-session-selection.ts` 改用 buildUsageSessionOwners。Main `userActivityUsage.ts` 仅用运行中 Gateway 的 sessions.usage，不能用错误填零。 | `userActivityUsage.test.ts` 通过。未验证真实用户数据、日期跨界和企业上报。 |
| 图片、视频、语音与决策 | 上游支持连接内分阶段上传视频。应用沿用已配置的 provider、通用 STT/TTS、embedding 和 decision 接口，不引入新的账号或公共服务。 | 未验证设备和内网服务。用 `openai-transcription.native-smoke.mjs` 检查 WS 成功、取消和错误。 |
| MCP、Apps、Widget、draw.io | `mcp.app.view`、`mcp.app.formResource` 与 `mcp.app.writeResource` 保留原生授权。draw.io 通过 dispatchGatewayMethod 调用。保持 Widget 的人工确认和认证查看器。 | 未验证。按[宿主专题](../../upgrade-checklist/host-and-release.md)复验跨窗口 ETag、续租、过期、重启、导出和未知提交。 |
| 浏览器与 Chrome | `dist/fetch-guard-BRngjaTG.mjs` 增加 withOutboundHttpFamily，054 在每跳保留该调用、发起权限和响应释放。`webFetchRouteBridge.ts` 负责受管路径。 | `webFetchRouteBridge.test.ts`、`webFetchRelay.test.ts` 和 `chrome-extension-stream.test.ts` 通过。实际四模式、配对、介入、录制、扩展按钮及重定向未验证。 |
| Worktree 与终端 | `worktrees.ts` 支持 restore 携带会话键，缺记录时可尝试从会话绑定恢复。`ipc/openclaw/engine.ts` 继续按 id 请求。PTY 仍由 Gateway 持有，重连只 attach。 | S 验证请求。`worktreeSession.test.ts` 通过。维护任务只读补证和真实 PTY 输入、调整大小、关闭未验证，入口 `worktree-maintenance-receipts.native-probe.mjs`。 |
| 配置和重启 | `config-write-flow.ts` 和 `config-write-reply.ts` 负责提交，保持 config.get/patch 的 hash、secrets.reload、suspend 与 restart 各自语义。 | 未验证。用 `managed-config-native-schema.test.ts` 在有无模型、退出和可选插件关闭时做 schema、legacy 双检和重复同步。 |
| 启动、历史与诊断 | `src/state/openclaw-schema-versions.ts` 的 agent 从 45 到 47，state 仍为 42。真实前版 SQL 样本加入升级探针。启动和移库分开绑定 owner。 | 23 个启动及 14 个移库模块逐一比对原包 SHA-256 和 45 个 export 键通过。此层不证明实际维护或恢复，复验 `native-database-upgrade.native-probe.mjs`、`storage-relocation.native-smoke.mjs` 和真实 Electron。 |
| CLI、ACP、app-server | 宿主入口位于应用 `src/main/clients/`。上游 `chat-send-admission.ts` 的执行准入与 agent.wait 的等待结果仍需区分。 | 未验证。用 ACPX `probe-native-acp-fixture.mjs` 检查成功、进度、取消及未知结果不重放。 |
| 会话导出 | `chat-history-handler.ts` 与 `chat-message-get-handler.ts` 保持认证分页和原生 ID。Main `cowork/sessionExport/history.ts` 不能将部分页视为完整历史。 | 未验证。用 `sessionExport.test.ts`、`writeHtml.test.ts` 检查附件、截断回补和离线打开。 |
| 预览、独立窗口、更新 | 这些 UI 的文件和窗口控制不直接调用原生业务 RPC，间接依赖打包资源、loopback、CSP 和导航边界。 | RPC 审计不适用。安装版脱网、中文路径和窗口隔离未验证。 |

## 自动续跑规则

以 `src/main/engine/openclaw/automaticErrorRetry/` 的 `rules.ts` 和 `failureCode.ts` 为准。
以下仍须用冻结 Gateway 逐项回放。测试匹配通过不能证明真实 provider 会发出该终态。

| 规则 | 本次源码复核与负例 |
| --- | --- |
| `tool_repeat_limit` | 原生结束，应用续跑不适用。`packages/agent-core/src/tool-repeat-guard.ts` 仍按规范参数计数，包含成功调用。第 3 次提示，第 20 次阻断，全部阻断才结束，引用错误文字不产生新运行。 |
| `context_overflow` | 仍适用。`src/agents/embedded-agent-helpers/context-overflow-observation.ts` 与原生 failover 分类须结合整轮 blocked 和精确身份。单个 HTTP 400、正常压缩和 Stop 均不能触发。 |
| `session_reader_not_current` | 仍适用。`src/auto-reply/reply/reply-turn-admission-lifecycle.ts` 仍含 `Retry the turn.`。须有失败结算与输入回执，只有气泡、旧 run 和被接管的输入不放行。 |
| `session_transcript_projection_rebuilding` | 仍适用。`src/config/sessions/session-transcript-projection-error.ts` 分别生成 rebuilding 和 window changed，后者及错 SID 不续跑。 |
| `reply_generation_exhausted` | 未验证。保留 031 的仅推理等整轮失败证据，确证纯空仅在请求层重试，普通静默、未结算尝试及超时不续跑。 |

## 运行记录

- 目标源码通过 `OPENCLAW_TEST_UPSTREAM_ROOT` 指定，`OPENCLAW_REQUIRE_MANAGEMENT_CONTRACTS=1`。
  `management-protocol-native.test.ts`、`runtimeSessionStatus.targeted.native-contract.test.ts`、
  `goal-point-read.native-contract.test.ts`、`workspace-preflight-native-contract.test.ts` 共 29 项通过。
  首次 28 项通过，describe 的记录替身缺少新工作树投影。按目标 `sessions-read-by-key.ts`
  补齐 materialized.row 后复跑，仍以原 handler 验证缺席返回 null、已存在返回物理 ID。
  测试控制权限、行读取与展示，不等于真实数据库和远程请求。
- 开发 Node 下聚焦 19 个文件 348 项通过，覆盖 `automaticErrorRetry/failureCode.test.ts`、
  `automaticErrorRetry/lifecycle.test.ts`、`agent-event-reducer.commentary-snapshot.test.ts`、
  `agent-event-reducer.tool-sequence.test.ts`、`chat-history-protocol.test.ts`、
  `chunked-message-history.test.ts`、`session-companion.test.ts`、`openclawRuntimeAdapter` 的审批和提问、
  使用统计、记忆库、进度卡、Workshop、浏览器桥接与工作树。均为宿主或投影测试。
- 原包 `dist/native-resource-private/plugin-recovery-source-copy-BUl67NGE.mjs` 的
  `copyPluginRecoveryFiles` 在 Windows 上用真实目录、junction 和 fs.cpSync 验证：
  复制后修改源目录，内部链接读取副本，外部链接能看到外部目标更新。探针缺少的第三方依赖通过
  本地源码依赖解析，未模拟文件系统，未覆盖完整插件安装。由此退役 024。
  034、037、054 在原包字节上分别应用、校验并二次应用无修改。独立拼装依赖的 reasoning 预验
  因缺少 `@openclaw/proc-safe` 未执行用例，最终运行包的专项结果以本版验证记录为准。
- 完整 gate 的入口为 `node scripts/test/openclaw/run-openclaw-module-contracts.cjs --runtime-dir <冻结包绝对目录> --source-root <目标源码绝对目录>`。
  本报告中的分项结果不代替该 gate。真实服务、设备、长时运行与安装版按[总清单](../../upgrade-checklist/checklist.md)独立验收。
