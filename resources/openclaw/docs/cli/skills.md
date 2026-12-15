---
title: "Skills CLI"
summary: "Distinguish the desktop app's Agent CLI from native inventory and skill administration."
---

# Skills CLI

Use Plugins → Skills to view, import, enable, or remove managed skill
files. The [desktop Agent CLI](../desktop/cli-and-acp.md) exposes assistant
sessions and is a separate command surface from native OpenClaw's
`skills` subcommand.

When an authorized operator has a native diagnostic invocation already
bound to this app's runtime, state, configuration and Gateway, the native
`skills list`, `skills info <name>`, and `skills check` commands can inspect
that inventory. Confirm which assistant is selected. A local inventory does
not prove what a conversation with its own project can use. Treat
[desktop skill status and scope](../desktop/skills.md) as the operational
reference. Use the app's import entry for supported local files.
