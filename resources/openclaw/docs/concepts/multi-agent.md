---
title: "Desktop assistants and delegated work"
summary: "Keep role files, project context, skill visibility, and tools scoped to the relevant assistant and session."
---

# Desktop assistants and delegated work

Assistants have separate role workspaces at
`<stateDir>/agent-workspaces/<agentId>`. Switching assistants starts a new
conversation without moving earlier history or rewriting project rules.
Use each conversation's actual project and allowed tools. Delegated
executions follow their own granted scope and native session identity.

## Skills

Use the actual assistant and project when checking which
[skills are effective](../desktop/skills.md). An explicit per-assistant
allowlist replaces the default list. Use native session history and run
status for evidence about a specific delegated execution.
