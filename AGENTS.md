# Desktop development

Read [the architecture](docs/architecture/desktop.md) before changing process, chat or storage contracts. For plugins, read [Harness plugins](docs/plugins/README.md) and the owning plugin document. Keep current design and validation limits in these documents. Keep this file focused on development rules.

## Commands and review

- Use npm and the Node 24 release specified by `.nvmrc`. Keep package.json and package-lock.json together. See README.md for dependency and Electron setup and docs/offline-downloads.md for the manual build input.
- For complex tasks, use multiple agents to design and cross-review before implementation. Get independent multi-agent reviews after implementation and resolve findings before delivery.
- Run `npm run lint` and `npm test` for code changes. The build includes strict type checking. Use `npm run test:live` when testing with a configured loopback model. Verify the normal user entry point and disabled optional features. Extend tests for observable regressions only.
- Run `git diff --check` for documentation changes. Keep documentation and code in sync. Use English Conventional Commits.

## Boundaries

- Electron Main owns process lifetime, validated IPC, profile storage and file dialogs. Keep preload capabilities explicit and typed. Renderer uses browser APIs and the preload bridge only.
- Follow the JustDo `dev` directory hierarchy for matching features, including Main `core/` and `ipc/`, and Renderer `features/cowork/components/`. Keep DSH process code under `src/host/`, pure cross-process contracts under `src/shared/`, and reusable Node implementations under `src/node/`. Renderer `@/` resolves to `src/renderer/` and `@shared/` resolves to `src/shared/`.
- The Node Host owns DeepSeek Harness, model calls, tools and native session persistence. Derive history from session events. Preserve session, run, tool and question identities. Require matching terminal events before settling a run. Never replay uncertain work.
- Use the Harness plugin APIs. Pin trusted packages and register them in the Host. Keep optional tools independent. Plugins must not import application source.
- Organize bundled plugins by category and plugin ID. Put local Harness extensions under `plugins/extensions/<plugin-id>/`, and keep each plugin's tools, UI, assets, scripts and unit tests together. Supply app-owned capabilities through typed interfaces at the host boundary. App integration tests stay in `tests/`. Add other plugin categories when the repository ships them. Keep detailed docs under the corresponding `docs/plugins/<category>/<plugin-id>/`.
- Keep sandboxing, context isolation, CSP, navigation checks and resource integrity checks. Use explicit model endpoints and local assets. Avoid runtime downloads, public service defaults and telemetry. Never log secrets, prompts or transcripts.
- Treat model output and diagram files as untrusted. Keep file access behind explicit Main capabilities. Do not put credentials, generated data, dependencies or downloaded archives into Git.

## Style

- Use strict TypeScript, functional React, two spaces, single quotes and semicolons in code. Use constants for status values and IPC channels. Keep UI labels available in Chinese and English and preserve motion when Windows disables animations.
- Read the user-facing name through src/shared/productMetadata.ts. Keep the package ID stable. Use domain-based, product-neutral names for new internal identifiers.
- Place generated output under dist/, test evidence under build/ and manual archives under cache/. Keep each log entry on one physical line with a module prefix.
