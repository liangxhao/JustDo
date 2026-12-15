# Connect and use MCP servers in the desktop app

## Add a server from Settings

Use **Plugins → MCP** to add, import, edit, or test a user-managed connection. The extension page handles installation and settings for extension-owned connections. The MCP view shows extension parameters as read-only and provides supported enable or disable and connection-test actions. Use [Plugins and MCP](../desktop/plugins-and-mcp.md) for source ownership and effective tool checks.

## Add a server from the composer

Use **Plugins → MCP** for connection management. Managed conversations have `/mcp` configuration commands disabled. Use the admitted tool in the conversation after the connection is configured and enabled.

## Add a server from the CLI

The [bundled MCP registry](../cli/mcp.md) supports read-only inventory and native diagnostics within the verified managed scope. Its `list` and `show` include active extension declarations and explicit entries. Run a connection probe only when that check is wanted. Verify the actual session tool list separately.

## Interactive apps and plugin extensions

Use [MCP Apps](../desktop/plugins-and-mcp.md#mcp-apps-and-the-workspace) for the Settings switch, workspace entries and file Apps.

## Approvals

An MCP tool uses its current session policy and any actual approval request. Confirm the server, tool, and operation in that request. Use the original operation's result to establish whether it ran.

## Troubleshooting

- Definition missing. Check the exact server name, managed scope and parent extension status.
- Definition present but unavailable. Check for an explicit disabled override, then run the connection test. Check tool policy and active session after it succeeds.
- Configured App missing. Verify the execution setting, actual App declaration, and entry type. Reopen from its supported workspace or tool entry as warranted.
- Authentication problem. Use the supported credentials or consent flow for the configured internal endpoint and preserve redaction in the diagnosis.
