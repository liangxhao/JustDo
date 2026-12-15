# Model selection in the desktop app

Use the current session's prepared model. A provider catalog describes available choices. The application default, assistant default, session override, and task-specific override each have their own scope. The external assistant's model comes from its configured runtime and an existing external conversation retains its prepared selection.

The composer exposes the current conversation model. **Settings → Model** owns the configured providers and capabilities. A decision, image, or video capability with no selected default can remain unavailable even if models are listed. For speech categories, choose the model in the consumer's settings once the catalog entry is ready. See [Desktop settings](../desktop/settings.md#models).
