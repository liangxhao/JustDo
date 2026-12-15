# Browser profiles and page scope

The embedded Chromium browser has a default profile, an imported profile and isolated named profiles. Foreground and hidden pages in the **same** profile use the same persistent cookies, local storage, IndexedDB, site workers and HTTP authentication cache. Each tab retains its own page memory and `sessionStorage`. The user's normal Chrome profile and the embedded browser have separate storage.

Use `profiles` and `tabs` to confirm the available profiles and visible targets when supported by `status`. Keep the selected profile for every later action on a target. When tab capacity is reached, look for a suitable owned tab to reuse. The capacity counts foreground, background and pending tabs across profiles for that conversation.

The browser menu can import supported Chromium data into the application's browser. User import and the tool's named-profile import have different targets. The user's saved-password flow in the default or imported sidebar profile is a user interaction. A hidden page can use an existing login in its profile but does not display authentication prompts or use the sidebar password-fill UI. For manual authentication, use [browser sign-in](../browser-login.md).

Chrome shares a page through the current turn's tab authorization or the desktop extension relay's Tab Access. A Chrome DevTools connection used for desktop tasks is limited to that turn's task-created tabs. Use the [Chrome extension guide](../../desktop/chrome-extension.md) for connection and authorization. Profile settings for the embedded browser and the Chrome extension are controlled through their respective application or extension settings.
