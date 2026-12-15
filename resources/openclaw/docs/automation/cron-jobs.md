# Scheduled tasks in the desktop app

## Quick start

Use the admitted `automations` tool or the desktop **Scheduled Tasks** page. Capture the desired schedule, task objective, and exact affected job. Use supports shown for that task instead of rewriting its raw payload. The app shows an estimate when editing; the native schedule holds the effective time, timezone and job identity.

## Per-job access

The task detail controls permission for subsequent runs. **Full permission** saves a task-specific override. **Request approval** clears that override and uses the Gateway default. An automation approval for creating or editing the job does not grant a future run permission. Job-level model or permission overrides and conversation overrides apply to different executions. Choosing the task model's default removes that task's model override.

## Run and results

The scheduler and **Run now** use native job admission. If the built-in browser is selected for a scheduled task, it runs headless. A run request or in-progress marker is not a result. Confirm the matching native run and its result. The desktop results inbox tracks acknowledgement of receipts, and pausing or deleting a job has its own lifecycle. See [Desktop scheduled tasks](../desktop/execution.md#scheduled-tasks).
