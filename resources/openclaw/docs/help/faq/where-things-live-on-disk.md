---
title: "Where desktop data lives on disk"
summary: "Locate actual desktop configuration, Gateway state, databases, and project paths."
---

# Where desktop data lives on disk

Start with Settings → Session Storage. Copy the active Data path and
Configuration path. The native Gateway config is
`<dataRoot>/openclaw/state/openclaw.json` and app-managed shared skills are in
`<dataRoot>/openclaw/state/skills`. The current project can be elsewhere.
See [Data and configuration](../../desktop/data-and-config.md) for role files
and logs, and [Maintenance](../../desktop/maintenance.md) for relocation or
backups.
