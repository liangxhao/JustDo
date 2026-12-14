# AGENTS.md

Guidance for coding agents in this repository. Keep global rules here; read the
relevant documents below before changing a domain. Application design belongs in
`docs/architecture/` and `docs/features/`, not in this file. Detailed plugin
documentation belongs in `docs/plugins/`, grouped by category and plugin name. Keep plugin
source directories limited to concise README introductions and source assets.

## Project and Commands

JustDo is a local-first Electron + React desktop assistant backed by OpenClaw
Gateway and SQLite. Use npm and Node 24 (`.nvmrc`); `package.json` is authoritative
for versions, engine constraints, scripts and the development server port.

```bash
nvm use 24
npm install
npm run dev                    # Vite only
npm run electron:dev           # Compile Main and launch Electron
npm run electron:dev:openclaw   # Prepare host runtime and launch
npm run lint
npm run build
npm run compile:electron
npm test
```

- For complex tasks, use multiple agents to develop and cross-review the design
  before implementation. After implementation, conduct an independent multi-agent
  code review and resolve findings before delivery.
- Before non-trivial pushes, prefer `npm run lint && npm run build && npm test`.
- Preserve existing behavior when adding features. Before delivery, verify both
  the new behavior and affected existing workflows through their normal entry
  points. For optional integrations, verify the default workflow with the
  integration disabled.
- During development and repackaging, run focused tests for the changed behavior.
  Routine repackaging uses existing tests and required build-time checks; do not
  add installation/cold-start rehearsals or repeated whole-artifact inventories
  unless investigating a directly related failure or explicitly requested.
- Reuse existing coverage first. Add or extend a test only when it covers a
  concrete regression the suite would otherwise miss or when explicitly required.
  Use representative cases that assert observable behavior. Avoid duplicate
  coverage and tests that mirror implementation branches. When removing a check,
  drop tests that only require that check.
- For docs-only changes, run `git diff --check`.
- `npm test` prepares a private Node better-sqlite3 under `build/test-dependencies/`
  without replacing the application's Electron binary; `npm run rebuild:electron-native`
  repairs application native dependencies when needed.
- Packaging and runtime preparation commands are in `package.json` and
  [scripts/README.md](scripts/README.md).
- For specific implementation details, refer to the OpenClaw source code at ../openclaw (relative to the dev branch)."

## Ownership and Safety

- **Main** (`src/main/`) owns product lifecycle, IPC, permissions, configuration,
  SQLite metadata and system resources. **OpenClaw** owns execution, Gateway
  capabilities, tools, skills and native transcripts.
- **Renderer** (`src/renderer/`) is browser-only: no Node/Electron imports.
  Privileged operations use the explicit preload bridge. The designated chat
  controller consumes authenticated Gateway history and live events directly.
- **Shared** (`src/shared/`) contains pure cross-process contracts/utilities:
  no Electron, Node built-ins, DOM-only APIs or process state.
- Never recreate `cowork_messages` or a Main/Redux transcript cache. Product
  tables retain metadata and receipts; native history remains authoritative.
- Only exact whole-run lifecycle terminals with `executionSettled: true`
  establish execution outcomes. Chat final, attempt completion, Stop ACK,
  idle state and owner changes cannot substitute for terminal evidence.
- Preserve exact native identity, incarnation and generation checks. Unknown
  sends/launches remain unknown; never blindly retry or infer authorization
  from prompt markers, the latest message or run-ID suffixes.
- Gateway owns terminal PTYs and buffers. Bind chat terminals to the prepared
  native session; reconnect by attach, never reopen or replay uncertain input.
- Preserve packaged Renderer loopback hosting, immutable asset checks, CSP and
  navigation guards. Persist approved UI preferences through
  `rendererPreferences`/Main KV and hydrate before App/Redux imports.
- Plugins must not import application `src`; required Runtime Services must
  not depend on optional plugins. Native registration must not import
  `host/` or `browser/`; shared facades import only pure contracts/prompts,
  and browser modules never import Main.
- Built-in plugins live under `plugins/`: `extensions/`, `skills/`, `mcp-servers/`,
  `hooks/` and `chrome-extensions/`. Keep sources and assets in their owning category.
