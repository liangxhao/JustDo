# Desktop plugins and MCP

Use the desktop **Plugins** page for extension, skill, MCP, and hook status. Check actual registration and availability in the current session before promising a capability. A saved switch records the requested state. Native load, dependency, or configuration errors can still prevent it from taking effect.

## Extensions and sources

- Built-in and installed extensions can provide tools, skills, hooks, and MCP declarations. Use the owning extension or setting for protected and managed entries. Where the UI permits a toggle, preserve the user's explicit choice. Required Runtime Services remains enabled.
- Use **Plugins → Extensions** to install an authorized local package or an available approved market package. Follow the package's declared requirements using bundled dependencies or explicitly configured internal services. The runtime uses an offline official plugin catalog. Configured dependencies are installed by explicit operations, so saving configuration or starting the app does not install missing dependencies. If setup or activation fails, inspect the extension's current error and effective state before trying again.
- An extension with desktop companion code starts disabled on its first installation. Updates preserve the existing enable choice. If installation or update commits but activation fails, report the installed version and the activation error. After a lost response, reconcile the original operation and current native inventory before issuing another mutation. Ordinary uninstall preserves private data and history. Explicit private-data removal has its own authorization and retention checks.
- Agent Team and Swarm Workflow are separate optional extensions, initially off, and their existing histories remain available after disabling. Check the intended extension and active tools before proposing a workflow. Enabling one does not enable the other.
- Browser Control supplies the managed `browser` tool for both the built-in browser and Chrome. Use [Browser workspace](browser-workspace.md) for the routing and permission checks. Installed Chrome chat and the separate Browser Control switch are independent.
- The decision, speech, and video settings can own particular adapters or settings. Check [Desktop settings](settings.md) for the appropriate control. For skill sources and discovery use [Skills](skills.md).

## Connect and test an MCP server

1. First identify the server's owner in **Plugins → MCP**. For a user-managed server, use that page to edit or import its definition. For a server supplied by an extension, inspect the declared settings there and use its supported enable or disable action. Extension-provided connection settings are read-only in that view. Check the parent extension if the declaration disappeared.
2. Use the configured local command or explicitly authorized internal endpoint. For stdio, check the installed executable, arguments, and working directory. Windows user-managed stdio tests can use the bundled Python environment. Use the bundled or configured package manager and approved package sources for declared dependencies. For HTTP, use the actual transport and authorized address. Keep secrets in the supported settings and retain redaction in chat.
3. Use the connection test on the same server and review its result. The desktop tests the resolved definition and preserves its saved enable state. A successful test for an extension connection that was disabled still leaves it disabled. Then confirm that its tool is available to the exact conversation or execution that will call it and apply any live approval. A probe is a separate action with connection/startup effects.
4. If an explicit same-name native override exists, it wins over the extension declaration. A disabled entry can still be listed. On a disagreement, compare the current source, effective configuration, connection result, and the available tools. Do not create a duplicate connection under the same name.

In the managed chat, the `/mcp` configuration commands are disabled. Use **Plugins → MCP** for management and the current conversation's admitted MCP tools for calls. The default user-managed request timeout is 60 seconds, separate from connection timeout. A per-server override takes priority.

## Read-only MCP inventory

For an inventory question such as “What MCP servers do I have?”, first resolve the [active state and config paths](data-and-config.md). In an authorized shell, use `openclaw mcp list --json` only when `openclaw` resolves to the bundled shim in `<stateDir>/bin` and the command uses that app's managed state and config. Use **Plugins → MCP** when the managed CLI scope cannot be verified. The `<cli>` launcher for external tasks has its own commands.

`mcp list --json` returns redacted definitions keyed by server name. `mcp list`, `mcp show <name>`, and `mcp status --verbose` use the registry that merges explicit `mcp.servers` entries with applicable declarations from enabled extensions. Explicit same-name entries win and explicit disabled entries stay visible. Check stderr for incomplete discovery or a workspace scope warning before reporting the inventory.

`mcp doctor` and `mcp probe` look up only explicit `mcp.servers` entries. Recheck the merged inventory before reporting that an extension server is missing. Use the desktop connection test to check reachability and `session_status` with `capabilities=true` when available to check the tools admitted to the current conversation. See the [MCP command reference](../cli/mcp.md) for additional output and maintenance details.

## MCP Apps and the workspace

**Settings → Execution settings → MCP Apps interactive interfaces** enables the desktop App host by default. Servers can expose a chat tool result, a manual entry under the workspace's **Apps** section, or a file App suitable for the current file. Verify which entry the service actually publishes. When the user opens a manual App in a conversation without sending a model request, it uses that conversation's authorized working directory. A cold home preview instead uses its prepared preview workspace and does not start a model turn.

The bundled draw.io extension can provide a ready offline App when the extension and MCP Apps are enabled. Third-party Apps follow the actual installed extension, server declaration, and current session permissions. The MCP list can show an APP label after a connection test detects a declared UI resource. Confirm the live App entry and the current session scope when opening it. Preserve the current view and confirm its run or save result before reporting that a document was changed. If the view is unavailable, use the supported reopen or discovery flow. Tool-generated widgets, regular web pages, and MCP Apps have distinct authorization and rendering paths.
