# App Plugin SDK v1

This package defines the public contract between a trusted app companion and its application host. Native, Electron Main, and React code are built as independent artifacts through public SDK contracts.

SDK 1.5 adds the optional `displayText(source, context)` message/history presentation
hook. It runs on decoded visible user text, before the generic native selection
quote projection. `context.language` is the current host language, read for each
display call; a locale change invalidates existing display templates. The context
is plain readonly data, not a retained host, business epoch or translation service.
Existing `text(source)` keeps its transport-cleanup role before normalization and
draft restoration. Keep display labels out of that hook so framed payload lengths,
editable references and submitted text remain exact. Plugins requiring this API
must declare `@app-plugin/sdk` with a minimum version that includes it.

For a step-by-step tutorial and a complete minimal example, start with the [app plugin development guide](app-plugin-development/README.md).

## Opened workspace files

A local file editor can declare a `file` entrypoint and implement `mcp-app-files.open.<serverName>`.
Validate the caller, selected workspace path, and editor ownership as part of the
plugin's open RPC. Return the normal native launch receipt plus
`openedFile: { version: 1, maxBytes, lifecycleRevision, workspace }`. Set `maxBytes`
to the editor's total file budget. Take `lifecycleRevision`, `sessionRoot`,
`spawnedCwd`, `spawnedWorkspaceDir`, `worktreeId` (the native `worktree.id`) and
`sandboxMode` from the authorized native entry, using `null` for absent fields.
The desktop host uses the authenticated file-open connection and clicked path to
request the original file, then checks the native session, workspace, and file size
before mounting the view.

The view receives `experimental['ui/read-opened-file']` with `version`, `name`,
`byteLength`, and `maxChunkBytes`. Use the advertised version and limit to request
one `{ offset, length }` at a time through AppBridge. Each response contains a
`Uint8Array` in `bytes`. A viewer can read only the ranges it needs. An editor that
loads a complete document can assemble the bytes and validate the format before loading it.
If a download expires after returning bytes, the result is `{ error: 'reopen_required' }`.
Discard any incomplete assembly and ask the user to reopen the file. An unused grant
may be renewed on the first read after its deadline if the same session, workspace,
name and size still match. A completed local document can stay open without refreshing its grant.
Cancel outstanding work on editor teardown or replacement. A new file open obtains
its own download. The browser sees the name and bytes, with the download ticket retained by the host.

`@app-plugin/sdk/mcp-app` exports `MCP_APP_READ_OPENED_FILE`,
`McpAppOpenedFileCapability`, `McpAppOpenedFileRead`, `McpAppOpenedFileReadResult`, and
`McpAppOpenedFileReceipt`. This desktop capability is read-only. Use the existing
save interface for modified output. A view without the advertised capability should
surface an unavailable file if the plugin opened it as a file editor.

A trusted bundled adapter may declare `localExportOnDisconnect` when its loaded editor
can supply all export bytes without the Gateway. On a transient transport loss the
desktop may retain the existing editor for explicit Save As in its owning session.
The old view's native file, tool, and model-context operations are retired.

Trusted browser adapters can subscribe to `onPreparedRunActivity` on the canvas
host to start fallback status reads only while an exact prepared run is pending.
The activity signal follows the owning view and its native run settlement.

## Build and package

Use Node 24 as specified by the package metadata. React and ReactDOM are peer dependencies; a browser artifact uses the host's actual React instance.

An independent project installs compatible `@app-plugin/sdk`, `@app-plugin/build`, and its declared dependencies. Supply matching public OpenClaw declarations through `OPENCLAW_SDK_ROOT` or `--sdk-root` for native type checking:

```sh
app-plugin-build check --source ./example-plugin --sdk-root /prepared/openclaw/dist/plugin-sdk
app-plugin-build build --source ./example-plugin --out ./build/app-plugins
```

The builder resolves installed package exports and uses its public Tailwind preset; it does not read application source, host theme files, ancestor TypeScript aliases or sibling plugin implementations. Required running capabilities are separate from npm dependencies; successful compilation does not prove that an arbitrary native runtime supports managed execution.

Plugin business protocols and receipt schemas stay inside their owning package.

SDK 1.5 adds bounded transport waits to Main `requestGateway` and
`requestConnectedGateway`: pass `{ timeoutMs }` as the third argument. Check the
optional `gatewayRequestTimeoutMaxMs` host capability before relying on this
argument; older hosts must fail closed rather than silently use their default
wait. The host accepts one integer from 1 through 300,000 milliseconds, clones
the option and rejects additional transport controls. Omitting it preserves the
ordinary request timeout. A longer wait does not extend a native owner lease,
execution permission or source admission, and an unknown timeout never permits
replay. Keep reads and cancellation on their normal short path.

