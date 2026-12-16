---
title: "Skills in the desktop app"
summary: "Choose a skill installation scope, resolve the winning copy, and verify eligibility in the current session."
read_when:
  - "A user asks to install, create, update, remove, or troubleshoot a skill"
  - "A skill is missing, shadowed, or loaded from an unexpected directory"
---

# Skills in {{productName}}

Use the skill advertised for the current turn when it matches the task. Read its
`SKILL.md` and only the supporting files needed for the request. In a sandbox,
use the read locations from the current turn, which may point to materialized
copies. Skill availability and tool authorization are independent.

## Choose where to install

| User's intent | Use this location or entry point |
| --- | --- |
| Import the user's skill into this desktop app for shared use | Plugins → Skills → local import. Select a folder or a supported archive (`.zip`, `.tar`, `.tar.gz`, `.tgz`). The app installs into `<stateDir>/skills/<skill-id>/` with the ID derived from `SKILL.md`. |
| Keep the skill with the active project | Put it in `<project>/skills/<skill-folder>/` or follow the project's existing `<project>/.agents/skills/<skill-folder>/` convention. Confirm the session's selected project first. |
| Use the same personal skill across local apps that recognize Agent Skills | Put it under the desktop app user's `~/.agents/skills/<skill-folder>/`. The managed runtime discovers this root by default. |
| Author a versioned personal library skill | Use the authorized `skill_library` tool. The Gateway owns the library entry and its revisions. Use the returned skill ID. This workflow has its own storage and activation rules. |
| Create or revise a live skill using the current assistant's Workshop | Follow the advertised `skill_workshop` schema and use the skill creator when available. For learning from a conversation, use the supported native `/learn` flow. |
| Install or update a skill supplied by an extension | Use the parent extension's installation or update entry. |

A skill is a folder with `SKILL.md` and any supporting files. Include a valid
`name` and `description` in frontmatter. An existing project's skill source can
be edited under that project's normal workflow. For a live Workshop or
personal-library skill, use its advertised editing capability, identity, and
revision. The current schema determines which operations are available.

Resolve `<stateDir>` using [Data and configuration](data-and-config.md).
Extensions generate `<stateDir>/plugin-skills`. For a local install without a
requested project or personal scope, use **Plugins → Skills → local import**
or an authorized app import operation. If the Agent cannot import it, provide
the skill folder for the user to import. Keep temporary and evaluation files
in the project, for example under `.agent-tasks/skills/<skill-name>/`.

Verify the effective roots for the current app and session before reporting
them. A directory listing only proves the folder exists.

Check the existing managed copy before import. Importing a skill with the same
ID replaces that copy. Treat it as an update when the user intends to replace
the managed version, then verify the winning source for the intended session.

## Resolve the winning file-backed skill

The runtime compares the `name` in `SKILL.md`. Highest precedence first:

1. The selected session project's `skills/`, then `.agents/skills/`, when the
   session has its own project source. For an app-managed Worktree, use the
   session's recorded skill source. Discovery does not walk up parent folders.
2. The assistant role workspace's `skills/`, then `.agents/skills/`. Its
   default location is `<stateDir>/agent-workspaces/<agentId>/`.
3. The running app user's `~/.agents/skills/`. This has the
   `agents-skills-personal` source.
4. `<stateDir>/skills/`, shared across the app's assistants, subject to eligibility.
5. The current assistant's Workshop skills under
   `<stateDir>/agents/<agentId>/agent/workshop-skills/`.
6. Skills shipped with the runtime. Custodian skills are scoped to the
   configured system assistant.
7. Additional configured directories in `skills.load.extraDirs` and skills
   declared by enabled extensions.

The native resolver chooses a source before checking enablement and dependencies.
Disabling the winner or leaving its requirements unmet does not select a lower
copy. A removed winner can expose a lower copy after rediscovery. The global
Plugins skill list shows the assistant-side inventory. It may differ from the
effective snapshot of a conversation with its own project.

If an authorized operator is configuring discovery, reserve
`skills.load.extraDirs` for explicitly approved additional roots. That setting
registers a low-priority source. The default roots already participate in
discovery at their existing priority. The selected user and actual session
still govern visibility.

## Verify install, update, or deletion

1. After a sanctioned app import or removal, read the operation result and the
   refreshed Gateway inventory. The app requests `skills.status` with
   `refresh: true` using its administrator connection. An ordinary Agent or
   read-only client can inspect status within its scope without forcing refresh.
2. Record the effective name, source, and directory. Check disabled status,
   eligibility, missing dependencies and the assistant allowlist. An explicit
   per-assistant allowlist replaces the default list. An empty list selects no
   names by default. Skills from the `openclaw-workshop` source and explicit
   session overrides have separate selection rules. Check the current snapshot.
   An `anyBins` requirement is met by one listed binary.
3. In the intended assistant and project, verify the next admitted turn sees
   the expected copy. External filesystem changes can take time to appear.
   File creation on disk and successful discovery are separate observations.
   Report a committed file change and a failed or unavailable refresh separately.
4. For removal, verify the exact source and path. The managed copy can be
   removed through Plugins. The personal root is managed by the user and can
   contain links to other locations. Open its actual location for inspection
   and keep deletion scoped to the user's intended files. Extension-owned
   files follow the parent extension. Workshop archive and restore use the
   native Workshop owner.

Use existing local components and trusted offline packages or configured
internal sources to satisfy dependencies. See [Skills configuration](../tools/skills-config.md)
and [Skill Workshop](../tools/skill-workshop.md).
