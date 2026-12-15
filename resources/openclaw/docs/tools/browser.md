# Browser tool

Use `browser` when the user asks you to open, inspect or act on a page. In desktop chat or scheduled tasks, omit `browser` to follow the current setting. Pass `browser=embedded` or `browser=chrome` for an explicit browser choice. In a Chrome side-panel conversation, omit `browser` and use the current turn's authorized document.

```json
{"action":"open","url":"https://example.com/"}
```

The browser is provided by the **Browser Control** extension. `status` shows capabilities for the current route. If no page is needed yet, `status` does not open one. Use the `browser-automation` skill for operational guidance when it is available and start with [browser tool actions](browser/agent-tools.md) for the current settings and workflow.

- [Desktop browser workspace](../desktop/browser-workspace.md) covers the live sidebar, annotations, recordings, manual takeover, and file delivery.
- [Chrome extension](../desktop/chrome-extension.md) covers the Chrome side-panel chat, desktop tasks in Chrome, and the site button integration.
- [Profile and login scope](browser/profiles.md), [sign-in](browser-login.md), and [troubleshooting](browser/troubleshooting.md) describe what to verify when a site or connection is unavailable.
- [web_fetch](web-fetch.md) is the separate document retrieval route for public or otherwise reachable text resources. Use `browser` for in-page interaction or a site session.
