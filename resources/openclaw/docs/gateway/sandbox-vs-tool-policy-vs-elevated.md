# Sandbox, tool policy, and session permissions

Check three facts for the current execution:

1. The selected and ready environment, local or Windows sandbox, sets process and filesystem isolation.
2. The current tool policy determines whether the requested tool is offered and can run.
3. The admitted session mode and working directory determine the request's command and file scope. A native approval can add permission for the specific operation when offered.

Treat a denial at its owning boundary. A tool or session permission change does not bypass sandbox isolation. For current UI controls and effective behavior use [Sandboxing](sandboxing.md) and [Desktop approvals](../tools/exec-approvals.md).
