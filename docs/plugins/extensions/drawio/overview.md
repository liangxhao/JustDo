# draw.io MCP App

The optional, default-enabled draw.io plugin owns its MCP tool, editor UI,
bundled assets and build tooling. It uses the standard MCP Apps protocol.
Standard rendering and exports use the generic host;
authenticated plugin RPCs provide current-canvas editing and native history recovery.

## Layout

| Path                                                | Responsibility                                                                        |
| --------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `index.ts`, `openclaw.plugin.json`, `package.json`  | Thin native registration and declarative MCP server                                   |
| `server.mjs`, `editor-resource.mjs`                 | XML tool and shared immutable editor UI resources                                     |
| `restore.ts`, `restore-result.ts`, `contracts.ts`   | Authenticated recovery of an existing native diagram result                           |
| `editing.ts`, `canvas-state.ts`, `update-result.ts` | Exact-run current-canvas routing, application receipts and confirmed result selection |
| `browser/current-canvas.ts`                         | Browser-only standard AppBridge adapter and navigation cleanup                        |
| `browser/mcp-app-adapter.ts`                        | Optional desktop integration for prepared sends, view admission and history references |
| `skills/drawio-diagrams/SKILL.md`                   | Native, on-demand drawing guidance and MCP tool discovery                             |
| `app.ts`, `app.css`, `editor-bridge.js`             | Standard App UI and local editor integration                                          |
| `upstream.json`                                     | Pinned editor source and archive integrity                                            |
| `licenses/`                                         | Pinned third-party notices omitted from published dependency packages                 |
| `scripts/prepare.cjs`                               | Asset preparation, bundling and integrity verification                                |
| `tests/`                                            | Plugin unit tests and diagram fixture                                                 |
| `assets/`                                           | Generated, ignored runtime bundles, editor resources and licenses                     |

The distributed plugin includes editor resources, layouts, workers, WASM,
formulas, shapes and notices. Upstream Java-server `WEB-INF/` and `META-INF/`
directories and source maps are excluded from the bundle.

MCP tool and resource discovery completes without loading the editor assets or
starting the loopback listener. The first read of the editor UI resource starts
the listener and loads the immutable shell. Concurrent reads share preparation,
and disconnect closes resources even if preparation is still in progress.

The asset service checks OS-assigned loopback ports against Chromium/WHATWG
restrictions before publishing a resource origin or CSP. A rejected port (such
as 6000) is closed before another allocation, with at most 32 attempts. Failure
is explicit; browser restrictions are never disabled. `tests/ports.test.ts`
covers allocation and cleanup.

The manifest declares the plugin's native skill directory. Its short description
makes drawing requests discoverable without naming draw.io; the detailed guide
is loaded on demand and tells the model to search the actual MCP catalog before
calling the returned drawing tool. It does not change tool policy, force a tool
choice, inject a host prompt, or add a runtime patch. The independent plugin tool
`drawio_diagram` reads/updates an already prepared canvas; creation still uses MCP.
Disabling the plugin removes its skill from native discovery.

For enabled installations, the declared `drawio_diagram` tool brings its factory
and authenticated editor RPCs into the Gateway startup registry even with
`activation.onStartup: false`. Native Gateway dispatch and session SDK modules
load during the first authorized canvas request. Transcript SDK loading waits
for a current-diagram or recovery request. The packaged registration entry
loads a separate XML validator module on the first prepare, applied
acknowledgment, or diagram update that needs validation. After each deferred
step the caller rechecks its existing native authority before use.
The workspace file RPC registers with the plugin and loads its implementation on
demand. It checks the current native session, local workspace, and registered
Draw.io MCP owner before sharing the authorized download with the file view.

The App-only `open_editor` tool advertises a global entrypoint under
`_meta['openai/ui'].entrypoints`. It opens an empty graph through native App
discovery and launch, using the same bundled UI resource as `create_diagram`.
It requires no model request and stays out of the model tool catalog.
The server and tools advertise an inline SVG through native MCP `icons` metadata
for the sidebar homepage. The host does not map plugin names to bundled icons.

