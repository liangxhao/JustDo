# Windows installer resilience

## Scope

This note records field failures in the Windows NSIS installer and the
corresponding product guarantees:

1. a process check based on `Get-CimInstance Win32_Process` could block first
   install or upgrade when CIM returned `0x800705AF`;
2. an interactive installer started with another account's administrator
   credentials could resolve per-user paths under that credentialed account;
3. a reported install created an unbounded sequence below
   `%LOCALAPPDATA%\Temp\SampleDir\_wedax.exe\...` until the system drive filled.

The third path is not emitted anywhere in this repository. It is consistent
with an extractor, sandbox, or endpoint-security hook reacting to the packaged
executable, but the creating process must be confirmed from ProcMon or an EDR
event before attributing ownership. Setup confines application payloads and extractor temporary files to the selected
installation directory. It cannot control an independent security-product process;
that case remains an attribution and vendor-escalation issue.

## Required behavior

### Installation presentation and measured progress

The assisted installer's file-writing page uses a fixed light background and the
repository's two-cat icon. The mark separates on entry, then remains intact while
gently turning and floating inside a blue orbit with a luminous head and trailing
arc. A softer violet orbit runs in the opposite direction. The blue arc completes
one revolution per eight-second loop. The animated mark sits at the left of the
installation header, beside a left-aligned title and description. The complete
180 × 144 logical-pixel scene retains its orbit; it is not cropped to a square.
The phase begins below this header, freeing more height for expanded details.
Narrow or short work areas hide the header before its columns can overlap.
Completion holds a still frame; failure stops playback. A single setup page
combines installation scope and directory on the same light canvas, with native
radio buttons, a directory edit, Browse, Install and Cancel. Install advances
directly to file writing. The installation page is also the result page. Success changes the steps to
**checked → files written → complete**, with **Open app** and **Close** actions.
Only Open app launches the installed application through the current desktop
user's shell; Close and the window's X finish successfully without launching.
Silent updater installs retain the upstream explicit
`--force-run` behavior.

