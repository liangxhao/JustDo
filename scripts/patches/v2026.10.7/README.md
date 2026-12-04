# OpenClaw v2026.10.7 runtime patches

This inventory was audited against the unmodified `openclaw@2026.10.7` npm archive locked by [source-lock.json](source-lock.json), and source tag `v2026.10.7` (peeled commit `157d8c2bc3ea2fa183afdc11088e69690bf8e64e`). The annotated tag object is `5c101ce5a0637df375c5f6ae49d44d0d27cc26b1`. Dependency patch targets are the exact published `@openclaw/ai@2026.10.7` and `@openclaw/fs-safe@0.26.0` artifacts admitted by `openclaw-patch-dependencies.cjs`.

## Disposition

The initial rebase retained the 33 v2026.10.6 capability numbers. Later additions resolve cumulative commentary ownership (034), ordinary ACP completion lineage (036), project skill precedence (037), subagent model inventory admission (038), MCP App continuity after a model change (039), online plugin removal, disable or update without a target rollback copy (040), live MCP App view renewal (041) and duplicate subagent settlement (042). Capability 005 has since been removed because ordinary main sessions now use native automatic recovery across both application and Gateway restarts. The current set contains 50 patches, including context and finalization recovery (043–048), immediate skill discovery after manual import (049), exact workspace file access for host harnesses (050), continuation after a blank stop with settled tools (051) and repeated settlement context (052). [pristine-targets.json](pristine-targets.json) records 94 exact pristine patch target hashes bound to the locked npm archive.

The latest dev rebase refines existing capability 026 to preserve its live delivery policy through the native subscription parameter clone. The fresh C artifact was rebuilt from the locked pristine package and passed the historical C strict target matrix recorded below. Earlier B source/import/SQLite records are explicitly historical and do not establish C artifact acceptance.

Pre-build rebase checks passed the 51 hermetic .7 admission cases and eight shared historical-admission controls. The new historical .6 subscription suite skips its six native scenarios when no .6 artifact is available and rejects an explicitly selected .7 package. A separate exact .7 raw-source run passed 56 admission cases, including the actual native publication functions and shared SDK declaration transformation; only the then-unavailable frozen-Gateway case was skipped. These overlapping counts are separate runs. Receipts are under `build/upgrade-audit/v2026.10.7/dev-rebase/026-*`; the actual subscription graph, semantic SDK and frozen C checks subsequently passed as recorded below.

The earlier alias-aware canonical-readiness patch remains retired: the pristine verifier confirms the native physical path key, validation receipt lookup and alias publication. Existing native Stop, thinking, history projection, Tool Search, Goal, subagent queue/wait, approval, compaction-budget and peer-writer scope contracts remain in the pristine gate, alongside native main-session restart recovery.

## Target changes and cross-review

- **005 removed:** the product permits native automatic main-session recovery after a full application restart. The former host-epoch guard relied on a persisted `running` status that native lifecycle does not write; its failed settlement could hold new input in repeated preparation waits or reject it. No replacement runtime patch is required. Remove its launch environment injection and rebuild from pristine; do not repair an already patched runtime in place. Native recovery retains exact identity, live-owner, reservation, state-race and bounded-failure checks. This does not alter the independent product Goal activation policy.
- **019:** native SQLite worker retirement now distinguishes refusal before opening and loss of a physical file. Those database lease facts are separate from plugin execution settlement and managed-tool cleanup. Native asynchronous current-session proofs, synchronous registry actor callbacks, exact `pluginOwnerId` checks and original admitted-entry return values remain intact. Native cancellation publication still needs the exact, single-use late `executionSettled:true` reservation; ordinary cancellation cannot establish whole-run settlement.
- **022:** compaction adds admitted `requestFromEntryId` and pending-request provenance. The wrapper preserves that native recovery body. These changes do not add public preparation-scoped cancellation, final settlement receipts or complete recovery operation events. The real handler-custody export remains `t`, distinct from the in-process `n` binder.
- **024:** plugin capture now uses `createPluginCaptureResolver` and Windows source aliases are rebased for safe copy. The accepted external absolute directory-junction gap remains; the patch preserves the full native reference, hardlink and containment filter.
- **026/028/029/032:** published SDK and AI production streaming contracts are unchanged; the actual AI transport and partitioner filenames remain identical. Agent core now enables asynchronous tool execution only when the tool surface includes `sessions_yield`; an explicitly empty allowed-tool set now means no allowed tools. Recovery still requires complete producer rejection, zero executed IDs, zero committed asynchronous fragments, zero execution batches and an active native signal. Unknown-tool rejection cannot become malformed-JSON recovery. No patch overrides the new asynchronous gate or tool policy.
- **029 ordinary commentary:** a completed managed Completions response containing ordinary `delta.content` before a malformed tool batch lost its provisional commentary signatures during native error cleanup. Without structured reasoning, the later native retag does not run, so the unchanged final-output guard rejected correction. At that exact cleanup boundary, retain only existing native signatures when the current unique producer receipt proves complete, atomic zero-dispatch rejection. Explicit final phases and untagged post-tool text remain blocked; incomplete streams and direct-provider outer cleanup are unchanged. Public host/plugin observers cannot recover this private map after cleanup. The same native owner now allows three additional correction requests, each with hidden feedback and the shared run budget. Stream completion and guarded cleanup form one exact patch shape: historical or partial states require pristine rebuilding. Remove this seam when upstream preserves equivalent pre-tool phase evidence on atomic rejection.
- **032 request-activity refinement:** a legacy `function_call` response can report meaningful native transport activity while buffering every assistant/tool event until terminal. The existing subscriber-only counter seam cannot observe that interval. The existing `streamWithIdleTimeout` request callback now emits one separate content-free `run-request-activity` status item per second at most, only for meaningful progress from a live, un-aborted request. Modern `run-stream-progress` counters remain unchanged; native bounded snapshots retain both item IDs independently. Per-request throttling, observer failure isolation and the original observation timestamp are retained. No timeout, signal, iterator, authorization or execution behavior changes. Creation-only local streams install the same activity callback. Public generic hooks expose no request signal; registering a replacement Provider would change its owner, and diagnostic activity timestamps have no equivalent public event. Therefore Runtime Services cannot supply this observation for arbitrary configured Providers. This closes an existing reachable blind spot rather than proving an upgrade introduced it. Historical artifact C acceptance below predates this refinement; its current consumer and validation contract is recorded in [chat rendering](../../../docs/architecture/15-chat-rendering.md).
- **026 subscription refinement:** the .6 and .7 native subscription, stream state, reply delivery and lifecycle sources are unchanged. `subscribeEmbeddedAgentSession` wraps `onAgentEvent` by spreading the input before post-prompt admission locks; the spread evaluates the delivery getter too early. The clone now forwards `deferTerminalDelivery` to the original input on every read, so ordinary excluded runs stream immediately while owned, unknown and unlocked runs remain protected. The native event/transcript wrapper and the post-prompt admission boundary remain intact. Public plugins and host adapters cannot change this internal clone. Strict two-property pristine and three-property current clone shapes reject recursive, constant, duplicated and missing accessors, including an already marked prior revision; rebuild from pristine instead of repairing it in place. The native-subscription fixture executes the actual subscription, message/lifecycle handlers and reply delivery for ordinary and structured output, protected paths, cleanup and an in-memory fault control. Model accounting, unused tool/error collaborators and the synthetic session/event producer are fixture seams; this does not establish real model or Gateway transport behavior.
- **031:** native lifecycle persistence rejects duplicate terminals and creates a safe-tools recovery checkpoint for `timeoutPhase:"tool_execution"`. It also keeps a managed Goal active when a settled run exhausted native reasoning-only or empty-reply recovery. The marker comes from native reply resolution and reaches the writer through both chat and backend lifecycle paths. Conditional backend preparation retains the failed outcome and its run ID for final predecessor arbitration under the session lock. Public Resume starts a new chat turn and cannot atomically protect a concurrent explicit pause or apply automatic predecessor and count checks. The duplicate-terminal guard and the safe-tools checkpoint retain their original writer ordering.
- **033:** fs-safe moves from 0.25.0 to 0.26.0. Both patched files, `dist/move-path.js` and `dist/guarded-mutation.js`, are byte-identical between their pristine published packages. The new Root.copyIn/native platform work does not provide receipt-bound, bounded recovery for this extension installation. Retain the same local-NTFS, exact-stage, same-artifact and current-owner checks for Windows refusal recovery. A separate plugin-only flag now permits hardlinks when displacing or restoring the existing installed tree; new-source publication retains its original hardlink policy. See the exact custody boundary below.

The parent, native-contract and provider/plugin agents independently cross-reviewed retention and implementation. Actual target imports were separately checked for the native session-current proof, source assertion, read-only session metadata, competing-work admission, pending queue, reply registry, event generation and manual compaction custody. Fresh final-bundle verification remains a separate requirement.

## Capability gaps and removal conditions

The old-ID column below refers to the pre-v2026.10.6 lineage. The remaining IDs preserve their v2026.10.6 lineage. The number 005 identifies the retired capability. 034 and 036–039 are later independently removable fixes.

