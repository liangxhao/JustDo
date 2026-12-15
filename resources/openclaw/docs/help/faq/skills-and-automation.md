---
title: "Skills and automation in the desktop app"
summary: "Answer where to install a skill and how its availability is resolved in the current desktop conversation."
---

# Skills and automation in the desktop app

## Where should a skill be installed?

Use Plugins → Skills → local import for the app's shared library at
`<stateDir>/skills`. The runtime discovers `~/.agents/skills` as the user's
personal layer. Use the active project's `skills/` or `.agents/skills/` for
project-owned instructions. `~/.openclaw/skills` is outside the app's default
discovery. Keep manual files out of generated `<stateDir>/plugin-skills`.

## Why is a skill unavailable?

Check the effective source, assistant and project, disabled status, and
missing requirements. [Desktop skills](../../desktop/skills.md) explains the
load order, Workshop, and refresh evidence. See
[desktop execution](../../desktop/execution.md) for automation permissions.
