# Gateway in {{productName}}

The desktop app owns its Gateway process, its active configuration, and its
engine status. Use [Desktop maintenance](../desktop/maintenance.md#check-or-restart-the-ai-engine),
or call `product_docs` with page `maintenance`, to check readiness and handle
startup failures. Use [Managed Gateway configuration](configuration.md) to
find the settings and configuration for the current installation.

<a id="multiple-gateways-same-host"></a>
<a id="existing-system-launchdaemons"></a>

## Supervision and service lifecycle

Start the desktop app and use its AI engine controls. Follow the app's repair
flow when startup fails. Standalone OpenClaw service installation and lifecycle
commands apply to separately managed deployments. Use the desktop controls
for the app's process and [active data paths](../desktop/data-and-config.md).

<a id="module-compile-cache"></a>

## Operational checks

The desktop app manages its bundled runtime and startup configuration. Use
the app's engine diagnostics to investigate slow startup.
When troubleshooting a connection, identify the client and the exact failed
request. For app CLI or ACP access, use [the desktop client settings](../desktop/cli-and-acp.md).
If the title bar reports an engine failure, see [desktop engine troubleshooting](troubleshooting.md).
