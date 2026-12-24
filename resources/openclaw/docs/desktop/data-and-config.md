---
title: "Desktop data and configuration paths"
summary: "Find the active data root, Gateway state and configuration, assistant role directory, and current project."
read_when:
  - "A request involves a desktop path, OpenClaw configuration, logs, or data migration"
  - "A Gateway, skill, script, or supporting file needs the actual managed state path"
---

# Data and configuration in {{productName}}

Get the full **Configuration path** and **Data path** from
**Settings → Session Storage**. The copy buttons provide the complete paths
shown by the running app. On Windows, the initial root is
`%APPDATA%\{{productName}}`. A Windows installation can use a custom active
data root. Treat the paths returned by the app as authoritative.

| Name | Meaning and location |
| --- | --- |
| `<dataRoot>` | The active data path. Holds the application database, managed Gateway data, and browser data. |
| Fixed configuration directory | Keeps the boot locator, recovery records, login directory, outbound header policy and upgrade backups. It can differ from the active data root after relocation. |
| `<stateDir>` | `<dataRoot>/openclaw/state`. On an authorized managed host process check the actual `OPENCLAW_STATE_DIR`. A sandbox or arbitrary shell can have a different environment. |
| Native Gateway config file | `<stateDir>/openclaw.json`. The host passes this path as `OPENCLAW_CONFIG_PATH` when starting its Gateway. Its location follows the active data root. |
| Assistant role workspace | `<stateDir>/agent-workspaces/<agentId>`. Use the current assistant's authorized role-file operations and check the [main assistant's upgrade behavior](workspace-and-chat.md#assistant-role-files) before editing. |
| Session project | The working directory selected for this conversation or task. Read the current session context before making or interpreting relative paths. Changing the active data root does not relocate standalone projects. |
| App database | `<dataRoot>/justdo.sqlite`. Holds application metadata and settings. Use the app or authenticated native interfaces to read history and manage sessions. |
| Native history | Gateway-owned transcripts and execution state in its managed storage. For conversation history use the authenticated session interface. |

The app owns its settings and projects supported choices into the Gateway
configuration. Use the relevant app setting to change app-managed values.
For a native-only setting, confirm the field and its owner before proposing an
authorized, narrowly scoped change against the actual config. Preserve
unrelated entries and keep credentials and raw configuration contents out of
chat and shared logs. Home paths such as `~/.openclaw/openclaw.json` do not
identify this app's active configuration.

On Windows, inspect `<dataRoot>/logs/main-YYYY-MM-DD.log` and
`<dataRoot>/openclaw/logs/gateway.log` for initial diagnosis, or use the app's
log export. Complete native JSON logs use the location recorded in
`[gateway] log file:` when available. A missing summary entry is inconclusive.
Read the relevant time and session range without starting the Gateway just
to inspect logs. Share only the necessary excerpts with secrets and task
contents removed.

For moving data, repair, or upgrades, use [Desktop maintenance](maintenance.md).
