# ACPX runtime

This directory vendors the OpenClaw `@openclaw/acpx` extension from the
`v2026.10.7` source tree (commit
`157d8c2bc3ea2fa183afdc11088e69690bf8e64e`). It is compiled and packaged with the desktop application,
which does not download the plugin at runtime.

OpenClaw remains responsible for ACP task scheduling, durable task state,
session recovery, and delivery. This extension owns the ACP transport,
adapter processes, isolated adapter state, and permission mediation.

## Local customizations

- Startup probing is disabled by default so an unavailable optional adapter
  does not mark the entire ACP backend unhealthy.
- Gateway startup loads the registration entry for the ACP backend, diagnostic RPC,
  and Pi session catalog. The locked Gateway resolves these capabilities from its
  active registry, so their descriptors are available on the first request.
  The packaged entry imports separate runtime modules only when an ACP operation,
  explicit diagnostic, or Pi catalog operation needs them. Diagnostic errors use
  the native redactor before the RPC replies.
- Standalone ACP progress registers its event observer at startup. The native
  history writer and its session-store dependencies load when an owned ACP run
  closes with eligible terminal tool observations.
- Runtime chunks locate bundled adapters and the stdio tool bridge from the ACPX
  plugin root. Assembly compiles the Claude and Codex policy workers separately
  and preserves dependency package layout for native resources such as the
  Windows filesystem security bridge.
- The product catalog selects which protocol adapters are shipped. Agent executables
  are supplied by the user and are never bundled. Adapter commands are
  build-time definitions and are never accepted from desktop settings.

The installed application never downloads adapters or agents. Assembly removes the
Codex and Claude platform-binary packages pulled in by adapter dependencies, while
retaining protocol adapters, SDK JavaScript and required native runtime services.
The generated wrappers resolve local `codex`/`claude` commands from PATH (or
`CODEX_PATH`/`CLAUDE_CODE_EXECUTABLE`, including the plugin `claudeExecutable`
setting) at launch. Missing commands fail connection tests with an installation
diagnostic; they do not trigger a package runner or a bundled-agent fallback.
The bundled `acp-router` skill follows the currently enabled product catalog and
native tool schema. It does not advertise upstream Codex app-server commands or
unconfigured acpx aliases, install packages, change global agent overrides, or
restart the Gateway as repair. An unknown send retains its native identity for
status reconciliation. Direct CLI control requires an explicit request and an
existing capability with the same command, authentication, permissions and
lifecycle ownership; it is never an availability fallback.
Assembly removes agent platform packages at every nested `node_modules` boundary;
packaging rejects their reintroduction at any depth. Dependency-directory links
are rejected rather than followed outside the assembled tree.

On Windows, Claude can use native executables, direct `.js`/`.mjs`/`.cjs` entries,
or npm/pnpm/Yarn Node forwarding `.cmd` shims. The wrapper reads the shim's actual
local entry, including nested shims, and retains literal fixed CLI arguments.
It never sends the path or SDK arguments through a command shell. Fixed arguments
use a generated main-module bridge in the same CLI process, preserving streams,
exit status and the SDK's direct Stop target.
Dynamic or ambiguous shims, business batch scripts and Node interpreter switches
are rejected with a diagnostic asking for the actual JS or executable path.
Configure that path through `CLAUDE_CODE_EXECUTABLE` or `claudeExecutable`;
custom interpreter/adapter behavior belongs in an explicit build-time adapter.

External agents start disabled with read-only permissions. Disabling an agent
in settings prevents execution while preserving its packaged files.

## Compatibility

- Plugin id: `acpx`
- Source baseline: OpenClaw `v2026.10.7`
- Local package version: `2026.10.7-local.1`
- Minimum plugin API: `2026.10.7`

The desktop adapter retains its product-specific source fork. It uses acpx
0.19.5, Claude ACP 0.85.1 and Codex ACP 2.1.1. OpenClaw 10.7 itself selects
acpx 0.19.4; 0.19.5 is an independently evaluated, exact product dependency pin.
The managed external-agent catalog still owns installation, admission and
diagnostics. Ordinary-session harnesses use explicit runtime/provider identities;
they do not replace an assistant ID with an ACP target or spawn a subagent.
The read-only `acpx.agentRuntimes.list` inventory reports registration separately
from verified use cases and permission modes. `acpx.agentRuntimes.models` reads
the current catalog for one runtime, starting an isolated native status probe
on request when the catalog is cold. Overlapping requests share the probe for
the same runtime, backend and configuration. A stalled session handshake is
bounded by the picker request budget. Cleanup shuts down the isolated client
before the next probe. Catalog discovery keeps its single temporary record
in memory until shutdown. Conversation records retain their usual storage.
After isolated shutdown, native exit or spawn-failure evidence releases only
the matching launch's process lease, even when no session handle was available.
The catalog returns exact model IDs
and native names even when the current native model is the `default` alias.
Picker requests preserve the existing verification state.
`resolve` checks the versioned native policy and model catalog before a session
can be prepared. For an exact model,
`reuseVerifiedModelFor` allows reuse only when that model already qualifies for
the requested use case under the current backend and configuration. After discovery and
transport cleanup complete, Gateway catalog and harness registrations can read
the verified models for the active ACPX backend and matching configuration.
Each harness declares its catalog provider so OpenClaw can refresh it by provider.
The observation is in memory and expires with its owner. `describeRun` requires
an exact runtime, session key, native session ID and run ID. Run ownership stays
with the registration that started the run.

OpenCode, DeepSeek Harness and Hermes use the installed native ACP implementation
through a shared isolated launch path. Each target supplies its versioned tool
policy and projected provider route. The common launcher owns the native home,
working directory, constrained child environment and process lease. The desktop
does not install the native CLIs or their language runtimes.

The retained generation/reset integration keeps the managed state directory and external-agent
catalog while adopting the upstream generation, reset, native permission,
process lifecycle, cleanup and Windows bridge contracts. The managed ordinary
harness adds an independent per-run transport and prepared Gateway MCP tools;
workspace-state-directory adoption remains excluded. Generated wrappers
recheck captured bundled adapter paths before launch and fail with the managed
rebuild diagnostic when missing; they never download a replacement at runtime.
Host discovery uses the prepared launcher, and connection probes use its wrapper
directory. Empty history reads retire unused generations; admitted handles retain
their reset fences. One-shot recovery restores only the exact unused resumable
record and never reuses a previous Gateway's process lease.

The managed registry also rejects an absent adapter command before ACPX can
select a package runner. Disabled catalog agents retain explicit diagnostic
wrappers. Startup probing stays disabled by default. The connection timeout
limits startup and control operations; native run policy owns task duration.
Stopping joins session and diagnostic cleanup, and a failed cleanup prevents a
replacement owner from being activated in that service instance.

See [UPSTREAM.md](../../../../plugins/extensions/acpx/UPSTREAM.md) for the three-way source comparison, retained
customizations, automated checks and remaining real-agent acceptance work.

## Adapter contract

See [adapter execution, permissions, MCP and host integration](adapters.md)
for the package-owned protocol and acceptance requirements.
