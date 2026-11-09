# ACPX source and integration record

The source target is OpenClaw `v2026.10.7`, commit
`157d8c2bc3ea2fa183afdc11088e69690bf8e64e`, under `extensions/acpx/`.
The local package is `2026.10.7-local.1`, requiring plugin API `>=2026.10.7`.

The 10.7 refresh compares the complete 10.6 and 10.7 upstream directories and
the local fork. Upstream changes only its package version, plugin API/build
metadata and direct `@openclaw/fs-safe` pin (0.25.0 to 0.26.0); implementation
sources and the public SDK exports are unchanged. The local bridge still uses
Node filesystem APIs instead of that direct dependency. Its independently
locked ACPX 0.19.5 and transitive dependency integrities remain unchanged, as do
the product's offline installation and process ownership policies below.

The 10.6 refresh compares the 10.4 upstream source, the local fork and the target.
It adopts launcher-based host discovery, a probe cwd inside the prepared wrapper
directory, retirement of empty reads, and retained generation fences for returned
history handles. One-shot restoration requires the exact persisted record,
session name, agent, backend session and unused resumable state; a previous
Gateway's process lease is never reused. Target Claude/Codex ACP protocol adapter
versions are adopted, while the independently reviewed ACPX 0.19.5 pin is retained
(the target upstream uses 0.19.4). The managed ordinary-session harness described
below is a later local integration through the public SDK.

The previous local package label, `2026.9.8-local.1`, described SDK integration,
not a complete upstream source refresh. Its actual source ancestor was
`v2026.9.2` (`3928bad9badfcb6c7d140530435e806fb8092190`). This refresh compared
that ancestor, the local fork, and the 10.4 target; it also inspected the official
9.8 checkpoint (`fc23bc864e4553c2d215e479eeec47b67a0bf943`) to distinguish
already-applied API adaptations from missing implementation changes.

## Managed ordinary-session harness

`agent-runtime-registration.ts` and `harness/` add explicit ordinary-agent
execution without changing the upstream runtime. Registration, runtime/model
resolution, current-run proof and tool execution are separate contracts. A run
uses its own transport and immutable prepared-MCP grant; the legacy ACP delegation
permission path is unchanged. Versioned Claude, Codex, OpenCode, DeepSeek Harness
and Hermes policies belong to this plugin, including their launchers, probes and tests. CLI executables
remain separately installed; no runtime download or public-service fallback is
introduced.

Public SDK tool preparation/invocation, native transcript recorders and joined
cleanup are retained. Component policy probes use temporary homes and loopback
synthetic model services. Their success does not establish untested permission
modes, group context or organizer support. The runtime inventory advertises only
the currently qualified subset; configuration choices can remain unavailable.

## Local agent installation policy

The local.2 assembly excludes Codex and Claude platform executables from the
transport dependency tree. The pinned protocol adapters and required runtime
libraries remain bundled. Default wrappers require user-installed CLI paths at
launch and fail without a download when those paths are unavailable. Assembly
and final archive verification both enforce this boundary.

## Upstream changes adopted

| Area              | Adopted behavior and location                                                                                                                                                                                                                                                                    |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Runtime ownership | `runtime-generations.ts` and `runtime-session-store.ts` retain exact physical records and generation custody across admission, reset, ordinary close and late writes. Retired owners cannot mutate successors. The existing owner-qualified resource and persisted handle formats are unchanged. |
| ACP transport     | `runtime.ts` uses the current dynamic MCP and session permission callbacks, structured argv, process lifecycle hooks, pre-active cancellation, typed model capability errors and explicit `timeoutMs: 0` for turns.                                                                              |
| Diagnostics       | `runtime-probe.ts` serializes temporary probe owners and waits for their shutdown. Failed probe cleanup remains owned and is reported by runtime/service shutdown. Turn diagnostics capture the admitted lease before reset; late errors cannot read a successor's stderr.                       |
| Process cleanup   | `runtime-process-cleanup.ts` captures immutable cleanup evidence before backend close. Reaper recovery rechecks ownership after awaits and before signals; lease APIs accept structured argv.                                                                                                    |
| Windows bridge    | `command-line.ts` recognizes Node, Bun and the managed executable invoking the OpenClaw ACP entry. It preserves raw Windows separators, empty arguments and native argv.                                                                                                                         |
| Service lifecycle | Stable lazy facades, inspection/promotion separation, live allowed-agent access, bounded Tokio pools and asynchronous shutdown are adopted. Partial activation joins cleanup; failure retains an observable failed stop barrier.                                                                 |
| Task deadlines    | `index.ts` forwards reply dispatch directly. The connection timeout no longer aborts a long native ACP task; OpenClaw owns its execution deadline.                                                                                                                                               |
| Session catalog   | Pi paging, timestamp, file-range and node/terminal contracts use the target public SDK. The unused timestamp facade and obsolete MCP proxy scripts are removed.                                                                                                                                  |
| Owner admission   | Unqualified or unverifiable owner locators are rejected and their history is retained. No plugin Doctor migration repairs retired config keys or old owner records.                                                                                                                              |