- Public app plugin SDK and build-tool sources live under `plugins/sdk/`;
  runnable extension discovery remains under `plugins/extensions/`.
- Keep OpenClaw extension-owned tools, UI, assets, scripts and unit tests
  under `plugins/extensions/<plugin-id>/`. The host retains generic capabilities,
  integration adapters and tests that exercise host/plugin boundaries.
- Browser extension sources, assembly scripts and unit tests live under
  `plugins/chrome-extensions/<plugin-id>/`. Main owns Native Messaging and
  app-server integration; host build adapters may reuse application chat code.
- Plugin business, protocols, schemas, UI rules and validation documentation
  live in `docs/plugins/<category>/<plugin-id>/`; generic plugin documentation is grouped by topic
  under `docs/plugins/`. Host-wide plugin architecture belongs in `docs/architecture/`;
  product plugin-management flows belong in `docs/features/plugins/`.
  Do not add `plugins/docs/` or plugin-local `docs/` folders.
  Distributed plugin READMEs stay concise and self-contained, with no paths or
  links outside the distributed plugin directory. They must not link back to
  application development documentation. When moving
  a plugin to another repository, move its corresponding documentation and repair
  references together. Do not duplicate its business rules in application docs.
- OpenClaw runtime documentation and role templates belong under
  `resources/openclaw/docs/`; repository design documentation stays in `docs/`.
- Keep preload entries, helpers and their unit tests under `src/main/preload/`.
  The application entry is `preload/index.ts`; restricted windows retain separate
  entries and capability boundaries. Do not aggregate all bridges through it.
- Keep `main.ts`, `preload/index.ts` and plugin registration entries thin.
  Controllers retain lifecycle/state ownership and delegate through explicit
  typed contexts. Use live `shared/app/propertyContext.ts` accessors rather
  than copied state or passing the whole controller.

## Coding and Structure

- Keep packaging intermediates under the repository-root `build/`, prepared
  runtime payloads under `build/runtimes/`, and offline download caches under
  the repository-root `cache/`; both roots are ignored by Git.
- Strict TypeScript, functional React, 2-space indent, single quotes, semicolons.
  Renderer aliases: `@/` → `src/renderer/`, `@shared/` → `src/shared/`.
- Organize by feature/domain and preserve existing entry points. Co-locate
  helpers, styles and tests with their consumers; `shared/` is for actual reuse.
  Do not split/merge directories merely to equalize file counts.
- Let authorized operations proceed by default. Add a blocking check only when
  a specific requirement calls for it or it prevents a concrete, consequential
  failure. Enforce it at the boundary that owns the decision and reuse existing
  checks or operation errors that already cover the failure. Verify that new
  checks still admit valid existing workflows. Repeat a check only when the
  relevant state can change and rechecking prevents harm. Keep optional
  diagnostics out of admission decisions.
- Add code only when it serves the requested behavior or an existing requirement.
  During review, scan the changed paths for unused or duplicate code, redundant
  checks and queries, and compatibility branches that no supported path needs.
  Remove what the review finds unnecessary before delivery.
- Add legacy compatibility code only when a supported caller or data format
  requires it and existing handling does not cover it. Reuse the existing path
  wherever it already handles the case.
- Group repository scripts by responsibility: runtime preparation in
  `scripts/openclaw/` and `scripts/runtime/`, archives/installers in
  `scripts/packaging/`, read-only evidence in `scripts/diagnostics/`, and host
  plugin/skill assembly in `scripts/plugins/`. Keep opt-in probes under the
  matching `scripts/test/` capability; plugin business probes stay with plugins.
- Main services, IPC and shared contracts belong to their owning domain.
  Provider credentials/authentication belong to `main/providers/`; native
  config projection belongs to `main/openclaw/config/`.
- Inbound CLI, ACP and app-server code belongs in `src/main/clients/`:
  `cli/` and `appServer/` own their entry points; `shared/` owns reused execution
  and session services. Keep app-server protocol independent of client runtime
  implementations, and keep Chrome-specific adapters in `main/chrome/`.
- Cowork `display/` owns tab composition; `preview/` owns file browsing;
  `approvals/` owns execution approvals. Keep native subtask graphs, Agent Team
  collaboration/discussions and Swarm Workflow UI in their separate domains.
