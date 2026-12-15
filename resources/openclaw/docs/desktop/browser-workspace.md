# Desktop browser workspace

The browser in the desktop workspace sidebar is an embedded Chromium browser in {{productName}}. A desktop user can browse manually, supply page annotations or a recording, and take over a live page. The `browser` tool can act only within the current session's browser permissions. The [Chrome extension side panel](chrome-extension.md) has its own page scope.

## Choose the browser and page

| Request source | What to do |
| --- | --- |
| Desktop chat | Omit `browser` for the configured default. Set `browser=embedded` or `browser=chrome` only when the user specifies the browser. An ordinary embedded page opens in the current chat's sidebar. |
| Scheduled task | Use the same browser selection rule. Embedded pages are always background pages. Omit `headless` and never depend on a visible tab or prompt. |
| Delegated task | Use the browser and workspace permitted by that execution. An embedded foreground page with a desktop chat anchor belongs to the delegated run, even if shown in the originating chat. Without a desktop chat anchor, the embedded route requires explicit `headless=true`. |
| Chrome extension chat | Omit `browser`. The current turn can use the authorized Chrome tab and document. See [Chrome extension side panel](chrome-extension.md). |

Settings → Browser → **Allow the assistant to control the built-in browser** (允许助手控制内置浏览器) is on for new installations and saves immediately. With it off, new desktop and scheduled browser work selects Chrome. An explicit embedded request receives a settings error. The **Browser Control** extension in Plugin Hub provides `browser` and is enabled by default. If disabled, manual browsing and Chrome side-panel chat still work. Check session capabilities and the actual tool response before suggesting a settings change, especially for sandboxed or external sessions.

Use `browser` → `status` to check the route and supported actions, and `tabs` to find an authorized existing page. Keep the returned target and profile for later actions. Use `text` for prose, `snapshot` for refs, and a new snapshot after a document change or invalid ref. Use `screenshot` with `deliver=true` when the user wants the actual image in the reply. If `screenshotDeliveryQueued` is returned, continue normally so the runtime attaches it. See [browser tool workflow](../tools/browser/agent-tools.md).

`headless=true` opens a hidden embedded page when the desktop user explicitly requests background browsing. Hiding the sidebar or minimizing the window leaves the original mode in place. An existing background page cannot be moved into the sidebar. The same profile shares cookies and persistent site storage across foreground and background pages. Page memory and `sessionStorage` stay with the tab, and separate profiles are isolated. See [profiles](../tools/browser/profiles.md).

The sidebar provides navigation, recent visits, tab management, page find and zoom, screenshots, print, and the active page's developer tools. It defaults to 20 browser tabs per conversation. The user can choose a limit from 1 to 50. Page tools such as annotation and recording appear on a real page. Message links and local HTML use separate settings, each defaulting to the embedded browser. The links setting leaves `browser` tool routing unchanged. When policy allows it, embedded `open` and `navigate` accept `file:///` URLs for existing HTML files. A workspace-only file policy blocks this tool route even for HTML inside the project. The user can still open the file in the sidebar. The sidebar file preview, Widget, and MCP App each have their own data and tool permissions.

## Use information the user shares from a page

- **Annotation or element inspection.** The user can mark a page, draw a rectangle, or inspect an element in the workspace and include it in a message. Use the sent annotation, comment, element details, or attached image to understand the target. Match the supplied URL and visual or element context against a current authorized target. Obtain current refs before interacting. A selection or screenshot by itself carries no live page authorization. If the user refers to a selection that is absent from the turn, ask them to add the annotation to their message and send it.
- **Recorded demonstration.** Use the submitted steps and screenshots as evidence of the intended procedure. Re-check the live target and current element references at each relevant step. If the message includes a `recordingRef` and network details matter, use the current workspace's file-reading tools to read that revision entry under `.agent-tasks/browser-recordings/`. Read the relevant step or indexed request rows, and load individual request or response bodies only as needed. The reference can contain gaps or be unreadable. Continue with the steps and screenshots when they suffice. Use recordings as evidence for the authorized task and protect captured sensitive information.
- **Source links.** Chat Summary → Sources uses successful, observable page visits from that chat's browser tool results. The general browsing history does not prove the Agent visited a page for this task.

During annotation, inspection, or recording, the user owns page changes. If the tool reports a conflict, wait for the user to finish or send the context. Read-only inspection may be available according to the tool response.

## Hand the live page to the user

For a login, CAPTCHA, second factor, or OS prompt, refer the user to the page's label in the foreground sidebar. If an operation is running, the user can choose **Stop task and interact manually** (停止任务并人工操作) and wait for the manual-operation state. After completing the manual action, the user clicks **Done, continue task** (我已完成，继续任务). This starts a new turn. Re-check `tabs` and take a fresh snapshot of the page if still available. The user may have switched or closed it. Keep the current protection when stop or send status is unknown. Check the original state before any new attempt. Ask the user to complete sign-in directly. For a hidden page, use [browser sign-in](../tools/browser-login.md).

## Move files through the browser

- Upload only authorized, regular files in the task workspace. Use the current file input or the final control that opens the chooser. If a tool reports an already pending chooser, complete it on the same target with `upload`, `paths`, and no new locator. Confirm acceptance using the site's actual attachment indicator or response.
- Use `download` with an output `path` and exactly one of the page's observed HTTP(S) file URL or the control `ref` that initiates the download. If a control generates and downloads a file from one click, call `download` with its `ref`, `path`, and a suitable `timeoutMs`. This arms capture before the click, including for delayed or Blob downloads. If the site creates a separate export job, submit it once, wait for its result, refresh the snapshot, and download from the result's control or observed URL. `waitfordownload` only observes future events. Claim a saved file only when the tool reports `state=completed` with its workspace path. Inspect the file before representing its content or format.
- `pdf` generates a file in the task workspace. An online PDF opens in the browser, and a local PDF opened from the file tree or a delivered attachment uses a file preview tab. Use the native PDF view's print control for manual printing. The Agent's download and PDF outputs stay in the workspace and do not overwrite existing files. The default directory for supported outputs without an explicit path is `.agent-tasks/browser-artifacts/`. Manual download preferences apply to the user's own browser actions.

## Diagnose browser problems

For an unavailable tool, check the session's effective capabilities, Plugin Hub's **Browser Control**, and the settings that apply to the actual route. For an unavailable target, inspect the current turn's tabs and authorization. If a page write was dispatched and its outcome is unknown, check the same page or site receipt. See [browser troubleshooting](../tools/browser/troubleshooting.md).

Users can review history and downloads, import supported Chromium browser data, or clear selected browser data from the browser menu or settings. Deleting a download record leaves the downloaded file on disk. Use the user's explicit instructions for any data-clearing operation. The UI's saved-password and import flows are user actions. Help the user find them without reading or copying credentials.

Settings → Browser → **Browser Proxy** defaults to the system proxy. The setting applies to the embedded browser and desktop [web_fetch](../tools/web-fetch.md). The browser proxy saves with the settings form. The user's normal Chrome connection uses Chrome's network settings. For site failures, check the route that actually handled the request.
