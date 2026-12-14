# Isolated shared-profile background browser verification

Run `node scripts/test/browser/verify-background-browser.cjs` from the repository root.
An explicit `--dependencies-root <checkout>` can reuse another checkout's already
installed Electron (matching `package.json`) and esbuild without installing or
rebuilding it.

Run `node scripts/test/browser/verify-background-browser.cjs --sidebar-tabs` to verify
retained sidebar pages separately, with the same bounded process deadline. This
phase bundles the production Main bridge/input implementation and the production
Renderer `browserPanelFocus` helper, then uses two real sandboxed webviews behind
a synthetic discussion X. It checks that opening pages, hover/click, typing,
character and Enter keys, drag and nonblank screenshots preserve the user's
selected Tab and input focus. Starting work while B already has keyboard focus
must withdraw that stale guest focus before acknowledging the operation lock,
while keeping B selected. A concurrent B/C input case verifies independent
form submissions, including select-all, caret movement and Backspace editing;
selecting B and then operating, focusing, right-clicking and
closing C must preserve B. Native key and context-menu callbacks must retain the
exact guest's automation lease. Sidebar tools must not send CDP Input commands.

New guests register on `did-attach` and `did-start-loading` as well as `dom-ready`,
matching the production panel's early registration. Each initial `open` must return
the requested loopback page, rather than prematurely returning `about:blank` when
the bootstrap document finishes. This exercises two concurrent creations through
the production Main readiness barrier without a second navigation tool call.

Native input dispatch does not acknowledge completion of the page's DOM event
handler. The hover check observes the effect of its single dispatch with the
existing bounded read-only wait; `hoverDelivery` records immediate and observed
counts plus elapsed time. It does not replay input or extend the process deadline.

Only the fixture owner's root document uses focus emulation to model an already
active user interface while all OS windows remain hidden and unfocused. Agent
guests do not use focus emulation, replacement input transports, forced window
activation or fixed focus-restoration targets. The tool ingress and sidebar
composition are synthetic; the production focus helper and Main input operate
unchanged. Renderer component tests cover composition and mounting. This phase
does not claim real Gateway/React/OS-hardware end-to-end coverage or verify
switching the active desktop application.

The opt-in runner builds the production background host, CDP input transport,
actions, shared session policy, `BrowserAgentBridge` and
`EmbeddedBrowserGatewayBridge`. It launches one hidden Electron process against
a synthetic loopback website. It creates no Gateway, opens no user profile and
reads no transcript. All browser profiles are fresh fixture profiles.
Reports, screenshots and a synthetic workspace containing Chinese and spaces
stay under `.agent-tasks/browser-artifacts/`. Home, app-data, session-data, cache
and temporary files use a fresh short `build/bgp-*` root so Chromium's
service-worker LevelDB paths fit Windows limits. Generated bundles stay under
`build/`. The report lists actual native paths and environment roots.

This fixture is deliberately not named `*.test.*`, so ordinary Vitest/Node test
discovery does not launch Electron. Every browser operation has a bounded wait,
and the child process has a final deadline. A failure writes `report.json` and
exits nonzero; it never replaces a failed operation with a mock or retries input.
Read-only upload diagnostics run only after a failed actual request, retain that
failure, and never retry the upload or substitute a successful response.

The original host/input checks cover actual Chinese/emoji input and submission,
selection and editing keys, coordinate and element clicks, double click, hover,
pointer dragging, cancellation releases, chooser interception with explicit
fixture upload, popup denial and exact page ownership. They use the actual
production offscreen host. CDP viewport, full-page and element-clip screenshots,
and Electron `capturePage` with `stayHidden`/`stayAwake`, must produce real
nonblank images. All native windows must remain hidden and unfocused throughout.
The direct input check installs CDP chooser interception itself; the later Main
path independently exercises the production upload authorization and arming.
The foreground pending-upload fixture also registers a real webview through the
production IPC boundary, clicks a dynamic upload control before providing files,
then reads a snapshot, waits and fills the retained chooser exactly once. It
checks the page's click/change counts, retained interaction lease, batch stop and
source cancellation. This verifies intercepted selection requests; it does not
claim to automate an already-visible Windows system dialog.

The shared-profile checks create a real foreground `<webview>` inside a hidden,
sandboxed carrier. Its isolated `embedded` partition is exactly the partition
used by ordinary and cron headless pages. The synthetic website authenticates
with a server-set HttpOnly cookie plus localStorage and IndexedDB. The fixture
never copies cookies or storage. It verifies that already-open ordinary and cron
pages see foreground login, logout and relogin on their next real Main request,
and that a background authentication update is immediately visible in the
webview. The imported and a synthetic named profile have separate native
Sessions and independent authentication data. Named-profile metadata is written
through the production helper inside the fresh isolated userData; there is no
Chrome import or user-profile discovery.

Sharing a profile has normal new-tab semantics: cookies, localStorage,
IndexedDB, CacheStorage and service workers belong to the profile;
sessionStorage and page memory belong to each page. Closing or cancelling a run
revokes its Main authority and destroys its own page. It does not clear shared
workers, clear storage or close the profile's connections. The fixture confirms
that the foreground worker, cached response and existing EventSource connection
survive releasing one or all background runs, and that a sibling background task
continues. A later cron page uses the same live profile with fresh page state.
The report distinguishes unexpected connection closes during these checks from
the expected close when the fixture finally destroys its foreground carrier.
There is deliberately no assertion of zero profile workers, no cold worker
retirement check and no promise that closing a page cancels site-owned shared
worker effects. Explicit profile-data cleanup remains a separate application
operation.

