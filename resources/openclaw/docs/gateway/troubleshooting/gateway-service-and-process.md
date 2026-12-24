# Diagnose the desktop AI engine process

## Gateway service not running

Use the desktop title bar's startup or failure actions when shown. If the app
cannot start, use its repair entry. Follow [Desktop maintenance](../../desktop/maintenance.md)
for status, restart, and repair. The app owns the process and the active data
root. Check for a separately managed installation before using any system
service procedure.

## Unexpected Gateway exits

Read the reported failure and the [relevant app and Gateway logs](../../desktop/data-and-config.md).
If the engine is recovering, wait for the app to confirm readiness. If a task
was active, verify the exact run's disposition before resending its input.

## Gateway exits during high memory use

Use the engine failure detail and timestamped diagnostics to check the exit
reason. High memory use alone leaves the cause unconfirmed. Follow the
[desktop diagnosis and repair flow](../../desktop/maintenance.md#diagnose-and-repair)
for any actions offered for that failure.
