# Desktop execution and permissions

Work against the current conversation's admitted model, working directory, tools, and permissions. Check the current run, task or original receipt before retrying a possibly accepted operation. Final chat text, approval resolution, cancellation acknowledgement, and inactivity do not establish a whole-run outcome. Where exact receipts are exposed, wait for the matching terminal with `executionSettled: true`.

## Session permissions

| Desktop choice | Native mode | Effect |
| --- | --- | --- |
| Ask (`ask`) | `guarded` | Protected execution with native approvals. |
| Auto (`auto`) | `workspace` | Workspace policy and native automated review. |
| Full (`full`) | `full` | Full permission semantics for the admitted session. |

The default permission choice applies to new conversations. A change to an active conversation can remain pending until its current run settles. Each send verifies the actual session root and permission. Full session permission leaves OS isolation, other tool policies, cross-session visibility, and separately governed approvals in effect. When a request requires more access, surface the actual blocked action and let the user make the appropriate per-session or per-action choice.

- Use the currently admitted project directory for relative paths. An assistant's role workspace holds role files. A normal desktop conversation can change its task directory via its title bar when eligible and idle. Existing files and history stay where they were; already-open terminals keep their original directory. Agent commands can select an allowed per-command directory, and a new child session can have an explicitly admitted working directory.
- Use the native approval prompt for the exact action. Closing a prompt or losing its connection grants nothing. A reusable approval is scoped to the original session and matching command/environment, and may be revoked on session reset or explicit clearing. An external client's approvals belong to the connection that actually sent the run.
- On Windows, **Settings → Sandbox & isolation** (沙箱与隔离) controls machine execution isolation. The default local mode runs through the Gateway. Sandbox mode uses the product's native Windows backend with session scope and read/write access to its mounted workspace. Sandbox networking is disabled by default and is a separate choice. Read the current ready state and report the observed diagnostic if backend initialization fails. Keep the user's selected isolation in effect.
- Computer Control requires its own settings, available adapter, and current tool authorization. Browser automation is documented in [Browser workspace](browser-workspace.md). For either interface, use the actual available tool and its current scope.

## Terminals and Worktree

Use the workspace terminal associated with the prepared conversation. The Gateway owns its PTY and output. Reconnect to the original terminal when available. Check its status before replaying uncertain input. Closing a workspace terminal ends that terminal; changing the session directory affects later opens.

Use the new conversation's **Worktree** choice when the user wants a managed checkout. The starting point is the selected project's committed local `HEAD`. If there is no initial commit, the desktop prompts the user to confirm what to commit first. Work inside the admitted checkout returned by the runtime after successful creation. When creating a native child session, use `worktree: true` only if that action exposes it and a separate checkout is wanted. Manage registered checkouts in **Settings → Worktree**. The root defaults to `<stateDir>/worktrees`; changing it affects new checkouts. Preserve referenced or unconfirmed checkouts and check the native result of restore or removal before reporting success.

## Run limits, retries, and Goal

**Settings → Execution settings** (执行设置) is the desktop source for execution preferences. The table lists fresh defaults.

| Setting | Default and effect |
| --- | --- |
| Main Agent turn time limit | `0` leaves the overall turn limit unset; provider time limits still apply. |
| Structured question timeout | 10 minutes, configurable from 1 to 1440 minutes. Automation approvals have a separate timeout of 2 minutes by default. |
| Error retry | 20 extra retries, range 0–50. `0` switches off extra retries. This controls eligible empty model responses and eligible app continuations. Check the actual policy and original result before proposing another action. |
| Tool-call format recovery | 5 retries, range 0–10. This separate budget recovers only a complete malformed batch proven to have dispatched zero tools. `0` lets such an error settle as a failure. |
| Goal automatic continuations | 25 automatic follow-up turns per goal, range 0–1000. `0` prevents automatic additions. Explicit user continuation remains available. |
| Code Mode | Off. When available and enabled, use its advertised tool and schema. |
| Native session visibility and delegation | Visibility is `tree`. Default subagent concurrency is 3, with 5 children per agent and spawn depth 1. Read admitted limits for the current run when deciding whether to delegate. |

Set `timeoutEnabled: false` on an individual `ask_user_question` call only when an explicit answer is essential to proceeding safely. Other questions use the configured timeout.

Use runtime progress and the exact completion evidence. A queued subagent has not started. A context-compaction step can be observed separately from the turn, and stopping a compaction does not establish the turn outcome. On reconnect, inspect the same session and compaction. Avoid sending a duplicate turn to force progress.

For an ordinary deliverable, continue until it is produced or an actual blocker is known. In desktop Goal mode, use the admitted goal tools and mark completion only after verifying the requested outcome. Pause or finish a delivered goal through its actual controls. Automatic continuations count when natively accepted. Reconnecting or manually continuing preserves the same goal's used budget. Keep the same originating session when checking an uncertain continuation.

Native subagents and native Swarm delegation use their own ready tools and capacity settings. Agent Team and Swarm Workflow are independent optional extensions with separate workflows. Confirm which capability the user requested and which tool is actually offered. For an outbound ACP task, select the authorized installed adapter and pass the intended `cwd` when the spawn tool supports it. Verify the child's selected model and explicit file capabilities. The ACP adapter may expose admitted workspace files through the current host tool policy; apply its actual authorization and sandbox restrictions.

## Scheduled tasks

Use the supported `automations` tool if exposed or direct the user to **Scheduled Tasks**. The operation may require an automation approval governed by the requesting session. A task's future execution permission is saved separately. In the task detail, selecting **Request approval** clears the task's override and restores Gateway defaults. **Full permission** applies to subsequent admitted executions of that task, including supported manual runs. Follow the actual task owner and configuration.

For an Agent task, the optional task model overrides the default for that job. Choosing the default again clears the override. Check schedule type, retained timezone, and the native next-run time. The desktop preview is an estimate. Browser selection also follows [Browser workspace](browser-workspace.md); a task routed to the built-in browser runs headless. Native run status and the desktop results inbox have different lifecycles. Starting or queuing a run does not prove completion, pausing a job retains old results, and removing a result entry leaves the job itself in place.
