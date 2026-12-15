# Managed MCP inventory

## OpenClaw as an MCP client registry

The bundled `mcp list` and `mcp show` include explicit `mcp.servers` and declarations from enabled extensions discovered for the current managed control-plane workspace. Explicit entries win on name collisions. A saved disable-only override remains visible as disabled. Inspect it with `mcp show <name>`; the saved entry may consist solely of `enabled: false`.

- `mcp list` sorts the names and labels extension-only and disabled entries in the text view. `mcp list --json` returns the redacted inventory keyed by server name.
- `mcp show` displays all inventory. `mcp show <name>` displays one definition. An exact saved name can be read directly without discovery. An unknown name fails with a nonzero status.
- If workspace discovery cannot resolve the workspace, the command reports a scope warning and discovers shared sources only. A warning about an extension's declarations indicates the inventory can be incomplete. Read diagnostics on stderr as well as the result.

## Saved MCP server definitions

The native registry is scoped to the app's managed configuration. An external MCP registry belongs to its own owner. A listed definition is not a verified connection, exposed tool, or enabled App. Use the desktop test, then inspect the tool in the intended session. See [Desktop MCP management](../../desktop/plugins-and-mcp.md) and [JSON output](json-output.md).
