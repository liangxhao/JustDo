# Agent Team

Optional OpenClaw collaboration and group discussion plugin, with independent
Native, desktop Main, Browser and history presentation entries.

This package owns Team mode prompts, discussion input protocols and business
ledgers. The composer sends the selected prompt through ordinary chat. Runtime
Services provides inert storage and exact receipt reconciliation. Team tools use
the pure App SDK policy contract to check planning restrictions where they apply.
Native backend RPC still requires OpenClaw's trusted installation admission;
desktop companion code approval does not confer that trust.

Uninstalling withdraws business and UI contributions. Existing assistants,
sessions, native history, team metadata and unresolved safety receipts remain for
reinstallation. Unknown sends and launches are never replayed automatically.

The host prepares the SDK-managed `plugin-data/agent-team/` directory. Native
discussion and summary receipts and member identities use `discussion-receipts/`,
`summary-receipts/` and `discussion-subjects/`. Uninstall preserves these records and any existing
`launch-receipts/` files. Maintenance reconciles previously enrolled launches
through the matching Main and Runtime Services receipts. The plugin requires App SDK 1.5
for retained data and bounded preparation waits. Product metadata and workspace
attachments keep their own storage ownership.

Members can independently select OpenClaw, Codex or Claude Code through their assistant defaults. New conversations and rooms retain their original runtime/model choice; profile edits do not retarget an existing session. Conversation, collaboration, discussion and organizer qualifications are separate. The current heterogeneous subset requires local full permissions; organizer and summary source remain OpenClaw. See [member runtime integration](integration.md#成员运行时的固定与恢复) and [validation limits](validation.md#异构成员运行时验收).

## Development

Install the declared dependencies in this package, then run:

```bash
npm run check
npm run build
npm test
```

See [test setup](../../../../plugins/extensions/agent-team/tests/README.md) for business fixtures and the optional host profile. The [bundled skill](../../../../plugins/extensions/agent-team/skills/agent-team/SKILL.md) contains model-facing collaboration guidance. Host/native integration probes require an explicitly provided compatible host and prepared runtime.

Supported Node, OpenClaw, SDK and UI dependency ranges come from
[package.json](../../../../plugins/extensions/agent-team/package.json). The Native manifest and desktop companion declaration
are [openclaw.plugin.json](../../../../plugins/extensions/agent-team/openclaw.plugin.json) and
[app.plugin.json](../../../../plugins/extensions/agent-team/app.plugin.json). Build and test success does not grant Native
installation trust or prove production model and installer acceptance.
