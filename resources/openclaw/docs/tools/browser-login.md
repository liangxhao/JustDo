# Sign in on a browser page

Ask the user to complete login, CAPTCHA, second-factor authentication, and application or operating system permission prompts directly on the appropriate page. Do not request a password, one-time code, session cookie, or token in chat.

- **Desktop sidebar.** Tell the user the page label. If automatic browser work is active, ask the user to select **Stop task and interact manually** and wait for the manual-operation state. When the user continues, verify the target still exists and take a fresh snapshot. Never replay a prior form submission based on the old snapshot. See [desktop browser workspace](../desktop/browser-workspace.md).
- **Background or scheduled task.** A hidden page has no user-facing authentication prompt and cannot be shown directly. Ask the user to log in via a sidebar tab of the same embedded profile. Revisit the target after the login is confirmed. Sites that retain session state only in page memory or `sessionStorage` can still require a foreground workflow. See [profiles](browser/profiles.md).
- **Chrome extension.** The user signs in within Chrome. Check the same authorized document, or start a new turn from the intended page if login navigated or changed permissions. See [Chrome extension](../desktop/chrome-extension.md).

Some deployments configure the app's enterprise automatic login during Windows packaging. If it is enabled, open the normal business URL and let the site authenticate through the configured browser flow. If this fails, report the observed state or use the manual path. Avoid reconstructing browser authentication requests, copying credentials or assuming a new tab will reproduce a site's popup login state.