- Renderer UI primitives live in `shared/components/ui/`, startup presentation
  in `app/shell/`, plugin feedback in `features/plugins/shared/`.
  Reused browser-only hooks and editor setup live in Renderer `shared/hooks/`
  and `shared/editor/`; feature-specific helpers stay with their consumers.
  Theme build tooling stays in `scripts/theme/`; browser theme code stays in
  `src/renderer/theme/`.
- Main logger lifecycle, rotation and redaction entry points live in
  `core/logging/`. Preserve the startup initialization order and singleton.
- Use i18n for user-visible strings and add matching `zh`/`en` entries.
  Dictionaries are grouped by domain; `translations.ts` only composes them.
- UI animation features must remain active when Windows disables animations,
  including through `prefers-reduced-motion: reduce`. Explicitly configure styles
  and animation libraries so the system setting does not suppress these effects.
- Use constants for discriminants, statuses and IPC names. Avoid mutation
  outside intentional Redux Toolkit Immer reducers.
- Main logs use module prefixes, e.g. `[CronJobService]`. Avoid production
  Renderer `console.log`. Never log/hardcode secrets, tokens, passwords,
  raw auth headers or credential objects.
- Each log entry must occupy one physical line so `rg`/`grep` can match the
  complete event. Serialize structured context as compact JSON in one string;
  escape embedded CR/LF and stack traces. Do not pretty-print log JSON or pass
  objects/errors as separate console arguments that can expand across lines.

## Branding and Paths

- `package.json.name` (`justdo`) is the stable internal package ID; never rebrand it.
- `package.json.productName` is the external name. Read it through
  `src/shared/productMetadata.ts` / `electron-builder.config.cjs`; never hardcode
  user-facing branding. `author.name` is separate publisher metadata.
- `productName` must match `[A-Za-z]{1,64}`. User-selected install paths may
  contain Chinese or spaces.
- It controls installer/UI names, `<appData>/<productName>` and
  `~/<productName lowercase>/project`; old branded directories are not migrated.
  `appId` is derived as `com.<productName lowercase>.app`: lowercase-name changes
  create a separate OS identity; case-only changes retain the existing identity.
- Preserve existing compatibility identifiers: `justdo://`, `justdo.sqlite`,
  `JUSTDO_*`, `--justdo-*`, `<justdo-chat>` and application session identities
  in the `justdo:` namespace. Rebranding must not rename provider/export IDs
  or existing source symbols/files. These preservation exceptions are
  **not naming templates for new identifiers**.
- **New internal identifiers must be product-neutral.** Do not use `justdo`
  (in any casing), the product name or a value derived from `productName` in
  new fields, database tables/columns, config/KV keys, IPC/RPC channels,
  namespaces, plugin state slots, service registry keys, message markers,
  source symbols/files or temporary path prefixes. Name them after the owning
  domain, capability or plugin, e.g. `agentTeam`, `swarm-workflow`, `runtime-services`.
- Project task artifacts use the fixed, product-neutral `.agent-tasks/` root;
  keep browser output and Swarm batches under their capability subdirectories.

## Change Checklist

- **IPC:** channel constants and typed payloads → owning Main handler →
  minimal preload method → `src/renderer/types/electron.d.ts`.
  Test non-trivial payload validation and permissions.
- **Redux:** create in the feature domain, mount in `store/index.ts`, export
  typed actions/selectors. The mounted store is the active-state authority.
- **SQLite:** schema, CRUD/indexes, existing-user compatibility and focused
  tests; update [data storage](docs/architecture/10-data-storage.md).
  This does not authorize the withdrawn runtime migration described below.
- **Bundled skills:** update `plugins/skills/<skill-id>/` and
  `plugins/skills/builtin-skills.json`. Gateway skill APIs own metadata;
  local skill-file helpers only import/remove files.
- **Scheduled tasks:** keep `main/scheduler/`, `main/ipc/scheduledTask/` and
  `shared/scheduledTask/` consistent. Test parsing, persistence, manual runs,
  runtime mapping and IPC.
- Tests use Vitest, with co-located `src/**/*.test.ts` and repository
  `tests/**/*.test.ts` / `*.test.tsx`. Keep explicit native and Node `.mjs`
  probes separate from default discovery. Test behavior with Arrange → Act → Assert.
