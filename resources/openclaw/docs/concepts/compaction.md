# Context compaction in the desktop app

The native runtime can compact conversation context. Desktop progress and cancellation relate to the precise compaction in that conversation. Check an admitted matching result before calling it finished, and check the run separately. A timeout or connection loss can leave the result unknown.

For a visible manual compaction, use the actual session control and wait for its result. On reconnect, inspect the same operation. Avoid submitting another compaction or turn while the original request remains unresolved. After a runtime restart, surface an unconfirmed result if no authoritative completion can be read.

See [Execution and permissions](../desktop/execution.md#run-limits-retries-and-goal) for run and retry limits.
