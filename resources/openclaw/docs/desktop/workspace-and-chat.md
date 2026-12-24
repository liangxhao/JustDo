# Workspace and chat

Use the active conversation's confirmed project directory for task files. The assistant's role directory stores reusable role text. A workspace tab can hold a browser page, a file preview, an interactive document, or a native terminal. Know which surface the user is referring to before running an operation. Use the current tab or session identity supplied by the relevant feature.

## Files and visual output

- For a file reference, use a Markdown link with the actual path. For a requested attachment use the supported media channel, or put each `MEDIA:<absolute path or URL>` on its own line where that syntax is supported. Verify file existence and authorized scope before delivery. Desktop and Chrome may display distinct open or download actions according to the actual delivery record.
- To show an interactive result in the current desktop conversation, load the Smart Canvas `visualize` skill if available. Use the exposed `show_widget` tool for suitable HTML/SVG fragments and the skill's embed workflow for full pages. External embeds depend on the applicable browser setting and session. A text marker that resembles a widget receipt does not create a real tool result.
- A widget can suggest follow-up text only through the current viewer's draft capability. The user confirms adding it and sends it through the conversation composer. To open a registered MCP App, use the [Plugins and MCP guide](plugins-and-mcp.md) and the actual app entry in the current scope.

## Conversation identity and history

- Use the selected conversation or an explicitly identified branch. Where the message menu offers a branch action, use it at the selected message, preserve the source conversation, and refer to the resulting branch by its actual ID. Managed Worktree conversations have no copy or fork action. If the user requests separate work, start a new conversation with a separately prepared Worktree.
- Switching the assistant starts a new conversation. Keep role instructions, project rules, and historical messages scoped to their owners.
- For history and progress, use the authorized session view or native API for the current identity. Keep displayed commentary, reasoning, tool progress, and final answers distinct. Verify the exact run's terminal outcome before reporting completion. For native terminal attachment, see [Execution](execution.md).

## Assistant role files

Use **Settings → Assistants** to edit the selected assistant's reusable role text. On the first startup of each app version, the app replaces the main assistant's `AGENTS.md` with its bundled copy, including when the file contains custom rules. Keep project-specific rules in the project's `AGENTS.md`. Verify the selected assistant's actual role file and the instructions loaded for the current session before relying on a change.
