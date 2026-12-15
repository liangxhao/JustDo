# Set up browser access

The desktop application supplies its embedded Chromium browser. In Settings → Browser, check **Allow the assistant to control the built-in browser**. Check **Browser Control** in Plugin Hub for Agent tools. Manual browsing is available from the workspace sidebar. See [desktop browser workspace](../../desktop/browser-workspace.md).

To use the user's Chrome, follow [Chrome extension setup](../../desktop/chrome-extension.md). Start from the extension bundled with the app or the desktop's Chrome remote-debugging settings. Use `browser` → `status` to check availability for the current session. Installing Playwright or changing a Gateway browser profile does not enable these product connections.
