# Desktop approvals

## Inspecting the effective policy

Check the current conversation's permission mode, its actual session root, whether the Windows sandbox is active, and the specific native approval request. Desktop permission choices are per session. Their mapping and time of effect are in [Execution and permissions](../desktop/execution.md#session-permissions).

## Settings and storage

Use the session permission selector for mode changes and the current approval prompt for an individual command or operation. On supported requests, **Allow for this session** applies only to a matching command and environment under the same native session identity. A tool/plugin approval can offer a different set of options; follow only the choices attached to that request. The connection that submitted an external run retains its approval scope. A closed prompt, timeout, or disconnected client grants nothing.

The desktop presents scheduled-task approvals by their actual source. Changing a scheduled job and executing it use different policies. Apply the job's own permission setting for future runs in its task detail. See [Scheduled tasks](../desktop/execution.md#scheduled-tasks).

After an approval decision, look for the original tool or run result. Prior approval, permission mode, and a Stop acknowledgement do not prove that the task finished.
