# Desktop MCP App SDK

Import the local SDK as `desktop-app-plugin-sdk/mcp-app` from an App's TypeScript browser bundle. Pass `{ experimental: { [McpUiSharedHeader]: mcpAppHeaderCapability } }` as the App capabilities when the App renders a responsive toolbar.

Read the layout with `readMcpAppSharedHeader(app.getHostContext())` on initialization and host-context changes. While it returns a layout, hide the App title and reserve the specified left and right pixels in the top toolbar only. A missing layout restores the App's regular header. The desktop owns close, expand and sidebar controls. Continue handling App actions in the App's own iframe.

`isMcpAppReadOnly(app.getHostContext())` lets the App display its saved result without interactive controls. The host independently authorizes all server and file requests.

The host announces `OpenedFileMethod` in its experimental capabilities when the user opens a workspace file with the App. Read that file using bounded byte ranges from `McpAppOpenedFileCapability`. Each request uses `McpAppOpenedFileRead` and receives `McpAppOpenedFileReadResult`. Open the file again if the view or original file version expires.
