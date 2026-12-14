# 接口索引

## 核心方法

加载两个标签的 CORE_GATEWAY_METHOD_SPECS（包括 appended）。旧版 583 项，目标 584 项，无删除。
对比每项的名称、所属组、scope、版本和选项。web.login.start 与 web.login.wait 的启动可用性变化不影响本地登录 SDK。
新增 chat.videoUpload 需要同连接上传和消费，应用现有视频生成走已配置的模型服务，此次不增加上传入口。
其余 581 项描述相同。描述相同的方法仍可能改变参数或执行语义，见[逐模块审计](module-api-audit.md)。

下表列出在应用和插件生产代码找到的 130 个含点方法字面量，列出目标权限及一个检索起点。
按 git ls-files 扫描 src、plugins/extensions、plugins/chrome-extensions、plugins/sdk 和 scripts/openclaw，
排除测试、fixture 目录和 test/spec 文件。单词方法（例如 agent、connect、health）需按调用上下文判断。
字符串匹配包含能力声明和类型定义，不证明每个方法都已调用。插件动态注册与运行时权限分别由注册测试和原生端处理。

| 方法 | scope | 定位样例 |
| --- | --- | --- |
| `agent.wait` | operator.write | `plugins/extensions/swarm-workflow/scripts/native/swarm-workflow-batch.native-smoke.cjs` |
| `agents.create` | operator.admin | `src/main/openclaw/config/agents/nativeAssistantCreation.ts` |
| `agents.files.get` | operator.read | `src/main/ipc/cowork/agents.ts` |
| `agents.files.list` | operator.read | `src/main/ipc/openclaw/memory.ts` |
| `agents.files.set` | operator.admin | `plugins/extensions/acpx/scripts/probe-ordinary-harness.mjs` |
| `agents.list` | operator.read | `plugins/extensions/swarm-workflow/service/context.ts` |
| `agents.update` | operator.admin | `src/main/openclaw/config/agents/nativeAssistantCreation.ts` |
| `artifacts.download` | operator.read | `src/shared/openclaw/artifacts.ts` |
| `artifacts.list` | operator.read | `src/shared/openclaw/artifacts.ts` |
| `board.get` | operator.read | `src/renderer/libs/openclaw-chat/components/native-board-widget/loader.ts` |
| `canvas.document.view` | operator.read | `src/renderer/libs/openclaw-chat/components/native-widget/view.ts` |
| `chat.abort` | operator.write | `plugins/extensions/acpx/scripts/probe-ordinary-harness.mjs` |
| `chat.history` | operator.read | `plugins/extensions/acpx/scripts/probe-ordinary-harness.mjs` |
| `chat.inject` | operator.admin | `plugins/extensions/swarm-workflow/service/lifecycle.ts` |
| `chat.message.get` | operator.read | `plugins/extensions/agent-team/collaboration/collaboration-history.ts` |
| `chat.send` | operator.write | `plugins/extensions/acpx/scripts/probe-ordinary-harness.mjs` |
| `chat.startup` | operator.read | `src/renderer/libs/openclaw-chat/gateway/history/chat-controller-history.ts` |
| `chat.steerNow` | operator.write | `src/shared/openclaw/pendingInputs.ts` |
| `commands.list` | operator.read | `src/main/openclaw/slashCommands/slashCommandService.ts` |
| `computer.status` | operator.read | `src/main/openclaw/runtime/computerHostPreparation.ts` |
| `config.get` | operator.read | `plugins/extensions/acpx/scripts/probe-ordinary-harness.mjs` |
| `config.patch` | operator.admin | `plugins/extensions/acpx/scripts/probe-ordinary-harness.mjs` |
| `cron.add` | operator.admin | `src/main/scheduler/cronJobService.ts` |
| `cron.get` | operator.read | `src/main/scheduler/cronJobService.ts` |
| `cron.list` | operator.read | `src/main/scheduler/cronJobService.ts` |
| `cron.remove` | operator.admin | `src/main/scheduler/cronJobService.ts` |
| `cron.run` | operator.admin | `src/main/scheduler/cronJobService.ts` |
| `cron.runs` | operator.read | `src/main/scheduler/cronJobService.ts` |
| `cron.update` | operator.admin | `src/main/scheduler/cronJobService.ts` |
| `diagnostics.stability` | operator.read | `src/main/cowork/diagnostics/service.ts` |
| `exec.approval.list` | operator.approvals | `src/main/engine/openclaw/openclawRuntimeAdapter.ts` |
| `exec.approval.resolve` | operator.approvals | `src/main/engine/openclaw/openclawRuntimeAdapter.ts` |
| `exec.approvals.get` | operator.admin | `src/main/engine/gateway/sessionListClient.ts` |
| `exec.approvals.set` | operator.admin | `src/main/openclaw/config/openclawConfigSyncService.ts` |
| `gateway.restart.request` | operator.admin | `src/main/ipc/openclaw/engine.ts` |
| `gateway.suspend.prepare` | operator.admin | `src/main/openclaw/config/openclawConfigSyncService.ts` |
| `gateway.suspend.resume` | operator.admin | `src/main/openclaw/config/openclawConfigSyncService.ts` |
| `hooks.status` | operator.read | `src/main/cowork/diagnostics/exportPluginInventory.ts` |
| `logs.tail` | operator.read | `src/main/cowork/diagnostics/service.ts` |
| `mcp.app.callTool` | operator.write | `src/shared/plugins/mcpApps.ts` |
| `mcp.app.discover` | operator.write | `plugins/extensions/drawio/file-open.ts` |
| `mcp.app.formResource` | operator.write | `src/shared/plugins/mcpApps.ts` |
| `mcp.app.launch` | operator.write | `plugins/extensions/drawio/file-open.ts` |
| `mcp.app.listResourceTemplates` | operator.read | `src/shared/plugins/mcpApps.ts` |
| `mcp.app.listResources` | operator.read | `src/shared/plugins/mcpApps.ts` |
| `mcp.app.listTools` | operator.read | `src/shared/plugins/mcpApps.ts` |
| `mcp.app.mention` | operator.write | `src/shared/plugins/mcpApps.ts` |
| `mcp.app.modelContext` | operator.read | `src/shared/plugins/mcpApps.ts` |
| `mcp.app.onboard` | operator.write | `src/shared/plugins/mcpApps.ts` |
| `mcp.app.openFile` | operator.read | `src/shared/plugins/mcpApps.ts` |
| `mcp.app.readResource` | operator.read | `plugins/extensions/drawio/editing.ts` |
| `mcp.app.removeModelContext` | operator.write | `src/shared/plugins/mcpApps.ts` |
| `mcp.app.settings` | operator.write | `src/shared/plugins/mcpApps.ts` |
| `mcp.app.subscribeResource` | operator.read | `src/shared/plugins/mcpApps.ts` |
| `mcp.app.unsubscribeResource` | operator.read | `src/shared/plugins/mcpApps.ts` |
| `mcp.app.updateModelContext` | operator.write | `src/shared/plugins/mcpApps.ts` |
| `mcp.app.view` | operator.read | `plugins/extensions/drawio/editing.ts` |
| `mcp.app.writeResource` | operator.write | `src/shared/plugins/mcpApps.ts` |
| `memory.search` | operator.read | `src/main/ipc/openclaw/memory.ts` |
| `memory.status` | operator.read | `src/main/ipc/openclaw/memory.ts` |
| `models.authLogout` | operator.admin | `src/main/openclaw/config/models/startupAuthProfileMaintenance.ts` |
| `models.authStatus` | operator.read | `src/main/openclaw/config/models/startupAuthProfileMaintenance.ts` |
| `models.list` | operator.read | `plugins/extensions/acpx/scripts/probe-ordinary-harness.mjs` |
| `plugin.approval.list` | operator.approvals | `src/main/engine/openclaw/openclawRuntimeAdapter.ts` |
| `plugin.approval.resolve` | operator.approvals | `src/main/engine/openclaw/openclawRuntimeAdapter.ts` |
| `plugin.surface.refresh` | operator.read | `src/main/chat/embed/hostedCanvasSurface.ts` |
| `plugins.inspect` | operator.read | `src/main/plugins/extensions/openclawExtensionImportService.ts` |
| `plugins.install` | operator.admin | `src/main/plugins/extensions/nativePluginMutation.ts` |
| `plugins.list` | operator.read | `plugins/extensions/agent-team/scripts/native/hot-reenable.native-probe.mjs` |
| `plugins.refresh` | operator.admin | `src/main/ipc/plugins/hooks.ts` |
| `plugins.reload` | operator.admin | `src/main/plugins/extensions/nativePluginMutation.ts` |
| `plugins.sessionAction` | dynamic | `src/main/ipc/openclaw/memoryLibrary.ts` |
| `plugins.setEnabled` | operator.admin | `plugins/extensions/acpx/scripts/probe-ordinary-harness.mjs` |
| `plugins.uninstall` | operator.admin | `src/main/plugins/extensions/nativePluginMutation.ts` |
| `progressCard.get` | operator.read | `src/renderer/libs/openclaw-chat/gateway/chat-controller-support.ts` |
| `progressCard.put` | operator.write | `src/renderer/libs/openclaw-chat/gateway/chat-controller-support.ts` |
| `question.get` | operator.questions | `src/main/ipc/plugins/mcpApps.ts` |
| `question.list` | operator.questions | `src/main/ipc/plugins/mcpApps.ts` |
| `question.resolve` | operator.questions | `src/main/ipc/plugins/mcpApps.ts` |
| `secrets.reload` | operator.admin | `src/main/openclaw/config/openclawConfigSyncService.ts` |
| `sessions.abort` | operator.write | `plugins/extensions/agent-team/host/collaboration/collaborationCoordinator.ts` |
| `sessions.compact` | operator.admin | `src/main/openclaw/runtime/native-support/compaction-lifecycle.mjs` |
| `sessions.companion.ask` | operator.read | `src/renderer/libs/openclaw-chat/gateway/session-companion.ts` |
| `sessions.companion.reset` | operator.write | `src/renderer/libs/openclaw-chat/gateway/session-companion.ts` |
| `sessions.companion.state` | operator.read | `src/renderer/libs/openclaw-chat/gateway/session-companion.ts` |
| `sessions.create` | dynamic | `plugins/extensions/acpx/scripts/probe-ordinary-harness.mjs` |
| `sessions.delete` | dynamic | `plugins/extensions/agent-team/host/cleanupGateway.ts` |
| `sessions.describe` | operator.read | `plugins/extensions/acpx/scripts/probe-ordinary-harness.mjs` |
| `sessions.diff` | operator.read | `src/main/cowork/review/sessionReviewService.ts` |
| `sessions.files.download` | operator.read | `src/renderer/libs/openclaw-chat/gateway/mcp-app/mcp-app-session.ts` |
| `sessions.files.list` | operator.read | `plugins/extensions/drawio/file-open.ts` |
| `sessions.fork` | operator.write | `src/main/cowork/sessions/sessionBranchOperations.ts` |
| `sessions.get` | operator.read | `src/main/engine/openclaw/runtimeHistory.ts` |
| `sessions.goal.clear` | operator.write | `src/main/cowork/sessions/sessionBranchOperations.ts` |
| `sessions.goal.update` | operator.write | `src/main/engine/openclaw/runtimeGoalOperations.ts` |
| `sessions.list` | operator.read | `plugins/extensions/agent-team/scripts/native/agent-team-message-paths.native-probe.mjs` |
| `sessions.messages.subscribe` | operator.read | `plugins/extensions/agent-team/scripts/native/agent-team-message-paths.native-probe.mjs` |
| `sessions.messages.unsubscribe` | operator.read | `src/main/chrome/chromeExtensionChatController.ts` |
| `sessions.patch` | dynamic | `plugins/extensions/agent-team/host/cleanupGateway.ts` |
| `sessions.resolve` | operator.read | `src/main/chat/embed/webpageEmbedMounts.ts` |
| `sessions.rewind` | operator.admin | `src/renderer/libs/openclaw-chat/gateway/history/chat-controller-history.ts` |
| `sessions.search` | operator.read | `src/main/openclaw/sessions/openclawSessionSearch.ts` |
| `sessions.send` | operator.write | `src/main/plugins/app/registry.ts` |
| `sessions.storage.run` | operator.admin | `src/main/openclaw/sessions/sessionStorageService.ts` |
| `sessions.storage.status` | operator.admin | `src/main/openclaw/sessions/sessionStorageService.ts` |
| `sessions.subscribe` | operator.read | `plugins/extensions/agent-team/scripts/native/main-send-admission.native-probe.mjs` |
| `sessions.usage` | operator.read | `src/main/core/app/userActivityUsage.ts` |
| `skills.status` | operator.read | `plugins/extensions/agent-team/scripts/openclaw/probe-agent-team-gateway.mjs` |
| `skills.update` | operator.admin | `plugins/extensions/agent-team/scripts/openclaw/probe-agent-team-gateway.mjs` |
| `talk.catalog` | operator.read | `src/main/ipc/speech/onlineAsr.ts` |
| `talk.client.toolCall` | operator.talk | `src/main/ipc/speech/realtimeVoiceConsultation.ts` |
| `talk.session.acknowledgeMark` | operator.talk | `src/main/ipc/speech/realtimeVoice.ts` |
| `talk.session.appendAudio` | operator.talk | `src/main/ipc/speech/onlineAsr.ts` |
| `talk.session.cancelOutput` | operator.talk | `src/main/ipc/speech/realtimeVoice.ts` |
| `talk.session.close` | operator.talk | `src/main/ipc/speech/onlineAsr.ts` |
| `talk.session.create` | operator.talk | `src/main/ipc/speech/onlineAsr.ts` |
| `talk.session.steer` | operator.talk | `src/main/ipc/speech/realtimeVoiceConsultation.ts` |
| `talk.session.submitToolResult` | operator.talk | `src/main/ipc/speech/realtimeVoiceConsultation.ts` |
| `terminal.attach` | operator.admin | `src/shared/app/terminal.ts` |
| `terminal.close` | operator.admin | `src/shared/app/terminal.ts` |
| `terminal.input` | operator.admin | `src/shared/app/terminal.ts` |
| `terminal.open` | operator.admin | `src/shared/app/terminal.ts` |
| `terminal.resize` | operator.admin | `src/shared/app/terminal.ts` |
| `tts.providers` | operator.read | `src/main/ipc/speech/onlineTts.ts` |
| `tts.speak` | operator.write | `src/renderer/libs/openclaw-chat/gateway/client.ts` |
| `usage.cost` | operator.read | `src/main/ipc/openclaw/usage.ts` |
| `worktrees.gc` | operator.admin | `src/main/ipc/openclaw/engine.ts` |
| `worktrees.list` | operator.write | `src/main/ipc/openclaw/engine.ts` |
| `worktrees.remove` | operator.admin | `src/main/ipc/openclaw/engine.ts` |
| `worktrees.restore` | operator.admin | `src/main/ipc/openclaw/engine.ts` |