| Patch                                                                                            | Old ID | Retained capability / target gap                                                                                                                                      | Remove when                                                                                                                                    |
| ------------------------------------------------------------------------------------------------ | ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| [001-managed-pip-config-environment.cjs](001-managed-pip-config-environment.cjs)                 | 001    | pass only the application-proven pip config and Python user-base values to child tools.                                                                               | OpenClaw provides a trusted, value-bound allow-list for managed Python settings.                                                               |
| [002-final-system-prompt-replacements.cjs](002-final-system-prompt-replacements.cjs)             | 002    | apply the application system-prompt replacements to the model-aware final prompt.                                                                                     | upstream offers a supported final system prompt hook with equivalent timing.                                                                   |
| [003-agent-request-metadata.cjs](003-agent-request-metadata.cjs)                                 | 003    | attach stable agent session/parent metadata, one-shot human initiation evidence, and an internal chat.send user-turn visibility control.                              | upstream exposes equivalent request metadata and chat user-turn visibility controls.                                                           |
| [004-request-purpose-metadata.cjs](004-request-purpose-metadata.cjs)                             | 004    | distinguish session compaction and model-backed exec review requests.                                                                                                 | upstream exposes equivalent provider request-purpose metadata.                                                                                 |
| [006-goal-resume-after-pause.cjs](006-goal-resume-after-pause.cjs)                               | 006    | resume a paused Goal whose preceding run was intentionally aborted.                                                                                                   | upstream Goal resume admits an idle paused session after its run is aborted.                                                                   |
| [007-assistant-display-block-replay.cjs](007-assistant-display-block-replay.cjs)                 | 007    | exclude assistant display-only blocks from provider transcript replay.                                                                                                | upstream provider replay excludes OpenClaw display blocks before AI conversion.                                                                |
| [008-trusted-local-file-media.cjs](008-trusted-local-file-media.cjs)                             | 008    | deliver trusted local MEDIA files whose MIME type cannot be detected and keep the original MEDIA references in the chat display projection.                           | upstream safely downloads generic trusted local files and exposes original MEDIA references to authenticated local chat clients.               |
| [009-offline-official-plugin-catalog.cjs](009-offline-official-plugin-catalog.cjs)               | 009    | keep plugin inventory reads local by disabling hosted official-catalog refreshes.                                                                                     | upstream exposes an offline plugin-management catalog setting.                                                                                 |
| [010-disable-configured-plugin-auto-install.cjs](010-disable-configured-plugin-auto-install.cjs) | 010    | prevent provider/channel configuration from downloading or repairing plugins.                                                                                         | upstream exposes a host policy that disables configured-plugin package repair.                                                                 |
| [011-reset-display-history.cjs](011-reset-display-history.cjs)                                   | 011    | preserve display history across context-clearing resets for the application sessions.                                                                                 | upstream supports a reset boundary that clears model context without hiding display history.                                                   |
| [012-managed-session-fork-target-key.cjs](012-managed-session-fork-target-key.cjs)               | 012    | let the trusted application host choose the managed key and atomically include a selected assistant response in a message fork.                                   | upstream sessions.fork supports a collision-safe, host-selected target key.                                                                    |
| [013-mxc-external-skill-paths.cjs](013-mxc-external-skill-paths.cjs)                             | 013    | let the Windows MXC backend consume the already materialized sandbox skills directory as an external read-only ProcessContainer root.                                 | OpenClaw exposes a backend-owned skill prompt/read path mapping.                                                                               |
| [014-private-untrusted-context.cjs](014-private-untrusted-context.cjs)                           | 014    | carry trusted-local, untrusted external context to an agent turn without storing that context as the visible user message.                                            | upstream exposes a trusted-client per-turn context field with separate transcript and model projections.                                       |
| [015-admin-session-cwd.cjs](015-admin-session-cwd.cjs)                                           | 015    | let an authenticated operator.admin client start a sandboxed agent session in an explicit task directory while the agent keeps its separate bootstrap workspace.      | upstream honors the documented operator.admin cwd contract for sandboxed sessions.                                                             |
| [016-cron-session-permission.cjs](016-cron-session-permission.cjs)                               | 016    | Persist and clear task-specific session permission for detached `isolated` and `current` agent turns. | Upstream cron supports per-run native session permission modes. |
| [017-windows-servicing-credential-launcher.cjs](017-windows-servicing-credential-launcher.cjs)   | 017    | accept Windows servicing ownership for the managed credential launcher.                                                                                               | native exec validation recognizes Windows servicing ACLs safely.                                                                               |
| [018-windows-session-creation-path.cjs](018-windows-session-creation-path.cjs)                   | 018    | compare the admitted session database path with node:sqlite's Windows namespaced filename without widening database or creation ownership.                            | upstream canonicalizes both spellings before this exact comparison.                                                                            |
| [019-plugin-owned-execution.cjs](019-plugin-owned-execution.cjs)                                 | 019    | durable exact plugin execution facts and run-owned tool cleanup.                                                                                                      | upstream supplies equivalent settlement and cleanup evidence.                                                                                  |
| [020-shared-terminal-launch.cjs](020-shared-terminal-launch.cjs)                                 | 020    | share the desktop terminal with the chat agent in its project directory.                                                                                              | native terminal.open accepts cwd/shell/args and terminal.close can terminate a shared PTY.                                                     |
| [021-terminal-product-banner.cjs](021-terminal-product-banner.cjs)                               | 021    | display the desktop product name in fresh operator terminals.                                                                                                         | upstream offers a product-owned terminal intro setting.                                                                                        |
| [022-native-compaction-lifecycle.cjs](022-native-compaction-lifecycle.cjs)                       | 022    | observable recovery compaction and authoritative manual cancellation.                                                                                                 | upstream exposes operation-scoped cancellation/settlement covering preparation and emits complete recovery compaction lifecycle events.        |
| [023-computer-overlay-activity.cjs](023-computer-overlay-activity.cjs)                           | 023    | content-free activity for the local Windows desktop overlay.                                                                                                          | native Gateway publishes equivalent local desktop activity events.                                                                             |
| [024-windows-plugin-recovery-junctions.cjs](024-windows-plugin-recovery-junctions.cjs)           | 024    | retain captured Windows host-directory junctions during plugin recovery.                                                                                              | native recovery copies Windows directory junctions without symlink privilege.                                                                  |
| [025-nonblocking-sqlite-retirement.cjs](025-nonblocking-sqlite-retirement.cjs)                   | 025    | retire SQLite handles without blocking foreground session writes.                                                                                                     | native final checkpoints no longer block concurrent foreground writers.                                                                        |
| [026-scoped-finalize-hook-admission.cjs](026-scoped-finalize-hook-admission.cjs)                 | 026    | freeze per-attempt finalization-hook admission after prompt assembly, sharing registrations and preserving the live delivery policy through native subscription copies. | native finalization hooks expose equivalent immutable admission and preserve its delivery policy through subscription before the first model byte.               |
| [027-prepared-history-response-publication.cjs](027-prepared-history-response-publication.cjs)   | 028    | reject history/startup response publication while its synchronous canonical-read frame is still pending.                                                              | native history publication checks the active canonical-read frame before responding.                                                           |
| [028-reasoning-completions-streaming.cjs](028-reasoning-completions-streaming.cjs)               | 029    | stream normalized public text to replaceable Agent previews, keeping private tag recovery separate from terminal/durable reply gates.                                 | native normalized text/thinking streams reach Agent listeners incrementally with strict-mode, unclosed-tag and terminal retraction protection. |
| [029-tool-call-format-recovery.cjs](029-tool-call-format-recovery.cjs)                           | 030    | continue from existing results after a completed, atomic pre-dispatch rejection of malformed tool calls, within the initial native candidate and a three-additional-request limit. | native producers and the same runner provide equivalent rejection evidence, exclusive bounded continuation and native terminal settlement.     |
| [030-mcp-app-session-workspace.cjs](030-mcp-app-session-workspace.cjs)                           | 031    | prepare manual Apps in the same persisted session workspace as model runs, retaining their native runtime and local resources across turns.                           | upstream manual App preparation uses the native session ingress workspace resolver and fences changes during preparation.                      |
| [031-goal-continuation-admission.cjs](031-goal-continuation-admission.cjs)                       | 032    | admit a conditional backend Goal successor after exact settlement and native handoff arbitration, atomically recording acceptance and cumulative automatic count.     | upstream provides equivalent final admission, durable acceptance/count, exact settled predecessor observation and automatic continuation after reply exhaustion. |
| [032-run-progress-observations.cjs](032-run-progress-observations.cjs)                           | 033    | expose exact tool/model counters and buffered-request activity through separate existing native status items.                                                                         | native Gateway publishes equivalent provider-independent stream progress before tool execution, including bounded replay.                      |
| [033-windows-plugin-directory-publication.cjs](033-windows-plugin-directory-publication.cjs)     | 034    | preserve retained installed-tree hardlinks through plugin backup/restore, and recover refused local Windows publication within the same guarded transaction.             | native plugin installs support retained-tree backup/restore and equivalent receipt-bound, bounded Windows publication recovery.                 |
| [034-commentary-block-ownership.cjs](034-commentary-block-ownership.cjs)                       | —      | declare whole-message commentary snapshot ownership for scoped generic delivery, preserving complete native text filtering.                                         | native delivery exposes an equivalent explicit cumulative commentary range across updates, mixed phases and terminal publication.              |
| [036-acp-completion-lineage.cjs](036-acp-completion-lineage.cjs) | — | persist the structural spawn envelope for ordinary top-level ACP children before dispatch, so exact completion handoffs retain requester tools. | native ACP creation persists the same envelope independently of optional nested admission checks. |
| [037-project-skill-precedence.cjs](037-project-skill-precedence.cjs) | — | select the admitted execution project's file skill when it shares a name with an assistant skill. | native skill resolution supports execution project precedence while preserving separate assistant and execution roots. |
| [038-subagent-model-inventory.cjs](038-subagent-model-inventory.cjs) | — | verify the target model of a new subagent outside the parent turn's plugin generation. | native subagent model preflight succeeds after retirement of the parent inventory while preserving exact caller and model checks. |
| [039-mcp-app-model-continuity.cjs](039-mcp-app-model-continuity.cjs) | — | retain the live MCP App view on compatible model changes within the same native MCP runtime. | remove at the next OpenClaw version upgrade and use native session model selection. |
| [040-plugin-recovery-missing-source.cjs](040-plugin-recovery-missing-source.cjs) | — | skip exact uninstall/disable/update targets' extra old-runtime rollback copies while retaining native online replacement. | native online uninstall, disable and update can omit target rollback capture while preserving cleanup and explicit failure outcomes. |
| [041-mcp-app-view-keepalive.cjs](041-mcp-app-view-keepalive.cjs) | — | renew the exact live MCP App view while its page remains open, without replaying tools. | native authenticated view retention or renewal supports equivalent lifetime and authorization checks. |
| [042-subagent-settle-deduplication.cjs](042-subagent-settle-deduplication.cjs) | — | settle delivered batches before waiting for descendants and omit already-delivered ordinary results from a necessary continuation. | the locked native runtime passes both delivered-batch retirement and mixed/yielded result tests. |
| [043-empty-split-summary-recovery.cjs](043-empty-split-summary-recovery.cjs) | — | recover an exhausted, empty turn-prefix summary using an audited artifact from the same compaction. | native safeguard supplies equivalent empty-prefix recovery. |
| [044-midturn-hard-context-limit.cjs](044-midturn-hard-context-limit.cjs) | — | let an estimated post-tool request inside the hard window proceed under soft compaction pressure. | upstream #200714 or equivalent hard-window handling is installed. |
| [045-midturn-truncation-progress.cjs](045-midturn-truncation-progress.cjs) | — | route a hard overflow to native compaction when durable tool-result truncation made no change. | upstream #199636 or equivalent no-progress handling is installed. |
| [046-settled-finalization-provider-retry.cjs](046-settled-finalization-provider-retry.cjs) | — | use the configured budget for built-in tool-free finalization and replay-safe empty replies from delegated subagents. | native finalization and delegated subagents supply equivalent bounded recovery. |
| [047-settled-finalization-prepared-history.cjs](047-settled-finalization-prepared-history.cjs) | — | retain the source attempt's smaller prepared history in the tool-free finalizer. | upstream #186288 or equivalent prepared finalization history is installed. |
| [048-settled-finalization-output-cutoff.cjs](048-settled-finalization-output-cutoff.cjs) | — | recognize a reasoning-only reply or bare tool opener after settled tools and preserve the output-limit failure when recovery is exhausted. | upstream #174376, #182231 and #194896 or equivalent behavior is installed. |
| [049-manual-skill-status-refresh.cjs](049-manual-skill-status-refresh.cjs) | — | refresh native skill discovery after a committed manual import. | the locked upstream accepts `skills.status({ refresh: true })` and returns fresh native discovery. |
| [050-harness-workspace-file-access.cjs](050-harness-workspace-file-access.cjs) | — | admit a host-only harness with exact enforcement of configured workspace file access. | native preparation and invocation recognize an equivalent typed file policy capability. |
| [051-settled-tool-continuation.cjs](051-settled-tool-continuation.cjs) | — | use ordinary empty-reply recovery after a blank stop with proven settled tool results. | native recovery retains tools after settled reads and writes and publishes exhaustion on another blank stop. |
| [052-subagent-settle-context.cjs](052-subagent-settle-context.cjs) | — | omit repeated result bodies from the exact settlement turn carrying their batch. | native runtime facts apply the equivalent exact-turn predicate. |

