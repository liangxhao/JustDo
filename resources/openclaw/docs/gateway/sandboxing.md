# Managed desktop sandboxing

Use **Settings → Sandbox and Isolation** (沙箱与隔离) for the desktop's Windows execution isolation. Local mode is the default. The Windows backend must pass its readiness probe to select sandbox mode. If the probe fails, use its observed error and available system preparation or diagnostic entry. An unavailable sandbox does not authorize a host fallback.

## What gets sandboxed

The ready Windows backend isolates admitted execution per session. Its rw workspace mount covers the admitted task directory, and networking is off by default. A separate setting permits sandbox networking when explicitly chosen. File and process isolation, session permission mode, and current tool policy all apply. Host-only capabilities are available only if the execution's actual tool projection permits them.

## Inaccessible generated-skills mountpoint

Approved external skill resources can be materialized read-only for the local Windows sandbox. Read them at their prompt-advertised paths. If an advertised file cannot be read, check the mount and skill status; editing ambient state paths or creating host aliases does not grant access. See [Skills](../desktop/skills.md) and [Execution and permissions](../desktop/execution.md#session-permissions).