Shared Session handlers come only from the production
`ensureBrowserSessionPolicy`/`configureBrowserSessionUi` APIs. The fixture
supplies explicit synthetic UI delegates: permission requests are recorded and
denied, and foreground downloads save to fixed fixture paths without dialogs.
Only the exact real webview is admitted by the UI ownership predicate. The
checks require these delegates to remain usable before, during and after
background tasks, while background permission prompts are denied without
reaching UI and an unclaimed background download is cancelled. The fixture never
replaces Electron's Session handlers with its own handlers.

`main-path.cjs` sends explicitly synthetic
`plugin.embedded-browser.requested` events with top-level native-run identity,
`toolCallId` and filesystem policy. The real Main controller prepares the scope
and calls the real browser bridge, host, actions and snapshot/screenshot
implementations. Desktop-session and scheduled-task lookup and outbound resolve
transport are synthetic stubs. This verifies the Main execution path; it does
not claim actual Gateway authentication, model execution, plugin hooks, or a
real scheduled-job launch.

The Main checks also cover ordinary visible defaults and explicit headless mode,
cron omission forcing headless mode, DOM input/snapshots, model-facing viewport,
full-page and element images, workspace-only uploads and external-path denial,
actual PDF and click-triggered download files, direct URL download of an inline
PNG using the profile's HttpOnly login cookie without navigation or a save dialog,
prearmed download of a delayed POST-generated Blob export with exactly one click
and one generation request, and actual HTML MIME reporting for a `.jpg` filename.
Automatic-click downloads expose their terminal receipt in model-visible text.
Other checks cover exact-call cancellation, no late
resolve, armed upload/dialog cleanup, released-run rejection and older-release
fencing. The local-document negative case seeds a synthetic file page directly
in the test guest before the actual Main request refuses to read it. A delayed
page timer races release, while an observation-only wrapper forwards all native
CDP commands and records any late privileged upload/dialog effects. Renderer
interaction ACK is required and every attempted Renderer send throws. All
headless requests must complete without Renderer participation. Reports retain
observed versions, identities, scopes, image dimensions and artifact paths,
without persisting base64 tool results.

## Native cron browser probe

Run the probe with the bundled Node executable from the prepared runtime.

```powershell
& '<runtime>/node-runtime/node.exe' scripts/test/browser/verify-browser-cron.cjs --runtime-dir '<runtime>'
```

The default scenario, `timer-embedded`, tests the native timer with the embedded
browser enabled. Pass `--scenario timer-explicit-chrome` to test an explicit
Chrome request with the embedded preference enabled, `--scenario manual-default-chrome`
to test native `cron.run` with the embedded preference disabled, or
`--scenario manual-embedded` to test the manual embedded route.

The probe verifies the frozen runtime's version, target, prepared artifact and
current patch-set hashes. It compiles the current Main and browser plugin
sources separately. The runtime, job store, provider and browser profiles
are isolated. Chrome cases use an extra minimized Chrome instance with a
fresh profile and the bundled Chrome DevTools MCP. The model and test website
use loopback endpoints. The synthetic provider sends real browser tool calls
and checks the page marker and screenshot in subsequent model requests.

Main consumes the authenticated native tool events, reads the job through
`cron.get`, and runs the production adapter. Embedded cases require a hidden
Electron page. Chrome cases require the same task-owned Chrome tab to handle
open, text and screenshot, with only that task tab visible to the browser tool.
The probe verifies the exact native execution and its settled release, the
persistent job-run receipt and process cleanup. Test state stays under
`build/bnc-*`. Redacted summaries and screenshots go under
`.agent-tasks/browser-artifacts/native-cron-*`.

The report separates frozen runtime and current source proof. The provider is
a deterministic protocol fixture. The probe covers the locked Gateway and
current Main with the Chrome CDP transport. The extension uses separate
tests, and installed-app, company model and SSO validation remain separate.

## Real native model-retry probe

Run the opt-in retry probe with a prepared runtime and its bundled Node:

```powershell
& '<runtime>/node-runtime/node.exe' scripts/test/browser/verify-browser-retry.cjs --runtime-dir '<runtime>'
```

The probe verifies the selected frozen runtime and creates a fresh `build/brp-*`
home, configuration, device identity, state, cache and workspace. It compiles the
current embedded-browser plugin and the actual `EmbeddedBrowserGatewayBridge`.
An authenticated Gateway connection starts one ordinary desktop conversation.
The loopback model emits a browser `open`, returns one HTTP 503 after receiving
its successful tool result, then emits `status` after the native same-model
retry. The real Main adapter handles plugin events and resolves native requests;
only its browser `execute` port supplies a synthetic page result. No Electron
browser, company endpoint, existing Gateway, user profile or transcript file is
opened. This checks execution authorization across retry rather than browser
rendering or SSO.

The report requires the native retry log, old-effect revocation after the 503,
both browser calls reaching the plugin and Main adapter with the same exact
native run identity, a successful status result reaching the next model request,
and an exact successful `executionSettled:true` terminal. The report and isolated
native fixture files remain under `build/`; the report excludes the ephemeral
Gateway token. A forced Gateway exit fails verification. The frozen artifact
and independently compiled current plugin/Main code are recorded separately;
`strictCurrentSourceProof:false` does not claim a freshly rebuilt whole installer.

For a before/after comparison, `--source-root <baseline-source>` can select a
saved source tree containing `plugins/extensions/embedded-browser/` and
`src/main/browser/embeddedBrowserGatewayBridge.ts`. It changes only those two
compiled probe inputs; the selected frozen native runtime remains read-only.
