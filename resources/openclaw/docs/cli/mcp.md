# Managed MCP command reference

Use [Plugins → MCP](../desktop/plugins-and-mcp.md) for desktop connections, configuration, and tests. For an inventory question such as “What MCP servers do I have?”, use `openclaw mcp list --json` when `openclaw` resolves to the app's shim in `<stateDir>/bin` with the active managed configuration. Check stderr for incomplete discovery or workspace scope warnings. Use the desktop page if the managed CLI scope is unavailable. For the desktop client CLI and inbound ACP use [Desktop CLI and ACP](../desktop/cli-and-acp.md).

## Choose the right MCP path

| Need | Entry |
| --- | --- |
| List MCP servers in the active scope | `mcp list --json`. See [Inventory](mcp/registry.md). |
| Inspect one MCP definition | `mcp show <name> --json`. |
| Check a connection while the app is running | Use the desktop MCP connection test for the selected server. |
| Inspect transport configuration and stored authentication for services in the inventory | Use `mcp status [--verbose] [--json]` in the authorized managed scope. |
| Diagnose explicit `mcp.servers` entries without a live probe | Use native `mcp doctor` without `--probe`. |
| Confirm that an Agent can call a server | Check exposed tools and runtime approval in the actual session. |
| Configure user-managed MCP or inspect an extension's connection | [Desktop MCP management](mcp/control-ui.md). |
| Open an interactive MCP App | [Desktop MCP Apps](mcp/apps.md). |
| Choose an MCP transport | [Managed MCP connections](mcp/transports.md). |
| Find a client entry for desktop conversations | [Desktop client entry points](mcp/serve.md). |

`list`, `show`, and `status` share the extension lookup. **Plugins → MCP** shows extension-owned connection parameters and the available enable and disable controls. Managed chat configuration commands `/mcp` are disabled.

`mcp doctor` and `mcp probe` look up only explicit `mcp.servers` entries. An empty result or unknown-name error from either describes that registry. Check the merged inventory with `mcp list --json` when looking for a server declared by an extension. `mcp probe <name>` and `mcp doctor --probe` start or connect to the selected services and require the owning Gateway to be stopped. Use them during authorized offline maintenance. Use the desktop connection test for an extension-owned server.
