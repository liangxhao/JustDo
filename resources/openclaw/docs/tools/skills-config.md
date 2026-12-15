---
title: "Skills configuration"
summary: "Control skill eligibility without changing the desktop app's standard discovery roots."
---

# Skills configuration

## Loading

The app already discovers the session project, role workspace, personal
`~/.agents/skills`, and managed `<stateDir>/skills`. Use
`skills.load.extraDirs` only for intentionally configured additional roots.
It is a low-priority discovery layer. Resolve `<stateDir>` and the config
file with [Data and configuration](../desktop/data-and-config.md).

## Per-skill entries

Use the Plugins skill details to change a skill's enablement when the app
offers that action. The underlying setting is
`skills.entries.<skillKey>.enabled`. Use the effective native key from its
status, including an explicit `metadata.openclaw.skillKey` if present.
Inspect missing requirements separately. Use approved internal services
or trusted local packages to resolve dependencies.

## Agent allowlists

When explicitly configuring native allowlists, a present
`agents.entries.*.skills` replaces `agents.defaults.skills`. An empty list
selects no names by default. Skills from the `openclaw-workshop` source and
explicit session overrides use separate selection rules. Check the session's current
snapshot and authorization. See [desktop skill resolution](../desktop/skills.md).