The native installer declares system DPI awareness in its compiled manifest.
Windows therefore renders its fonts and controls at the system scale instead of
stretching an unaware 96-DPI window. The locale's installed Microsoft YaHei UI
or Segoe UI face uses ClearType, a regular-weight heading and slate body text, following
the application's startup presentation. The restrained 20-pixel heading reserves a 28-pixel
logical line so the Chinese font's full ascent and descent fit without clipping;
the copy remains in its own column above the phase and details. This is system DPI awareness, not
per-monitor relayout: moving between monitors with different scaling can still
cause Windows to rescale the window. No runtime awareness switch or global
display-setting change is used. See the [NSIS manifest contract](https://nsis.sourceforge.io/Reference/ManifestDPIAware)
and [Windows DPI-awareness behavior](https://learn.microsoft.com/en-us/windows/win32/hidpi/high-dpi-desktop-application-development-on-windows).

`nsis-setup-presentation.nsh` owns this one native nsDialogs setup page. Scope
choices sit beside one another above the directory and disk-space facts in a
single quiet card. The short header names the product; no second directory
page, Back button or instruction paragraph is shown. On a fresh installation,
separate per-scope drafts retain edits, including an empty draft, when switching
between current user and all users. An ordinary interactive upgrade with one
confirmed existing scope retains it and disables the scope and directory controls.
The native single-line directory edit uses its actual font line height
and sits vertically centered inside a white rounded field. Clicking that field's
padding focuses the enabled edit. Browse uses an indigo accent when available
and a muted disabled appearance for a registered target; changing scope updates
both its native enabled state and its presentation.
The existing electron-builder mode macros still resolve defaults,
shell context and command-line selections. Forced scope flags fix the selected
scope. A registered target overrides edits and locks the directory and Browse;
the installation boundary reads that registration again before writing.

The existing fresh-path normalizer still adds the product subfolder when
appropriate. Before committing the final target, the page checks absolute path
syntax, drive/share availability and file ancestors using the bundled StdUtils
plug-in and Win32. UNC components receive separate syntax checks because that
plug-in's path validator accepts only drive paths. An invalid selection leaves
the page open with a short inline error. These checks do not create a directory
or establish write permissions; actual file operations remain authoritative.
Disk-space reads refresh after scope changes, browsing or accepted validation,
not on every edit to a potentially incomplete network path.
Root availability is checked as the initiating user before elevation. A share
that only another elevated account can read may therefore be rejected on this
page; cross-account network-share acceptance is not covered by the native fixture.

All-users installation keeps the native elevation shield when required. Install
validates and snapshots the chosen target before calling the existing UAC
helper. Its authenticated inner instance reads the accepted selection from the
outer instance through the helper, rechecks the registered target and advances
directly to writing. Cancelled or unsuccessful elevation restores the same
settings page and draft; no second settings page appears after approval.
Before an updater invocation skips setup, it verifies existing product files in
both registry scopes, rather than trusting non-empty `InstallLocation` values.
A uniquely confirmed installation selects its registered scope and exact path
before deciding whether elevation is needed. An explicit scope flag selects that
scope, but the target still needs confirmation. This prevents an abandoned
current-user registration from diverting an all-users update to a different drive.
Ambiguous interactive updates show the combined setup page; silent updates with
an unconfirmed target stop before removing old files. Silent updates align the
upstream scope flags with the verified selection and retain the upstream elevation
flow. An authenticated silent elevated instance re-confirms the all-users target
without reselecting from the administrator account's current-user registration.
The install section restores the verified registered directory again after the
upstream silent mode macro, before process checks and old-version removal, so a
directory recovered from the paired uninstaller cannot revert to a stale path.
The uninstaller's separate mode page is unchanged.

The setup header uses a separate square logo asset, preserving the mark's
proportions. Passive card decoration does not own radio state or commands.
Setup releases owned button images, logo and fonts before file writing takes
over. Completed layouts paint on the UI thread; short work areas reduce the
header and secondary facts before essential choices and installation actions.

`nsis-presentation-window.nsh` owns a shared 600 × 460 logical-pixel client canvas
for all assisted pages, clamped to the monitor work area. Setup centers only the
first page; later pages read the real window rectangle and preserve the user's
dragged position. A move to a smaller work area may clamp its edges without
re-centering. An elevated inner instance reads the outer HWND through the existing
UAC helper and uses that window's monitor, DPI and position when available. Each
page owns a one-physical-pixel separator below the native caption. It remains
visible when nsDialogs raises a new child page. Compact scope choices and the
grouped directory field use the same margins and short header.

`nsis-install-presentation.nsh` owns the presentation. A native `SysAnimate32`
control plays a packaged RLE8 AVI independently of the NSIS install worker, so
synchronous file operations do not freeze the mark. Playback is explicitly
started and is not conditional on Windows' animation preference. No browser,
Electron process, network request, external font or user-data initialization is
needed. If the native player cannot open the clip, setup displays its packaged
bitmap and continues normally. Details use the native install log and appear
directly below the phase explanation, above a separate footer. The three steps are centered
rounded capsules with a 24-logical-pixel bottom inset: muted when pending, indigo while
active, green when complete and rose for a failed write. They are passive native
text controls, outside the log and action row. Details and result actions keep
their own clearance above this inset. During installation, the visible
log uses the idle action-row space and ends just above the footer, displaying at
least seven complete rows at normal scale. Completion or failure reserves space
for result buttons while retaining at least five rows. The same native list stays
visible throughout checking, writing and both terminal results. No reveal button
or extra click is required; the unused native command remains hidden. Resizing
rebuilds its round region so old bounds cannot clip new rows. The illustration, title, progress and elapsed time
remain visible.
Its single native column fills the available width without gridlines or a
horizontal scrollbar. A muted slate text color, soft background and an owned
empty image list provide a small left inset and compact 20-pixel row spacing. Log
text uses a separate 11-pixel logical font, scaled with DPI; other body text
retains its 14-pixel logical font. Existing
native images, when present, are retained instead; log contents, selection,
vertical scrolling and native long-label tips keep their original behavior.

Elapsed time uses a small native Win32 clock on the UI thread, independently of
installation-worker polling. It continues during synchronous archive staging
and old-version removal, and freezes at completion or failure. Its timer never
calls the shared NSIS script interpreter. The DLL remains mapped until setup
exits so queued timer callbacks stay valid; its per-window state is released
before the elapsed label is destroyed. A native one-shot callback also restores
both result-button captions and enables Close after NSIS applies its own final
button state. It copies the localized captions and does not enter the script VM.
Worker polling remains a fallback if
Windows cannot start the native clock. Time is measured, not estimated progress.
After a named operation begins, the clock shows that operation's elapsed time,
including during synchronous archive writes. At a terminal result it shows the
frozen total. A running clock indicates that the interface can still update;
it does not establish that the file operation is making progress.

For upgrades using the registered uninstaller, the preparation phase verifies
the previous installation and waits for its uninstaller. The writing phase
then writes the application
archive into the chosen installation folder → prepare 7-Zip → expand and write
application files → remove extraction scratch files → write the uninstaller and
register shortcuts. Setup then checks the installed shell, applies permissions,
and opens and expands the separate offline runtime archive. The runtime worker
reports archive reading or entry processing, file-write completion waits,
validation, backup cleanup, and final verification as separate milestones. The
installer collects diagnostics and removes temporary files before success.

Only a measured operation shows a bar: 7-Zip application extraction, compressed
runtime archive reads, or compatible tar entry processing. These are not a
percentage of all setup work. Built-in archive staging, old-uninstaller waits,
and validation show the operation and its elapsed time instead of a guessed or
frozen percentage. Directory validation precedes Windows administrator approval;
Windows owns that approval prompt and installer bootstrap work before a window
is available cannot show an installation page.

### Same-volume upgrade

For a confirmed local current-user installation with paired product and
uninstaller registration, setup prepares the complete new payload in
`<install>\.upgrade\new`. The previous version stays in its installed
location during archive extraction and verification. The selected installation
disk needs room for the new extracted payload and its temporary archives while
the old version is still present. Eligibility does not depend on the old
version number or on an installed marker. The marker for the new payload is
still checked at commit.

After validation, setup checks that the old app is closed and moves its known
top-level program entries into `.upgrade\old`. It then promotes the staged entries to
the original installation root. Directories such as `resources` and `locales`
move as units. The Windows move uses no copy, replace or reboot flags. The
original root, its permissions, existing shortcuts and unrelated entries with
no matching name stay in place. Setup checks
application registration before marking the transaction committed, then
deletes the staged tree without traversing junctions or directory links.
Read-only backups are removed by handle without changing the file's attributes
on any other hard link. Cleanup reuses attributes from directory
enumeration to avoid a second metadata query for each file. Each file still
has to be removed, and cleanup may remain pending when files are locked.

Before the first move the helper records the identities of the selected old and
new entries, preserving their original names. On
interruption, setup restores uncommitted moves without overwriting a conflicting
file, then continues setup. If the new version was already committed, setup
only retries cleanup; it does not restore the old version or its registration.
If a committed backup is locked, the next same-volume upgrade can use the
other staging directory (`.upgrade-next` or `.upgrade`). Each attempt retries cleanup
before selecting a free directory. Setup also clears empty staging and
recognized unused or committed staging before a fresh install, overwrite or
legacy removal, without attempting to restore another account's registration.
An unknown, conflicting or
inaccessible staging directory is preserved and blocks operations that would
overwrite or uninstall that installation. The recovery error includes the path
and the underlying failure; users should not delete the staging directory.
The current installer and uninstaller serialize the switch and cleanup.
Same-volume renames briefly retry Windows access and sharing errors (5, 32,
33). After verified rollback, setup closes processes whose executable is in
the selected installation and retries the switch once using the same staging.
If it still cannot move the files after restoring the old installation again,
setup re-verifies the registered uninstaller and uses the conventional upgrade
flow. This preserves user data and re-extracts the new payload only after the
old uninstaller succeeds. Both interactive and silent setup follow this order.
Setup does not run the uninstaller after incomplete rollback, an identity
conflict, or a failed safety check. The timing log records the failed move,
Windows error, rollback and fallback decision. After a retryable move fails and
rollback completes, the publish entry also records the exact source entry and
the Win32 results of opening the source for delete access and the destination
parent for add access. If a sampled file reports a sharing error, the log
includes its relative path and the first candidate process name and PID
reported by Windows Restart Manager, when available. The probe samples up to
96 descendants, skips reparse points, and has a 2.5-second deadline. The log reports
processes using the sampled file as candidates. An empty, unavailable, or
timed-out lookup leaves the cause undetermined. Setup does not change ACLs,
disable endpoint security, or terminate unrelated programs.
During staging, setup also guards the installed legacy uninstaller image from
being opened for execution. The released legacy uninstaller itself is unchanged.
All-users and different-scope installations can use the registered removal
flow. Before starting a legacy uninstaller, setup checks its actual target
because the legacy uninstaller can remove the whole directory. If it finds
additional top-level entries, setup uses the bundled current uninstaller in a
mode that removes only recognized program files and retains the normal scope,
shortcut, and registration cleanup. The two registered targets are compared
by their physical paths before removing either nested installation.

On both upgrade paths, extra top-level entries that do not conflict with the
incoming payload stay in place. Setup moves only conflicting entries into a
unique `preserved-install-files-<id>` directory inside the existing
installation. The conventional comparison uses the incoming installer payload
inventory, including the authentication alias written by setup. An old
installation in a different directory keeps its extra entries in place.
Setup stops if the new managed resource tree would replace a previous
installation with entries that still need to be preserved. The same-volume
switch uses the actual staged files. The recovery directory persists across
retries, successful upgrades, and uninstall with the current uninstaller.
A backup failure stops that attempt before removal and reports the location
of any files already preserved. The managed CLI name follows the same product naming rule
as the packaged launcher; the browser authentication alias is taken from the
installer build configuration. An unsafe path (such as a junction in the installation
path or within a program directory) stops the affected removal without
starting a recursive legacy uninstall.
If Windows PowerShell policy prevents inspecting the installation, setup does
not invoke the legacy uninstaller from this path.
Helper results include the failed step and reason in `install-timing.log`;
preparation and switch failures also surface this detail in the installation
window.

The caption uses a visibly distinct cool gray-blue (`#E6E9F2`) on supported DWM
versions, above the near-white (`#FBFBFD`) content, retaining native caption dragging,
the system menu, Minimize and Close. Maximize remains unavailable for this fixed
layout. Minimizing does not stop writing or reset the clock; restoring retains the
window position and selected settings. Supported Windows versions add
rounded corners and suppress the border. `nsis-presentation-controls.nsh` paints
rounded button images with Windows' built-in GDI+, retaining the real BUTTON
handles, captions, enabled state, keyboard focus and commands. A drawing failure
restores the current native text button rather than retaining a stale image.
The opaque image surface matches its container; the directory card's browse
button uses that card's background instead of the outer window background.
The disabled cancellation action is hidden during writing; success and failure
offer their respective native closing action. The native instfiles LEAVE
callback reads `IfAbort` to stop playback at worker completion; the failure
callback on window close alone would be too late.

`nsis-presentation-motion.nsh` adds a 320 ms entrance (cubic ease-out, 8 logical
pixels upward, 14% to full opacity) and a 200 ms exit (cubic ease-in, 4 logical
pixels downward, full opacity to transparent). The window and native controls
keep their real dimensions. These bounded UI-owner-thread calls temporarily add
`WS_EX_LAYERED`; they use no script timer or message pump and do not consult
Windows' animation preference. The entrance explicitly shows the prepared child
page before fading, since NSIS normally shows it after the SHOW callback. It runs
once on the combined setup page, or writing when setup is skipped. Scope changes
and entry into writing do not replay the window movement or fade.
When switching pages in the same window, setup lays out the new child before
revealing it and repainting. The top-level window stays visible throughout
layout, keeping its taskbar button available.

Exit runs once from successful completion, failed-result dismissal or the
existing confirmed user-abort callback, before the native dialog is destroyed.
The normal cancel/write guards still run first, and the motion helper also
rejects an active extractor. `.onGUIEnd` only releases resources: NSIS has already
closed the dialog by that point. Silent, unprepared, minimized, foreign-thread
and already-layered windows skip this decoration. Original position and the
temporary style bit are restored, and exit hides the window before restoring
opacity to prevent a final flash. API failures cannot change the installation
result. No entrance or exit waits for the longer brand clip to finish.
An earlier lock-check dialog that directly calls `Quit` retains that immediate
exit; it does not re-enter the GUI script from the install worker for an effect.

`installer-animation-assets.cjs` generates the AVI and bitmap at build time from
`resources/icons/png/512x512.png`, at 100%, 125%, 150%, 175% and 200% scales. The compact movies
are 180 × 144, 225 × 180, 270 × 216, 315 × 252 and 360 × 288 pixels; the complete mark and orbit are
rendered at each size rather than cropping the larger illustration. Inputs and output
hashes bind the cache under `build/installer/<fingerprint>/`; generated files are
not committed. The script uses Node's built-ins and adds no runtime download.
The native clock is shipped as a checked-in x86 DLL and manifest under
`resources/installer-clock/win-x86/`. Normal packaging verifies the DLL's size,
SHA256 and native PE properties, plus the manifest's binding to the current C
source, exports file, build script and compiler/linker flags, then embeds it
directly in setup. Source proofs use repository-relative paths and normalized LF
line endings so different checkout locations and Git newline settings remain
portable. Packaging does not discover or execute C++ tools, download anything,
or fall back to compiling a missing or stale bundle.
Only an explicit clock rebuild requires the installed MSVC x86 toolchain and
Windows SDK. Its intermediate files and source/toolchain-bound cache remain
under `build/installer-clock/`; a successful rebuild updates the checked-in DLL
and portable manifest. The DLL imports only Windows system libraries and has
no CRT dependency. Run `node scripts/packaging/installer-clock-assets.cjs` to
verify the bundle; after changing its inputs, explicitly run
`node scripts/packaging/installer-clock-assets.cjs --rebuild`. Transfer both
checked-in files together with their matching source to an offline build host.
Publishing a freshly compiled clock retries an exact Windows `EPERM`/`EBUSY`
rename refusal at most five times with short increasing delays. Every attempt
revalidates the same managed staging directory, manifest and DLL; a concurrent
publisher is accepted only when its complete artifact passes the existing proof.
Unrelated errors and changed staging ownership fail immediately.
The generated set also includes square 64/80/96/112/128-pixel setup logos. Cache evidence
verifies all fifteen AVI/bitmap/logo outputs. The installer chooses an animation whose
full pixel dimensions fit the scene; it does not crop a larger DPI variant just
to fill the illustration. The normal layout reserves the full orbit canvas and a
scrollable details area below the status, with at least seven native log rows while
working and five when terminal controls need the action row, at normal
scale. It clamps its window to the current
monitor's work area and frees its owned fonts, bitmap and player on close. Short
work areas reduce the illustration space; exceptionally short areas hide the
hero and retain the status, details and closing controls.
At extreme scaling, secondary explanation and step labels are also hidden when
they would overlap. The measured phase, elapsed time, progress and details stay
inside the available window.

The three displayed steps are **check location → write files → complete**.
Animation and elapsed time communicate activity; neither establishes progress
or success. Percentages belong to the named current phase:

- Application files: the bundled 7-Zip process reports its own extraction
  percentage through its captured output. The native launcher invokes it
  directly and polls without a command shell. Partial output records and UTF-8
  paths do not become percentages. A successful child exit completes this phase;
  an unavailable progress record cannot change its exit result.
- Bundled resources: the existing extractor reports measured input-reading or
  entry progress. Expansion, validation and filesystem flushes can have no exact
  percentage; the bar holds its last measured value and the phase text explains
  the work. Reading 100% does not mean setup has completed.
- Setup reaches completion only after the existing extraction and installed-file
  checks succeed. There is no estimated overall percentage or artificial delay
  to keep the animation on screen. Phase changes may reset the bar.

The process and exclusive-file checks still apply only to the selected install
root. Setup writes application files and bundled runtimes there. Profile,
database and workspace preparation remain first-launch responsibilities.

Focused checks cover native two-pass NSIS compilation with warnings as errors,
actual 7-Zip failures and path handling, progress parsing, and generated asset
integrity. The opt-in presentation-only native fixture checks changing animation
pixels, elapsed time during a synchronous worker pause without presentation
polling, details below the explanation, completion, failure and silent UI absence without
installing the application. A visible desktop is required: Windows can throttle
fully occluded/offscreen animation even when its player reports playing. Run
`INSTALLER_PRESENTATION_NATIVE_UI=1` with the `tests/packaging/nsis-presentation.test.ts`
Vitest case for this check; its visible fixture windows close automatically.
The fixture also exercises a constrained work area with simulated 300% layout
scaling; it does not change Windows display settings. These checks do not replace
a full release installer or multi-monitor/DPI acceptance run. Windows' animation
preference was enabled during the native smoke check; disabled-preference
behavior follows the explicit player calls and has not been verified by changing
the machine's global setting.
The native fixtures inspect the compiled manifest and query the actual HWND's
DPI-awareness context. Additional 125%, 175% and 200% layout cases check font and
art dimensions, the resolved CJK font and the live control's font handle after
the native page is shown, and save native screenshots; these simulate layout scaling without
changing Windows display settings and do not constitute acceptance on a physical
2K monitor at those system scales.
The fixture also reads back native opacity, position, dimensions and styles for
intermediate entrance/exit frames, checks restoration and one-time exit, and
rejects a close while file writing is marked active. It does not infer a visible
transition merely from the elapsed time or the requested animation values.
The separate `tests/packaging/nsis-setup-presentation.test.ts` opt-in native fixture
exercises one combined setup page, per-scope drafts, invalid input, native Browse,
upgrade locking, forced scope and accepted/cancelled elevation handoff. It checks
direct entry into writing, top-level visibility during progress page layout,
decoration cleanup, skipped setup, silent UI absence, rendered heading and mark
pixels, and saved screenshots. It substitutes isolated account/elevation ports
and never installs the application or requests administrator credentials.

### Previous-version removal failures

On the registered-removal path, before copying a new payload, setup must confirm that the existing installation's
uninstaller succeeded. An unrecovered failure leaves the native failed result and
details open; it does not write a new payload, register it, or launch the app.
This applies to both the selected shell scope and an additional current-user
installation removed by an all-users upgrade.

Before each conventional removal attempt, setup checks the verified old
directory and asks matching product processes to quit. It uses the existing
bounded wait and force-close for installed executables still running there.
This applies when the old and new installation directories differ. Setup
leaves its inherited working directory before recovering pending upgrade
files. The payload helper and the uninstaller start from the Windows directory
so setup can release the old tree and PowerShell can resolve the framework DLLs.

Setup makes an exclusive temporary copy for each scope and attempt. If that
copy cannot be made or launched, setup tries the verified original in place.
After a confirmed nonzero exit or an executable that could not start, assisted
setup offers one **Retry / Cancel** for that same scope. It re-reads the
registration and checks the directory and uninstaller identities before recovery
or shutdown. Setup checks the identities again before launching the uninstaller.
The directory identity is read without retaining a handle on either attempt.
For a secondary current-user removal under an all-users installer, run the
standalone current-user uninstall or retry setup after resolving the error;
the elevated installer does not replay that secondary removal in place.
A missing or changed target, an unconfirmed child exit, a cancelled retry or a
second failure stops setup. Silent setup neither retries nor prompts. A retry
never re-runs a successfully removed scope.

The writing page is visible before process checks, including after elevation.
It separates waiting for the old app to exit from waiting for the old
uninstaller. The uninstaller wait shows real elapsed seconds and recent process
I/O activity when Windows reports it. These counters do not identify specific
files or provide a completion fraction. Details identify the installation scope. Setup does not
kill the old uninstaller on a timer. Logs attribute attempts to the child PID
and record wait results and durations. Resource expansion reports archive
milestones; the window's clock continues independently of resource writes.

Details and the append-only installation log retain the removal scope and actual
exit code or launch-failure reason. A focused native fixture exercises failed
and successful previous-uninstaller processes without installing the application.
This covers a known early-exit path found during investigation; available field
logs did not establish that it caused the reported intermittent exit.

### Data compatibility after installation

Setup replaces application payloads; it does not open or migrate a user's databases.
Main selects the profile's startup route from its recorded delivery identity and
transaction state before opening the product Store or Gateway. A completed profile
with the same runtime version uses normal startup without a host database scan,
full runtime hashing or offline session preparation. Gateway retains its actual
schema and session admission. First installation, history migration, runtime
upgrade and recovery paths retain their strict preparation; normal upgrades
preserve existing data and use the target runtime's declared schema range and
native maintenance.

A decrease in either application or runtime version pauses startup with a
localized warning and a “Start anyway” button. Human confirmation resumes the
same normal startup checks for the exact current target; it neither marks startup
ready nor persists a bypass. Unsupported data or loading failures still report
their actual errors and preserve files. Uncomparable versions are not inferred
to be compatible. See
[startup and history upgrades](features/app/startup-and-history-upgrade.md).

This is a data-use admission rule in builds containing this policy, not a claim
that every historical installer prevents copying an older executable. Historical
builds without the rule cannot be protected retroactively. Per-machine setup and
automatic-update version selection do not substitute for per-profile data checks.

### Chromium sandbox access to installed files

After validating the extracted Electron shell and before expanding bundled
resources, setup grants `S-1-15-2-2` (ALL RESTRICTED APPLICATION PACKAGES)
inheritable read/execute access to the selected installation directory. This
step runs in the same install worker for fresh installations, repairs and
interactive or silent upgrades, including all-users elevation. It addresses
Windows environments where inherited application-container ACL entries otherwise
cause GPU and renderer processes to terminate with `0x80000003` before first paint.
The field failure was confirmed by restoring normal startup with this exact grant;
see the [Electron report](https://github.com/electron/electron/issues/51761) and
[installer permission requirement](https://github.com/electron/electron/issues/49143).

`nsis-sandbox-permissions.nsh` invokes the system `icacls.exe` directly with an
additive `(OI)(CI)(RX)` grant and `/L`, without a command shell or recursive `/T`.
It rejects volume/share roots, the current profile/AppData roots, and reparse
points in the selected directory's ancestor chain. Read-only target validation
runs before old-version removal, allowing a fresh target that does not yet exist,
and repeats before the grant. A rejected path therefore preserves the existing
installation. Existing ACL entries and ownership remain intact. Windows applies
normal inheritance to existing descendants; protected descendants keep their
inheritance boundary, and new resources inherit the grant. Setup does not change
profile or parent-directory ACLs, remove existing SIDs, or disable the Chromium
sandbox. It records `sandbox-permissions-start` and `sandbox-permissions-result`
in the installation log. Invalid targets, command launch errors, timeouts and
nonzero exits stop installation before completion or application launch.

Focused native fixtures verify inherited access for both existing shell files
and subsequently created resources, preservation of existing permissions,
repeatable repair, path rejection and command failures. A separate Windows
inheritance probe confirmed that a child junction's external target ACL remains
unchanged with this non-recursive `/L` grant. The normal two-pass compilation
check covers both installer and uninstaller templates.

### Native Windows architecture

The installed Electron application and its production runtime remain x64. The
standard electron-builder NSIS installer, uninstaller, and elevation helper may
run as x86 compatibility processes during install, update, or uninstall. This
does not change the architecture of the installed application.

A PE-header audit of the release candidate found the application executable to
be AMD64, while the NSIS setup executable and packaged `resources/elevate.exe`
helper are x86. Passing `--x64` selects the application payload architecture;
it does not change the standard NSIS stub or its helper plug-ins.

Migrating the installation chain to x64 MSI solely to remove Task Manager's
temporary `32 bit` label is intentionally out of scope for this resilience fix.
Such a migration would also require compatibility work for existing NSIS
installations and the automatic-update flow. It should be evaluated and tested
as a separate project rather than combined with the account, process-check, and
temporary-storage corrections in this change.

### Process handling

When `executableName` is set in the [deployment configuration](../src/config/browserAuthentication.ts),
the installed application has a sibling executable with that name unless it
already matches the main executable. The setting defaults to empty. To avoid
compressing the same executable twice, setup creates the sibling locally from
the finalized desktop executable, preserving its exact bytes and any signature.
It stages the copy and publishes it without replacing an unexpected file, before
creating registry entries or shortcuts. This reduces setup download size, not
the size of the installed application. The directory build and `--prepackaged`
input do not include the sibling; use an installed build to test a configured
enterprise login. Repackaging checks that the application was built with the
same authentication executable configuration. The final archive check requires the TCP relay when
a distinct alias is configured and rejects a redundant bundled alias. The
branded application keeps the browser session, and the sibling executable opens
the local SPES connection. Normal shutdown retires the helper. Installer process
checks use the exact installation-directory paths.

- A pristine install, with no per-user or per-machine registration and an empty
  target directory, does not start the PowerShell helper. No previous process
  tree or runtime exists to protect or stage.
- Upgrade checks use `Get-Process` plus the executable path and do not depend on
  CIM/WMI.
- Newly generated assisted uninstallers also skip the upstream PowerShell
  capability probes and CIM check. A silent upgrade checks the final target
  once before removing files and refuses to proceed if the application was
  confirmed running again. Standalone uninstall retains its scoped process
  handling. This saves process starts on upgrades from the new uninstaller;
  it does not retroactively change an already installed legacy uninstaller.
  In three local empty-target comparisons, the old probe sequence plus the
  fixed delay and scoped helper took 2.17–2.62 s, versus 0.35–0.42 s for the
  scoped check alone. This is process-check timing, not an upgrade duration.
- Process enumeration is advisory. If Windows cannot provide a trustworthy
  inventory, the file operations decide whether setup can proceed. Selective
  removal acquires its deletion handles for the known top-level program files
  before removing managed directories. A sharing error while opening those
  handles leaves the old payload available for retry. Standalone removal
  retains its existing executable lock probe when inspection fails.
- Upgrade detection, waiting and force-close use the same set of exact paths
  for the application and its bundled executables, resolved against the
  installation being cleaned. Setup, unrelated executables stored in the
  installation directory, and portable copies stay outside that set.
- A healthy installed application still receives the graceful update shutdown
  request before the bounded force-close fallback. Setup connects to a PID-bound
  named pipe owned by an existing packaged Main inside the selected installation;
  it never launches the installed EXE to request shutdown. The fixed, bounded
  request/acknowledgement only requests the existing application cleanup. A valid
  acknowledgement is not evidence that any process has exited. Main retains the
  pipe's default Windows access controls. During cleanup it still acknowledges
  retry requests without dispatching another quit, so an already-draining Main
  cannot be mistaken for a legacy process. The pipe retires with the process.
- Legacy applications without that endpoint use scoped force-close in both
  interactive and automatic setup. A confirmed survivor after force-close stops
  installation; it cannot enter the inspection-unavailable fallback.
- After an accepted request, the process wait covers the shared application
  cleanup policy, emergency-exit observation and scheduling margin. The NSIS
  definitions are generated from `src/shared/app/shutdownPolicy.json` so setup
  cannot cut normal Gateway cleanup down to a short fixed wait.
- The compatibility quit switch remains accepted by Main for older installers.
  If that control invocation acquires the singleton itself, it exits before
  creating windows, preparing a profile or starting Gateway.
- Eligible per-user upgrades stage the complete new payload inside the install
  directory. Other upgrades use the registered uninstaller. Runtime transaction
  backups, when needed by the extractor, stay in `resources`.

This is an incremental hardening step. A future implementation should replace
PowerShell inspection with a small native Restart Manager/path-aware helper so
the final upgrade lock decision has no PowerShell dependency.

### Account ownership

Fresh assisted installation offers both **current user** and **all users**.
**Current user remains the default** for a fresh installation.

An ordinary interactive upgrade or repair, without an explicit scope flag,
resolves the current product's HKCU and HKLM records through the shared
`nsis-existing-installation.nsh` helper. A nonempty `InstallLocation` alone is not
proof of an installed application. A candidate must be absolute and contain an
actual `${APP_EXECUTABLE_FILENAME}` file; a directory named like that executable
is not accepted. Read-only files remain valid. Attribute-query errors other than
file/path absence remain unknown, not missing; a later successful query cannot
erase that uncertainty. Existing directory paths are normalized with `\.` before
comparison, so a trailing separator does not create a false conflict or depend
on a missing main executable during repair. Empty normalization results remain
unknown. No runtime inventory,
write-permission probe or version gate is added.

The same product's quoted `UninstallString` can recover a missing or stale location
when it points to an existing, correctly named `${UNINSTALL_FILENAME}` beside the
application executable. Conflicting live locations are left unconfirmed. Scope is
taken from the registry hive, never inferred from Program Files or the drive name.
Only readable records for the current product GUID and registry view are inspected,
using NSIS's existing registry-read semantics. Setup does not search drives or
other product identities for an installation; no candidate is not proof that the
machine has no other installation.

A single confirmed scope with no conflicting alternative is selected automatically
and both scope choices, the directory input and Browse are disabled. A stale
current-user C-drive record cannot hide a confirmed D-drive machine installation.
If both scopes contain actual installations, the scope choices remain enabled;
each selected scope reuses its own confirmed directory. When a scope's target is
missing or conflicting, its directory controls remain editable and repeated
callbacks must not restore its raw stale value over a user's choice. These rules
do not establish that another installation or background process is closed, and
do not broaden the process-termination boundary.

The locked scope is also enforced by the selection callback and before file
writing; disabling the controls alone is not the authority. Setup restores the
exact registered directory again before writing, bypassing first-install
folder-name normalization; a custom historical path does not gain another
product-name subfolder. When no scope has a confirmed location, the page retains
editable scope and directory controls and its per-scope drafts.

Before old-version removal, the installer calls the same helper and pairs the
actual expected uninstaller with its own directory for `_?=`. It does not revive
the upstream raw-location or arbitrary parent fallback. Released uninstallers
run their own multi-user initialization and read `InstallLocation` again, so
passing `_?=` alone cannot protect the target. Once the old uninstaller and its
parent have been verified, setup compares that scope's registered location with
the confirmed parent. An already equivalent absolute path is left unchanged;
otherwise setup corrects that single current-product value in the same hive/view
and reads it back before copying or starting the old uninstaller. A failed write
or mismatched readback stops removal. Unconfirmed, conflicting and skipped dead
records are not rewritten, no key or uninstall command is cleared, and failure
does not restore a value already known to be stale.

A completely missing
product entry is skipped without deleting its registration. A nonempty removal
command with a live conflict or unpaired live product stops removal before copying
new files; the upstream skip for an entirely absent uninstall command remains.
An existing
correctly named uninstaller remains usable for repair when the main executable
is missing, without locking the UI to an unconfirmed directory. The resource
payload need not be complete to identify or repair an existing installation.

Focused native fixtures cover stale C-drive-style user records beside live
D-drive-style machine records, both live scopes, recovered uninstall locations,
unconfirmed directory edits, attribute-access failures, trailing separators, and
the actual directory retained by a harmless old uninstaller after running real
multi-user initialization. The fixtures use temporary program folders and isolated registry
keys, never real installed applications.

Explicit `/currentuser` and `/allusers` invocations retain their existing scope
selection semantics. Silent installation, silent `/D=` handling and the updater's
skipped setup page are unchanged. Scope inference runs only in the initiating
user's ordinary interactive setup page. An elevated inner instance continues to
use the accepted outer selection and machine registration; it does not select a
different scope using the administrator account's HKCU registration.

For an interactive installer that starts elevated outside electron-builder's
own UAC inner instance, setup re-launches itself once through the current
desktop shell before it reads `APPDATA` or `LOCALAPPDATA`. This handles “Run as
administrator” with credentials from an old account. If the user later selects
all users, Install on the combined settings page performs the explicit elevation.
If the desktop shell is unavailable, an interactive elevated setup offers to
restart explicitly in `/allusers` mode; it never silently treats the credential
account as the selected current user.

Silent installs do not require a desktop-shell relaunch. They run as the
invoking account and let electron-builder resolve `/currentuser`, `/allusers`,
or the existing installation mode normally. For `/currentuser`, the invoking
account is the target user, including when launched from an elevated shell.
This preserves completion and exit-code semantics for deployment automation.

### Temporary storage

- The resource extractor receives a unique temporary directory below the
  selected installation root through `TEMP`, `TMP`, and
  `JUSTDO_INSTALLER_TEMP_ROOT`.
- The extractor validates that its temporary root is a direct, session-named
  child of the selected installation root, refuses recursive cleanup when a
  reparse point is present, and removes that root on success. On failure it
  preserves progress/error files until setup has read the actual cause; setup
  then deletes those files and removes the empty root without recursion. This
  also covers the common case where setup is forcibly closed but the extractor
  is allowed to finish. Setup restores its original environment and only tries
  a non-recursive removal of the now-empty root; a locked or suspicious residual
  is retained and recorded instead of being deleted across an uncertain path.
- Setup refuses cancellation while the asynchronous extractor is active, so
  closing the wizard cannot orphan a child that continues writing.
- Resource processes launch hidden through `CreateProcessW`, with inherited
  stdout/stderr handles writing `resources/install-extractor-stdio-<session>.log`.
  This captures Electron and script-load failures before the script's own logger
  starts. The installer polls the real process handle and appends captured bytes
  unchanged to the resource log after exit. Failure retains the capture in the
  installation directory; success removes it only after the append succeeds.
  An unavailable capture/resource log does not block an otherwise working extractor.
- The application shell archive is staged in the installation directory and
  extracted directly there after the previous version is removed. The default
  full-payload staging copy in user TEMP is removed by composing upstream NSIS
  templates at the project-scoped final-script build seam. The ordinary two-pass
  signed-uninstaller generation is retained; no custom `nsis.script` is configured. Only small NSIS bootstrap DLLs/helpers still use the
  Windows temporary directory before the installation directory is selected.
- Shell extraction uses the bundled 32-bit 7za CLI, not the error-suppressing
  Nsis7z plugin. A real file-write or decode failure returns a nonzero result and
  records complete UTF-8 output. Failure keeps `.justdo-shell-<session>.log` in the
  installation root; success removes it after appending it to the resource log.
  A missing/unwritable profile log does not prevent extraction. The helper and
  archive are removed on success; 7-Zip license notices remain in the installation
  root. Build-time package/CRC checks remain, without the obsolete plugin codec
  allowlist. Both final-EXE listing and CRC testing explicitly select the embedded
  7z archive and search up to the signed installer's file size. Bootstrap assets
  can place the archive beyond 7-Zip's default 8 MiB search limit; that placement
  alone must not reject a valid installer.
- No free-space reserve, system-temp disk monitor, total extraction deadline or
  Python process/import check rejects an otherwise writable installation. Actual
  extraction/write errors still fail setup and restore the runtime backups.
- Native tar launch and extraction failures can retry with the bundled npm tar
  extractor, including failures on older Windows tar implementations. An
  explicit Zstd decoder error does not trigger a second pass with the same
  decoder and input. It fails with the original cause after the native child
  closes. Both extractor attempts and the retry decision are logged. An
  Electron-as-Node fixture with a damaged frame checksum verified rollback and
  no retry; this is not a separate compressed-stream integrity check.
- The resource percentage describes this phase, not setup as a whole. Reading
  compressed bytes or preparing tar entries does not indicate completed writes.
  These counters stay below 100%; resource progress reaches 100% only after
  extraction and required resource checks succeed.
- Plugin directory declarations are ordered before custom includes, avoiding the
  upstream asynchronous header race that can report a missing UAC plugin while
  compiling the uninstaller. A final failure
  includes its actual cause in the dialog, not only exit code 1.
- Resource metadata is optional and supplies progress only. Basic application and
  runtime files remain checked for an incomplete payload; detailed Python readiness
  belongs to startup. Runtime/package validation happens during packaging.

### Upgrade and uninstall data ownership

Setup does not read, initialize, copy resources into, or clean up userData. Only
`install-timing.log` and `install-resource.log` may be appended below the
initiating user's `%APPDATA%/<productName>`. Main excludes both root log files
from migration isolation, including resumed transactions, so they remain in place.
If that location cannot accept logs, setup continues. After the final installation
directory is established and the old version is removed, lifecycle logs can use
`<install>/logs`; the extractor
also retains a fallback `resources/install-resource.log` when its requested log
cannot be written. No alternate user profile, system TEMP or setup-EXE directory
is selected as a log destination.
The upstream copy of the setup EXE into the Local AppData updater cache is also
removed. Subsequent updater downloads remain owned by the running application.
Windows shortcuts and uninstall registry entries retain their normal OS locations.

The installed application may relocate its active data root through Settings.
Its fixed AppData bootstrap retains the validated locator and recovery journal;
ordinary startup resolves that location before loading application services.
Uninstall preserves a custom data root. Existing AppData cleanup does not follow
the locator or recursively delete an external root. See [data directory relocation](features/app/data-directory.md).

For first installation, history migration, runtime upgrade or interrupted preparation,
Main classifies the active data generation before opening the product Store or Gateway.
A completed same-runtime profile instead takes the journal-based normal startup path
described above. A fresh profile uses the four-step setup. A published JSONL profile first receives a
verified selective history backup, then a fresh environment, native history import,
metadata restoration and startup checks. Current SQLite users retain their settings
and take ordinary startup, including overwrite/reinstall without the old presentation
marker. Unknown/mixed formats preserve the profile and expose a recovery error.
Unfinished transactions resume at their confirmed stage. An uncommitted backup
candidate is retained and refreshed; a prepared target environment is not replaced.
See [startup and history upgrade](features/app/startup-and-history-upgrade.md).

The Renderer presentation lives in `app/shell/startup/`; Main's `startup/` domain owns
`routing`, `history`, `upgrade` and `initialization`. First setup and history
upgrade share one guide; ordinary startup shows the current operation without setup
steps. Main freezes route, first-launch mode and one animation clock for every window.
The in-memory transient guide hands off after the new product Store opens; no old
persistent profile is opened before migration admission. The Renderer subscribes before
reading its snapshot and keeps the destination inert until App and its first workspace
are actually ready. Main failures offer restart; Renderer failures offer reload, with
actual errors and diagnostics retained.

All routes use the bundled soft-light gathering entry: a visible centered mark settles
into the brand position while content appears, over 1280ms. The shared Main clock
continues across transient/normal windows, static HTML, React and snapshot handoffs.
After real readiness, two panels reveal the mounted home page over 640ms. Failure
cancels entry/reveal immediately; late completion cannot open the destination. Motion
never advances data milestones. Locale preference persistence no longer blocks UI
readiness; critical unread configuration stays an error, retaining the original exception.
Its copy is maintained separately in
`startupTranslations.mts`; guide copy remains in `initializationTranslations.mts`.
Opening an existing database and synchronizing AI runtime settings are not labeled
as creating user data or preparing default files on subsequent launches.
Both modules show the current operation and its explanation.
Main publishes closed activity identifiers at the actual
directory/database, bundled runtime, startup settings, workspace, default files,
engine startup and finalization boundaries. Setup copy focuses on local folders,
data files, default assistant files, runtime resources and startup checks.
Model access, proxy application, local services and integration setup have their
own activity descriptions within the existing configuration milestone. Their
ownership and execution order are unchanged.
There is no assertion that large runtime bundles are copied into Roaming; their
installation-resource ownership remains as described below.
The shared snapshot carries startup, activity-start and last-update
timestamps, preserving elapsed time across the transient-to-normal window handoff.
Renderer updates total and current-operation elapsed time every second; timers do
not advance completed milestones or assert backend health. After 30 seconds on
one operation it explains possible delays, and after 90 seconds without an activity
change it explicitly reports the lack of further progress. A new real activity
resets that hint. Failures freeze elapsed time and expand the data/log locations;
normal setup keeps those details collapsed. These presentation updates do not add
startup gates, public downloads, or retry execution.
First-launch and subsequent-launch animations, indeterminate tracks and progress-width
transitions remain enabled when Windows animations are disabled or reduced motion is
requested. Actual startup failures still stop the ordinary screen's activity pulse and track.

The HTML entry includes separate first-launch and ordinary-launch templates, their
own CSS and build-injected bilingual copy. It selects the fixed mode synchronously,
so first paint does not wait for React, editor resources or asynchronous preference hydration.
Each ordinary document's preload synchronously reads only the saved appearance mode
and named palette from Main's store before first paint.
The window-local channel admits only its main frame and is removed on destruction;
reload reads current settings instead of reusing construction-time values. The entry embeds the existing
theme CSS and uses the same palette resolver as ThemeService; it does not infer the
app theme from the OS or origin-local configuration. Before the product Store opens,
the transient first-launch window skips that IPC and uses the product's default light theme. Loading
the full stylesheet, preferences or App therefore does not switch startup colors.
It shows elapsed time and an explicit reload action for module-load failures.
The lightweight initialization Gate loads after preference hydration; it defers
Monaco, App and Redux imports until Main reports shell readiness. Renderer work
then names its actual settings, theme, language and conversation-loading operation
inside the same presentation. The current-operation clock starts anew on entering
Renderer loading; total elapsed time retains Main's start time.
Unmeasured interface work uses an indeterminate track instead of fabricated percentages.
Ordinary Gateway startup remains asynchronous and the title-bar status reports its
actual lifecycle; completing the startup handoff does not claim engine readiness.

Both the in-memory initialization window and the normal packaged window use the
application-owned loopback HTTP renderer loader and its immutable-asset/CSP guards.
Inline-script CSP hashes follow browser line-ending normalization, including
Windows-built entries, without allowing arbitrary inline scripts.
Startup waits for the initialization page's actual load, including asynchronous
host preparation, before opening SQLite. A load failure is logged and does not
add a fatal startup gate. The normal Renderer retains preference hydration before
App/Redux imports.

Main retains `.justdo-initialized` as an optional presentation receipt after
first setup or history upgrade; data-generation admission and `startup-state.json`
own routing. A current profile without that receipt still takes ordinary startup.
Normal dependency/default-resource readiness tasks retain their existing optional
failure handling. History backup, native import, exact identity verification and
historical-owner projection must succeed before history admission. Directory/database
failures preserve a recovery screen. Interrupted preparation resumes on the next launch.
Legacy Python cleanup occurs only in the application's existing runtime readiness flow.

### Startup resource ownership

The packaged OpenClaw runtime, built-in skills/hooks/extensions, Python and its
bundled packages, MinGit, npm, dependency-manager configuration and local speech
runtime are read directly from the installation resources. Startup does not
duplicate these bundles into userData.

Tracked Python preparation inputs live in `resources/python/`, and download
caches are grouped under the repository-root `cache/`. Prepared Python, Git and
speech payloads live in `build/runtimes/{python-win,mingit,local-tts}/`, shared by
development and packaging. Windows runtime archives are generated in `build/tar/`;
installation resource directory names remain `python-win/`, `mingit/` and `local-tts/`. Tray
assets come from `resources/icons/tray/` and are installed as `resources/tray/`.
The main Renderer reads preferences through the preload bridge and hydrates
them from Main's KV store before importing App and Redux. Its preload reads the
ordinary startup appearance through the dedicated window-local IPC channel.
See [process model](architecture/03-process-model.md) for the Renderer boundary.

Optional npm and pip configuration comes from `resources/package-manager-config/`
and is packaged as `resources/package-manager-config/` below the installation
root. Main reads `.npmrc` and `pip.ini` directly from that directory. Each file is
optional and ignored by Git; supply the environment-specific files before
packaging.

Packaged Windows startup consumes the prepared Gateway launcher and runtime
preload as regular, non-empty files. Main loads the actual preload rather than
serializing its own bundled function text: minification changes `toString()`
output and must never cause an installation-directory rewrite. Missing files
fail runtime readiness clearly; packaged startup does not regenerate them or
extract an older ASAR fallback. Development and resource preparation retain
their generation flow. Release verification exercises the minified Main and
compares all installed resources before and after first and subsequent startup.

The per-user Node preload also reads the configured CA bundle through Node's
Unicode-aware filesystem API before application code runs. It merges those
certificates with the default and system roots for Gateway, Node/npm shims and
the explicit MCP preload. This covers Windows OpenSSL's failure to open some
Unicode CA paths without disabling certificate validation or changing the
system certificate store. Ordinary MCP processes do not gain the Gateway's
private CA or proxy capability implicitly; their existing environment policy
remains authoritative. The native startup warning can remain; release
checks require trusted loopback TLS to succeed and unrelated CAs to fail.

The main assistant seeds only `AGENTS.md`, `SOUL.md`, `IDENTITY.md` and `USER.md`
from the bundled role templates into
`openclaw/state/agent-workspaces/main`. On the first launch of an application
version, Main installs the bundled `AGENTS.md` in that directory during
configuration sync before Gateway startup. This replaces customized content or
recreates a missing file. Later launches of the same version preserve edits.
`BOOTSTRAP.md` is optional
and is not created automatically: native onboarding cannot complete from a
project session with a separate role home. Existing onboarding files remain
user-managed. Other profiles obtain role files through the settings editor or
the creation tool; selecting a preset prepares an editable `AGENTS.md` draft.

Databases, native conversation state, configuration, credentials, browser state
and logs are writable user data. The small Node/npm/npx launch scripts and browser
native-messaging configuration are generated with the actual executable/resource
paths; their executables stay in the installation directory. User-imported skills,
downloaded speech models and additional Python packages are installed on demand.
Preparing the bundled Python environment sets its user-package paths without
creating empty user-package directories; pip creates them when a package is
actually installed.

### Agent console CLI

Packaging installs `<productName lowercase>-cli.exe` beside the desktop executable.
It handles help and version locally and relays CLI commands, ACP and the supported
app-server stdio protocol through Main's authenticated local pipe. This entry is
available by default while the application is running or in the tray; there is no
CLI enable switch. Copy its full path and protocol configuration from Settings →
External connections → App access. Installation does not mutate Windows PATH or
start a second Gateway. Multica uses the same entry's app-server configuration.

ACP and MCP dependencies are bundled at build time. Runtime Services' resource-sync
and TypeScript precompile paths both include the MCP SDK and its schema validator,
without adding a separate runtime npm installation. Validate the installed console
under Chinese and space-containing paths without system Node, public network or
warmed caches. The command and protocol contract is in
[Agent CLI / ACP](features/external-clients/agent-cli.md).

### Startup diagnostics and review coverage

The installer creates `Repair Mode.lnk` in the installation directory. It opens
the maintenance window through `--repair-mode`, including when the normal
application cannot finish startup. The application also exposes this workflow
from About & Help and from startup error dialogs. See the supported checks, repair
scope, and restart verification in [Repair mode](features/app/repair-mode.md).

Main logs retain the failed operation, initialization step, filesystem path,
error code, stack and nested cause where available. Window observers capture
preload errors, load errors and application-frame Renderer warnings/errors;
Renderer uncaught errors and unhandled rejections keep stacks and source locations.
Console messages from external browser/preview frames and normal chat output are
not collected by this observer. The shared credential masker is applied before persistent log writes.

Main attempts real appends. If the daily user log fails, Main tries up to three
numbered files in the same directory, from `main-YYYY-MM-DD.1.log` through
`main-YYYY-MM-DD.3.log`. Main records the original error and keeps using the
last writable file until the UTC date changes or that file fails. Main log
writes, maintenance and export use the user log directory. All log files follow
the existing per-file and shared capacity limits. Maintenance retries
on its next interval. Rotation, pruning and export errors do not block startup.
The shared budget requires a readable inventory. If a managed directory cannot be
enumerated, further disk logging pauses until a later inventory succeeds, while
console output remains available. Existing locked oversized logs cannot be
forcibly reclaimed and are not allowed to grow further. The failure screen shows
the active log path. Export includes daily and numbered Main logs with retained
rotation backups and legacy recovery files in the user log directory. Main,
Cowork and Gateway summary logs share the per-file, seven-day and 500 MiB
maintenance policy in [development](development.md#日志与排障). OpenClaw manages
its native JSON logs. If the user log files are unwritable, the console remains
available and later actual writes can recover. A process killed before JavaScript
starts, or a completely unwritable disk, cannot be guaranteed a persisted log.

Review checks include compiled installer/uninstaller templates, real extraction
with a locked output file and a corrupt archive, Chinese/space/`% & !` paths,
unavailable profile logs, resource rollback and fallback extraction, optional
startup failures, marker-write failures, delayed initialization snapshots,
Renderer errors, and user-log failures at startup or after successful writes.

Interactive uninstall exposes an unchecked optional component for deleting all
local user data. Without that explicit selection, uninstall removes application
files but preserves Roaming and Local app-data directories. Selecting it removes
the current user's product/package-name variants below `%APPDATA%` and
`%LOCALAPPDATA%`, plus the package updater cache; external projects, downloads,
and workspaces remain untouched.
This also preserves the fixed Roaming `storage-location.json`, root identity and
relocation recovery records when data deletion is not selected. Reinstalling the
same product under the same Windows account reads that locator before opening
data, independently of the installation directory, and reuses the retained data root.
For an all-users uninstall, deletion runs synchronously in the initiating
desktop user's context rather than an administrator credential account. The
cleanup does not traverse junctions or symbolic links, and a partial failure is
reported with a retry choice. Silent upgrade uninstall never selects the
destructive component. A directly elevated uninstall without an outer user
process only deletes profile data if that account owns the current desktop;
if the account cannot be confirmed, uninstall finishes and reports that data
was retained. This check applies only to the optional destructive cleanup.
The legacy electron-builder `--delete-app-data` switch is rejected before
uninstall starts because its built-in deletion bypasses these safeguards.
Use the interactive checkbox to request data deletion instead.

## Diagnostics

### Installation latency audit

A successful local upgrade logged on 2026-11-12 spent 84.7 s waiting for the
previous uninstaller, 4.6 s extracting the application shell and 42.7 s in the
resource extractor. The process check through worker completion took about
134 s. This shows where one slow upgrade spent time, not what blocked a
reported one-hour installation. The released old uninstaller moves files one by
one into its plugin temporary directory before cleanup. The new installer waits
for that installed executable to return; it cannot change how that executable
moves files. An isolated run of the upstream move loop hit a 261-character
staging destination after 81.2 s. A basic Win32 probe on the same machine failed
with that destination length but succeeded with a shorter one. This is also a
reason to record the installation and temporary volumes and paths, without
assuming a long path or cross-volume move explains every report.

An isolated 2026-11-18 resource extraction replay used the same 197.6 MB archive
for all runs (39,739 files, including 37,626 OpenClaw files; about 1.02 GB of tar
data). In one mechanical-disk run, native extraction took 171.5 s; the compatible
extractor took 170.1 s in a separate run. A native run on the local NVMe volume
took 111.7 s under overlapping host activity. These runs exercised the production
extraction script with Node in disposable directories, not the complete wizard,
installer upgrade, endpoint-security effects, or first launch. They demonstrate
the cost of creating many files, not a controlled disk or extractor speed ratio.

In a separate exploratory HDD pair using Windows tar's direct `.zst` path,
preserving modification times took 170.4 s and omitting them took 161.2 s.
The single ordered pair did not justify changing installed file metadata.

Compare setup through `install-done` separately from first launch and time spent
on the result page before dismissal.
`phase=application-open-request` records a launch handoff, not a ready window or
Gateway. If the last timing record is an old-uninstaller start, collect a short
file-operation trace for the verified old uninstaller and its destination before
tuning compression. If extraction starts, compare its child PID/exit record with
resource-log attempt durations and retry decisions. Keep the customer's endpoint
policy and use the same account, target volume and existing version in comparisons.

### Release resource selection

NSIS stores the already compressed Zstd sidecar without another zlib pass.
It restores the normal compression setting for subsequent installer files.
In a sidecar-only compiler fixture, this changed compile time from 5.8 to 1.5 s
and write time from 4.8 to 3.5 s, at a cost of 214 kB in the outer executable.
Both fixtures produced the same sidecar bytes. This does not change runtime
expansion costs or the final artifact checks.

Windows runtime archives use Zstandard level 19 with long-distance matching and
a 64 MiB window. The installer's default decoder limit remains unchanged.
Same-input, same-window release measurements compare size, decode time and
memory: the higher level primarily costs build time. Complete resource extraction
is measured separately before release. Packaging excludes the OpenClaw launcher’s
root `.compile-cache` directory if a local verification run created it. Python
bytecode caches, original Control
UI resources and its native asset manifest remain intact. Packaging omits the
Control UI's optional JavaScript/CSS `.gz` and `.br` representations; native
negotiation falls back to the unchanged identity bytes over loopback. Requests
that explicitly disallow identity receive the native 406 response when no
acceptable representation remains. Native retention still verifies the original
asset hashes. Other plugins, knowledge and the complete Node distribution do
not use this exclusion.

Archive assembly orders directories first, then clusters dependency paths and
related root chunks. Files with identical size and SHA-256 are adjacent, so the
existing 64 MiB compression window can reuse their bytes. Each archive member
remains an independent regular file: there are no hard links, shared installed
inodes or changes to the extraction format. Directory permissions, empty
directories and Unicode names remain represented. Assembly rejects unsafe or
duplicate archive paths, directory-link cycles and skipped source entries.

Windows builds reuse the complete prepared OpenClaw runtime only after its target,
source proof, build recipe, bundle and all patches verify. A missing/stale proof
triggers a full rebuild from the locked pristine npm package, followed by another
verification; no hashes are refreshed in place. `OPENCLAW_FORCE_INSTALL=1` always
forces that rebuild, including on repeated builds. Local resources and final
packaged artifacts still pass their normal checks on every build.

The native build recipe covers native preparation, patch, plugin and contract
inputs. Host Vite/license compilation, installer configuration, final archive
assembly and packaged-only verification belong to packaging, so changing those
alone does not invalidate the prepared native runtime. The root package metadata
is projected to `openclaw`, `engines` and the OpenClaw npm pipeline
scripts, including pre/post hooks. The desktop application owns terminal branding.
The complete root lockfile is still checked conservatively: dependency
or lockfile changes can require rebuilding even when a host dependency changed.
Changing this recipe once requires a pristine rebuild of older prepared runtimes;
their existing proofs are never refreshed to bypass that requirement.

Windows resource archives have a separate content cache under `build/tar/`.
Its build-only proof binds the exact selected member paths, file bytes, modes,
empty directories and followed alias topology, source exclusions, packaging code,
compression request and tool versions. Timestamp-only resource synchronization
does not invalidate it. A hit also checks the compressed archive and metadata
bytes. A miss assembles and verifies the actual tar members against that source
inventory, runs the ordinary knowledge/Worker/legal/capability checks, and
compresses into a private staging directory. Publication backs up all previous
outputs and publishes the new proof last; a failure rolls back the old generation,
or preserves its backups if restoration itself fails. Missing or altered cache
outputs require a rebuild. The proof is not installed, and final packaged runtime,
source/patch, plugin and installer CRC checks remain enabled on cache hits.

Final Windows runtime verification selects the closed asset sets declared by
bundled extension sources during its first archive extraction and runs each
package's verifier. It retains the second pass that discovers companion files
and bundled dependency trees from authenticated archive contents. The packaged
dependency set comes from the archive's own proof.

Windows x64 validation on 2026-10-28 retained Zstandard level 19, long-distance
matching, the 64 MiB window and all existing archive exclusions. A required first
native rebuild took 1336.63 seconds; its next verified reuse took 2.05 seconds.
Tar assembly/compression took 13.1/68.1 seconds, and the next content-cache lookup
reused that exact compressed archive in 7.4 seconds. The complete installer build
with resource reuse took 175.86 seconds, excluding application compilation. It
passed the packaged runtime/plugin/native checks and final installer CRC test.
The prior installer was 303,302,216 bytes; the new installer was 304,129,843 bytes
(+0.27%). Runtime resource expansion was 1,026,642,432 versus 1,039,448,576 bytes
(+1.25%). These are measurements of these source revisions, not a time or size
guarantee for later dependency changes. No installation/first-launch rehearsal
was added to this build-performance validation.

The locked OpenClaw archive also owns its declared bundled dependencies. After
npm installs production dependencies, preparation restores each complete bundled
tree from that authenticated pristine archive before generating the shrinkwrap.
This retains OpenClaw's patched `chrome-devtools-mcp` snapshot and frame guards.
The registry integrity remains evidence for the published base package; it is
not presented as the integrity of the patched tree. A separate
`runtime-bundled-dependencies.json` records the enclosing source identity and
every bundled file's size and SHA-256. Its own hash is bound into the build proof
and patch manifest. Pruning preserves the complete declared tree, and frozen
runtime verification checks it again. Existing frozen artifacts cannot be
repaired or re-signed through this preparation step.

The Windows installer uses NSIS for application updates. Its runtime archive
omits `dist/bundled-content-repair.json.gz`, the duplicate recovery payload used
when older native npm updaters overwrite bundled dependencies in a staged npm
release. The prepared runtime retains the file. The installer includes the
authenticated dependency trees, the bundled dependency proof and the upstream
inventory files.

Python, MinGit and local speech preparation run in three separate processes with
disjoint resource roots. All must finish successfully before archiving; a failure
waits for the remaining processes before reporting the error. Windows' npm build
entry no longer prepares Python/Git a second time before this packaging step.

Python's locked bundled packages are reused after verifying their preparation
inputs and complete installed file inventory, including bytecode and the copied
`sitecustomize.py`. The input fingerprint binds the requirements, path setup,
preparation scripts and embedded Python executable/DLL/standard-library/path files.
Import checks still run, with bytecode writes disabled. Missing evidence, changed
inputs, changed/extra/missing package files or failed imports trigger a clean
package reinstall. Reinstallation clears only the old `sitecustomize` bytecode
and restores its source before launching pip. Failed installation or imports
cannot publish reusable evidence.
The build-only proof lives beside `python-win/` as
`build/runtimes/python-win-packages-proof.json`, outside the installed payload.
Previously prepared trees without that proof install once before later reuse.

Runtime compression uses an isolated Node process with up to four native Zstd
workers when CPU and available memory permit. It retains level 19, long-distance
matching and the 64 MiB decoder window. Buffered compression is limited to 1 GiB
inputs with conservative input/output and per-worker memory headroom; smaller
machines and larger inputs use streaming single-thread compression. Node 24's
streaming multi-worker path failed the large-archive regression, so only the
buffered child uses native parallel compression. The child exits before Electron
packaging continues, releasing its buffers. Output is published only on success.
`RUNTIME_COMPRESSION_WORKERS=0` explicitly selects streaming; values 2–8 set a
requested worker count, still bounded by CPU and memory. No extra compressor is
downloaded or installed, and installer decoding is unchanged.

Runtime pruning removes native PDB symbols and source files only from reviewed
SDK packages with compiled entry points present. Markdown is retained. Packaging
preserves the complete native `docs/` and `skills/` trees, including names such
as `README.md` and `examples/`, and checks their inventory against the archive.
Python, MinGit, FFmpeg and speech runtime capabilities remain bundled.
License, copying, copyright and notice files/directories are retained for every
bundled dependency, including filtered development trees. Packaging checks the
runtime archive's legal-file inventory and the application's notices against
their source bytes; these materials are not treated as removable documentation.

Dependencies already included in the compiled application stay build-time
dependencies instead of contributing a second root `node_modules` copy. Vite
records the actual third-party modules in all six application build scopes,
including transitive dependencies, and preserves their original package
metadata and legal files under `build/application-licenses/<scope>/`. The
installer copies these public materials to
`resources/licenses/application-dependencies/<scope>/`. Per-scope private source
proofs stay in the build directory. Packaging rejects missing scopes, changed
compiled output, changed legal inputs and missing or altered packaged notices.
The host's five runtime dependencies remain production dependencies;
Gateway extension dependencies and the complete Node/npm distribution retain
their independent runtime ownership.

The production `npm run build` clears `dist-electron/` once before Vite emits
the Main and preload bundles into that shared directory. Previous hashed chunks
would otherwise be picked up by electron-builder along with the current output.

Windows MXC keeps its selected Windows executables and WSL DLLs. Runtime
preparation omits the Linux `lxc-exec`, and the Windows resource archive omits
the Linux `libmxc_ffi.so` and `unix-test-proxy` shipped alongside them. PTY
dependencies belong to the Gateway and MXC runtime trees. The application host
no longer ships a separate Electron node-pty copy.
Their selected platform prebuilds and sandbox capabilities remain bundled.
Extensions prepare their declared asset sets before packaging. Each declared
directory is copied intact with its integrity manifest and legal files.

### Build-time extension staging

The assembly stages local extension sources without their development
`node_modules/`. Native production dependencies come from the existing locked
installation for the target platform, and App companion dependencies come
from the built package. This keeps a developer's local installs out of the
bundled runtime.

Local extension assembly retries `EACCES`, `EBUSY` and `EPERM` directory
renames five times at 200 ms intervals. If renaming remains blocked, assembly
copies the prepared tree into an exclusively created destination instead.
An existing destination or a failed copy still fails packaging; an incomplete
extension is never accepted as a successful assembly. The staging tree is
cleaned by the assembly caller. Persistent file-read/write denial requires
checking processes using the development runtime, directory permissions and
endpoint-security events; `EPERM` alone does not identify the blocking process.

The lifecycle log remains `install-timing.log`; resource extraction details are
in `install-resource.log`. Both files are append-only across installer runs.
NSIS uses Windows append-only handles so callback writes and overlapping
installer processes cannot overwrite records through stale file offsets.
Log directory failures are non-fatal. Both logs prefer the initiating user's
Roaming product directory. An elevated inner instance obtains the outer user's
paths before its first log selection or write, including silent upgrades, so
alternate administrator credentials never select that administrator's logs.
After old-version removal, setup can use
`<install>/logs`; resource extraction can use `resources/install-resource.log`.
No alternate profile or cache location is created.
Each run is wrapped in prominent `INSTALL SESSION START` / `INSTALL SESSION END`
separators containing its timestamp, PID, session ID, version, and terminal
state, so repeated installs remain distinguishable without erasing prior
diagnostics. Resource-extractor records also carry the same session ID.
Success/failure callbacks also close silent sessions. A forcibly terminated
process may leave a START without an END; the next run still appends a new block.
Relevant events are:

- `phase=process-check-skipped reason=pristine-install`
- `phase=previous-installation-removal-start` / `phase=previous-installation-removal-returned`, by scope
- `phase=shell-archive-stage-start` / `phase=shell-archive-stage-returned`, for writing the embedded 7z
- `phase=shell-extractor-launched` / `phase=shell-extractor-wait-returned`, with the child PID and wait result before diagnostic capture is appended
- `phase=runtime-archive-stage-start` / `phase=runtime-archive-stage-returned`, for copying the compressed offline archive before expanding it
- `phase=browser-authentication-alias-start` and its result (only for a distinct alias)
- `phase=application-registration-start` / `phase=electron-builder-core-returned`
- `extractor-temp-root`
- `tar-extract-child-launched` / `tar-extract-child-wait-returned`, before output is appended
- `event=archive-extractor-failed` (native attempt; a fallback may still succeed)
- `event=resource-install-failed` (final failure with its actual cause)

For an apparent stall, capture the live status and latest details rows, and copy
the matching timing log session before stopping setup. If shell extraction
started, also copy the `detail-log=` file from the installation directory if it
exists. The older “Expanding application files to a safe staging area” details
row also covered previous-version removal, so it cannot establish which process
is blocked. A running clock or unchanged percentage is not proof of I/O progress.
A short Process Monitor trace filtered to the setup process, its children and the
installation directory can help distinguish active writes, blocked I/O and
unrelated activity. Review logs and traces for local paths before sharing.

For a future recurrence of `SampleDir`, collect a Process Monitor trace filtered
to `Path begins with <reported SampleDir>` and include Process Name, PID,
Operation, Result, and the process tree. Do not collect file contents or command
lines containing credentials.

## Verification

Packaged runtimes omit `dist/worker-artifacts/`, the standalone Worker deployment
bundle. Direct local execution remains supported; independent Worker environments
and paired node-host execution (including a node on the same PC) are outside this
distribution. All ordinary local `.worker.js` entries, runtime knowledge and legal
metadata remain. Archive validation rejects deployment bundles and missing local
Workers. The pristine source runtime and its original inventories stay complete;
packaging does not rewrite source proofs to conceal the intentional omission.
Compression settings are unchanged by this removal.

The exclusion was measured against the OpenClaw 2026.10.6 Windows resource
archive. Do not broaden it to `dist/worker*` or
`gateway/worker-environments`: local execution also uses those native modules
and process entries without a `.worker.js` suffix. The bundled `node-runtime/`
remains complete. See the
[versioned verification record](openclaw-upgrades/v2026.10.6/validation.md#2026-10-24发布包-worker-裁剪复核)
for measured sizes, local capability checks and the separate installer/desktop
acceptance boundary.

Use the [upgrade record index](openclaw-upgrades/README.md) to find evidence for
the OpenClaw version locked in [`package.json`](../package.json). Each validation
record identifies the tested build and any pending installer or desktop checks.

The default deployment has no update feed. An empty address does
not produce `app-update.yml`, an update-configuration marker, `latest.yml` or
release history. Packaging also removes stale copies of those files. Installed
startup enables automatic checks only when the NSIS installation marker, a
non-empty explicit generic feed and the matching configuration marker agree.
Startup only schedules the next regular daily or weekly check; it never performs
an immediate check or catches up a missed slot. The General settings frequency
control and manual checks in About & Help remain available. Frequency changes
and subsequent timer scheduling retain their existing catch-up behavior.
Configured URLs are used without hostname filtering; their availability is
the deployment's responsibility.
Deployments configure their internal feed in `src/config/appUpdate.ts` before
rebuilding; inherited environment variables cannot silently enable networking.

Application and OpenClaw release versions are validated before resource
preparation or release cleanup, and again when Builder loads its configuration.
They must follow the same stable numeric version contract as startup admission:
three components, an optional lowercase `v`, no leading zeros or version suffixes.
For example, `v2026.11.2` is valid and `v2026.11.02` is rejected before packaging.
Update metadata generation uses the same parser.

Updater initialization errors remain local to the update service and produce the
existing safe update error state. They do not prevent the startup window from
opening. An unavailable updater schedules no checks or download/install actions;
the startup coordinator still independently enforces data compatibility.
Synchronous check failures are handled like rejected update-check promises.

- Static installer contract tests cover current-user bootstrap ordering,
  preservation of the multi-user choices, the fresh-install process skip,
  removal of CIM usage, install-root payload/temp isolation, cleanup and log ownership.
- Windows integration tests execute the process helper against real processes
  (including live shutdown pipes, unsupported legacy processes, retained children
  and a sibling portable installation) and exercise resource extraction/rollback fixtures, including irrelevant disk
  changes, native-extractor fallback, rollback, and managed-temp cleanup.
- A release candidate should additionally be installed in two Windows accounts:
  choose current user after launching normally, choose current user after
  starting with alternate administrator credentials, and choose all users from
  a non-admin account.
- A release check should continue to assert that the installed main executable
  and production native modules are x64. The check must distinguish these from
  the intentionally x86 NSIS installer, uninstaller, and elevation helper.

## Bundled Node for OpenClaw

The Gateway and native CLI use the complete pinned Node distribution inside the OpenClaw runtime at `node-runtime/`. Electron remains the UI and product-database host. The runtime manifest binds the Node manifest; freeze and archive verification validate the full file tree, npm/npx, symlink topology and executable bytes. Missing or changed files fail preparation. Windows archive extraction preserves this exact subtree and its license files. The pinned version and target archives are defined in [`nodeRuntime.json`](../src/shared/openclaw/nodeRuntime.json) and prepared by [`setup-node-runtime.cjs`](../scripts/runtime/setup-node-runtime.cjs). macOS signing/notarization and other architecture installation checks require separate platform acceptance.

Before committing the Windows extraction transaction, the installer checks that
OpenClaw's package metadata and its bundled Node executable, manifest, npm/npx
entry points and license are non-empty regular files. Missing, empty or directory
entries fail through the existing rollback; a first install removes its incomplete
runtime trees. These lightweight checks do not execute Node or repeat the full
build-time hash inventory, and do not claim to detect arbitrary content corruption.

Host dependencies must also retain the existing postinstall transforms before
Electron compilation. Reusing `node_modules/` in an isolated checkout does not
replace that preparation: apply `scripts/runtime/patch-http-mitm-proxy.cjs`, as
normal `npm install` does, before rebuilding. Release verification must check the
compiled Main in the final ASAR for the per-installation CA subject and the proxy
semaphore fix; patching dependency files after compilation cannot repair an EXE.
