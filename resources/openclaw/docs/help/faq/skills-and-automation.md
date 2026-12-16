---
title: "Skills and automation in the desktop app"
summary: "Answer where to install a skill and how its availability is resolved in the current desktop conversation."
---

# Skills and automation in the desktop app

## Where should a skill be installed?

Use Plugins → Skills → local import for the app-wide skill directory at
`<stateDir>/skills`. The runtime discovers `~/.agents/skills` as the user's
personal layer. Use the active project's `skills/` or `.agents/skills/` for
project-owned instructions. `<stateDir>/plugin-skills` contains entries generated
by extensions. Use the parent extension to install or update them.

## Why is a skill unavailable?

Check the effective source, assistant and project, disabled status, and
missing requirements. [Desktop skills](../../desktop/skills.md) explains the
load order, Workshop, and refresh evidence. See
[desktop execution](../../desktop/execution.md) for automation permissions.