## Locked target source owners

The following paths were returned by a clean application on the pristine target. Shared source owners compose multiple capabilities; they are not independent transcript/state authorities. Copied native support modules are additionally checked byte-for-byte by their owning patch and the final build recipe.

| Patch | Published target owners |
| --- | --- |
| 001 | `dist/host-env-security-DsfhifNr.mjs`<br>`dist/native-hook-relay/host-env-security-B3DKP9_D.mjs` |
| 002 | `dist/attempt-system-prompt-prepare-77TR2SVS.mjs` |
| 003 | `dist/sessions-DD7AJdsX.mjs`<br>`dist/chat-send-handler-DngLINTE.mjs`<br>`dist/builtin-openclaw-Ci5YBsOb.mjs`<br>`dist/agent-runner-run-Dma8wB1D.mjs` |
| 004 | `dist/settings-manager-DipDVfMv.mjs`<br>`dist/simple-completion-execution-DJB-X6CQ.mjs`<br>`dist/exec-auto-reviewer-BZnNdjo5.mjs` |
| 006 | `dist/chat-send-handler-DngLINTE.mjs` |
| 007 | `dist/ai-transport-runtime-host-BMqXXSo0.mjs` |
| 008 | `dist/managed-image-attachments-CJRLq6Or.mjs`<br>`dist/chat-display-projection.canvas-OCRpCKvQ.mjs` |
| 009 | `dist/management-catalog-DhwpSUFl.mjs` |
| 010 | `dist/missing-configured-plugin-install-DvHA_e--.mjs` |
| 011 | `dist/session-accessor.sqlite-history-query-Dk-To-Gs.mjs`<br>`dist/session-accessor.sqlite-reset-window-1cTNDN6o.mjs` |
| 012 | `dist/sessions-DD7AJdsX.mjs`<br>`dist/sessions-rewind-BzbhdKUD.mjs`<br>`dist/session-accessor.sqlite-message-cut-DJZrvR55.mjs` |
| 013 | `dist/sandbox-skills-Dcyg2gP3.mjs` |
| 014 | `dist/sessions-DD7AJdsX.mjs`<br>`dist/chat-send-handler-DngLINTE.mjs` |
| 015 | `dist/sessions-create-96JImPdd.mjs` |
| 016 | `dist/src-BaGOtYrI.mjs`<br>`dist/jobs-Dy2-Rvck.mjs`<br>`dist/isolated-agent-B8PgrTVO.mjs`<br>`dist/run-executor.runtime-B5UysGXT.mjs`<br>`dist/cron-Ba1zX-fj.mjs` |
| 017 | `dist/native-hook-relay/resolve-CJB_ZyJe.mjs`<br>`dist/provider-integrations-5RARYxQz.mjs` |
| 018 | `dist/session-accessor.sqlite-entry-cache-publication-state-Fxd3P1w_.mjs` |
| 019 | `dist/server-plugins-BN7J9yLN.mjs`<br>`dist/subagent-registry-ClP8932r.mjs`<br>`dist/server-plugin-runtime-client-CvsL0x_P.mjs`<br>`dist/server-plugin-in-process-dispatch-CQ6TnlII.mjs`<br>`dist/agent-turn-service-DTOXX_Sj.mjs`<br>`dist/agent-tools-LS2RUMFH.mjs`<br>`dist/runtime-rseK5Ug0.mjs`<br>`dist/loader-runtime-load-CiKcVwTw.mjs`<br>`dist/registry-BwDJiK-z.mjs`<br>`dist/attempt-execution.runtime-D8n2qkby.mjs`<br>`dist/embedded-agent-DAqZgJpR.mjs`<br>`dist/code-mode-control-tools-FkhKD315.mjs`<br>`dist/session-binding-runtime-EiGMQwyv.mjs`<br>`dist/agent-events-DwWyqfWg.mjs`<br>`dist/config-contracts-Db6WHFol.d.ts` |
| 020 | `dist/src-BaGOtYrI.mjs`<br>`dist/terminal-DsZscJNQ.mjs`<br>`dist/session-manager-Dyr3p0sF.mjs` |
| 021 | `dist/session-manager-Dyr3p0sF.mjs` |
| 022 | `dist/compact-Cn8Yr-Sj.mjs`<br>`dist/core-method-policy-DkntKRY_.mjs`<br>`dist/delegate-Dm6cUDjR.mjs`<br>`dist/embedded-agent-DAqZgJpR.mjs`<br>`dist/native-hook-relay/call-ByceWlwL.mjs`<br>`dist/session-method-policy-B7o-3I76.mjs`<br>`dist/sessions-DD7AJdsX.mjs`<br>`dist/sessions-compact-CvSoNiGn.mjs`<br>`dist/state/openclaw-state-read.worker.js` |
| 023 | `dist/computer-service-C6lOH7z0.mjs`<br>`dist/computer-B6nlongL.mjs`<br>`dist/server-start-CV36mvtI.mjs` |
| 024 | `dist/plugin-generation-source-lookup-NKaFN9QS.mjs` |
| 025 | `dist/infra/sqlite-readonly-location.worker.js`<br>`dist/managed-handoff-runtime.mjs`<br>`dist/native-hook-relay/openclaw-state-db-cache-CByAT_oB.mjs`<br>`dist/package-update-activation-recovery.mjs`<br>`dist/sqlite-wal-CAPx5bGS.mjs`<br>`dist/state/openclaw-state-read.worker.js` |
| 026 | `dist/hooks-DJ64650m.mjs`<br>`dist/builtin-openclaw-Ci5YBsOb.mjs`<br>`dist/registry-BwDJiK-z.mjs`<br>`dist/config-contracts-Db6WHFol.d.ts` |
| 027 | `dist/session-canonical-key-BT9-Ydgk.mjs`<br>`dist/chat-history-handler-DIyNX568.mjs` |
| 028 | `node_modules/@openclaw/ai/dist/openai-completions-transport-BRjxCG1C.mjs`<br>`dist/builtin-openclaw-Ci5YBsOb.mjs`<br>`dist/server-chat-state-go3yND5C.mjs`<br>`node_modules/@openclaw/ai/dist/reasoning-tag-text-partitioner-CpOy9-IQ.mjs` |
| 029 | `node_modules/@openclaw/ai/dist/openai-completions-transport-BRjxCG1C.mjs`<br>`dist/embedded-agent-DAqZgJpR.mjs`<br>`dist/agent-runner-run-Dma8wB1D.mjs`<br>`dist/attempt-system-prompt-prepare-77TR2SVS.mjs`<br>`dist/agent-core-_YGHB2FC.mjs`<br>`dist/agent-turn-service-DTOXX_Sj.mjs`<br>`dist/config-contracts-Db6WHFol.d.ts` |
| 030 | `dist/mcp-app-extensions-abaft4XG.mjs` |
| 031 | `dist/src-BaGOtYrI.mjs`<br>`dist/agent-request-preflight-DayS66Ki.mjs`<br>`dist/agent-turn-service-DTOXX_Sj.mjs`<br>`dist/embedded-agent-DAqZgJpR.mjs`<br>`dist/run-entry-B-niAsCj.mjs`<br>`dist/agent-command-C-J-Dya7.mjs`<br>`dist/session-event-payload-Cq41wHZJ.mjs`<br>`dist/session-lifecycle-admission-USS1EGbr.mjs`<br>`dist/subagent-registry-ClP8932r.mjs`<br>`dist/sessions-read-BXwTspcX.mjs`<br>`dist/session-entry-projection-CE63LQBt.mjs` |
| 032 | `dist/builtin-openclaw-Ci5YBsOb.mjs` |
| 033 | `node_modules/@openclaw/fs-safe/dist/move-path.js`<br>`node_modules/@openclaw/fs-safe/dist/guarded-mutation.js`<br>`dist/install-package-dir-D5h3GpAL.mjs`<br>`dist/npm-managed-root-C6KnxuJp.mjs` |
| 034 | `dist/builtin-openclaw-Ci5YBsOb.mjs` |
| 036 | `dist/spawn-thread-binding-CKE2AseF.mjs` |
| 037 | `dist/workspace-skill-loader-sfXVTUiF.mjs` |
| 038 | `dist/spawn-thread-binding-CKE2AseF.mjs` |
| 039 | `dist/mcp-app-extensions-abaft4XG.mjs`<br>`dist/mcp-app-host-files-CYEqGNXR.mjs` |
| 040 | `dist/server-plugin-reload-kLZrvRgz.mjs` |
| 041 | `dist/mcp-app-DRRDUDxP.mjs` |
| 042 | `dist/subagent-announce.requester-settle-wake-CcIWWdU6.mjs` |
| 043 | `dist/builtin-openclaw-Ci5YBsOb.mjs`, with `dist/types-CPdr3cVV.mjs` supplying the unchanged error type |
| 044 | `dist/attempt-system-prompt-prepare-77TR2SVS.mjs` |
| 045 | `dist/builtin-openclaw-Ci5YBsOb.mjs` |
| 046 | `dist/settled-turn-finalization-result-36KdhcIS.mjs`, `dist/builtin-openclaw-Ci5YBsOb.mjs`, `dist/embedded-agent-DAqZgJpR.mjs` |
| 047 | `dist/builtin-openclaw-Ci5YBsOb.mjs` |
| 048 | `dist/assistant-visible-text-BmBadD-q.mjs`, `dist/chat-display-projection.core-B4GjbqxA.mjs`, `dist/builtin-openclaw-Ci5YBsOb.mjs`, `dist/embedded-agent-DAqZgJpR.mjs` |
| 049 | `dist/agents-models-skills-Bqpau12X.mjs`, `dist/skills-Y9xSqBdN.mjs` |
| 050 | `dist/execution-environment-vhGltHa_.mjs`, `dist/config-contracts-Db6WHFol.d.ts` |
| 051 | `dist/embedded-agent-DAqZgJpR.mjs` |
| 052 | `dist/attempt-system-prompt-prepare-77TR2SVS.mjs` |

