---
title: "Desktop diagnostics, repair, and maintenance"
summary: "Follow the app's supported diagnostic, repair, upgrade, backup, and data relocation flows."
read_when:
  - "A user asks to run Doctor, repair startup, update, uninstall, reset, or back up the app"
  - "An engine is unavailable or the active data location needs to be moved"
---

# Maintenance in {{productName}}

Use the app's maintenance flows against its [active data paths](data-and-config.md).
The desktop app manages the installed runtime, Gateway lifecycle and database
ownership. A separate global OpenClaw CLI, service install, updater, or reset
command does not administer this installation.

## Check or restart the AI engine

When the title bar shows engine startup or recovery, wait for that operation.
If it shows an engine failure, open the failure detail and follow the
diagnostics below. The startup indicator is normally hidden once the engine
is ready. Verify the affected feature or check the [desktop CLI status](cli-and-acp.md#cli)
when you need a readiness check.

For an authorized restart, use **Restart AI engine** beside **AI Engine Port**
in the developer controls under **Settings → General**. Use the [settings guide](settings.md#network-and-developer-controls)
to find those controls. When the engine is running, use this action to apply
a saved port change. Wait for any pending restart before trying the affected
operation again. Leave process and service management to the app.

## Diagnose and repair

1. In the running app open **Settings → About & help** (关于与帮助) and select
   **Run diagnostics** (运行诊断) when the button is available. The title bar's
   engine failure detail can also open diagnostics. When the app cannot open,
   use the native error dialog's repair entry or, on a Windows installation,
   the **Repair Mode** shortcut in the install directory.
2. Use the reported problem, impact and proposed action. The normal app scans
   read-only. Approved repair runs with the ordinary app closed. It backs up
   affected data, applies the scoped fix and verifies the written result.
3. Supported automatic repairs include the exact old Gateway bind value
   `localhost` to `loopback`, recovery of a complete valid config after invalid
   leading text, and rebuilding damaged managed indexes in the app database.
   Truncation, external config includes, corrupted SQLite data pages and
   missing install resources can require further action. Keep the source
   files and use the scoped diagnostic report when the checker cannot repair.
4. Verify normal app initialization. For a Gateway issue, also verify readiness
   after the app reopens. A visible window or started process alone leaves
   engine readiness unconfirmed.

Do not run a generic Doctor rewrite, delete the data root, or edit SQLite
files while the app owns them. Use the approved product repair flow or give
the user the exact failure and supported next step.

## Update, reinstall, or uninstall

Use the update or installer supplied for this app through the organization's
distribution, and follow the app's update prompt when available. Use the runtime
shipped with that desktop release. The app and the bundled runtime have their own
version numbers. Global package-manager updates and separately downloaded engine
artifacts can leave that pairing unsupported.
Verify version, active data path, history access, and engine readiness after
an authorized install or repair.

If startup is already upgrading or restoring data, follow that progress and
its diagnostic result. Preserve the original and any verified backups if
startup reports a data or version problem. The app may reopen the same
pending maintenance operation after an interruption.

Normal uninstall preserves a custom active data directory. The Windows
uninstaller's AppData cleanup does not follow the custom locator. Verify the
actual target and the user's data-retention choice before any irreversible
cleanup. Installing the same app again under the same Windows user can reuse
the existing locator and data when the user retains them.

## Move or back up data

For a move within the supported Windows installation, use **Settings →
Session Storage → Data location → Change**. Select an empty local folder. The tool
shows the full destination and runs the copy and switch offline after the
user confirms. Check that the new location is active and that sessions open
afterward. The status button reads the pending move without submitting it
again. Development builds do not initiate this move.

The mover carries managed databases, Gateway data and browser persistent
data. Existing out-of-tree projects and files keep their paths. Fixed bootstrap
files and upgrade backups stay in the fixed configuration directory. Browser
cache cleaning and upgrade backup deletion are separate confirmed actions
under Session Storage.

When a backup is requested, identify the active app data, any fixed bootstrap
or recovery files needed for the intended restore, and the external project
folders that belong in the backup. Preserve native storage consistency.
Use a verified snapshot or close the app and confirm its database and Gateway
owners have exited before taking a cold archive. Avoid a live file copy of a
database or independent replacement of a database and its WAL. The move
procedure changes the active root and cleans verified old copies, so keep
backup and move decisions explicit.
