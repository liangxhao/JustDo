# Managed MCP connections

Use **Plugins → MCP** for user-managed connections. Match the actual deployed server and check its startup through the desktop test. For an extension-owned server, inspect its resolved connection and update the owning extension or supported setting.

## Stdio transport

Use the configured executable installed for this deployment, list arguments separately, and check the process's allowed working directory. Resolve any declared dependencies through approved package sources or bundled runtimes. A successful probe may start this process. It does not run its advertised business tools.

## SSE or HTTP transport

Use SSE only for a connection that requires it, or choose Streamable HTTP for a deployed server using that transport. Check the actual URL, credentials configuration, and access policy. Connection timeout and request timeout have different purposes.

## OAuth workflow

When the current deployment and connection offer OAuth, use the authorized consent flow and recheck the active MCP connection afterward. Keep tokens, callback codes, and authorization headers out of chat. Use the published provider and permitted endpoint. See [Desktop MCP management](control-ui.md).
