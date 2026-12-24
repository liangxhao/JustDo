# Plugins in {{productName}}

Use **Plugins → Extensions** to view installed extensions and install an
authorized local package or an approved package from the configured internal
market. The offline official catalog supplies metadata. Read
[Desktop plugins and MCP](../desktop/plugins-and-mcp.md#extensions-and-sources)
or call `product_docs` with page `plugins-and-mcp` for the product workflow.

## Plugin hooks

Inspect hook state on the desktop **Plugins** page. Follow the owning
extension or setting for managed entries and check what is active in the
intended session.

## Plugin runtime trust refused

Check which package, version, and activation failed. Use the approved desktop
installation or activation flow for that exact package and report the error
if it remains blocked. For path or ownership errors, verify the source and
the target location selected by the desktop app before proposing a change.

## Blocked plugin path ownership

Use the reported path and ownership error to identify the affected package.
For a product-managed package, follow the desktop installation controls and
preserve the existing unrelated permissions.

## Slow plugin tool setup

Check installation, enablement, and connection status separately. Then verify
the actual tools available to the current session. For an MCP server supplied
by an extension, use the [desktop connection test](../desktop/plugins-and-mcp.md#connect-and-test-an-mcp-server).