## Test ownership

Focused patch tests live in `tests/openclaw/patches/v2026.10.7/` and target the locked runtime. Use the corresponding Git revision to reproduce an older release's patch tests and validation evidence.

Native restart recovery is covered by `tests/openclaw/runtime/main-session-restart-recovery.test.ts` and the `native-main-session-restart-recovery` pristine contract. The behavior suite executes locked native lifecycle, recovery-state transitions and recovery/dispatch declarations with controlled storage, transport, configuration, history and already-admitted recovery inputs. It covers accepted recovery, a live owner, a replaced physical session and explicit dispatch rejection; it does not establish complete permissions, scheduling, retry-budget or end-to-end transport behavior. It does not start Gateway, read user state or make model requests. Set `JUSTDO_EXECUTION_PRISTINE_DIR` to the locked unmodified package for this suite. The current patch metadata suite no longer applies 005.

| Capability | Tests |
| --- | --- |
| 001 | `compiled-metadata-verification.test.ts` |
| 002 | `compiled-metadata-verification.test.ts` |
| 003 | `compiled-metadata-verification.test.ts`, `credential-compaction-metadata.test.ts`, `request-metadata.test.ts`, `transport-authority-bundle.test.ts` |
| 004 | `compiled-metadata-verification.test.ts`, `credential-compaction-metadata.test.ts`, `request-metadata.test.ts` |
| 006 | `compiled-metadata-verification.test.ts`, `goal-resume.test.ts` |
| 007 | `compiled-metadata-verification.test.ts` |
| 008 | `compiled-metadata-verification.test.ts`, `trusted-media.test.ts` |
| 009 | `patch-marker-guards.test.ts` |
| 010 | `patch-marker-guards.test.ts` |
| 011 | `patch-marker-guards.test.ts`, `reset-display-history.test.ts` |
| 012 | `managed-fork.test.ts`, `patch-marker-guards.test.ts` |
| 013 | `mxc-runtime-paths.test.ts`, `patch-marker-guards.test.ts` |
| 014 | `patch-marker-guards.test.ts`, `private-context.test.ts` |
| 015 | `patch-marker-guards.test.ts` |
| 016 | `cron-permission.test.ts`, `cron-runtime.test.ts`, `patch-marker-guards.test.ts` |
| 017 | `credential-launcher.test.ts` |
| 018 | `windows-session-creation-path.test.ts` |
| 019 | `goal-continuation-admission.test.ts`, `plugin-owned-execution.test.ts`, `plugin-session-current.test.ts`, `execution-settled-publication.test.ts` |
| 020 | `shared-terminal.test.ts` |
| 021 | `terminal-product-banner.test.ts` |
| 022 | `native-compaction-lifecycle.test.ts` |
| 023 | `computer-overlay-activity.test.ts` |
| 024 | `windows-plugin-recovery-junctions.test.ts` |
| 025 | `nonblocking-sqlite-retirement.test.ts` |
| 026 | `scoped-finalize-hook-admission.test.ts`, `scoped-finalize-semantic.test.ts`, `scoped-finalize-native-subscription.test.ts` |
| 027 | compiled-metadata-verification.test.ts, patch-marker-guards.test.ts |
| 028 | `reasoning-completions-semantic.test.ts`, `reasoning-completions-streaming.test.ts`, `tool-call-recovery-producer.test.ts`, `structured-reasoning-stream-parser.test.ts` |
| 029 | `tool-call-recovery-core.test.ts`, `tool-call-recovery-dispatch.test.ts`, `tool-call-recovery-producer.test.ts`, `tool-call-recovery-runner.test.ts`, `tool-call-recovery-support.test.ts`, `tool-call-recovery-transport.test.ts` |
| 030 | `mcp-app-session-workspace.test.ts` |
| 031 | `goal-continuation-admission.test.ts`, `goal-tool-timeout-native.test.ts` |
| 032 | `run-progress-observations.test.ts`, `buffered-run-progress.test.ts` |
| 033 | `plugin-directory-publication.test.ts` |
| 034 | `commentary-block-ownership.test.ts`, `reasoning-completions-semantic.test.ts`, Renderer `justdo-chat.streaming.test.ts` |
| 036 | `acp-completion-lineage.test.ts` |
| 037 | `project-skill-precedence.test.ts`, `tests/openclaw/runtime/project-skill-precedence-contract.test.ts` |
| 038 | `subagent-model-inventory.test.ts` |
| 039 | `mcp-app-model-continuity.test.ts`, `tests/mcp-apps/gateway-smoke.cjs --model-selection` |
| 040 | `plugin-recovery-missing-source.test.ts`, `plugin-reload-recovery.fixture.js`, `plugin-reload-recovery-caller-prefix.fixture.js`, `plugin-runtime-generation.fixture.js` |
| 041 | `mcp-app-view-keepalive.test.ts`, `mcp-app-view-keepalive.fixture.js`, Renderer `mcp-app-session.keepalive.test.ts` |
| 042 | `subagent-settle-deduplication.test.ts` |
| 043 | `empty-split-summary-recovery.test.ts` |
| 044 | `midturn-hard-context-limit.test.ts` |
| 045 | `midturn-truncation-progress.test.ts` |
| 046 | `settled-finalization-provider-retry.test.ts` |
| 047 | `settled-finalization-prepared-history.test.ts` |
| 048 | `settled-finalization-output-cutoff.test.ts` |
| 049 | `manual-skill-status-refresh.test.ts`, `src/main/ipc/plugins/skills.test.ts` |
| 050 | `harness-workspace-file-access.test.ts`, ACPX host tool bridge contracts and isolated Windows Gateway tests |
| 051 | `settled-tool-continuation.test.ts` |
| 052 | `subagent-settle-context.test.ts` |

### 033: plugin directory publication and retained installed files

A real registered native control installed local archive A, published a retained source admission
through the official registry, and observed link count 2 for ordinary companions such as the
network policy, notes and a binary resource. Replacing A through the local archive installer
then failed before publication with `Refusing to move hardlinked file`; the old version remained.
The locked fs-safe implementation preflights hardlinks before rename in reject mode.

The plugin directory installer alone supplies the internal `allowInstalledTreeHardlinks` flag.
`installPackageDir` uses it only for displacement of the installed tree and restoration of its
receipt-owned backup. New staging retains the existing `sourceHardlinks` policy, including the
native package-manager allowance; hooks, skills and other generic callers keep their defaults.
Existing authorization, directory identity, publication receipts and rollback guards remain.
The hardlink rule is cross-platform; Windows rename recovery keeps its local-NTFS, same-stage
boundary. There is no public flag, global fs-safe relaxation or new support helper.

Public `npm-pack:` installation avoids the failure but requires additional source restrictions,
inventory and npm-dependent routing. Uninstall/reinstall removes owned configuration. Neither
meets the minimal local-update contract. Two independent design reviews checked backup/restore,
source isolation and host lifecycle before extending this existing patch.

Remove the retained-tree changes once native local plugin updates can back up and restore
officially retained hardlinked companions while retaining strict source admission and exact
transaction ownership. Remove the Windows recovery seam only when equivalent bounded,
receipt-bound recovery exists upstream. Older/partial 033 shapes require rebuilding from the
locked pristine package.

Validation passed 38 publication cases, including six real installer transactions and a fixture
bundle check. A fresh pristine runtime also passed full source/bundle/manifest verification.
Real local-ZIP A → B → C updates verified new loaded versions and increasing native generations
while preserving the Gateway PID/connection, configuration/activation, session identity, private
history, assets and effective policy without npm-offline flags. A had registered retained
hardlinks; B/C retained physical hardlinks. Actual Windows stage-lock recovery passed.
Broader host regression retained one
existing embedded-browser assertion failure.

Limits: B/C registration persistence was not established. The private test Gateway required
forced teardown after a 30-second shutdown timeout, so graceful shutdown was not established.
User runtime/Gateway were untouched; this was isolated development-artifact/protocol validation,
not installer or complete Electron UI acceptance. Policy reading has no hardlink-count check;
its source snapshots and native installation keep their independent source policies.

### 034: upstream commentary block ownership defect

The locked `emitAssistantCommentaryStreamData` scopes Responses snapshots to the active block,
but extracts all generic commentary blocks together and keys that cumulative text to the last
block signature. Two source blocks `A` and `B` therefore publish `id0:A` followed by `id1:A+B`;
the source completion correctly retains both native IDs, so both live rows survive. A shared
028 message scope cannot distinguish a cumulative snapshot from a separate paragraph.

034 applies after 028 at the existing `createReplyDelivery` text entrance. Commentary with an
exact native message scope and a non-Responses source is normalized through the original
whole-message commentary extractor, including the direct mixed-phase publication path.
The original native ID is retained. 028 carries only the explicit
`assistantTextScope.commentarySnapshot: 'message'` fact in its existing scope, captured before
callbacks. The Renderer keeps native items and text but displays the snapshot with the latest
accepted text sequence within each explicitly cumulative scope. Terminal retained IDs take
precedence. Ordinary unmarked preambles, different messages and the final answer remain separate.
Responses and sources without an exact message scope retain their native behavior.

Native blocks are not independent Markdown documents. In particular, internal-context markers
and fenced XML examples can cross block boundaries. Splitting extraction per block changes
the final whole-message sanitizer and is unsafe. This patch retains that complete extraction
and one Markdown container; no markup parser, prefix trimming, text deduplication, publication
ledger or transcript cache is added.

The missing native fact is the publication range, rather than permission to split its body.
The public event previously contained only rendered text and the latest ID; a shared message
scope alone cannot distinguish cumulative commentary from independent blocks. Public provider
wrappers do not control the subscriber's final delivery range. The small native normalization
and explicit range fact let the application own presentation without guessing. Remove 034 when
native delivery supplies equivalent cumulative commentary facts across update, mixed-phase
and terminal paths. Source and bundle must have the same exact shape; historical/partial
shapes, including the rejected per-block variant, require a pristine rebuild.

The earlier 2026-10-26 per-block variant passed ordinary text tests and artifact checks but
failed independent review of cross-block context and fenced XML. Those earlier test counts
do not establish acceptance of this corrected shape. Current acceptance must include real
native filtering, mixed phases, Renderer Markdown, source identity, rollback, public history
and reconnect. Offline synthetic/native checks do not replace a live retest of the originally
reported model/session.