## Product customizations retained

| Customization                                                                            | Owning code                                                                                                      | Regression coverage                                                              |
| ---------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Build-time catalog, explicit commands and path tokens                                    | `config.ts`, `command-tokens.ts`, `service.ts`                                                                   | `acpx-command-tokens`, `config-state-dir`, `service-lifecycle`                   |
| No fallback downloads                                                                    | `codex-auth-bridge.ts`; managed registry in `service.ts` rejects missing commands before ACPX fallback selection | `adapter-wrapper`, `acpx-plugin-contract`, `service-lifecycle`                   |
| Isolated Codex home, auth copying, Claude executable and configured-command pass-through | `codex-auth-bridge.ts`, `codex-auth-file.ts`, `codex-trust-config.ts`                                            | `codex-auth-bridge`, `adapter-wrapper`                                           |
| Disabled-agent diagnostics, redaction and default no-probe policy                        | `index.ts`, `runtime-proxy.ts`, `runtime-probe.ts`, `service.ts`                                                 | plugin contract, probe and service lifecycle suites                              |
| Product permission/MCP defaults and exact session context                                | `config-schema.ts`, `config.ts`, `runtime.ts`                                                                    | runtime dynamic-MCP test, runtime/reset/probe suites and real ACPX stdio fixture |
| Narrow process ownership checks, including earlier JSON-quoted Windows argv              | `command-line.ts`, `process-reaper.ts`                                                                           | process-reaper and lease suites; wrapper process cleanup tests                   |
| Managed state location and unknown-owner rejection                                       | `config.ts`, `session-owner.ts`, `session-resource.ts`                                                           | state-directory, session-owner admission and generation/reset tests              |

The bundled `skills/acp-router/SKILL.md` is adapted to this product's configured
and enabled external-agent catalog. It retains native ACP start, continuation,
status, cancellation and result handling while removing unshipped harness
routes, upstream alias/default-command tables, runtime installation/override
repair and automatic direct fallback. Unknown acceptance is reconciled against
the same native identity; it never authorizes a replacement session or prompt
replay. Explicit direct requests still require an existing capability with the
same command, authentication, permissions and lifecycle ownership. No native
patch or additional permission is introduced by this skill adaptation.

The product does not register upstream native-agent harnesses, a second model
picker, `acpx.agents.list`, or runtime package installation. It does not adopt
`<workspace>/state` into the managed state directory. Retired config-key repair
and old owner-record migration are not registered. Unqualified or unverifiable
locators remain rejected; their existing histories are not moved, deleted or
automatically recovered. Current owner-qualified sessions retain their exact
record, lease and generation checks. Explicit Codex/Claude commands pass through
without translating old adapter flags or merging their overrides into the
isolated home. The public
`json-store.readJsonFileWithFallback` SDK helper is no longer exported in 10.6.
The customized bridge reads the installed package manifest with Node's existing
filesystem API and validates its object/name before resolving its executable;
missing or malformed manifests retain the same unavailable result. Upstream's
direct `@openclaw/fs-safe` JSON-helper dependency is unnecessary there.

## Independently pinned ACPX 0.19.5