`@app-plugin/sdk/agent-execution` defines pure runtime/model selections and fixed
session preparation metadata. Shape parsing does not grant runtime or tool
authority. Hosts may expose `AppSessionStore.createSessionWithExecution` to atomically
create a new product subject from a fixed intent, and `getSessionExecutionBinding`
for read-only metadata inspection. Plugins must feature-detect these optional
ports. `prepareSession` accepts a required use case; execution still requires native
runtime qualification. Its optional `modelRef` pins the caller's frozen initial
model through native preparation; it must not be used to reinterpret an existing
member from a newer profile default. Execution also requires
exact session identity and current-run authorization. An
unknown preparation cannot authorize replay, and native-only discussion sessions
must stay in their owning plugin rather than creating product placeholder sessions.

For a new external session created with `requirePolicyOwner`, the owning plugin
can supply `execution.preparedModelRef` after resolving its selection through the
native runtime. The host atomically saves the exact reference with the original
selection. A runtime-default selection keeps its original intent and the resolved
model stays fixed. Before native creation the host checks current runtime
qualification and the assistant's published model catalog.

Hosts may expose the optional, read-only `AppSessionStore.listRuntimeAgents()`
port for enabled managed runtime candidates. `AppRuntimeAgent.runtimeTargetId`
identifies the external target separately from its protected product execution
identity. These are not editable assistant profiles, and `listAgents()` keeps
its existing profile-only meaning. Feature-detect this port; an older host has
no automatic runtime candidates. Each candidate starts with its runtime default,
which must resolve to an exact native model before native session creation or execution. The
candidate list is not a qualification receipt: the owning native runtime must
still verify the requested use case, permissions and current native identity.

For an owned external session that requires a native policy, set
`requirePolicyOwner: true` during atomic creation. The scoped host records the
actual plugin ID in immutable `requiredPolicyOwnerId` metadata; the caller cannot
select another owner. Before every product send the host requires an active
Runtime Services session-policy-owner receipt for that exact native key, SID and
revision. A bounded, read-only readiness barrier may await actual enrollment
after Gateway publication; it does not infer readiness from HELLO or retry input.
Missing, retired or mismatched ownership rejects the input without replaying it.
Preparing a native session is still allowed before enrollment;
the plugin must enroll its policy before exposing a ready member or sending any
native input. The receipt is a negative dispatch fence, not tool authorization.

The source package must include:

- `openclaw.plugin.json` and a single `package.json.openclaw.extensions` native entry.
- `app.plugin.json` with `manifestVersion: 1`, `apiVersion: 1`, the same `id` and `nativePluginId`, a version, Main/browser entry names, declared capabilities, commands, and slots.
- Optional `app.plugin.json.native` declares `{defaultEnabled, userToggleable}` for trusted bundled defaults. External packages cannot self-enable through metadata.
- `package.json.app.main` and `.browser` pointing to source entries.
- Explicit npm dependencies and a LICENSE. The complete package includes license files for actual bundled dependencies and strips install hooks and bundled npm dependency declarations.

The result `output/packages/<id>/<artifact-hash>/` is a complete local native install package with its `app/` companion, native single-file ESM entry, and skills. Install that directory through extension management. OpenClaw's official lifecycle owns the entire installation directory and Native installation, updates, removal and enablement. Explicit installation or update also authorizes the exact app artifact: after confirmed native success, the host checks the installed native identity and canonical path, validates the native binding and artifact hashes, retains immutable code, and records hash-bound trust within the same package operation. A native capability token or marketplace source does not replace these checks. No second app-code confirmation is needed after a successful managed install.

