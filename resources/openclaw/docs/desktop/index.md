# Operating {{productName}}

Use this guide for the running desktop product. OpenClaw is its managed execution runtime. Follow the desktop guides for product operations. Retained upstream pages describe native interfaces or standalone deployments. A project's own `docs/` and `AGENTS.md` govern project work within the current session's permissions.

When `product_docs` is available, omit `page` or use `index` for this page. Use the exact `page` value from the table for a guide. Links to files outside `desktop/` are supplementary and require access to the bundled files. If the tool is unavailable, open `desktop/index.md` from the verified bundled Docs path when permitted.

| Task | `page` |
| --- | --- |
| Find a product setting, configure a model or proxy, or explain when a change takes effect | [`settings`](settings.md) |
| Install, locate, refresh, or troubleshoot a skill | [`skills`](skills.md) |
| Manage plugins, inspect available MCP servers, or open MCP Apps | [`plugins-and-mcp`](plugins-and-mcp.md) |
| Run commands, handle approvals or sandbox limits, delegate work, or manage scheduled tasks | [`execution`](execution.md) |
| Deliver a file, show interactive output, branch a conversation, or identify the active workspace | [`workspace-and-chat`](workspace-and-chat.md) |
| Use the embedded browser, hand off a login, manage browser files, or retrieve a URL with `web_fetch` | [`browser-workspace`](browser-workspace.md) |
| Connect the Chrome extension, use its chat sidebar, or determine which page can be controlled | [`chrome-extension`](chrome-extension.md) |
| Configure a local CLI or ACP client | [`cli-and-acp`](cli-and-acp.md) |
| Integrate a Codex app-server client | [`app-server`](app-server.md) |
| Locate active data, native state, roles, configuration, and project files | [`data-and-config`](data-and-config.md) |
| Diagnose startup, storage, updates, or local failures | [`maintenance`](maintenance.md) |

Check the actual tools, capabilities, user permissions, and effective settings before executing. Use `session_status` with `capabilities=true` if that tool is available. A tool, page, example command, or schema entry alone establishes neither current availability nor authorization. If the local guides are unavailable in this session, say what you could verify and use the current product UI or exposed tool to check the rest.