The original OpenClaw 10.4 baseline selected ACPX 0.19.1. This product pins published ACPX
0.19.5, evaluated against 0.19.1 using its release, source comparison, npm metadata
and real synthetic stdio peers. Its runtime exports and method signatures remain
compatible; permission policies and Node engine constraints remain compatible.
The newer package improves first-turn persistent-session loading, scoped
concurrent ensure/import, reconnect session options, history persistence and
shutdown error aggregation. Its changed default package runners are inaccessible
through the managed registry.

The npm-generated lock records integrity
`sha512-V88l8w3Opv1xWmMmFyO4RrR6Y695RrRJ/q5WgIlE/BNetQgxRaM4p8h7BsKPjdDHVBKpesCnXNd3r5Cwzz2Lmw==`.
Its transitive `@openclaw/fs-safe@0.22.0` optional platform packages remain in
that lock. No integrity values were edited manually. The product's explicit
Claude ACP and Codex ACP pins follow the 10.6 target at 0.85.1 and 2.1.1.

The existing direct MCP SDK and TOML parser dependencies are also pinned to
`@modelcontextprotocol/sdk@1.31.0` and `smol-toml@1.9.0` to address
[GHSA-6qxp-vccf-f47h](https://github.com/advisories/GHSA-6qxp-vccf-f47h) and
[GHSA-r4xh-jqrq-34v2](https://github.com/advisories/GHSA-r4xh-jqrq-34v2).
The MCP issue affects HTTP OAuth rather than this product's stdio-only ACP MCP
projection. The TOML parser validates generated isolated-home configuration in
the auth/config tests; the bridge no longer parses old adapter overrides. The
recorded production dependency audit after these npm-generated lock updates
reported zero vulnerabilities.

## Validation boundary

Run the ACPX Vitest configuration with `OPENCLAW_RUNTIME` pointing to the
prepared 10.7 SDK. It includes the retained desktop tests and upstream-derived
runtime, reset, probe, lease, reaper, proxy and lazy registration behavior tests.
Test-only upstream SDK exports are replaced by local temporary-directory and
keyed-store fixtures; native persistence remains the host's responsibility.

The `plugins/extensions/acpx/tests/runtime-upgrade-fixture.mjs` runner uses real ACPX with
local synthetic ACP peers. It exercises concurrent admission, permission denial
followed by another turn, cancellation, stream closing, process cleanup, and
reuse of a store and handle created by real ACPX 0.19.1 without losing history or
creating a new physical session. It calls no model, reads no user transcripts
and uses only its temporary state. Node and Electron runs are recorded by the
integration owner alongside fresh runtime and packaging checks. This dependency
reuse does not admit unqualified application owner records or restore the removed
ownership migration.

Complete strict static checking of this extension is limited by missing type
declarations for upstream public SDK facades, including `acp-runtime-backend`, in
the published artifact. The source-wide strict attempt in this worktree also
exceeded the Node heap while traversing the upstream type graph; it is not
recorded as a successful strict check.
The SDK export/load and behavior tests provide direct runtime evidence; no
ambient declarations or broad casts are added to claim full static coverage.

The explicit `scripts/probe-ordinary-harness.mjs` acceptance probe uses a private
Gateway, locked adapter and real version-checked Claude executable against a
synthetic loopback model. It verifies the public create/send/history route,
prepared native MCP tool execution, exact whole-run settlement, cold resume,
Stop cleanup and producer retirement. Canonical role files and the project root
are separate, and a role edit is observed on the next restored turn. This probe
uses private synthetic authentication and does not contact public services.
The separate native-policy probes force unavailable native read/shell/patch
operations, verify prepared MCP calls, and reject ambient native tooling.

`scripts/probe-codex-gateway-runtime.mjs` exercises the same ordinary-session
Gateway path with Codex ACP 2.1.1 and `gpt-5.4`. The original ordinary-session
qualification used codex-cli 0.166.0-alpha.5.1; the independently checked
0.166.0-alpha.6 retains that scope and is the group-qualified CLI below.
The private Responses service checks the explicit provider credential, and the
probe verifies real Gateway MCP reads, public native history, exact whole-run
settlement, same-session cold resume with current role files, and Stop cleanup.
It supplies synthetic provider authentication and does not use the user's login.
The native version check runs in a separate temporary home, so CLI-created
version-probe files cannot contaminate the managed run home's initial policy.
These ordinary-session probes do not qualify collaboration or discussion.

The explicit `--team --restore-owner` modes separately exercise real OpenClaw
organizer preparation, scoped native sends, the external CLI's Gateway MCP read
and return message, exact run-producer proof and whole-run terminal receipts.
Both locked adapters passed this task round trip. The fixture substitutes only
product/profile metadata and atomic-binding preparation ports; the Main Team
coordinators, native policies, CLI, tools, history and lifecycle are real.
After a private Gateway restart, one public read-only `waitForActive` request
verifies the original SID/revision, an advanced owner generation, and no model
input replay. A separate Claude case then admits a new explicit human message
into the same member and verifies its current-run MCP read and native terminal.
Durable first-capture and retirement tests additionally reject an old logical
run ID after re-registration; recovery may retain such IDs across generations.
The group acceptance path additionally uses an owned OpenClaw member, Claude
Code 2.1.259 with `sonnet`, and codex-cli 0.166.0-alpha.6 with `gpt-5.4` in one
room. A borrowed OpenClaw source also participates. The probe uses the unmodified
production capability inventory and the real Main discussion coordinator; only
product/profile metadata is synthetic. Group qualification is specific to those
model/version tuples and does not upgrade the older Codex CLI's accepted uses.
The final Windows loopback acceptance on 2026-11-06 used Node 24.22.1 and the
locked native bundle SHA-256
`a228014fc1204c22b14beba897d27467f2d374ae40f1bcdd8caaff5d3d4ec63b`,
checked unchanged before and after the run. It passed:

- Two rounds and eight distinct exact member whole terminals and native public
  mirrors. Gateway reads, canonical role/group context and canonical MEMORY
  exclusion were checked for owned members. The borrowed source's fixture
  returned text directly, so those checks did not cover it. The one original-source
  summary additionally required an
  exact successful whole terminal and a settled Required summary receipt with
  `completed` outcome and cleanup, independently of delivery status.
- Both real external CLIs held after their Gateway reads, then Stop with exact
  cancelled terminals, settled cleanup and inactive run producers.
- Active bare-group input rejection by the Team input gate and disabled-owner
  input rejection by the Required input gate. ACKed inputs reached exact failed
  whole terminals without any model request. Later turns excluded the rejected
  raw inputs from both native hook context and external history deltas.
- Cold Gateway restart preserving the original native SID, revision, fixed
  route, root and permissions, advancing the owner generation without a model
  input replay, then another explicit two-round group turn with the same checks.
- A source `read` denial at the actual inner native MCP target, no successful
  file result, exact whole settlement and Required cleanup settlement.

Only product/profile metadata ports are synthetic; the Main coordinators,
published native policies, real CLIs, MCP grants, native history and lifecycle
are production paths. These checks do not cover cancellation before native
execution identity is known; focused tests require that case to remain unknown
with cleanup unproven. The locked native artifact can log a terminal session
metadata write warning after a successful source summary. Summary acceptance
therefore checks the independent exact whole outcome and Required receipt;
delivery status or the warning alone cannot establish an execution outcome.

Claude's fixed SDK title suppresses the locked adapter's idle title helper
through persisted custom-title metadata. Normal new/load/resume acceptance
observed no auxiliary model request. The adapter can still request a title if
reading that metadata fails; the title setting is not a universal RPC admission
fence and does not replace tool or MCP isolation.

The alpha.6 policy probe executed prepared MCP calls, rejected native patch and
shell canaries, resumed the same physical session with a fresh grant, and checked
12 native tool inventories with a synthetic provider environment credential.
Its locally generated app-server schema still exposes execution environments on
thread creation and every turn, while resume restores metadata without that
field. The proxy keeps its existing empty-environment enforcement and closed
method/config allowlists; no new execution method was admitted for this CLI.

The 2026-11-10 Windows qualification used the actual codex-cli
0.167.0-alpha.3.2, Codex ACP 2.1.1, policy version 1 and `gpt-5.4`, with Node
24.22.1 and OpenClaw v2026.10.7. The frozen native bundle SHA-256 was
`42733290610681d270148c1998d6709bcab81246e136fd851524093957cb7766`,
verified unchanged before and after the probes. The CLI-generated schema review
kept the existing closed method/config policy; the new `thread/guardianReview`
method and audio input remain denied. This exact CLI passed:

- Prepared MCP calls, native shell/patch denial, twelve actual tool inventories,
  same-physical-session resume with a fresh MCP grant, and process cleanup.
- Ordinary authenticated Gateway reads/history, canonical role refresh, and a
  held Stop with an exact aborted whole and retired producer.
- A three-member collaboration with OpenClaw source A, owned OpenClaw B and
  Codex: six actual deliveries including B-to-Codex relay, three worker runs,
  real reads by all three actors, exact whole outcomes/native history, sealed
  source results, released Required source admission and cleanup.
- A separate fresh three-member group: two rounds and six exact participant
  runs, real reads and canonical role/group/MEMORY checks for all three actors,
  six public native mirrors, and one separate source summary with an exact
  successful whole and settled Required cleanup. Successful process cleanup
  preceded the final acceptance output.

The new group canary exposed the borrowed source's direct-context bootstrap.
The Team fix changes only that participant's native ChatType to group, preserving
its source identity, webchat transport and tool policy. The independent summary
remains direct. The pre-fix failure required shutdown fallback after a graceful
shutdown timeout; it is not counted as a successful Stop/cleanup test.
The positive post-fix group completed normal cleanup. Both three-member probes
use `--codex --team --three-member-team`; the independent group also adds
`--group --group-only`. Models are controlled loopback responses and product,
profile and atomic-binding preparation ports are fixtures; CLI, Gateway,
coordinators, tools, native history and execution receipts are real. This new
qualification does not cover autonomous model teamwork, full UI acceptance,
group Stop/cold restart on this CLI, or all private-memory tool behavior.
The final ACPX suite passed 39 files / 215 tests; Team passed 83 files / 1,288
tests, its strict SDK check and independent build.

The 2026-11-12 Windows qualification used codex-cli 0.167.0-alpha.4.1,
Codex ACP 2.1.1, policy version 1 and `gpt-5.4` on OpenClaw v2026.10.7
with Node 24.22.1. The frozen Gateway bundle SHA-256 was
`b665f9c7462cb8cb0058fcfe43a7dae1e5f77fbc1bdf9b4bc0682c9f12ab18de`.
The generated thread, turn and MCP inventory schemas retained their previous
shapes. The closed method policy rejects the new `modelProvider/list` and
`modelProvider/config/write` requests. The intrinsic probe checked twelve
actual tool inventories, prepared MCP execution, native shell and patch denial,
same-session resume with a fresh grant, and process cleanup. The ordinary
Gateway probe also verified exact whole settlement, native history, role refresh
and a held Stop with an exact aborted whole and retired producer.

Separate collaboration and group probes ran two OpenClaw assistants, Claude
Code 2.1.259 with `sonnet`, and Codex. Collaboration checked six deliveries,
three worker runs, Gateway reads by all four members, return messages in native
history, exact whole outcomes and Required source cleanup. Group discussion
checked two rounds, eight exact participant runs, public native mirrors,
canonical roles and canonical MEMORY exclusion, a single source summary, and
settled cleanup. Both used real CLIs and Gateway execution with controlled
loopback model responses and fixture product/profile ports. Collaboration also
used a fixture for atomic execution binding preparation.

Native input-gate tests cover block, thrown/invalid decisions and failed native
disposition writes. Blocked raw input is excluded from both later hook messages
and actual ACP turn deltas by its exact native admission reference. A durable
pending identity fence precedes admission; a missing disposition after failure
refuses continuation across a new store instance, including after restart.
This store retains no transcript or user text and never authorizes a turn.

Real-agent login/expired credentials, actual delegated model work, MCP tools,
permissions, long tasks, cancellation and application exit still require manual
acceptance from the final packaged runtime on each supported platform, including
Chinese/space-containing install paths. Synthetic process success does not
establish the execution/cleanup guarantees of an arbitrary external executor.
