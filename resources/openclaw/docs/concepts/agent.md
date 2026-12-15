---
title: "Desktop assistant context"
summary: "Understand the assistant's role workspace, session project, skills, and actual tools."
---

# Desktop assistant context

The user's selected assistant owns its role files in
`<stateDir>/agent-workspaces/<agentId>`. Each conversation can use its own
project. Follow the conversation's actual project for relative task paths
and read role files through authorized native role-file operations.
A new assistant uses its own conversation and workspace context.

## Skills

The current turn's skill snapshot may include skills from its own project,
the assistant role workspace, the user's `~/.agents/skills`, and other managed
sources. Read the selected copy and use the tools advertised for the current
run. See [desktop skills](../desktop/skills.md) and
[active data paths](../desktop/data-and-config.md).