First installs keep Native execution disabled until explicitly enabled. Updates preserve the existing activation intent and compatible configuration, subject to native validation. Reloading Main/Browser alone does not require a Gateway restart; genuine native restart requirements use the existing convergence flow. Offline operations and required managed-data preparation retain the stopped lifecycle. Explicit private-data deletion uses the normal uninstall lifecycle and runs after confirmed removal and host teardown. The application stays open. See [Companion update lifecycle](#companion-update-lifecycle) for admission and failure boundaries. Unconfirmed installation or failed artifact validation cannot grant trust, and externally modified or previously unapproved code still requires explicit confirmation or re-import. Rebuilding only the plugin changes its artifact hash and does not require rebuilding the application. The supported native profile bundles business dependencies, allows literal public OpenClaw SDK imports, and rejects alternate code loaders. It is a format restriction, not a malicious-code sandbox.

## Main contract

Import types from `@app-plugin/sdk/main` and `@app-plugin/sdk/contracts`. Export a synchronous `register(host)` that returns commands and optional participants. `activate`, `onEnable`, and registration are synchronous; declare async work in commands, deletion preparation, or package mutation preflight. `activate` creates persistent metadata coordinators once; `onEnable` creates business listeners for the current epoch and returns their disposer.

The host provides an explicit session metadata/execution port, the real product SQLite transaction connection through a guarded facade, native state paths, bound Gateway requests, lifecycle receipts, and logging. Do not import host controllers or retain copies of their mutable state. A command and its manifest must declare the same identifier. Submission participants receive a bounded structured envelope whose plugin, mode, and epoch are chosen and rechecked by the host. Resource participants fence and expand deletion cohorts before asynchronous preparation. All participants must agree before any deletion begins.

Cleanup capability declarations and parameter predicates are explicit. Cleanup must not create sessions or send turns. Receipt listeners consume identity/status only. Protected resources are recorded with their owner and exact artifact hash. An old approved artifact may recover cleanup for journal-referenced resources, but receives no business commands or UI. Unknown or failed cleanup vetoes destructive deletion and package changes. Never replay an uncertain send, duplicate native transcripts, or infer settled execution from a chat final.

`resources.blocksWorkspaceChange(sessionId, cwd)` is an optional synchronous check for a product session's canonical target directory. Return `true` when the target conflicts with an existing resource binding. The host checks again immediately before saving. Keep the check read-only so retained resource owners can protect existing bindings while disabled.

Use `host.publishEvent(name, payload)` for transient bounded metadata and Browser `host.onEvent(name, listener)` to observe it. The host binds the active plugin ID, artifact hash and business epoch; stale or foreign events are ignored and subscriptions retire with their browser instance. Validate and project native events in the plugin before publication. These events do not create another transcript or configuration authority.

### Companion update lifecycle

Before a package mutation, the host withdraws the target Main/Browser epoch and
checks its current and retained cleanup owners. Busy, unknown or failed cleanup
can veto the operation. Native owns the directory transaction and runtime
application through its official management API. The host validates and loads
the installed companion only after confirmed native success.

Only confirmed successful native installation can grant trust to the exact
installed app artifact. The host retains it under an immutable hash, loads the
replacement module and initializes its schema. New `projectNativeConfig` and
`nativePolicy` contributions then use the existing configuration synchronization
flow. Main/Browser business becomes available only after a current authenticated
Native handshake; old epochs, bindings and callbacks cannot execute as the
replacement. Unrelated Main/Browser instances are not proactively retired.

Keep registration synchronous and place effects in declared schema, activation,
business or cleanup callbacks. Already prepared managed data is reused during
updates; creation, retention preparation or legacy migration still requires the
existing stopped-Gateway path. Native may require a real Gateway restart, and
the host honors that receipt without replaying the package operation. An unknown
sent operation stays fenced and is never retried or switched to CLI. Post-commit
trust, schema, configuration or handshake failure preserves the committed result
and required cleanup ownership rather than reviving old business code.

Normal uninstall cleans the plugin's native settings, list entries, install
record, owned slots and channel configuration through OpenClaw. Native may retain
a disabled marker, which does not establish installation. Uninstall preserves
unrelated configuration, product metadata, native history and private data by
default. Explicit private-data cleanup remains subject to ownership and retention
checks.

### Managed private data (SDK 1.2)

Declare `app.plugin.json.data: {"directory":"managed-v1"}` for private models,
downloads and caches. Main uses `host.getPluginDataDirectory()` during its current
business lifetime. Native imports `resolvePluginDataDirectory(stateDirectory,
pluginId)` from `@app-plugin/sdk/data`, supplying the public OpenClaw state root and
its own native ID. Both resolve the same host-prepared `plugin-data/<plugin-id>`
directory and verify its `.owner.json` receipt. The resolver never creates a
directory, migrates data or falls back to another path. Missing preparation is
unavailable; do not construct a substitute path.

The same `plugin-data/` root contains host-owned `.host/approvals.json` and
`.host/artifacts/`. The leading-dot name is outside the plugin ID namespace and
cannot be claimed or removed as private plugin data. Plugins keep using their
existing `plugin-data/<plugin-id>/` path; the host-owned subdirectory does not
change the SDK contract.

The optional declaration
`"migrateLegacyDirectory":{"requiredFiles":["selection.json"]}` claims only the
same plugin's former `<state>/<plugin-id>` directory. The host verifies the named
regular files and the entire tree, then renames it while Gateway is stopped.
Reserved state directories, links, hardlinks, unexpected ownership or two existing
data directories prevent migration. It never merges or overwrites directories.
Plugin code and required files remain plugin-owned; the host has no model-specific
layout or download logic.

Updating or disabling a plugin preserves this directory. Uninstalling preserves it
by default and offers an explicit option to delete eligible private data.
Only the receipt-owned managed directory participates; the host stops owned work,
verifies every selected owner's current files and requires successful native
uninstall evidence before cleanup. Size inspection does not grant removal
authority. Keep shared resources, user documents, product database records and
native history outside this directory.
`getNativeStateDirectory()` keeps its existing meaning and retention behavior.

SDK 1.3 adds `data.retention: "retain"` for plugin-owned execution safety records.
The host persists this policy in that directory's owner receipt and excludes the
whole directory from uninstall cleanup, including when the package is unavailable
or a later manifest omits the policy. Existing removable directories can be
strengthened to retained; retained data is never downgraded automatically. The
owner `dataId` and existing files remain unchanged when strengthening the policy.
Default removable directories keep the original three-field ownership record for
SDK 1.2 compatibility; only retained directories add `retention: "retain"`.
Native plugins that require retention pass `{retention: "retain"}` as the third
resolver argument, so a missing durable policy is unavailable. The Main port
enforces this condition automatically for a retained data declaration.

SDK 1.4 adds `host.getRetainedPluginDataDirectory()` for read-only metadata lookup
from current business or cleanup callbacks, including resource checks while the
plugin is disabled. Both the manifest and durable owner receipt must specify
`retention: "retain"`. The ordinary `getPluginDataDirectory()` remains limited to
the business lifetime. The retained lookup does not create directories or grant
write, execution or Gateway authority; open metadata stores read-only and preserve
their own identity checks. A retained filesystem policy does not keep a disposed
instance or an expired cleanup callback alive.

### Managed Python runtime (SDK 1.1)

`await host.getPythonRuntime()` returns the host-managed CPython descriptor published to the current Gateway, or `null`; reads require the current business lifetime and are rechecked after the asynchronous call. Native code imports `resolveHostPythonRuntime`, `assertHostPythonRuntimeCurrent`, and `createHostPythonEnvironment` from `@app-plugin/sdk/runtimes`. The host publishes the same bounded descriptor through the documented `APP_PLUGIN_PYTHON_RUNTIME` Gateway environment field, replacing inherited values. It contains the actual version, platform, architecture, canonical executable, standard-library search paths, and pinned core-file hashes. Missing or changed launch metadata stays unavailable until a normal Gateway restart republishes it. No PATH discovery, interpreter download or package installation occurs.

Resolve once for a request, check the plugin's required ABI/platform, and call `assertHostPythonRuntimeCurrent(runtime)` after asynchronous preparation, immediately before process launch, and before accepting its result. The SDK checks core-file hashes and retains file-identity fences on that descriptor. A missing, replaced or incompatible runtime is unavailable; do not fall back to a system interpreter. Descriptors express availability, never file or execution authorization, and stay in Native/Main rather than Browser events.

Use the existing authorized process API to launch `runtime.executable` with `-I -B` and plugin-owned runner resources. Pass `createHostPythonEnvironment()` as an explicit clean base (for example, OpenClaw `runCommandBuffered` with `baseEnv: {}` and `env` set to this result), then supply private temporary/cache directories as needed. An environment overlay alone retains inherited package paths. Windows embedded Python can still import `sitecustomize` through its `._pth` despite `-S`; the runner bootstrap must restrict `sys.path` to `runtime.standardLibraryPaths` plus its own verified dependency directory. Bundle ABI-matched dependencies in plugin-private resources, without changing host or user site-packages.

### Managed local resources

`onEnable(resources)` receives a fresh `AppResourceScope` for that business epoch. The host disposes the scope on withdrawal, failed enable, epoch replacement or retirement, including when the retained Main instance's `host.signal` stays alive for cleanup. Register local releases with `resources.defer`; an optional disposer returned by the hook is also collected. Resource helpers do not create or rebind invocation authority. Main release callbacks use the existing cleanup-only retirement path; host ports still enforce current ownership and epoch.

Browser `host.resources` follows the current Browser instance. Use `.child()` for each React effect and dispose that child on effect cleanup; retiring the plugin also retires its children. The public `@app-plugin/sdk/resources` entry exposes the same pure `createResourceScope({signal?, onError?})` helper for explicitly owned local scopes.

Scopes provide `defer`, `listen`, `setTimeout`, `setInterval`, `child`, `run` and `dispose`. Releases are idempotent and run in reverse order; one failure does not stop remaining cleanup. `run(operation, onResult?)` returns a local cancel function, passes a cooperative AbortSignal to the operation and suppresses results after retirement. It observes callback failures without replaying work. It cannot stop arbitrary JavaScript, revoke a completed side effect, grant host authority, or establish a Native execution outcome. Tasks must still check lifetime before effects and use the guarded host ports.

### Execution source presentation

Main registrations may implement `resolveExecutionSession(query)` to locate a delegated native run's display owner. `AppExecutionSessionQuery` contains its native key, session ID and available run, lifecycle revision and native producer identity. Return only a verified `ownerSessionId` and bounded label, or `pending: true` when a unique receipt is not yet available. The host adds plugin identity and epoch and rechecks the current instance and product session after the asynchronous resolver. Conflicting claims remain unavailable.

Call `host.executionSessionsChanged()` from current business callbacks when a receipt or relationship changes. This is a transient metadata notification; it does not start a Gateway, change the business epoch or replay an operation. Do not publish it from the read-only resolver itself. Disabling, replacing or uninstalling the plugin withdraws old display associations independently of ordinary metadata updates.

The pure `@app-plugin/sdk/execution-source` entry defines these source contracts and validates exact native bindings. Display ownership never transfers a parent session's tools, permissions, workspace or execution outcome to a child. Source resolution does not expose transcript content and does not replace Native invocation checks.

## Browser contract

Import `AppBrowserHost` from `@app-plugin/sdk/browser`; use `@app-plugin/sdk/browser-runtime`, `ui`, `rendering`, `presentation`, `interactions`, and `metadata` for the neutral browser ports and types. Export synchronous `register(host)` and register declared views, composer modes, translations, and metadata projections. Return a disposer and observe `host.signal` for pending tasks. Use the shared host React adapter supplied by the builder, not a separately bundled React runtime.

Current slots: `workspace.tab`, `plugin.settings`, `plugin.history`, `composer.mode`, `chat.action`, `session.summary`, `application.page`, `interactions.presentation`, `session.presentation`, `session.details`, and `messages.presentation`. Unknown or undeclared slots/commands are rejected. Use `host.application` for draft, file, navigation, and metadata operations. Native history remains a host-rendered mounted Gateway projection through `host.renderHistory`; plugins do not get the chat controller or a transcript cache.

Composer preparation returns `{ prompt, input? }`. The default mode uses the host’s owner/epoch envelope and Main submission participant. Set `AppComposerMode.promptOnly` for a mode that only prepares text. The host sends its `prompt` through ordinary chat. Use `allowQueue` to support the ordinary message queue and `ordinaryTurnOnly` to restrict the mode to ordinary turns. The host still verifies that the selected mode is current before sending either kind of input.

Keep background discovery in an `application.page` observer, independently of whether a summary or workspace tab is open. Publish `summaryAvailable` through `registerSessionPresentation` and call `interactionContextChanged` when that metadata changes; the host can then reveal the session summary once. The summary view only renders the entry. Use `openWorkspace` from the observer for plugin-specific first-discovery navigation, checking the current product session and plugin lifetime before opening.

Disabling a native plugin withdraws all its views, settings/history actions, translations, modes, and cached callbacks. Re-enabling creates a new epoch and does not reopen an old dialog. UI resources are served from immutable hash/epoch routes on the application's origin; Main entry and native binding files are not served to the browser.

## Tests and source relocation

Keep plugin business tests and native probes in the plugin's own `tests/` and `scripts/` directories.

Each companion can provide its own Vitest configuration and SDK-port fixtures. `@app-plugin/build/testing` installs a supplied public Browser runtime and returns a disposer; it supplies no private application behavior. Business tests run independently by default. Tests that intentionally exercise a real host receive its absolute directory through `APP_PLUGIN_HOST_ROOT`; they skip explicitly when no host was supplied and fail on an invalid supplied host. This test integration does not authorize production imports from host source. Declare and provide all SDK and npm dependencies before building in a separate repository. The host does not fall back to a sibling repository for missing plugins.

## Trust and limits

Main runs trusted code in the Electron process and browser modules run in the application page. The SDK guards lifetimes and accidental misuse; it does not isolate hostile JavaScript. Only SDK v1, the declared native single-file profile, and the current React 18 host adapter are supported. A new host primitive may require an SDK change. Main/Browser modules load from immutable hash paths; Native runtime application and genuine restart requirements belong to OpenClaw's official lifecycle. This contract does not claim production installer certification or successful validation on every platform.

[返回 SDK 文档索引](README.md)
