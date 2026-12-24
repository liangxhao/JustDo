# Product CLI and inbound ACP

{{productName}} provides its own CLI and inbound ACP implementation. Both connect to the running desktop app under the current OS user and app profile. Keep the app running or in the tray. Use **Settings → External Connections → App Access** (设置 → 外部连接 → 应用接入) to copy the full launcher path and inspect launcher or bridge status. Status reads existing state and does not start Gateway.

## CLI

The console launcher is named `{{cliName}}` (`{{cliName}}.exe` on Windows installations). Use the copied path as `<cli>`, quoted for your shell when needed. This app entry point serves external tasks. Use the [desktop maintenance flow](maintenance.md) for runtime diagnostics and [MCP inventory](plugins-and-mcp.md#read-only-mcp-inventory) for the native registry command.

In PowerShell, invoke a quoted launcher path with `&`, for example `& "<copied path>" status --json`.

```text
<cli> status --json
<cli> models list --json
<cli> exec --cwd <project-directory> --json "Summarize this project"
<cli> exec --session <external-session-id> --stream-json "Continue the task"
```

- A new CLI task defaults to the command's working directory. A resumed task retains its real working directory and accepts an explicit `--cwd` only if it resolves to the same directory.
- Use the external session ID returned by the CLI or its related client. It identifies an external session visible under **External** in the desktop app. A Gateway session key or another surface's ID cannot authorize resume.
- `--json` returns a terminal result or error. `--stream-json` emits events and then the result. A stream event, transport close, or `EXECUTION_UNKNOWN` does not establish success or cancellation. Keep the returned IDs, check what happened, and avoid resending an uncertain operation.

## Inbound ACP

For an ACP client, use the copied command with `args: ["acp"]`. It provides initialization, new sessions, prompts, streaming updates, model selection, cancellation, and client-side permission requests. Declare session `cwd` as an absolute path. Use text and resource links; resource links still require actual file or network access. `loadSession` is false. The negotiated ACP capabilities govern other inputs and resources.

Windows and Linux can attach locally installed stdio MCP servers to an ACP session. The session receives tools through `external_mcp`. List the tools before use and wait for the current invocation's one-time approval. macOS supports ordinary ACP and does not start ACP session MCP processes.

For a client speaking Codex app-server, use the [app-server](app-server.md) entry. To delegate from the desktop to an external harness, use its exposed tool and installed adapter. That outbound action has its own capabilities and does not use the product's inbound launcher configuration.