The corrected 2026-10-26 shape passed 2,416 chat tests, ten shared-event contract tests,
and 247 native/patch tests against the freshly rebuilt runtime (five existing pristine-only
controls were conditionally skipped). An independent agent also reran the native tests and
the Renderer/DOM/public-history checks. The complete Windows x64 pristine build passed
13 upstream contracts, rejection of all 34 retained gaps, source/final-bundle patching,
resource preparation, extension precompilation and pruning. Final manifest verification
accepted all 34 patches; reapplying 034 to the actual source and Gateway bundle changed
zero bytes. The isolated bundled Node CLI reported `OpenClaw 2026.10.7 (157d8c2)`.
Application lint/build and Electron type checking passed. These checks do not claim a live
reproduction on the originally reported machine/provider.

### 036: ordinary ACP completion loses requester tools

In the locked pristine source, ordinary main-session `sessions_spawn` with `runtime:'acp'`
calls `resolveSpawnAdmission` with `enabled:false`. Its early `{ok:true}` return omits
`childSessionPatch`. The ACP creation write still stores `spawnedBy`, `parentSessionKey`,
`completionOwnerSessionKey` and `inheritedToolPolicyVersion:1`, but omits `spawnDepth`,
`subagentRole` and `subagentControlScope`. Existing completion verification cannot establish
that a top-level ACP record is a subagent envelope. Even an exact consumed private handoff
then fails the persisted-lineage proof, and `resolveCompletionToolPolicy` disables tools for
the completion turn. A model that nevertheless emits `exec` reaches unknown-tool rejection.
The three-identical-failures message is a later execution guard, not the initiating defect.

The fix retains the early return and invokes only the existing pure
`resolveSubagentCapabilities` with depth 1 and the configured native maximum (default 5).
It returns the three structural fields through the existing creation patch. It does not
read session storage, enable root quotas/target restrictions, change the enabled admission
branch, or add a new maximum-depth result. The strict completion consumer, exact parent
and requester identities, inherited policy and private single-use handoff remain unchanged.
No old session metadata is inferred, repaired or replayed.

Public `patchSessionEntry` can update these fields but has no atomic hook into ACP's initial
creation before dispatch and completion registration. ACP does not emit `subagent_spawned`;
later shared progress observers can race a fast completion. A Runtime Services repair would
also duplicate native lineage policy. Repairing only the optional ACP backend would miss
other backends and duplicate that policy. Two independent agents cross-reviewed the native
producer seam and these alternatives before implementation. Remove 036 once ordinary native
ACP creation persists the same structural envelope without enabling nested admission limits.

The patch rejects pristine verification, unknown/duplicate owners, changed defaults,
historical/partial bodies and mixed source/bundle states before writing. Current-shape
reapplication is byte-preserving. Tests execute the actual locked admission, ACP creation
expressions, persisted-envelope proof, private requester proof and completion policy with
synthetic storage/transport boundaries. A pristine control must lose tools; the patched
record must pass exact proof, including a configured depth-1 leaf. Invalid proofs remain
denied. This source/function validation does not establish real model, Gateway transport,
frozen installer or already affected session recovery; fresh artifact validation is separate.

On 2026-11-10, all eight focused cases passed, including the actual locked source control.
The generated-bundle case uses an esbuild fixture, not a complete Gateway artifact; the
handoff is synthetic and native single-use consumption is unchanged. Two independent agents
reviewed the implementation and test boundaries without findings. The normal pretest was
blocked by the absent prepared public SDK. The wider run passed 28 tests but hit an existing
029 line-budget mismatch (821 lines against a limit below 800); the manifest suite could not
load the missing `@electron/asar` dependency. These blockers do not establish full artifact
acceptance and are not repaired by this capability.

### Project skill precedence (037)

With a separate assistant role workspace and an admitted session `cwd`, the locked
pristine loader finds both a plugin skill and a same-name `cwd/skills` entry. Its
final `mergeSkillTiers` appends only new execution names, so the plugin path wins.
Session creation accepts the execution directory but exposes no source precedence
control. `skills.load.extraDirs` belongs to the shared assistant catalog, skill
toggles apply after name resolution, and prompt hooks cannot change the native
search or read identity. Workspace providers report discovered files under the
approved source plan and use the same final merge.

The patch reverses the final cross-tier priority. Project entries retain the native
order within their roots and take precedence in the model's limited catalog. The
assistant catalog fills unoccupied names in its existing order. Each winner carries
its native source path, file host, metadata and eligibility checks. Snapshot matching
and explicit Library selections retain their original identity handling. Existing
source watchers refresh the selection, and a normal Gateway restart refreshes older
persisted snapshots. Two agents independently reviewed the merge boundary and the
alternatives before implementation.

Remove 037 when native configuration can select project precedence per execution
workspace and supplies that winner to snapshots, the installed skill catalog and
sandbox materialization.

On 2026-11-11 the isolated Windows x64 build accepted the locked archive, applied
and verified all 35 patches, and returned HTTP 200 from the rebuilt Gateway's
loopback health endpoint. All four focused tests passed. The native probe reproduced
the plugin winner on the old runtime and verified project precedence, concurrent
projects, the prompt limit, disabled winners and deletion fallback on the rebuilt
runtime. It advances the native snapshot revision explicitly and checks that the
sandbox preparation copies the winning instructions and support file. The broader
patch checks passed 170 of 171 tests. The existing 029 line-budget assertion failed
with 821 lines against a limit below 800.

### Subagent model inventory admission (038)

The locked `sessions_spawn` path calls `prepareModelChoice` before creating the child session. A
target workspace without an exact published model owner acquires a read-only owner. Native
metadata preparation tries to retain the caller's scoped plugin cache before selecting the
inventory for the target. If the parent turn is still running after its cache has retired, this
retain fails and the native tool reports that it could not verify the selected model.

The reproduction enters the actual model preflight in a captured parent plugin generation
after retiring its cache. A configured model in a separate target workspace fails under the
old scope and resolves through the same native preflight outside that scope.

Model preparation and its cache handles are private to the native tool. Neither the host nor
the Runtime Services SDK can rebind the cache before the tool prepares the child. The patch
uses native `runOutsidePluginRuntimeGenerationScope` only for the read-only model check. The
explicit configuration, target and workspace still go through exact native validation, and
the separate parent model lease and Gateway caller stay in scope. The rest of spawn uses the
original parent context. Remove this patch when the pristine preflight passes the retirement
reproduction with unchanged model and caller checks.

### 039: retained MCP App view after a model change

The native manual launch captures the requested model and compares its entire selection
with the live session when authorizing the retained view. Switching the same physical
session from an embedded model to another disabled interaction and model context for the
still-visible view, even while its original stdio server kept running. Launching again
executes the App entry tool and can discard unsaved work. A historical view has read-only
authority. The public plugin and AppBridge APIs offer no way to refresh the existing
native interaction grant.

Patch 039 composes with 030 in the native MCP App workspace path. The retained view may
follow model selection within the same active embedded session MCP owner. It checks the
requester and physical session, live owner, workspace, original tool grants and current tool
policy. A hot config update can differ only in configured primary model references.
Tool approval is requested under the current selection. A request waiting when the
selection changes cannot use its old approval, including after switching back. A file
opened in the same view still requires its original URI, requester and workspace, plus
native write admission and the file revision check. Host file writes also check the model
selection from admission through commit. Reads and subscriptions use the native live
resource checks. Native launch and form uploads retain their original authority checks.