The App-only `open_file` declaration advertises `.drawio` to the desktop file
catalog. `mcp-app-files.open.drawio` returns a native `open_editor` view and opts
into host-managed reads for the selected workspace file. Draw.io sets a 25 MiB
open budget. Its App reads the advertised `ui/read-opened-file` capability in
binary windows, validates the complete UTF-8 document, and loads the editor.
Files can contain compressed mxfile diagrams and must be valid XML without DTDs.
Saving uses the native Save dialog and the host's export budget. AI-generated XML
and AI canvas snapshots have a separate 1 MiB budget.

Recovery reads the latest confirmed plugin update, or the exact original child result
from the current visible native transcript through public SDK accessors, then
creates a fresh native preview using `prepareHarnessNativeMcpAppPreview`. It
never reruns the tool, imports private OpenClaw modules, accepts restore XML from Renderer or
reinstates tool grants. Local unsaved edits are not a durable transcript.

## Host boundary

The App optionally declares `experimental['ui/shared-header'] = { version: 1 }`.
When the same host-context key supplies `{ height, left, right }` in pixels, only
the top toolbar hides its duplicate title and reserves the host-owned areas.
Save/export buttons stay in the original iframe and use the existing SDK paths;
the editor canvas keeps its full width. A null or missing layout restores the
complete standalone toolbar. This presentation extension grants no permissions
and requires no knowledge of host tabs, menus or display locations.

The App exposes a read-only standard App tool with
`_meta['workspace/prepare-context'] = true` for hosts that advertise native context
updates. The desktop current-canvas host instead admits the exact native view and
its server-issued origin before mounting the iframe, then disables that legacy
context capability. Each send reads a fresh snapshot through the independently
authenticated canvas route. Model switching leaves the editor and undo stack
intact without reinstating old native App grants. The plugin service owns the
immutable editor resources and matching native sandbox/CSP independently of the
model's MCP runtime. Homepage adoption neither relaunches the editor nor copies
XML into product storage.

Current-canvas editing uses two browser tools over standard AppBridge: snapshot
commits active text and exports all pages; apply checks the content stamp and
editor generation before one undoable `replaceFileData` transaction. The host
registers immutable native identity and routes an exact prepared send through
`drawio.chat.send`. The v2 plugin tool consumes trusted native invocation metadata,
and only an exact editor ACK yields a successful native tool result. Switching
chats cancels unfinished send preparations while an already frozen run retains
its original editor and authenticated next/ACK route. General App interactions
remain paused. Navigation-only inline editors are released after an exact
whole-run terminal with `executionSettled: true`; unknown runs remain retained
until explicit close or owner disposal. Unknown dispatches are never replayed.
Recovery grants no original MCP tools.
There is no new document database or user-facing version history.

Unchanged XML and editor generation reuse their existing stamp within the bounded
snapshot cache; a new result clears that cache. XML or generation changes always
produce a new stamp, including undo back to identical XML. A stale submitted stamp
is rejected before dispatch and allows a fresh read of the current run's prepared
snapshot followed by a regenerated candidate. Real manual-edit conflicts and
unknown application results remain non-replayable; never just replace the stamp
on rejected XML.

Confirmed updates also emit a bounded `drawio.diagram-reference.v1` text record
so native history can retain the title, original content source and exact call
association when custom details are filtered. Full XML remains in the existing
receipt/storage path. The plugin's browser adapter maps the receipt to a generic
App reference. Pinning keeps the original frame and permissions.

The host owns generic MCP App discovery, rendering, file downloads and native
Save dialogs. The drawing tools, editor UI, authenticated RPC adaptation and
offline asset build belong to the plugin. The enhanced browser adapter is
discovered from bundled sources at desktop build time. Runtime installation of
the standard MCP App is a separate path. Loading the enhanced adapter from an
independent install remains a host integration requirement.

## Design and validation

- [Offline editor, resources and host integration](offline-editor.md)
- [Current-canvas editing, identity and recovery](current-canvas.md)
