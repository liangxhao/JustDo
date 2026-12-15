# Managed MCP command reference

Use [Plugins → MCP](../desktop/plugins-and-mcp.md) for normal desktop connections, configuration, and tests. The bundled OpenClaw CLI has a native MCP registry. When the authorized managed execution resolves `openclaw` to the app's shim in `<stateDir>/bin` and has the active managed configuration, use `openclaw mcp list` or `openclaw mcp show <name>`. Use the desktop page if that entry or scope is unavailable. For the desktop client CLI and inbound ACP use [Desktop CLI and ACP](../desktop/cli-and-acp.md).

## Choose the right MCP path

| Need | Entry |
| --- | --- |
| Discover saved entries and resolved extension declarations in the active scope | `mcp list [--json]` or `mcp show [name] [--json]`. See [Inventory](mcp/registry.md). |
| Check a connection while the app is running | Use the desktop MCP connection test for the selected server. |
| Review saved configuration without a live probe | Use native `mcp doctor` without `--probe`, or `mcp status` in the authorized managed scope. |
| Confirm that an Agent can call a server | Check exposed tools and runtime approval in the actual session. |
| Configure user-managed MCP or inspect an extension's connection | [Desktop MCP management](mcp/control-ui.md). |
| Open an interactive MCP App | [Desktop MCP Apps](mcp/apps.md). |
| Choose an MCP transport | [Managed MCP connections](mcp/transports.md). |
| Find a client entry for desktop conversations | [Desktop client entry points](mcp/serve.md). |

Native management commands have their own scope. The merged extension lookup applies to `list` and `show`. It does not turn extension-owned entries into editable saved definitions or expand what a different subcommand can inspect or test. Check its own help for an authorized native diagnostic. Managed chat configuration commands `/mcp` are disabled.

Native `mcp probe <name>` and `mcp doctor --probe` require the owning Gateway to be stopped. Use them only during authorized offline maintenance of a supported definition. A normal connection-test request can use the desktop flow without stopping the app's Gateway.
