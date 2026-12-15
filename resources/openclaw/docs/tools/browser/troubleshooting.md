# Troubleshoot browser actions

| Symptom | Check and act |
| --- | --- |
| `browser` is absent | Verify this session's tool inventory or capabilities, then check **Browser Control** in Plugin Hub. A restricted sandbox or external session can leave the tool unavailable. Use the current session's allowed capabilities. |
| Embedded control is blocked | Check Settings → Browser → **Allow the assistant to control the built-in browser**. Enabling it affects subsequent browser operations under the current session policy. If the current target became unavailable, inspect the page state and start a new user turn for any route switch. |
| Chrome cannot connect | For side-panel chat, check the running app and bundled extension. For desktop page automation, test the extension relay or the authorized remote-debugging connection. Pairing and page sharing are separate. See [Chrome extension](../../desktop/chrome-extension.md). |
| Page or element permission expired | Check `tabs` and `status` within the same turn. Use a fresh snapshot for stale refs. If a Chrome document, tab permission or side-panel binding changed, obtain a new user turn on the intended authorized page. |
| Tab capacity reached | Reuse an appropriate authorized tab, or close an owned tab known to be no longer needed. Count all profiles, foreground and background pages, and pending creations. Follow the tool's reported limit. |
| Login or file dialog needs manual input | Use [browser sign-in](../browser-login.md) for authentication and [desktop browser workspace](../../desktop/browser-workspace.md) for handoff, upload, and download. A hidden page cannot be shown directly for manual input. |
| A write, export or upload timed out | Check the original target and the site's receipt or status before repeating. If a download is involved, inspect the recorded transfer state and workspace file. An unknown result can still have changed the site. |
| A page or `web_fetch` has network errors | Check the actual tool route, the current Browser proxy preference for the embedded browser or `web_fetch`, and Chrome's network settings for a Chrome-owned request. A proxy preference leaves session permissions and target access rules in force. |
