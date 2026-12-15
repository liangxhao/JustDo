---
title: "Skill Workshop"
summary: "Use the app's native Workshop to create, revise, audit, archive, and restore learned skills."
---

# Skill Workshop

A request to learn from a conversation can use the native `/learn` workflow
when it is available in the current chat. For explicit authoring, invoke only
the currently advertised `skill_workshop` actions under the current turn's
authorization. Ordinary accepted modifications apply immediately, preserve
versions, and can be archived or restored through their native owner.
Background learning is off by default. With proposal mode configured,
background drafts are reviewed in Plugins → Skills → Skill Workshop.

The app opens the main assistant's Workshop from Plugins. The owner handles
files under `<stateDir>/agents/<agentId>/agent/workshop-skills/`. Live changes
should go through that owner. Follow the
[personal-library schema](skill-workshop/personal-library.md) and its
identity and revision if it is offered. See [desktop skill scope and
verification](../desktop/skills.md).