- Keep repository tests in the owning domain (`packaging`, `runtime`, `tooling`,
  `plugins`, `browser`, `openclaw`); `tests/build/` covers build entry contracts.
  Pure plugin tests and native business probes travel with their plugin. Preserve
  default test discovery and explicit native/Electron probe entry points when moving files.

## Runtime and Configuration Guardrails

- Production runs in a company intranet without public Internet access; model
  endpoints are internal. Ship runtime dependencies and UI assets in the installer
  or use explicitly configured internal services. Do not depend on public CDNs,
  first-launch package downloads, public update checks or public-service fallbacks.
  Validate cold startup without caches and with public network access blocked;
  manual development/Windows packaging downloads are listed in `docs/offline-downloads.md`.

- Before any OpenClaw version upgrade or local OpenAI fork refresh, read
  [upgrade checklist](docs/upgrade-checklist/checklist.md). Validate patches, SDK
  contracts, complete source replacement and the freshly rebuilt artifact.

- Do not add a new OpenClaw runtime patch without explicit user approval.
  Prefer application-side or `runtime-services` changes through supported native
  APIs. A new patch also requires documented evidence that these alternatives
  cannot meet the requirement and independent cross-review by multiple agents
  before implementation. Keep the patch limited to the smallest necessary native
  change to preserve future OpenClaw upgrades.
- Apply current patches to the locked pristine OpenClaw package.
  Historical/partial patch shapes must fail clearly; do not add compatibility,
  migration or in-place upgrades for older application patch revisions.
  Current-shape idempotency is allowed.
- Do not reintroduce the withdrawn 9.6→9.8 native SQLite migration bridge,
  startup gate or build assets. Existing product-database initialization remains.
- Config sync preserves explicit optional-plugin state and unrelated permissions.
  Application-managed adapters follow their owning settings; generic extension
  controls must enforce their protection. Do not add public-service defaults,
  fallback catalogs or retired custom-video configuration migration.
- Speech adapters implement documented generic protocol contracts only. Service
  endpoints, model IDs, voices and credentials come from explicit user settings.
  Do not retain service-specific account headers, subscription/OAuth flows,
  private endpoints or model routing in speech code, even as unused upstream
  modules. Remove their workers, dependencies and packaging entries together.
  Keep the supported contracts in `docs/features/speech/speech-protocols.md`.
- Assistant role homes remain `stateDir/agent-workspaces/<agentId>`;
  native `agents.files` owns role text. Switching assistants creates a new
  conversation without moving history or rewriting project rules.
  Profile deletion preserves historical native ownership: do not call
  `agents.delete`, which purges session indexes even with `deleteFiles:false`.
- Agent Team and Swarm Workflow are independent optional plugins.
  Retain required Runtime Services protection, receipt reconciliation and cleanup
  after disable; never duplicate transcript/config authorities or delete
  borrowed source sessions.
- Widgets require real `show_widget` admission and authenticated Gateway HTML.
  Only a current HTTP(S) viewer advertises them; delegate one prepared send.
  Widget follow-ups require human confirmation into the existing composer draft.
- Login and built-in model exchange share `core/network/macAddress.ts`:
  uppercase colon-free MAC, error when unavailable, no UUID/device-ID fallback.

## Read by Task

Read the matching contract before editing; use [feature index](docs/features/README.md)
for other areas. Current validation limits belong in the owning feature or architecture document.

App plugin Main/UI loading, SDK contributions, independent packaging and lifecycle
follow [App plugin host](docs/plugins/sdk/app-plugin-runtime.md) and
[SDK authoring](docs/plugins/sdk/app-plugin-sdk.md). Team and Workflow application
business stays inside its plugin; Core composes only generic capabilities.

