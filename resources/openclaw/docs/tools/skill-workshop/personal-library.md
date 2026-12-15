---
title: "Personal skill library"
summary: "Use a personal-library skill when the current turn exposes its authorized native tool."
---

# Personal skill library

Use this workflow when the user asks to create or revise a library skill
and the current turn advertises `skill_library` with the required authorization.
Use the advertised actions and resolved skill identity. Read the current
revision before an update and pass the expected revision when required.
Publish only the user's requested changes. Follow the actual schema to
choose whether the library skill is visible in a session.

The user's file-based personal directory is `~/.agents/skills/`. For this
directory, project-owned skills, or shared app imports, use the
[Desktop skills](../../desktop/skills.md) guide. Use the
[Workshop](../skill-workshop.md) for eligible assistant-owned skills.
