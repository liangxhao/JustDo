# Troubleshoot the desktop Gateway

Use [Desktop maintenance](../desktop/maintenance.md#diagnose-and-repair) for
diagnosis and repair, or call `product_docs` with page `maintenance`. Verify
the [active data paths](../desktop/data-and-config.md) before inspecting logs
or reporting the configuration in use.

## Gateway service not running

If the title bar reports a startup or recovery failure, follow the
[desktop process checks](troubleshooting/gateway-service-and-process.md).

<a id="split-brain-installs-and-newer-config-guard"></a>
<a id="macos-launchd-supervisor-loop-with-duplicate-gateway/node-launchagents"></a>

## Installation and process ownership

Verify which app release and active data root own the failing Gateway. If
another OpenClaw installation is present, identify its process and data root
separately before applying a change. Use [desktop maintenance](../desktop/maintenance.md)
for the app's lifecycle or an interrupted upgrade.

## Gateway exits during high memory use

Use the [desktop process diagnostics](troubleshooting/gateway-service-and-process.md#gateway-exits-during-high-memory-use)
to verify the reported reason for the exit.

## Gateway rejected invalid config

Run the desktop diagnostic scan and follow the reported repair scope. For a
valid Gateway config that appears to have the wrong settings, check the
[setting's owner](../desktop/settings.md) and the current engine state.

## Agent run failed with a storage error

Check the exact run outcome and the [active data paths](../desktop/data-and-config.md).
Use [desktop diagnostics](../desktop/maintenance.md#diagnose-and-repair) if
the error indicates a storage problem in this installation.

<a id="dashboard-control-ui-connectivity"></a>

## Control UI connectivity

Check the app's engine status first. The optional native Control UI has its
own enablement in the [developer controls](../desktop/settings.md#network-and-developer-controls).
For product CLI, ACP, or app-server connections, follow the relevant
[desktop client guide](../desktop/cli-and-acp.md).

## No replies

Check the actual session's model, pending approval or question, and run
status. Use the [whole-run execution evidence](../desktop/execution.md) before
claiming failure, success, or a safe retry.

<a id="anthropic-429-extra-usage-required-for-long-context"></a>
<a id="local-openai-compatible-backend-passes-direct-probes-but-agent-runs-fail"></a>

## Model request failures

Use [Desktop settings](../desktop/settings.md#models) to identify the actual
provider and model. Inspect the result of the same failing request. A
provider connection test covers that test's target and request.

<a id="cron-and-heartbeat-delivery"></a>

## Scheduled task results

In **Scheduled Tasks**, check the job's current state, exact native run, and
results inbox. See [Desktop scheduled tasks](../desktop/execution.md#scheduled-tasks).

<a id="channel-connected-messages-not-flowing"></a>
<a id="node-paired-tool-fails"></a>

## External clients and tools

Check [channel support](../channels/index.md) and the current session's
available tools before applying native channel or node instructions. Use the
[desktop client guides](../desktop/index.md) for supported product connections.

## Browser tool fails

Check the current session's admitted browser route and target using the
[desktop browser guide](../desktop/browser-workspace.md#diagnose-browser-problems).
