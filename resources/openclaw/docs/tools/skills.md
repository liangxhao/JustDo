---
title: "Skills"
summary: "Discover, install, and troubleshoot skills in the desktop app."
---

# Skills

## Loading order

For the current conversation, the selected project can override the assistant role workspace.
Then check the user's `~/.agents/skills`, the shared `<stateDir>/skills`, Workshop,
bundled skills, and finally extra directories and extension-declared skills.
Use the current session's effective source. A disabled winner stays unavailable.

## Per-agent vs shared skills

Use Plugins → Skills → local import for an app-wide install into
`<stateDir>/skills`. Use the project for project-owned skills and the user's
`~/.agents/skills` for personal discovery. Keep manual files out of
`<stateDir>/plugin-skills`, which publishes generated extension entries.

See [installation, precedence, and eligibility](../desktop/skills.md). For writing
or revising skills, use [Creating skills](creating-skills.md).