Keep 039 for the locked `2026.10.7` runtime and remove it at the next OpenClaw version
upgrade. [OpenClaw 2026.10.10](https://github.com/openclaw/openclaw/blob/v2026.10.10/src/gateway/mcp-app-extension-runtime.ts#L43-L81)
already decouples session model selection from the retained App grant. An isolated Gateway
from the unmodified `2026.11.5` npm package retained the original view and MCP process
through A → B, and the new model consumed the staged context once. A default-model hot
reload still invalidated interaction with that view.

In the upgrade, keep ordinary model selection scoped to the current session and handle
default-model changes as an explicit setting. Update the native smoke test for both
paths and remove the 039 entries and patch-specific assertions from the target version's
inventory and tests. Follow the [MCP Apps upgrade checklist](../../../docs/upgrade-checklist/checklist.md#21-mcp-apps-原生生命周期)
for product acceptance. Keep 030 until its independent workspace reproduction passes upstream.

### 040: online uninstall, disable and update without target rollback capture

The reported uninstall failed during native preparation while reading a DLL from
`state/tmp/plugin-captures/.../native/admission-.../content/skills/...`. The installed
plugin contained the DLL, but the temporary directory was gone after cancellation.
Those observations do not establish whether the temporary file existed at the failing
read or which actor removed it. The native source manifest retains separate original
and captured paths; recovery reads the latter. The complete published recovery owner
reproduces rejection of a wrapped `ENOENT` from the actual Windows file reader.

The locked uninstall handler saves disabled configuration, applies the runtime change,
then removes the installation directory and commits its record removal. During runtime
preparation, `createPluginReloadRecovery.capture` ordinarily makes an extra old-module
copy for rollback, before drain. Main and Runtime Services cannot replace this private
callback, and the public request has no option to skip recovery capture. Offline CLI
removal requires stopping Gateway. Host file deletion bypasses native configuration,
installation records and resource teardown. Root and independent agents cross-reviewed
these alternatives and the target-only change before implementation.

A failed preparation can leave durable disabled configuration while the old applied
runtime remains active. The application network-policy merger reads that saved state,
but the management page reads the native applied catalog; this can withdraw the plugin's
outbound-header contribution while the page still shows enabled. An explicit disable
also commits its disabled policy before runtime apply, even when already saved disabled,
and then hits the same capture blocker. Its native `disable` reason and exact policy
plugin ID therefore use the same teardown policy. A configuration-only success or a
host-side no-op would leave the old runtime running and cannot repair that condition.

040 passes the native lifecycle's exact plugin IDs to the recovery owner only when its
reason is `uninstall`, `disable` or `install`. The owner snapshots those IDs and skips their extra rollback
captures, regardless of whether a copy would have succeeded. It still records their
stop-hook IDs. Other changed plugins retain their normal captures; enablement, ordinary
reloads and callers without the optional argument keep their original behavior.
The running source snapshot is not disposed early. Native resource reservation, task
drain, hooks, cancellation, retirement and directory removal remain unchanged, with no
whole-Gateway stop and no added file-error classifier or uninstall preflight.

Skipped targets use the native unavailable-owner set. A failure before old instances
stop preserves those instances; after stopping begins, rollback cannot reload the
selected target from disk. Healthy siblings retain their normal recovery copies and
the existing dependent-owner guard remains intact. Stop or removal failures still return
their real native error and retain the native retryable state. Skipping a backup does
not establish successful deletion. This deliberately gives up automatic target
reactivation after teardown, rather than making an optional rollback copy a prerequisite
for these operations. Existing native typed missing-source handling is unchanged.

Native install and update both use reason `install` with the newly installed package's
exact owned plugin IDs. A new installation has no previous target instance to copy.
Replacement commits its new payload, index and configuration before runtime apply;
activation failure already retains that committed installation through
`PluginInstallPersistedError` instead of rolling the package back. Skipping the old
runtime copy therefore keeps the committed new installation and reports activation
failure without recreating its old target instance. It does not change the separate
payload publication transaction before commit. Removed or renamed old child IDs absent
from the native request retain normal capture, as do deferred CLI batches applied as
ordinary `reload`; the patch does not guess additional owners or change generic reload.

The published source owner has SHA-256
`f17288b403547c0594f215ea5d4809b5810834e815de6e67ff618859e9feef8f`;
the complete extracted factory fixture has SHA-256
`cb053ab675c7b5f193f0128214405d4fba4f5531f13339d93ce7212a3a598886`.
The caller-prefix fixture contains the published `reloadGatewayPlugins` prefix through
recovery allocation and a synthetic closing brace. Its canonical hash is
`66aa4dd70da0cc1e90ebd3a9d10b5e8272335ec963164c08b33a641c0192d604`.
Verification binds the complete pristine and current recovery bodies and the restored
authoritative caller prefix, including compressed Gateway forms. Historical error-
tolerance candidates, partial shapes, altered native guards and mixed source/bundle
states require a pristine rebuild; the patch does not repair them in place.

On 2026-11-18 the current focused suite passed 32 cases, and existing Main import,
toggle, removal, IPC, engine and Windows recovery regressions passed 337 cases. The
native generation fixture is the complete published `createGatewayPluginRuntimeGeneration`
owner, with normalized SHA-256
`6a7ac7d9b7b16340b4ccafbc90b7881b7a975965b9477c5ba840f9422041d94e`.
These cases cover exact native intent, no capture attempt for selected targets,
unaffected sibling errors/recovery, hooks, early live-instance retention and late failed
status without target recreation. The final patch passed first application, verification,
syntax and zero-write reapplication on the actual complete Gateway bundle and its
compressed form. Earlier 040 shapes and historical marker-only states are rejected.
The locked raw-source audit matched all 84 targets and retained gaps for all 39 patches.
Final three-reason composition applies 040 to its exact pristine owner while preserving
the other 38 patch scripts and all 83 other validated output bytes; all 39 source
validators pass and a second 040 application makes zero writes. The independent final
construction matrix rejects 28 unsafe mutations, accepts consistent caller renaming
and verifies the actual compressed caller with 16 merged declarations. These receipts
bind final script SHA-256
`e615fedc822dacb67ca6ba9e68db36cb66c031e30b62cbe0b18d41971501cad3`.
The separate pristine-contract test file passed 20 cases; its inventory case reaches an
existing unrelated failure because unchanged 029 has 821 lines against its 800-line
budget. This is not a passing full test-suite claim.

Final Windows Gateway acceptance used a positively loaded v1 fixture service and a
controlled old-capture fault invoking the real native DLL reader. Ordinary reload failed
in preparation and left v1 running. With the same fault armed, native update activated
v2, stopped v1 and started v2; disable stopped v2 while retaining files, and a later
uninstall removed both its directory and inventory entry. The same Gateway PID remained
throughout and every successful mutation reported no restart requirement. Only the
negative reload attempted target recovery capture. Existing 033 was applied to a private
fs-safe copy for the already-supported Windows publication path; shared/current dependency
hashes remained unchanged. This establishes controlled failure-path acceptance, not a
natural reproduction of the disappearing temporary DLL or live late-activation failure.

Source, native-function, bundle and live evidence is kept under
`build/plugin-uninstall-recovery-proof/`, including `patched-controlled-update033/result.json`.
Earlier cause-classifier candidates are historical and do not validate this policy.
No new frozen release manifest or installer has been generated, and the active user
runtime has not been modified.

Remove 040 when native online uninstall, disable and update can omit the target's extra rollback capture
while preserving teardown, failure reporting and prevention of target reactivation.
Keep 024 until its separate Windows junction-copy condition is satisfied.

### 041: retain opened MCP App views

Pristine `mcp-ui-resource-BKPhtC8P.mjs` sets a fixed ten-minute deadline and
deletion timer when a view is created. Reading a view or using its tools does not
renew it. A manually opened sidebar App therefore loses interaction while its
page is still displayed. Public SDK/configuration has no renewal API. Repeated
`mcp.app.view` reads do not help; `mcp.app.launch` executes the entry tool again;
`prepareHarnessNativeMcpAppPreview` creates a new view without retaining the old
approval and host-file authority. These are not substitutes for renewal.

041 adds one opt-in `keepAlive: true` branch to the existing `mcp.app.view`
handler. It disables transcript restoration, rechecks the original request,
requester, read authority, interaction grant and native owner, then verifies the
same still-live view before synchronously refreshing its existing timer and
deadline. Read-only views remain read-only. The response contains only view ID
and expiry; no new RPC/tool, HTML read, subscription or launch is introduced.
The host renews loaded pages once a minute, including retained paused tabs,
using the original connection generation and native owner. Closing or detaching
stops renewal; native expiry still cleans up abandoned pages. Existing capacity,
permission, runtime-retirement and session-incarnation checks remain in force.

Native fake-clock regressions execute verbatim locked lease and handler owners
to cover the fixed-expiry counterexample, renewal beyond ten minutes, later
cleanup, read-only views, authorization revocation and expired-view rejection.
Renderer regressions cover paused tabs, single pending reads, old replies,
connection replacement, close cleanup and bounded read failures. Long process
freezes or system sleep can still outlast the lease; no expired authorization is
recreated on wake. Source/bundle checks do not replace real desktop integration.

On 2026-11-18, the six focused suites passed 111 tests; type checks, lint,
production build and the isolated Chromium App smoke passed. The exact raw
target and a complete Gateway bundle passed syntax, application, verification
and unchanged second application. The broader pristine-contract inventory test
still fails its pre-existing 029 line budget (821 lines versus an 800-line cap);
029 is byte-identical to the starting commit and was not changed for this fix.

At the next OpenClaw upgrade, test native renewal/retention first. When it
provides the same behavior, switch the host to that supported interface and
delete 041, its inventory/hash entries and patch-specific tests. Do not carry
the version-locked branch forward by changing only its anchors.

### 042 Subagent settlement deduplication

The locked npm chunk leaves already-delivered results pending when another child still runs. A group of two or more delivered children can also wake the requester again and include those results. The same decision and findings code was verified in the original npm archive and the packaged Gateway. The Gateway and plugin APIs expose session status and controls. Batch retirement and prompt contents are private to native settlement.

The backport applies the behavior of [OpenClaw #176701](https://github.com/openclaw/openclaw/pull/176701) and [#178104](https://github.com/openclaw/openclaw/pull/178104). Native no-work retirement precedes both descendant waits in the locked runtime and rechecks refreshed batches. A continuation retains its original batch and identities. It reads undelivered findings and findings that still require restart reconciliation. Ordinary delivered children are identified by run ID without replaying their result or model-route notice. Changes in which results are still owed invalidate preparation at the existing native checks before dispatch. Explicit yield retains its continuation. Source and bundle verification bind the retirement order, filtering, and exact native chunk.

Focused regression tests exercise the native settlement function with synthetic registry and delivery boundaries. They cover already-delivered batches, unfinished siblings, mixed findings, explicit yield, and restart-interrupted findings. Full model and Gateway transport behavior require a separate reproduction.

### 043 Empty split-turn summary recovery

The locked safeguard first summarizes the prepared history together with the cut
turn prefix, then asks for a separate prefix summary. A valid first result was
discarded when the prefix returned HTTP 200 with no visible text on every
native attempt. A loopback replay reaches this after a settled tool call and the
local context-budget guard. It leaves the original transcript and reports an
overflow without submitting the next chat request.

The patch is scoped to the native safeguard catch after a nonempty reconciliation
summary. It checks the wrapped `InvalidSummaryOutputError` from the same native
core module and keeps a better artifact from an earlier quality pass if one exists.
Recovery uses the existing bounded turn-excerpt formatter, finalizer and quality
audit. The candidate must retain its formatted prefix and fit the native budget.
The original failure path handles missing reconciliation, incomplete excerpts,
audit failure, output limits, provider errors and cancellation. The native owner
commits the degraded artifact and decides how the interrupted turn may resume.

Public compaction hooks observe the operation. A configured compaction provider
takes over summary production and a model override changes routing. Neither
can access the result already generated inside this safeguard attempt and reuse
its native reconciliation, audit and commit. On upgrade repeat the isolated
empty-prefix replay against the candidate, with normal summaries and cancellation
as controls. Retire the patch if native behavior supplies equivalent recovery.

The rebuilt Windows Gateway passed all 41 patch validators. The isolated replay
returned one valid reconciliation and three empty prefix completions. The
Gateway logged one audited recovery and one compaction commit, then sent one
foreground request containing the settled tool result and completed the original
run under the same SID and revision. The fixture made one tool call. Focused
tests separately cover artifact rejection and cancellation. The original model
endpoint was outside this replay.

### 044 Mid-turn hard context limit

The locked runtime evaluates tool results after applying its native prompt
projection. The maintenance threshold reserves capacity for compaction. A
post-tool estimate between that threshold and the full model window previously
threw the same native signal as a hard overflow. The patch leaves that request
eligible for submission. Estimates above the configured window still ask the
native owner to recover. The provider can also reject an estimate that exceeds
its actual window or leaves too little space for completion.

The guard makes this decision before a model request. Public compaction observers
can only observe the resulting operation. Disabling the precheck would remove
hard-window protection as well. The patch retains the guard, its request
projection and the native compaction and provider-error paths. On upgrade,
verify upstream #200714 or equivalent behavior on both sides of the limit.

The 42-patch Windows x64 candidate passed frozen verification and both
loopback replays. At a 30,000-token window, the post-tool request reached the
endpoint with the existing result and no recovery-summary requests. At a
24,000-token window, the same fixture entered compaction, preserved the tool
result through 043, and completed the original run. Both replays checked the
same physical SID and lifecycle revision and one tool execution.

### 045 Mid-turn truncation progress

After hard overflow, the live estimate can select truncation while the durable
branch has no oversized result left to change. The locked handler marked a
zero-change result as handled. A successful earlier tool could then classify
the next attempt as progress continuation and bypass the recovery retry budget.
The patch treats only durable truncation as handled. The existing
`compact_only` fallthrough uses native ownership, compaction and recovery limits.
Public APIs cannot change the outcome of this in-flight preflight. This is the
no-progress part of upstream #199636. Evaluate its other estimate and replay
changes separately when upgrading.

### 046 Tool-free finalization and delegated empty reply retry

A loopback replay completed one tool, then returned HTTP 503 to the isolated
summary request. The locked built-in finalizer reduced that response to an
unsuccessful stop reason and immediately published its fallback reply. The
empty-answer branch already permitted one more tool-free attempt. Eligible
built-in runs share the configured retry count after their first attempt across
empty answers, native classified transient HTTP failures and transport diagnostics
emitted before output. The finalizer reads Runtime Services' `settledFinalizationMaxRetries`
from the admitted config snapshot. The count defaults to twenty and accepts zero
through fifty. The retry waits are 5 and 10 seconds, then 15 seconds from the third
retry onward. The original run's signal cancels the wait. The minimum delay
covers the existing five-second maximum for eligible provider Retry-After hints.
The loop rechecks active authority and existing delivery after waiting, then uses
a concise corrective prompt on the next request. Custom harnesses retain the
native empty answer limit. The same budget applies when the original
post-tool turn failed and the native built-in runner captured its isolated
finalization transcript for a transient transport failure. Native tool
settlement and reply admission still govern entry to the loop. Explicit
provider refusal, auth, billing, rate limiting, timeouts, cancellation and
partial output retain their existing paths.

Ordinary native delegated subagents also reuse the admitted setting and schedule
when the built-in runner approves an empty `stop` and the current attempt has no
tool activity. Accumulated replay and delivery evidence still applies. The
native run preserves its existing custody, task admission and timeout. Each
approved retry reserves one attempt under its configured limit, leaving the same
remaining native recovery allowance after that attempt begins. A limit of zero
disables these extra empty reply attempts. Remove this part independently when
the target runtime offers equivalent delegated recovery.
An isolated Windows Gateway replay launched a child through `sessions_spawn`.
The model endpoint received five requests after returning four empty stops.
The same child run published four retry notices and settled with the final
answer in native history.

The isolated finalizer runs only for requests that already had tools disabled.
Patch 051 uses the normal dispatcher for task recovery with tools.

The isolated retry loop publishes the existing `run_status/retrying` event on
its admitted run immediately before each real wait. It uses that run's
identity, generation, configured attempt count and the delay passed to the
cancellable timer. After the wait and delivery checks it publishes the
same-run model startup phase immediately before dispatch. The built-in harness
suppresses generic plugin hooks during isolated finalization. The retry event
comes from the finalizer's own scheduling decision and carries only progress
metadata. It uses the current Gateway progress snapshot and Renderer status row.

Main's `agent` continuation does not inherit the original finalizer's
tool-disable scope. Plugin and detached completion APIs own new admissions
and cannot commit the original writer's reply. The built-in original run is
the sole owner of this recovery. On upgrade, repeat a single-effect tool
fixture with transient failure then valid text, an exhausted failure, and
cancellation. Verify retry timing, wire tool schemas, original run identity and
final output.

The compiled Gateway replay reproduced the original fallback after one
HTTP 503 summary request. With 046 it submitted a second tool-free request
containing the saved tool result, retained the original session incarnation
and run settlement, and returned the authored final answer. The transcript
contained one tool result. The frozen candidate passed the same replay and
the HTTP 401 control. The latter issued one summary request and preserved the
failure.

The rebuilt frozen runtime also passed a mixed replay with HTTP 503, an empty
HTTP 200, HTTP 503, and a valid summary. The provider received four tool-free
requests containing the original tool evidence. The tool executed once.

A frozen Windows runtime replay applied the configured retry budget over the
same Gateway connection. With four retries, the local model received the
additional requests 5.44, 10.59, 15.48, and 15.50 seconds after the previous
responses. The fifth request produced the final answer. With five empty
responses, one fallback followed the last request. Both runs recorded one tool
result and omitted tools from every summary request. A separate HTTP 503 case
recovered after 5.39 seconds. The replay also covered the earlier default of ten, a zero
budget with a single initial attempt, and cancellation in the first wait with
a configured budget of fifty.

With the earlier three-retry schedule, the compiled Gateway replayed a normal
stop with two empty SSE deltas carrying different completion IDs. The model
endpoint recorded the next three requests 10.6, 15.5 and 20.8 seconds after
the preceding responses. All four summary
requests carried the existing tool result and offered no tools. History retained
one tool result and one fallback reply. Stopping during the first wait left the
initial summary as the only summary request for that run.

### 047 Prepared history in isolated finalization

The built-in finalizer receives the source attempt but previously assembled
its request from stored history again. This could restore older material the
source context engine had already excluded. Carry the native prepared view
into the existing history sanitizer when it contains the active visible user
message and the native settled batch check corroborates the tool pairs.
Unavailable or incomplete evidence retains the existing restricted preparation
path. The native finalizer still owns its transcript writer and disables
tools. Public hooks cannot replace this private same-run input.

The focused fixture drives the locked built-in harness and history preparation
against a byte-limited model boundary. The pristine path exceeds the limit.
The patched path retains the active request and its tool result and leaves
stored history intact. Upstream #186288 also introduced a separate suffix
selector. Validate the target version's behavior for active tool evidence and
request size before removing this contained backport.

### 048 Output-limit finalization

In the locked Gateway, one tool batch settled and the next model response ended
with `length` and an isolated `<tool_call>` opener. The opener counted as a reply,
so the existing finalizer never ran and the turn was reported as successful.
Apply the Markdown-aware sole-opener cleanup from upstream #174376. The same
rule filters a standalone cutoff opener from chat display before the native
anchored delivery check can count it as an answer. The raw transcript, actual
delivery, media and Markdown code retain their existing ownership. Finalizer
admission still requires native tool settlement and current reply ownership.
The required-reply alternative in #174376 accepts a completed assistant with
only reasoning when the current assistant slot was lost during projection.
It uses the native completed item counts and tool activity evidence to admit
recovery after either a normal or length stop.
The delivery count from upstream #194896 excludes standalone displayed
reasoning and retains authored replies, media, speech and delivery metadata.

Patch 051 resumes eligible tasks with their tools. An exhausted admitted cutoff
retains `error` and `length`. For a request originally admitted with tools
disabled, an isolated summary may report the established work and includes
a cutoff notice. Its terminal retains `error` and `length` even when the summary
is available. Cancellation and the existing receiver's delivery authority
still govern publication.

### 049 Immediate discovery after manual skill import

With the packaged Windows runtime's native polling enabled, an atomic import into the managed skill root followed by ordinary `skills.status` returned the previous inventory for about 29 seconds. A scoped native manual invalidation followed by the same status read found the new skill immediately and read updated metadata after a same-path replacement. The locked status schema has no explicit refresh argument, and the public plugin SDK does not expose native discovery invalidation. The native archive upload API writes to the selected agent workspace and also relies on discovery in this release. Manual imports use the shared managed skill root. Changing poll frequency, writing skill settings, and restarting Gateway would affect unrelated operations.

The backport adds a single explicit agent-level refresh branch to the native status handler. A current administrator can invoke it to reconcile the requested workspace using the native manual snapshot bump, which advances the shared root-cache epoch for subsequent reads. Ordinary status requests use the watcher-managed cache and the native read scope. Main requests this branch once after each successful local file commit and retains the successful file receipt if the refresh fails. Remove the backport when the locked runtime supports explicit native status refresh through upstream #170341 or an equivalent API.

The freshly bundled Windows Gateway passed an authenticated loopback probe with a warmed polling cache. The explicit request found the newly committed managed skill in 32 ms and returned the changed description after a same-path replacement. The next ordinary read also returned the changed description. A separate probe of 48 sequential folder imports used the product's file transaction and confirmed each skill in the returned inventory. That run took 10.8 seconds, with a median refresh of 179 ms and a maximum of 384 ms.

### 050 Configured workspace file access for host harnesses

The locked `src/agents/harness/execution-environment.ts` uses one guard for session preparation and attempt dispatch. A local full session with `tools.fs.workspaceOnly: true` rejects every unconsented `host-only` harness before its tool factory or CLI can run. The released harness SDK requires `host-only` for local CLIs and has no workspace file policy capability. Removing that declaration would skip the native placement and permission checks. Native consent and configuration changes would release the policy the session is meant to enforce.

The guard now accepts `workspaceOnlyFileAccessSupport: "exact"` alongside `conversationToolPolicySupport: "exact"` for the configured file policy. The same guard still checks the required workspace boundary, sandbox, remote placement, session permission and native tool restrictions. The harness must enforce the configured workspace scope through the Gateway tool factory. The patch adds the property to the published SDK, checks both source owners before writing and verifies the same branch in the new bundle. Remove it when the locked release provides equivalent admission in both native paths with a typed capability.

### 051 Continue after a settled tool batch and a blank stop

The locked Gateway can receive a normal model stop with no answer after a successful tool batch. Its next request enters isolated finalization, supplies a synthetic instruction in the model's user-message slot and omits tool definitions. An unfinished task can then only receive a summary.

The built-in runner uses ordinary dispatch when it owes a reply and native
evidence admits a continuation after a completed tool batch. Each task request
uses the current tool permissions and the native transcript. The original
tool results stay available as the model completes the remaining work. The
native writer suppresses persistence of the internal prompt as a user turn.
On app-owned runs, a second eligible blank stop publishes reply exhaustion.
Progress before a tool call continues to use native delivery evidence.

An earlier replay-safe tool failure can remain recorded after a later call
succeeds. The runner requires unique call IDs and matching recorded results in
the current user turn, including a successful call of the same tool in a later
batch. The latest batch still requires successful settlement and no active,
asynchronous or suspended work.

All continuations for an eligible native delegated subagent use the same 046
budget and backoff. Each retry verifies that the same native input receipt
is current. A new tool batch must have its own successful settlement evidence.
Without new tool activity, an empty reply, a blank cutoff, a missing tool
call, or a native-classified transient transport failure may use the same
receipt. Structured calls, visible answers, and terminal provider errors keep
their native handling. The current attempt retains the writer, authorization, delivery
observation and terminal result. At exhaustion, the original terminal path
reports the failure. Task recovery cannot enter isolated finalization unless
the task originally had tools disabled.

A Windows Gateway loopback replay used a delegated child and a retry limit of
four. The model endpoint received seven requests, all offering the write tool.
Four empty stops preceded the second write. The final request included both
tool results and produced a visible answer for the same native run. Gateway
published all four backoff events with waits of 5, 10, 15 and 15 seconds.

The directly following attempt can also exhaust recovery on a blank `toolUse`
with no structured call. This case requires successful tool results on the
first outer attempt, no compaction in either attempt, and native confirmation
that the continuation produced no new tool activity, pending delivery, or
possible effects. The 031 marker uses that proof. Main resumes from the saved
request and asks the model to verify the existing outcomes before acting.

The decision uses the admitted run's settlement and delivery evidence, which
public hooks cannot access at this point. Once the run settles with 031's
reply-exhaustion marker, Main uses its existing continuation rule and budget.
Patch 051 uses 046's built-in harness binding, delegated retry admission,
current user entry ID and same-run budget. It also consumes the output-limit
outcome prepared by 048. When retaining 051, preserve those inputs or connect it
to equivalent native evidence before retiring either dependency.
[OpenClaw #178192](https://github.com/openclaw/openclaw/pull/178192) covers the
read-only case. Remove 051 when the locked runtime also covers successful
writes, recorded earlier replay-safe failures, repeated blank stops and the
verified missing-call continuation.

An isolated Windows app-server replay used the production retry coordinator and
a loopback model. Six blank stops after the first write led to three linked
successors in the same native session. All nine requests offered the write
tool. The final successor performed a second write and returned the answer
with both results available. The app-server view kept one user turn and
suppressed intermediate errors.

### 052 Subagent settlement context

The locked prompt builder adds the same child findings to each model request while the requester continues an active settlement turn whose input already carries that batch. The actual native projection reproduced this across three prompt builds with a fixed registry fixture and 042 present. The public Gateway and plugin APIs do not expose both the current model attempt identity and its scoped registry snapshot, which this decision needs.

This backports [OpenClaw #171939](https://github.com/openclaw/openclaw/pull/171939) by carrying the admitted attempt's run ID into runtime facts. The native identity helper admits omission only for an exact dispatching wake with no scheduled retry. Results for other turns, other batches and scheduled retries remain visible. The active and recent lists retain their native metadata. This projection leaves transport, stored receipts and the classification of suspended deliveries to their existing owners. Remove 052 when the locked native prompt builder verifies the same admission condition.

## Validation boundary

The 2026-11-05 retirement of 005 rebuilt the Windows x64 runtime from the locked pristine archive. The build passed **14 pristine native contracts**, rejection of **33 retained gaps**, source/final-bundle patching, resource preparation, extension precompilation and pruning. Final manifest verification accepted all **33 patches**. Both native restart-recovery source owners inside `gateway.asar` are byte-identical to the locked pristine package; the final Gateway bundle contains none of the retired host-boundary markers, environment key or settlement helper. The patch set is `a3334b30d7d2d556e5d4b278b9ecae97a769dc3a015a6d9a38ceea34d8b2fbdc`, recipe `e9e65d02265885d89f3455a628e7cb1f3bf4b2ade57c99974d00d6b9b172fc29`, and bundle `a228014fc1204c22b14beba897d27467f2d374ae40f1bcdd8caaff5d3d4ec63b`.

The seven focused test files passed **247 tests**, including four actual native recovery cases selected with an explicit pristine package. Application lint, production build and Electron TypeScript compilation passed. Independent agents cross-reviewed the removal and the native fixture boundaries. These checks do not establish a live reproduction on the originally reported machine/provider. The dated artifact receipts below are historical and do not establish acceptance of this policy change.

The 2026-10-27 buffered-activity refinement was applied to a fresh locked `2026.10.7` package (tarball SHA-256 `45dc6dadab3ca4e5286262226d6b61554309435a5e83b5d25c803a3a12ef2f81`) and rebuilt on Node 24.22.1. All **33 final patch validators passed**. A second actual 032 application returned no changed files and preserved the owner, support module, complete Gateway bundle and manifest bytes. The final patch set is `2daa89dc9c101b03e2b88da40b69d6d186ec53112cd35604f31e3a41c3635fa0`, recipe `8e7b216a21b5f0b5a223bb57abee8b67af73a024fdd0110f32198497ab775e5c`, and bundle `bea1a68340948e280e48ed4824db7c2aa7d1fff646294d0000bfa235aaaa8778`.

The four focused native/SDK/semantic/manifest files passed **356 tests** against that explicit runtime; five pristine-only semantic negative controls are intentionally excluded for an already patched graph. The new actual-SDK modern/legacy cases both executed. The chat regression run passed **146 files / 2,586 tests**; the final browser stream/activity run passed **23 tests**, including the new generic-activity DOM case. Lint, production build and Electron TypeScript compilation passed without rebuilding shared native dependencies. Independent agents reviewed native and Renderer changes and the transport/SDK/browser test boundaries.

Both `chat-stream-smoke.cjs --run-progress` and `--buffered-run-progress` passed against the final Gateway bundle, the latter using its bundled Node. Before all 65,650 argument characters arrived, each saw multiple actual request-activity events and retained source times in the native in-flight snapshot, without starting the tool early. Modern arguments also retained independent increasing counters; legacy provisional arguments emitted no public tool-input observations at the barrier. Each fixture executed native `read`, retained history, and classified exact whole-run settlement as success. The fixture client uses supported read-only/no-device options so it does not race Gateway startup by creating shared device state. The actual SDK separately parses 70,072-character nested `tool_call → show_widget` arguments; it does not execute that nested tool, and browser DOM tests inject events. This is layered isolated acceptance, not a real internal-model nested-tool or installer/UI acceptance.

The B/C upgrade receipts below predate the buffered request-activity refinement of 032 and the removal of 005. Their test totals and artifact identities do not establish acceptance of either later change.

The historical B isolated source pass on Node 24.22.1 verified **13 pristine native contracts**, rejection of **33 retained gaps**, first application and source verification of **33 patches**, syntax of **87 changed JavaScript files** including copied support, and **zero byte changes on a second complete transaction**. Its evidence was `build/upgrade-audit/v2026.10.7/source-pass-result.json` in the previous worktree. The then-current `pristine-targets.json` identified 80 published source/dependency owners, including the shared SDK declaration; the current inventory has 79 after retiring the exclusive 005 target.

The historical B independent target import audit resolved all **81 introduced import edges** (80 relative bindings and one Node built-in), with no missing modules or mismatched exported aliases; its evidence was `build/upgrade-audit/v2026.10.7/new-import-edges-result.json` in the previous worktree.

The historical C strict target matrix selected the independent raw `dev-rebase/dependency-snapshot` and the frozen `win-x64` graph explicitly, including its bundled Node, AI SDK and complete Gateway bundle. All **43 files passed: 1,073 tests passed, zero failed**, in 158.27 seconds with one worker and 120-second test/hook deadlines. The sole skipped case selects the raw 026 publication pipeline only when the frozen pipeline is absent; a separate raw-only invocation passed that exact case. No target case remains unexecuted because of missing resources. All seven native-subscription cases, the actual semantic SDK program and all five native Goal tool-timeout cases executed against C. Before the full matrix, a separate raw graph run passed those seven subscription cases and the actual SDK program; its 24 other semantic cases were excluded only by the exact test-name filter and subsequently passed in the full matrix. The raw publication supplement likewise excluded the other 56 cases only by its exact test-name filter.

The C 031 composition input was generated from the locked unmodified package by applying and verifying actual 001 through 030 patches in order, then reverifying all 30; 031 verification still failed with the exact missing-capability error. Its receipt records the initial 10,628-file JavaScript/declaration snapshot, 76 changed targets, per-patch source/target hashes and unchanged 80 raw owners. Current commands, forced environment, individual assertions, skip names and before/after hashes are recorded in `build/upgrade-audit/v2026.10.7/dev-rebase/target-validation-result-c.json` and `before-goal-admission-receipt.json`; individual console/JSON reports remain alongside them. Each validation phase preserved all **176 protected files**, including all 80 raw owners, frozen owners/support and immutable identity files. C retained manifest `eda11a20c3c4d43187fbf5e92818367e2de221a39f04e1d9d0b0bf7a9f56900d`, patch set `b39e45d846759b03670f0d699b05f17cf1bbadc1fb620395466315061405defa` and recipe `5ad1d32fc9172872daf88266c2d291891f848635b2439fddbb104e3d0dd1c86a`.

The tool-timeout composition runs the frozen native lifecycle snapshot, complete persistence/derive functions, actual terminal/recovery imports, native lifecycle lock, conditional Goal support and final acceptance seam. A settled `tool_execution` error persists `interrupted` with an active Goal and admits a fresh conditional automatic successor. Missing/false settlement and an old session cannot create predecessor evidence; duplicate terminals and candidate receipts do not count another continuation. The duplicate terminal omits the optional expected-writer condition to reach the native duplicate guard directly; all **five tests** passed in the historical C matrix. Session storage, Gateway transport and the clear queue/reply/handoff facts are explicit fixture seams. These checks establish native admission, not database durability, model decisions, real tool execution or a complete Gateway handler run. Ordinary Goal continuation remains automatic; the native safe-tools checkpoint is retained without claiming that it restricts every ordinary successor to read-only tools.

For the historical B artifact, both development Node and the frozen bundled Node ran the two isolated SQLite probes. All **six command groups passed**, yielding **18 top-level scenarios**: two actual pristine writer-blocking negative controls, four nonblocking positive controls across patched pristine and frozen sources, and six lifecycle cases per Node. The lifecycle cases cover current-WAL backup, refused and successful update rollback, deletion exclusion, error-close receipts, exit lease release and fresh-process crash recovery. Incomplete checkpoints remained unconfirmed, old readers retained their snapshots, and the original 2,000 ms busy policy was restored. Each lifecycle run completed within its existing per-child deadlines (334.42 and 336.28 seconds overall); no ABI rebuild or native runtime change was needed. Its commands and results were in `build/upgrade-audit/v2026.10.7/sqlite-validation-result.json` in the previous worktree. The probes use synthetic databases and isolated profiles with actual native storage owners; they do not start a Gateway or establish installer/UI or application shutdown acceptance. B artifact and all 80 raw owner hashes remained unchanged afterward; this historical receipt does not establish the C artifact's probe acceptance.

Target tests retain current-shape idempotency, whole-function semantic verification, historical/mixed/partial no-write rejection, minified/renamed final bundle controls, actual native owners and strict SDK TypeScript programs. A source matrix without a prepared dependency graph is diagnostic only: native stream suites require the explicit target runtime. Source proof is separate from a fresh frozen runtime, isolated Gateway behavior, real services, desktop UI and installer acceptance.

The [upgrade record](../../../docs/openclaw-upgrades/v2026.10.7/README.md) owns final artifact identity, complete automatic/native validation and outstanding product acceptance. No source result authorizes announcing long-task, real-model, MXC device or public-network-blocked installer acceptance.
