# Desktop Gateway ownership

## Manage the Gateway service

The app owns its Gateway startup, restart, and shutdown. Use
[Desktop maintenance](../../desktop/maintenance.md#check-or-restart-the-ai-engine)
for its controls. OS service installation, service wrappers, and system
supervisor commands belong to separately managed OpenClaw deployments.

## Install with a wrapper

Use the organization's [desktop installer](../../install/index.md) to install
the app and its compatible runtime. If that engine fails on startup, use the
[desktop diagnostics](../../desktop/maintenance.md#diagnose-and-repair).
