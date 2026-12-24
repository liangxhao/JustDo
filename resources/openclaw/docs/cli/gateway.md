# Gateway operations in {{productName}}

Use the desktop app's AI engine controls for its Gateway. The product's CLI
serves external clients. Use its `status --json` for the bridge and engine
status visible to that client. See [Desktop CLI and ACP](../desktop/cli-and-acp.md).

## Manage the Gateway service

The desktop app starts and supervises the engine. Use [desktop maintenance](../desktop/maintenance.md#check-or-restart-the-ai-engine)
for startup, port changes, and restart. Keep standalone service commands scoped
to their own installations.

## Restart the Gateway

Use the app's **Restart AI engine** action and verify readiness afterward.
If the action fails, open the engine failure details and follow the
[diagnostics flow](../desktop/maintenance.md#diagnose-and-repair).

## Recover an unreadable native service definition

For a failure in the desktop installation, use the app's diagnostics or
**Repair Mode**. Check the active [configuration and data paths](../desktop/data-and-config.md)
before attempting repair.

## Gateway diagnostics export

Use the app's engine failure details or supported log export and share only
the relevant redacted excerpts. See [Data and configuration](../desktop/data-and-config.md).
