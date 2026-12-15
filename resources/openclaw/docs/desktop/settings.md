# Desktop settings

Use this page to identify the setting that owns a behavior in {{productName}}. Give the user the desktop entry and report the current effective value only when you can verify it. Defaults describe a fresh configuration. A saved preference can apply to a future session or run, and an unavailable model, plugin, or sandbox can still block the operation.

## Find the right setting

| User's question | Desktop entry and effect |
| --- | --- |
| Which model can I use? | **Settings → Model** (模型) manages providers, models, and supported defaults. The composer selects the current chat model. External runtimes have their own choices under the assistant profile and **Settings → External connections** (外部连接). |
| How do I change a session's command or file permissions? | Use the session's permission selector and actual working directory. The default affects new sessions. The current run keeps its admitted scope. See [Execution and permissions](execution.md#session-permissions). |
| Why is a run waiting, retrying, or delegating? | **Settings → Execution settings** (执行设置) controls time limits, defaults, visibility, capacities, approvals, retry budgets, MCP Apps, and Code Mode. See [Execution and permissions](execution.md#run-limits-retries-and-goal). |
| Can I run the task in an isolated checkout? | **Settings → Worktree** immediately saves whether the new-chat option is shown. The root and acceleration use a separate save action and apply to new checkouts. Select Worktree before sending a new chat. |
| Is Windows sandboxing active? | **Settings → Sandbox & isolation** (沙箱与隔离) shows Windows backend status and uses its own immediately saved controls. The mode applies when the required backend is ready and the setting has taken effect. Check the current run separately. |
| Which browser or proxy will the assistant use? | **Settings → Browser** controls built-in browser routing, Chrome setup, link opening, downloads, and browser proxy. The control toggle saves immediately. The proxy uses the settings save action. See [Browser workspace](browser-workspace.md). |
| Can the assistant control this computer? | **Settings → Computer Control** (电脑操控) owns the immediately saved switch, off by default. It requires the deployed local adapter, an image-capable session model, and tool admission. Use the product setting if the managed extension's generic switch is locked. Windows may show a local activity overlay; check the actual computer-tool result for completion. |
| Is this model or server using a proxy? | **Settings → Browser** controls the browser proxy. Check the application proxy in **Settings → General**, when offered, and the actual provider's network configuration for model connections. A connection test covers that test and its selected target. |
| Where do I change the app's own developer options? | **Settings → General** shows developer controls when the current build supports them. Webpage DevTools are in the browser workspace menu. |
| Where are disk usage and conversation retention managed? | Use **Settings → Session storage** for storage and archiving actions and **Usage** (使用统计) for token, model, and activity reports. Use each page's controls. See [Data and configuration](data-and-config.md) for state ownership and paths. |
| Can I move an existing installation's data? | The desktop data migration action is available in the installed Windows build. See [Maintenance](maintenance.md) for prerequisites and the supported workflow. |
| How do I make a capability available to an assistant? | Check the tool list in the current session and the relevant **Plugins** tab. See [Plugins and MCP](plugins-and-mcp.md) and [Skills](skills.md). |

Use **Settings → Assistants** for role identity and assistant defaults. Use **About & help** for the current version and supported repair or update controls. Appearance, shortcuts, and pet preferences control the desktop interface. The current instant-messaging settings screen is a placeholder. For CLI, ACP, and app-server clients, use [Desktop CLI and ACP](cli-and-acp.md) and [App-server](app-server.md).

## Network and developer controls

Select **Settings → General** and click the page heading ten times to reveal **Developer Mode**. The advanced section has the optional control UI, application proxy, outbound-header policy, startup and service diagnostics, and Gateway port. Use the save action associated with the setting. The application proxy is for models, Agent traffic, and other non-browser requests. Its default is direct. Use the separate browser settings for browser and supported `web_fetch` routing.

Outbound header rules apply only on supported request paths and matching URLs. Redirected requests must match the policy again. A successful model or MCP connection test covers that specific call and is not a guarantee about another client or execution path. Diagnose the exact request family, selected route and server result. Keep header values, proxy credentials, and authentication material out of the response.

## Models

- **Settings → Model** separates language, embedding, decision, speech recognition, speech synthesis, realtime voice, image, and video models. A provider's catalog, its connection test, and the selected model for a given purpose are distinct. Use the current confirmed capability before accepting image inputs or promising image, video, or voice output.
- Application defaults, assistant defaults, a current conversation override, and a scheduled task's override have distinct scopes. An external assistant's runtime is part of its profile. Its model menu reads that runtime's actual catalog for a new conversation; an existing external conversation retains the prepared runtime and model. Ask the user to select or correct a model in the appropriate UI when the required model is unavailable.
- Built-in models follow the current account and the deployment's model service. Use the app's account and connection-test flow. A configured custom provider uses the explicitly supplied endpoint, credentials, model ID, and capability settings. Keep credentials out of chat, project files, and command output. Use approved internal endpoints and configured providers.
- Model preferences are product-owned. Use the desktop configuration and supported runtime APIs for changes. Treat a saved model as applied to a send only when the runtime confirms its actual model. When diagnosing a failure, distinguish a missing catalog entry, a failed connection test, and a request that was rejected after execution started.
- Decision, image, and video defaults are explicitly selected where supported. A listed model alone does not activate those defaults. Speech recognition, synthesis, and conversation catalogs supply choices to their respective voice settings.

## Voice and transcription

| User wants | Use |
| --- | --- |
| Dictate into the desktop composer | **Settings → Voice → Speech to Text**. Select the recognition model and source, then start capture explicitly. Microphone detection tests the selected device independently. |
| Have a live voice conversation | **Settings → Voice → Voice Conversation**. Select a realtime model and voice. This feature uses the selected microphone and its own model; the recognition source and language settings do not control it. |
| Hear a reply | The reply-reading or speech-synthesis setting and its selected model and voice. |
| Transcribe an existing audio or video attachment | Use the admitted `transcribe_audio` tool for a supported attachment; the separate desktop audio import can produce a text draft. Local speech extensions have their own configuration and enable switch in **Plugins → Extensions**. A ready voice-input model alone does not enable that tool. |

Local model weights may need an explicit download from **Settings → Model** before a local model is ready. Online modes use explicitly configured service endpoints. An unavailable model or voice needs correction in its owning setting.
