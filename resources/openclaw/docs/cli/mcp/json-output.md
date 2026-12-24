# Managed MCP JSON output

## JSON output shapes

| Command | Successful JSON output |
| --- | --- |
| `mcp list --json` | Object keyed by server name. Values are the redacted definitions from the resolved inventory. |
| `mcp show --json` | The same keyed object. |
| `mcp show <name> --json` | The matching redacted server definition itself. |
| `mcp status --json` | Native `{ path, servers }` object. `servers` includes a transport status row for each definition in the resolved inventory. |

A saved disable-only override can appear as `{"sample":{"enabled":false}}` in `list --json` and as `{"enabled":false}` in `show sample --json`. `list` and `show` use native redaction for sensitive headers, environment values, and recognized credential-bearing stdio arguments. The text list can label extension-only entries. `status` reports local transport configuration and stored authentication state where applicable.

A missing name in `show` produces a nonzero `cli_error`. Scope and declaration warnings go to stderr and can accompany JSON on stdout. A `status` row's `ok` field means the entry is enabled and its transport configuration could be resolved locally.
