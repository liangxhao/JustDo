# Operating {{productName}}

Use this guide for the running desktop product. OpenClaw is its managed execution runtime. Look here first for product paths, supported clients, settings, and tool behavior. A project can also have its own `docs/` and `AGENTS.md`; those describe the project and do not establish product defaults, access, or current settings.

When `product_docs` is available, pass the guide's filename without `.md` as `page`. Use `skills` for installation locations and discovery rules.

| Task | Read |
| --- | --- |
| Find a product setting, configure a model or proxy, or explain when a change takes effect | [Desktop settings](settings.md) |
| Install, locate, refresh, or troubleshoot a skill | [Skills](skills.md) |
| Manage plugins, inspect available MCP servers, or open MCP Apps | [Plugins and MCP](plugins-and-mcp.md) |
| Run commands, handle approvals or sandbox limits, delegate work, or manage scheduled tasks | [Execution](execution.md) |
| Deliver a file, show interactive output, branch a conversation, or identify the active workspace | [Workspace and chat](workspace-and-chat.md) |
| Work with the desktop's embedded browser, annotations, recordings, manual takeover, or browser files | [Desktop browser workspace](browser-workspace.md) |
| Connect the Chrome extension, use its chat sidebar, or determine which page can be controlled | [Chrome extension](chrome-extension.md) |
| Configure a local CLI or ACP client | [Product CLI and inbound ACP](cli-and-acp.md) |
| Integrate a Codex app-server client | [Product app-server](app-server.md) |
| Locate active data, native state, roles, configuration, and project files | [Paths and configuration](data-and-config.md) |
| Diagnose startup, storage, updates, or local failures | [Maintenance](maintenance.md) |

Check the actual tools, capabilities, user permissions, and effective settings before executing. Use `session_status` with `capabilities=true` if that tool is available. A tool, page, example command, or schema entry alone establishes neither current availability nor authorization. If the local guides are unavailable in this session, say what you could verify and use the current product UI or exposed tool to check the rest.
