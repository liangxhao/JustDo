---
title: "Assistant workspace and task projects"
summary: "Find the current task project and the assistant's managed role workspace."
---

# Assistant workspace and task projects

The assistant's role workspace is
`<stateDir>/agent-workspaces/<agentId>`. It holds native role files. The
conversation's project is the working directory for task files. Confirm the
current project's path and, for a managed Worktree, its recorded skill source
before editing. [Data and configuration](../desktop/data-and-config.md)
explains how to locate the managed state.

## Skills

A session's own project's `skills/` and `.agents/skills/` precede the same two
folders in the role workspace. The next shared roots are the user's
`~/.agents/skills` and the app's `<stateDir>/skills`. Use
[desktop skill resolution](../desktop/skills.md) for the full order.