| Task                                                       | Required documents                                                                                                                                                                                     |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Architecture, directories, process/IPC boundaries          | [Architecture](docs/architecture/02-architecture.md), [process model](docs/architecture/03-process-model.md)                                                                                           |
| Execution, permissions, terminals                          | [Engine](docs/architecture/05-agent-engine.md), [permissions](docs/features/execution/openclaw-permission-management.md)                                                                               |
| Persistence and native storage                             | [Data storage](docs/architecture/10-data-storage.md)                                                                                                                                                   |
| Chat rendering, widgets                                    | [Chat rendering](docs/architecture/15-chat-rendering.md), [interactive answers](docs/features/chat/interactive-answers.md)                                                                             |
| Assistant profiles, Team collaboration/discussions/holding | [Assistants](docs/features/assistants/profiles-and-subagents.md), [Agent Team](docs/plugins/extensions/agent-team/guide.md)                                                                            |
| Swarm DAG, batches, host/browser ownership                 | [Workflow](docs/plugins/extensions/swarm-workflow/workflows.md), [batches](docs/plugins/extensions/swarm-workflow/batches.md)                                                                          |
| Plugins, skills, managed adapters, computer control        | [Plugin system](docs/architecture/07-plugin-system.md), [Plugin Hub](docs/features/plugins/plugin-hub.md)                                                                                         |
| Browser pairing/relay and extension chat                   | [Browser settings](docs/features/browser/browser-settings-design.md), [side chat](docs/plugins/chrome-extensions/chrome-assistant/side-panel.md)                                                       |
| Models, speech, video, decision providers                  | [Model management](docs/features/models/model-management.md), [local speech](docs/features/speech/voice-and-transcription.md), [Jev/TypeSafe](docs/plugins/extensions/typesafe/decision-evaluation.md) |
| Login SDK and model authentication                         | [Login integration](docs/features/account/login-sdk-template.md), [model authentication](docs/features/account/authentication-builtin-model-lifecycle.md)                                              |
| Scheduled tasks                                            | [Scheduled tasks](docs/architecture/08-scheduled-tasks.md)                                                                                                                                             |
| Runtime patches                                            | [Patch guide](docs/openclaw-runtime-patches.md), [current capability inventory](scripts/patches/v2026.12.10/README.md)                                                                                  |
| Windows installation, bundled runtimes                     | [Windows installer](docs/windows-installer.md), [offline downloads](docs/offline-downloads.md)                                                                                                         |
| Logs and session diagnostics                               | [Development](docs/development.md), [diagnostics](docs/features/execution/session-diagnostics.md)                                                                                                      |

## Logs, Docs and Git

- Start Windows triage with `%APPDATA%/<productName>/logs/main-YYYY-MM-DD.log`
  and `%APPDATA%/<productName>/openclaw/logs/gateway.log`. These logs condense
  events; missing records do not prove an event never occurred.
  Complete native JSON logs use the path from `[gateway] log file:`.
  Redirected development-terminal output is only a console capture.
- Never commit raw native logs; check excerpts for credentials/task content.
  Diagnostic reads must not start Gateway or read transcript files directly.
- Update relevant architecture/feature docs in the same change when contracts
  or data flow change. Preserve explanatory design and useful Mermaid diagrams.
  Keep current contracts and validation limits in their owning feature/architecture docs,
  concrete unimplemented requirements in `docs/plans/`;
  remove completed/superseded plans after integrating their contracts.
- Keep documentation version-neutral where possible. Refer to authoritative package
  metadata instead of repeating concrete versions; retain concrete versions where
  needed, such as for release identity, compatibility constraints, historical
  validation evidence or reproducible resource preparation.
- `docs/offline-downloads.md` lists only files that must be manually downloaded
  into repository-root `cache/` for development startup or Windows EXE packaging.
  Each entry needs its download URL, complete filename and cache destination.
  Keep generated artifacts, bundled files, dependency installation, test setup
  and maintenance/build commands in their owning documentation, not this list.
- Plugin READMEs describe purpose, prerequisites and bundled assets briefly,
  without referring outside the distributed plugin directory. Detailed developer
  documentation is maintained separately in `docs/plugins/`. When independently
  distributing a package, include its corresponding documentation and adjust
  references. Public SDK README contracts remain self-contained. Keep application
  packaging and integration-test requirements explicit rather than assuming a
  particular repository layout or network state.
- Use English Conventional Commits: `type(scope): imperative summary`.
  Before PRs, review full branch history and the appropriate release-base diff,
  use `.github/PULL_REQUEST_TEMPLATE.md`, and push new branches with `-u`.
