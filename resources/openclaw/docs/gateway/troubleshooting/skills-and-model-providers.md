---
title: "Troubleshoot skills and model access"
summary: "Find the effective skill and diagnose missing eligibility or model settings in the desktop app."
---

# Troubleshoot skills and model access

## Skills

Confirm the actual assistant and selected project, then inspect the
[winning skill and its status](../../desktop/skills.md). Distinguish a
missing source, a same-name override, a disabled skill, and unmet dependencies.
If a skill uses a link, inspect the actual source and only use trusted,
authorized targets. Opening a linked location does not make it eligible, and
sandboxed runs may receive only the materialized copy.

## Models

Check [desktop settings](../../desktop/settings.md) to find the active model,
configured provider, and current engine state. An available skill can still
require a model capability or a tool outside the current turn's scope.
Use the app's diagnostics for connection or readiness failures.
