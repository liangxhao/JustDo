# Agent tools in the desktop app

Use the tools and schema actually supplied to the current turn. An available plugin or readable guide does not grant a tool or permissions. Use the following guides to identify the product feature, then check the current session's capability and results.

| Need | Guide |
| --- | --- |
| Open or automate a webpage, or work with a browser annotation or recording | [Browser workspace](../desktop/browser-workspace.md) |
| Operate the desktop's external Chrome connection or use Chrome side-panel chat | [Chrome extension](../desktop/chrome-extension.md) |
| Run a command, use the allowed project, or request approval | [Exec](exec.md), [Approvals](exec-approvals.md) |
| Connect another service or open its interactive App | [MCP](mcp.md) |
| Find and use a reusable workflow | [Skills](../desktop/skills.md) |
| Configure retries, delegate, or create a scheduled task | [Execution and permissions](../desktop/execution.md) |
| Understand a long-running task's Goal | [Desktop Goal mode](goal.md) |
| Check provider, voice, computer, proxy, or sandbox settings | [Desktop settings](../desktop/settings.md) |

## Troubleshoot missing tools

Check the source of the turn, the assistant's effective permissions, any applicable feature setting, and the tool provider's activation and readiness. Read the available tool schema for the current run. Ask the user to open the owning settings UI when it requires their action. A tool with an unknown result requires verification against its own handle, target or receipt before retrying.
