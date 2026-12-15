# Managed MCP JSON output

## JSON output shapes

| Command | Successful JSON output |
| --- | --- |
| `mcp list --json` | Object keyed by server name. Values are the redacted definitions from the resolved inventory. |
| `mcp show --json` | The same keyed object. |
| `mcp show <name> --json` | The matching redacted server definition itself. |

For example, a saved disable-only override can be returned as `{"sample":{"enabled":false}}` in a listing and `{"enabled":false}` for that named show command. These commands do not add per-service connectivity status or extension-origin fields to their JSON. The text list can label extension-only entries. Sensitive headers, environment values, and recognized credential-bearing stdio arguments use native redaction. Do not use a display result to export credentials.

A missing name produces a nonzero `cli_error`. Scope and declaration warnings go to stderr and can accompany JSON on stdout. `status`, `doctor`, and `probe` return their own native shapes and are not augmented by the `list` and `show` discovery change.