## Plugin SDK

89 个子路径逐一比对 npm package exports。用 TypeScript 解析目标 tag 的 src/plugin-sdk 模块导出，
核对应用中 333 个具名导入或重导出（按路径和名字去重，含类型）。另对 66 个模块的 210 个显式值绑定，
直接解析原包对应的 JavaScript 导出表，未发现缺失。表中「路径」表示未出现静态具名绑定，
例如动态 import 和命名空间引用。它们只做路径核验，具体行为另见原生执行记录。
旧的 clawdbot/plugin-sdk 和未导出的根路径已从预编译外部依赖列表移除。

| openclaw 子路径 | 静态具名引用 |
| --- | --- |
| `plugin-sdk/acp-runtime` | consumeAcpTurnStream、resolveAcpSessionAvailability |
| `plugin-sdk/acp-runtime-backend` | AcpRuntime、AcpRuntimeCapabilities、AcpRuntimeConfigOptionResult、AcpRuntimeDoctorReport、AcpRuntimeEnsureInput、AcpRuntimeError、AcpRuntimeErrorCode、AcpRuntimeEvent、AcpRuntimeHandle、AcpRuntimeStatus、AcpRuntimeTurn、AcpRuntimeTurnAttachment、AcpRuntimeTurnInput、AcpRuntimeTurnResult、AcpRuntimeTurnResultError、AcpSessionUpdateTag、getAcpRuntimeBackend、registerAcpRuntimeBackend、tryDispatchAcpReplyHook、unregisterAcpRuntimeBackend |
| `plugin-sdk/agent-harness-runtime` | AgentHarnessAttemptParamsV2、AgentHarnessPreflightError、AgentHarnessSessionCleanupError、AgentHarnessV2、AgentMessage、EmbeddedRunAttemptResult、SessionMcpRuntime、buildBootstrapContextForFiles、clearActiveEmbeddedRun、createAgentToolResultMiddlewareRunner、emitAgentEvent、extractMessagingToolSend、extractMessagingToolSendResult、extractMessagingToolSourceReplyPayload、getAgentHarnessHookRunner、getPluginToolMeta、isDeliveredMessageToolOnlySourceReplyResult、isDeliveredMessagingToolResult、isDeliveredMessagingToolSendToCurrentSource、isMessagingTool、prepareHarnessNativeMcpAppPreview、readEmbeddedMessageDeliveryFact、resolveAgentHarnessBeforePromptBuildResult、resolveAttemptFsWorkspaceOnly、resolveBootstrapFilesForRun、runAgentHarnessAfterToolCallHook、setActiveEmbeddedRun |
| `plugin-sdk/agent-harness-session-runtime` | createNativeSessionBindingScope |
| `plugin-sdk/agent-harness-tool-runtime` | AgentHarnessMessagingDeliveryFacts、collectAgentHarnessMessagingMediaUrls、createAgentHarnessToolExecutionBoundaryRegistry、recordAgentHarnessMessagingDelivery、runAgentHarnessToolInvocation |
| `plugin-sdk/agent-runtime` | resolveAgentWorkspaceDir |
| `plugin-sdk/agent-scope-runtime` | resolveAgentDir、resolveSessionAgentId、resolveSessionAgentIdsStrict |
| `plugin-sdk/agent-sessions` | SessionManager、buildSessionContext |
| `plugin-sdk/agent-workspace-runtime` | 路径 |
| `plugin-sdk/blob-runtime` | bufferToBlobPart |
| `plugin-sdk/channel-inbound` | 路径 |
| `plugin-sdk/codex-mcp-projection` | materializeStaticMcpToolsForHarnessRun |
| `plugin-sdk/codex-session-transcript-runtime` | 路径 |
| `plugin-sdk/collection-input-runtime` | isStringArray |
| `plugin-sdk/concurrency-runtime` | runTasksWithConcurrency |
| `plugin-sdk/config-contracts` | OpenClawConfig |
| `plugin-sdk/core` | ChannelPlugin、OpenClawConfig、OpenClawPluginApi、OpenClawPluginConfigSchema、OpenClawPluginGatewayEvents、OpenClawPluginService、OpenClawPluginServiceContext、PluginHookReplyDispatchContext、PluginHookReplyDispatchEvent、PluginHookReplyDispatchResult、PluginLogger、ProviderDefaultThinkingPolicyContext |
| `plugin-sdk/decisions` | DecisionBatch、DecisionBatchResult、DecisionProviderV1、ProviderDecisionOutcome、ProviderFailureReason |
| `plugin-sdk/embedding-provider-adapter` | MemoryEmbeddingProviderAdapter、isMissingEmbeddingApiKeyError、mapBatchEmbeddingsByIndex、sanitizeEmbeddingCacheHeaders |
| `plugin-sdk/error-runtime` | coerceErrorMessage、formatErrorMessage |
| `plugin-sdk/extension-shared` | buildTimeoutAbortSignal、formatPluginConfigIssue |
| `plugin-sdk/fetch-runtime` | responseWithRelease、shouldUseEnvHttpProxyForUrl、withTrustedEnvProxyGuardedFetchMode |
| `plugin-sdk/file-access-runtime` | isPathStrictlyInside、readFileRangeAsync |
| `plugin-sdk/gateway-method-runtime` | dispatchGatewayMethod |
| `plugin-sdk/image-generation` | ImageGenerationOutputFormat、ImageGenerationProvider、ImageGenerationProviderConfiguredContext |
| `plugin-sdk/keyed-async-queue` | KeyedAsyncQueue |
| `plugin-sdk/lazy-runtime` | createLazyRuntimeMethodBinder、createLazyRuntimeModule、createLazyRuntimeSurface |
| `plugin-sdk/llm` | streamSimple |
| `plugin-sdk/logging-core` | redactSensitiveFieldValue、redactSensitiveText、redactToolPayloadText |
| `plugin-sdk/media-generation-runtime` | readGeneratedVideoAsset、resolveClosestSize、resolveGeneratedMediaMaxBytes |
| `plugin-sdk/media-mime` | extensionForMime |
| `plugin-sdk/media-runtime` | 路径 |
| `plugin-sdk/media-store` | 路径 |
| `plugin-sdk/media-understanding` | AudioTranscriptionConfigContext、AudioTranscriptionRequest、MediaUnderstandingProvider、transcribeOpenAiCompatibleAudio |
| `plugin-sdk/memory-core-host-engine-embeddings` | EMBEDDING_BATCH_ENDPOINT、EmbeddingBatchExecutionParams、EmbeddingBatchStatus、MemoryEmbeddingProvider、MemoryEmbeddingProviderCreateOptions、ProviderBatchOutputLine、RemoteEmbeddingClient、buildBatchHeaders、buildEmbeddingBatchGroupOptions、createRemoteEmbeddingProvider、extractBatchErrorMessage、formatBatchErrorDetail、formatUnavailableBatchError、normalizeEmbeddingModelWithPrefixes、postJsonWithRetry、resolveEmbeddingEndpointUrl、resolveRemoteEmbeddingClient、runEmbeddingBatches、uploadBatchJsonlFile、waitForEmbeddingBatch、withRemoteHttpResponse |
| `plugin-sdk/node-host` | resolveNodeHostExecutable |
| `plugin-sdk/number-runtime` | finiteSecondsToTimerSafeMilliseconds、parseDateFirstTimestampMs、parseStrictPositiveInteger、resolveIntegerOption、resolveTimerTimeoutMs、timestampMsToIsoString |
| `plugin-sdk/plugin-config-runtime` | resolvePluginConfigObject |
| `plugin-sdk/plugin-entry` | OpenClawConfig、OpenClawPluginApi、PluginCapabilityCatalog、PluginCapabilityCatalogHostContext、PluginCapabilityCatalogHostEntry、ProviderAuthContext、ProviderDefaultThinkingPolicyContext、ProviderNormalizeResolvedModelContext、ProviderPlugin、ProviderReplayPolicy、ProviderReplayPolicyContext、ProviderResolveTransportTurnStateContext、ProviderThinkingProfile、ProviderTransportTurnState、ProviderWrapStreamFnContext、definePluginEntry |
| `plugin-sdk/plugin-state-runtime` | OpenKeyedStoreOptions、PluginStateKeyedStore |
| `plugin-sdk/process-runtime` | isPidAlive、isPidDefinitelyDead、runExec、signalProcessTree |
| `plugin-sdk/provider-auth-runtime` | 路径 |
| `plugin-sdk/provider-env-vars` | listKnownProviderAuthEnvVarNames、omitEnvKeysCaseInsensitive |
| `plugin-sdk/provider-http` | assertOkOrThrowHttpError、assertOkOrThrowProviderError、createProviderOperationDeadline、createProviderOperationTimeoutResolver、inspectTlsCertificateError、readProviderJsonObjectResponse、readProviderJsonResponse、readProviderTextResponse、resolveProviderHttpRequestConfig、resolveProviderOperationTimeoutMs、resolveProviderRequestHeaders、sanitizeConfiguredModelProviderRequest、waitProviderOperationPollInterval |
| `plugin-sdk/provider-model-metadata` | normalizeOpenAIServiceTier、normalizeProviderId、resolveGpt5PromptOverlayMode、resolveGpt5SystemPromptContribution、supportsOpenAIResponsesFastMode |
| `plugin-sdk/provider-model-shared` | ProviderPlugin |
| `plugin-sdk/provider-model-types` | ModelApi、ModelProviderConfig、ProviderFastModePolicyContext、ProviderModelAuthPolicy、ProviderModelAuthPolicyContext、ProviderModelRouteCandidate、ProviderModelRouteResolution、ProviderModelRouteSource、ProviderNativeWebSearchPolicyContext、ProviderNormalizeModelCatalogIdContext、ProviderResolveModelRoutesContext、ProviderResponseModelEquivalenceContext |
| `plugin-sdk/provider-oauth-runtime` | OAuthCredentials、OAuthPrompt、createOAuthLoginCancelledError、generatePKCE、oauthErrorHtml、oauthSuccessHtml、parseOAuthAuthorizationInput、resolveOAuthTokenExpiresAt、resolveOAuthTokenLifetimeMs、resolveOpenAICodexAuthIdentity、throwIfOAuthLoginAborted、withOAuthLoginAbort |
| `plugin-sdk/provider-onboard` | OpenClawConfig、applyAgentDefaultModelPrimary、ensureModelAllowlistEntry、resolveAgentModelPrimaryValue |
| `plugin-sdk/provider-stream-family` | buildProviderStreamFamilyHooks |
| `plugin-sdk/provider-stream-shared` | createOpenAIHostedWebSearchWrapper、wrapProviderPayloadHook |
| `plugin-sdk/provider-tools` | buildProviderToolCompatFamilyHooks |
| `plugin-sdk/proxy-capture` | createDebugProxyWebSocketAgent、resolveDebugProxySettings |
| `plugin-sdk/realtime-transcription-provider` | RealtimeTranscriptionProviderConfig、RealtimeTranscriptionProviderPlugin、RealtimeTranscriptionWebSocketTransport、measureTranscriptDeltaBytes |
| `plugin-sdk/realtime-transcription-session` | createRealtimeTranscriptionWebSocketSession |
| `plugin-sdk/realtime-voice` | RealtimeVoiceAudioFormat、RealtimeVoiceBargeInOptions、RealtimeVoiceBridge、RealtimeVoiceBridgeCreateRequest、RealtimeVoicePlaybackItem、RealtimeVoiceProviderPlugin、RealtimeVoiceSessionConnection、RealtimeVoiceTool、RealtimeVoiceToolResultOptions |
| `plugin-sdk/realtime-voice-provider` | REALTIME_VOICE_AUDIO_FORMAT_G711_ULAW_8KHZ、REALTIME_VOICE_AUDIO_FORMAT_PCM16_24KHZ、RealtimeVoiceSessionLifecycle、canonicalizeBase64、normalizeRealtimeVoiceResponseOutcome、realtimeVoiceAudioDurationMs、toOpenAICompatibleRealtimeAudioFormat、toStringifiedError |
| `plugin-sdk/reply-payload` | ReplyPayload |
| `plugin-sdk/reply-runtime` | 路径 |
| `plugin-sdk/response-limit-runtime` | readResponseWithLimit |
| `plugin-sdk/retry-runtime` | parseRetryAfterHeaderSeconds、sleepWithAbort |
| `plugin-sdk/routing` | isAcpSessionKey、isSubagentSessionKey、normalizeAgentId、parseAgentSessionKey、resolveAgentIdFromSessionKey |
| `plugin-sdk/runtime-env` | ensureGlobalUndiciEnvProxyDispatcher、warn |
| `plugin-sdk/sandbox` | 路径 |
| `plugin-sdk/secret-input` | normalizeResolvedSecretInputString |
| `plugin-sdk/secret-input-runtime` | getPreparedPluginSecretInput |
| `plugin-sdk/secret-ref-runtime` | 路径 |
| `plugin-sdk/security-runtime` | redactSensitiveText |
| `plugin-sdk/session-binding-runtime` | captureSessionEntryCurrentCheckAsync、composeSessionEntryCommitGuards |
| `plugin-sdk/session-catalog` | SessionCatalogContinueProviderResult、SessionCatalogEntrySnapshot、SessionCatalogProvider、SessionCatalogSession、SessionCatalogTranscriptItem、SessionUpstreamActivity、SessionUpstreamProbe、SessionsCatalogReadResult、createSessionCatalogFamily、createSessionCatalogNodeHostBindings、importSessionCatalogHistory、isExternalUserText、listAdoptedSessionCatalogSessions、sessionCatalogAdoptedSessionKey |
| `plugin-sdk/session-catalog-paging` | sessionCatalogPaging |
| `plugin-sdk/session-key-runtime` | 路径 |
| `plugin-sdk/session-store-paths` | resolveStorePath |
| `plugin-sdk/session-store-runtime` | SessionEntry、SessionEntrySourceAuthority、getSessionEntry、getSessionEntryAsync、loadTranscriptEvents、prepareSessionEntryPatch、resolveStorePath、resolveTranscriptSessionKeyBySessionIdAsync |
| `plugin-sdk/session-transcript-runtime` | appendSessionTranscriptMessageByIdentity、appendSessionTranscriptMessageByIdentityStrict、readSessionTranscriptRawDelta、readVisibleSessionTranscriptMessageEntries |
| `plugin-sdk/session-visibility` | createSessionVisibilityChecker |
| `plugin-sdk/setup-tools` | formatCliCommand |
| `plugin-sdk/speech-core` | SpeechDirectiveTokenParseContext、SpeechDirectiveTokenParseResult、SpeechProviderConfig、SpeechProviderPlugin、SpeechSynthesisRequest、SpeechTelephonySynthesisRequest |
| `plugin-sdk/speech-provider` | parseSpeechDirectiveNumberOverride |
| `plugin-sdk/ssrf-policy` | isPrivateNetworkOptInEnabled |
| `plugin-sdk/ssrf-runtime` | SsrFPolicy、fetchWithSsrFGuard、ssrfPolicyFromHttpBaseUrlAllowedHostname |
| `plugin-sdk/state-paths` | resolveStateDir |
| `plugin-sdk/string-coerce-runtime` | asFiniteNumber、asFiniteNumberInRange、asNullableObjectRecord、asOptionalObjectRecord、asOptionalRecord、asSafeIntegerInRange、filterStringRecord、isRecord、normalizeBoundedOptionalString、normalizeFastMode、normalizeLowercaseStringOrEmpty、normalizeOptionalLowercaseString、normalizeOptionalString、normalizeStringEntries、readStringField、truncateUtf16Safe |
| `plugin-sdk/temp-path` | resolvePreferredOpenClawTmpDir |
| `plugin-sdk/text-utility-runtime` | escapeRegExp、safeParseJson、sliceUtf16Safe、truncateUtf16Safe |
| `plugin-sdk/time-runtime` | raceWithTimeout |
| `plugin-sdk/tts-runtime` | 路径 |
| `plugin-sdk/video-generation` | VideoGenerationProvider、VideoGenerationProviderConfiguredContext、VideoGenerationRequest |
| `plugin-sdk/windows-spawn` | WindowsSpawnProgram、WindowsSpawnProgramCandidate、WindowsSpawnResolution、applyWindowsSpawnProgramPolicy、materializeWindowsSpawnProgram、resolveWindowsSpawnProgramCandidate |
