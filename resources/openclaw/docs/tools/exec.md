# Execute a command in the desktop app

Use the current turn's `exec` tool when exposed. The effective command scope comes from the current session, its working directory and execution host, and the tool policy. Leave host selection to the admitted execution context. Use [Desktop approvals](exec-approvals.md) when the command requires permission.

## Parameters

- Supply the exact shell `command`. Set `workdir` only for an allowed directory; relative paths resolve from the session directory and are literal. Minimize environment overrides and keep secrets out of the command and result.
- For a bounded build or test that must finish before the next action, use `awaitResults: true` if the tool exposes it. Respect the process timeout and use the returned exit result. An ordinary `yieldMs` may return a process handle instead. Follow the same process through its authorized `process` view.
- Use a detached background command only for an intentional independent service. Track its handle and stop the specific process when done. Command wait time, process lifetime, and whole-chat run timeout have different effects. Check the exact returned tool status.
- Set `pty` only when the command requires it and the admitted host supports it. The visible workspace terminal is a separate native PTY. Attach to the existing terminal when reconnecting; starting another one or replaying input can duplicate work.

## Config

Choose session permissions and the working directory through their product controls. Check approved Windows isolation in **Settings → Sandbox and Isolation**. If a command cannot run in the admitted directory or host, report that concrete limitation. See [Execution and permissions](../desktop/execution.md#session-permissions).

## Exec approvals

Use the native prompt for the exact command and its environment. See [Approvals](exec-approvals.md). A terminal acknowledgement, expired request, or command with no result does not establish overall success. On disconnect, check the original process or run before trying again.
