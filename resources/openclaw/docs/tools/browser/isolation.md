# Browser isolation

The [desktop browser workspace](../../desktop/browser-workspace.md) binds actions to the current session and page. Foreground and background pages in the same embedded profile can share persistent storage. Named and imported profiles, page-local state, and user Chrome have the distinct boundaries in [browser profiles](profiles.md). A sandboxed session can lack host browser access even if the desktop user can browse. Check its actual tool permissions.
