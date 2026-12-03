import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it, vi } from 'vitest';

const { createWindowsInstallerScript } = require('../../scripts/packaging/windows-installer-script.cjs');
const repositoryRoot = path.resolve(__dirname, '../..');
const templates = path.join(path.dirname(require.resolve('app-builder-lib/package.json')), 'templates/nsis');
const cacheRoot = process.env.ELECTRON_BUILDER_CACHE ||
  path.join(process.env.LOCALAPPDATA || '', 'electron-builder/Cache');
const compiler = [
  path.join(cacheRoot, 'nsis/nsis-3.0.4.1/makensis.exe'),
  path.join(cacheRoot, 'nsis/nsis-3.0.4.1/Bin/makensis.exe'),
].find(candidate => existsSync(candidate));
const plugins = [
  path.join(cacheRoot, 'nsis/nsis-resources-3.4.1/plugins/x86-unicode'),
  path.join(cacheRoot, 'nsis-resources-3.4.1/plugins/x86-unicode'),
].find(candidate => existsSync(path.join(candidate, 'StdUtils.dll')));
const nsisLiteral = (value: string): string => value.replaceAll('$', () => '$$');
const sourceFunction = (source: string, name: string): string => {
  const result = source.match(new RegExp(`Function ${name}\\b[^]*?FunctionEnd`));
  if (!result) throw new Error(`Installer function missing: ${name}`);
  return result[0];
};
const sourceMacro = (source: string, name: string): string => {
  const result = source.match(new RegExp(`!macro ${name}\\b[^]*?!macroend`));
  if (!result) throw new Error(`Installer macro missing: ${name}`);
  return result[0];
};

const scenarios = [
  { id: 'stale-custom-live-arp', mode: 'all', rootKey: 'HKEY_LOCAL_MACHINE',
    customLive: false, arpLive: true, arp: 'actual', state: 'confirmed', error: false, executes: true, corrections: 1 },
  { id: 'conflicting-live-targets', mode: 'CurrentUser', rootKey: 'SHELL_CONTEXT',
    customLive: true, arpLive: true, arp: 'actual', state: 'conflict', error: true, executes: false, corrections: 0 },
  { id: 'missing-extra-registration', mode: 'all', rootKey: 'SHELL_CONTEXT',
    customLive: false, arpLive: false, arp: 'missing', state: 'missing', error: false, executes: false, corrections: 0 },
  { id: 'repair-without-product-executable', mode: 'all', rootKey: 'HKEY_CURRENT_USER',
    customLive: false, arpLive: false, arp: 'actual', state: 'missing', error: false, executes: true, corrections: 1 },
  { id: 'confirmed-product-without-paired-uninstaller', mode: 'CurrentUser', rootKey: 'SHELL_CONTEXT',
    customLive: true, arpLive: false, arp: 'missing', state: 'confirmed', error: true, executes: false, corrections: 0 },
  { id: 'live-product-without-arp-command-skips', mode: 'CurrentUser', rootKey: 'SHELL_CONTEXT',
    customLive: true, arpLive: false, arp: 'absent', state: '', error: false, executes: false, corrections: 0 },
  { id: 'registration-write-denied', mode: 'all', rootKey: 'HKEY_LOCAL_MACHINE',
    customLive: false, arpLive: true, arp: 'actual', state: 'confirmed', error: true, executes: false, corrections: 1 },
  { id: 'already-paired-does-not-write', mode: 'CurrentUser', rootKey: 'SHELL_CONTEXT',
    customLive: false, arpLive: true, arp: 'actual', state: 'confirmed', error: false, executes: true, corrections: 0 },
  { id: 'uninstaller-nonzero', mode: 'CurrentUser', rootKey: 'SHELL_CONTEXT',
    customLive: false, arpLive: true, arp: 'actual', state: 'confirmed', error: false, executes: true, corrections: 1 },
  { id: 'copied-uninstaller-cannot-start', mode: 'CurrentUser', rootKey: 'SHELL_CONTEXT',
    customLive: false, arpLive: true, arp: 'actual', state: 'confirmed', error: false, executes: true, corrections: 1 },
  { id: 'copy-failure-with-existing-file', mode: 'CurrentUser', rootKey: 'SHELL_CONTEXT',
    customLive: false, arpLive: true, arp: 'actual', state: 'confirmed', error: false, executes: true, corrections: 1 },
  { id: 'retry-failed-current-user-scope', mode: 'CurrentUser', rootKey: 'SHELL_CONTEXT',
    customLive: false, arpLive: true, arp: 'actual', state: 'confirmed', error: false, executes: true, corrections: 1 },
  { id: 'no-embedded-retry-for-secondary-scope', mode: 'all', rootKey: 'HKEY_CURRENT_USER',
    customLive: false, arpLive: true, arp: 'actual', state: 'confirmed', error: false, executes: true, corrections: 1 },
  { id: 'retry-target-replaced', mode: 'CurrentUser', rootKey: 'SHELL_CONTEXT',
    customLive: false, arpLive: true, arp: 'actual', state: 'confirmed', error: true, executes: true, corrections: 1 },
  { id: 'retry-registration-removed', mode: 'CurrentUser', rootKey: 'SHELL_CONTEXT',
    customLive: false, arpLive: true, arp: 'actual', state: 'confirmed', error: true, executes: true, corrections: 1 },
  { id: 'slow-uninstaller', mode: 'CurrentUser', rootKey: 'SHELL_CONTEXT',
    customLive: false, arpLive: true, arp: 'actual', state: 'confirmed', error: false, executes: true, corrections: 1 },
] as const;

describe.runIf(process.platform === 'win32' && Boolean(compiler) && Boolean(plugins))(
  'native verified previous-uninstaller target', () => {
    it('passes the paired parent as _?= and never executes missing or conflicting targets', async () => {
      const buildRoot = path.join(repositoryRoot, 'build');
      mkdirSync(buildRoot, { recursive: true });
      const fixture = mkdtempSync(path.join(buildRoot, 'installer-uninstall-target-'));
      const appGuid = randomUUID();
      const registryKey = `Software\\InstallerUninstallFixture-${appGuid}`;
      const customDirectory = path.join(fixture, 'stale-C');
      const overlappingDestination = path.join(fixture, 'new-target');
      const actualDirectory = path.join(overlappingDestination, 'resources', 'cfmind', 'actual-D 安装 & %value% $literal');
      const unrelatedResourceDirectory = path.join(overlappingDestination, 'resources', 'personal', 'old-install');
      const missingDirectory = path.join(fixture, 'missing-extra-entry');
      const observedFile = path.join(fixture, 'child-observed.txt');
      const eventLog = path.join(fixture, 'setup.log');
      const nestedTarget = path.join(actualDirectory, 'resources', 'secondary');
      const resultFile = path.join(fixture, 'result.txt');
      const exitNonzero = path.join(fixture, 'return-nonzero');
      const slowChild = path.join(fixture, 'slow-child');
      for (const directory of [customDirectory, actualDirectory]) mkdirSync(directory, { recursive: true });
      const compile = (name: string, source: string): string => {
        const script = path.join(fixture, `${name}.nsi`);
        writeFileSync(script, source);
        const result = spawnSync(compiler!, ['/WX', '/V2', '/INPUTCHARSET', 'UTF8', script], {
          windowsHide: true, encoding: 'utf8', timeout: 15_000,
        });
        expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
        return path.join(fixture, `${name}.exe`);
      };
      try {
        const isolateRegistry = (source: string): string => source
          .replaceAll('HKLM "${INSTALL_REGISTRY_KEY}"', 'HKCU "${INSTALL_REGISTRY_KEY}\\machine"')
          .replaceAll('HKCU "${INSTALL_REGISTRY_KEY}"', 'HKCU "${INSTALL_REGISTRY_KEY}\\user"')
          .replaceAll('HKLM "${UNINSTALL_REGISTRY_KEY}"', 'HKCU "${UNINSTALL_REGISTRY_KEY}\\machine"')
          .replaceAll('HKCU "${UNINSTALL_REGISTRY_KEY}"', 'HKCU "${UNINSTALL_REGISTRY_KEY}\\user"');
        const upstreamAssisted = readFileSync(path.join(templates, 'assistedInstaller.nsh'), 'utf8');
        const safeUacPorts = (source: string): string => source
          .replaceAll('${UAC_IsAdmin}', '$FixtureAdmin == "1"')
          .replaceAll('${UAC_IsInnerInstance}', '$FixtureInner == "1"')
          .replaceAll('!insertmacro UAC_RunElevated', 'SetErrorLevel 91\nQuit');
        const multiUser = safeUacPorts(isolateRegistry(readFileSync(path.join(templates, 'multiUser.nsh'), 'utf8')));
        const payloadUpgrade = readFileSync(path.join(repositoryRoot, 'scripts/packaging/nsis-payload-upgrade.nsh'), 'utf8');
        const installerInclude = readFileSync(path.join(repositoryRoot, 'scripts/packaging/nsis-installer.nsh'), 'utf8');
        const processMacros = ['JustDoResolveNativePowerShell', 'FindJustDoProcesses', 'StopJustDoProcesses']
          .map(name => sourceMacro(installerInclude, name));
        const processDefinitions = [
          '!define APP_FILENAME "Wedax"',
          '!define PRODUCT_NAME "Wedax"',
          '!define BROWSER_AUTHENTICATION_PROCESS_ARGUMENT \'-BrowserAuthenticationExecutable "enterpriseauth.exe"\'',
        ];
        // Released uninstallers run initMultiUser and read InstallLocation again
        // after receiving _?=. Keep those real macros and registry reads; only
        // redirect their hives and forbid an unexpected elevation request.
        const creator = compile('create-harmless-uninstaller', [
          'Unicode true', 'SilentInstall silent', 'SilentUnInstall silent', 'RequestExecutionLevel user',
          `OutFile "${nsisLiteral(path.join(fixture, 'create-harmless-uninstaller.exe'))}"`,
          'Name "Harmless uninstaller target fixture"',
          `!addincludedir "${nsisLiteral(path.join(templates, 'include'))}"`,
          `!addplugindir "${nsisLiteral(plugins!)}"`,
          '!include "LogicLib.nsh"', '!include "StdUtils.nsh"', '!include "x64.nsh"', '!include "WinMessages.nsh"',
          '!define /ifndef LANG_SIMPCHINESE 2052', '!define /ifndef LANG_TRADCHINESE 1028',
          '!define BUILD_UNINSTALLER', '!define INSTALL_MODE_PER_ALL_USERS_REQUIRED',
          ...processDefinitions,
          '!define PRODUCT_FILENAME "Wedax"', '!define BROWSER_AUTHENTICATION_EXECUTABLE "enterpriseauth.exe"',
          '!define AGENT_CLI_EXECUTABLE "wedax-cli.exe"',
          `!define PROJECT_DIR "${nsisLiteral(repositoryRoot)}"`,
          "!define isUpdated '1 == 1'",
          'Var InstallerPayloadSlot', 'Var InitialRemovalRoot',
          sourceMacro(payloadUpgrade, 'InstallerRunPayloadHelper'),
          sourceMacro(installerInclude, 'InstallerVerifySelectiveRemoval'),
          sourceMacro(installerInclude, 'InstallerRemoveManagedPayload'),
          ...processMacros,
          sourceMacro(installerInclude, 'InstallerCheckUninstallProcesses'),
          `!define INSTALL_REGISTRY_KEY "${registryKey}\\product"`,
          `!define UNINSTALL_REGISTRY_KEY "${registryKey}\\arp"`,
          'Var FixtureAdmin', 'Var FixtureInner', multiUser,
          safeUacPorts(sourceMacro(upstreamAssisted, 'initMultiUser')),
          'Function un.onInit', '  SetRegView 64', '  StrCpy $FixtureAdmin "1"',
          '  StrCpy $InstallerPayloadSlot "0"', '  StrCpy $InitialRemovalRoot "$INSTDIR"',
          '  StrCpy $FixtureInner "0"', '  !insertmacro initMultiUser', 'FunctionEnd',
          'Section',
          `  WriteUninstaller "${nsisLiteral(path.join(actualDirectory, 'Uninstall Wedax.exe'))}"`,
          'SectionEnd', 'Section "Uninstall"',
          // NSIS consumes _?= before exposing $CMDLINE; record the Win32 command
          // line as well as the resulting $INSTDIR to exercise the real handoff.
          "  System::Call 'kernel32::GetCommandLineW()w.r1'",
          `  FileOpen $0 "${nsisLiteral(observedFile)}" a`,
          '  FileSeek $0 0 END',
          String.raw`  FileWriteUTF16LE $0 "$INSTDIR$\r$\n$1$\r$\n"`,
          '  FileClose $0',
          '  ${GetParameters} $0', '  ${GetOptions} $0 "--selective-upgrade" $1',
          '  ${IfNot} ${Errors}', '    !insertmacro InstallerVerifySelectiveRemoval "$InitialRemovalRoot"',
          '    ReadEnvStr $2 "INSTALLER_FIXTURE_LIVE_SHUTDOWN"',
          '    ${If} $2 == "1"', '      !insertmacro InstallerCheckUninstallProcesses', '    ${EndIf}',
          '    !insertmacro InstallerRemoveManagedPayload', '  ${EndIf}',
          '  IfFileExists "@SLOW@" 0 finished',
          '  Sleep 2200',
          '  StrCpy $2 0',
          '  active:',
          '    FileOpen $0 "@SLOW@" a', '    FileSeek $0 0 END',
          '    FileWrite $0 "."', '    FileClose $0',
          '    Sleep 250',
          '    IntOp $2 $2 + 1', '    IntCmp $2 12 finished active finished',
          '  finished:',
          `  \${If} \${FileExists} "${nsisLiteral(exitNonzero)}"`,
          '    SetErrorLevel 17', '  ${Else}', '    SetErrorLevel 0', '  ${EndIf}', 'SectionEnd',
        ].join('\n').replaceAll('@SLOW@', nsisLiteral(slowChild)));
        const created = spawnSync(creator, [], { windowsHide: true, encoding: 'utf8', timeout: 10_000 });
        expect(created.status, `${created.stdout}\n${created.stderr}`).toBe(0);
        expect(existsSync(path.join(actualDirectory, 'Uninstall Wedax.exe'))).toBe(true);
        const embeddedUninstaller = path.join(fixture, 'embedded-uninstaller.exe');
        writeFileSync(embeddedUninstaller, readFileSync(path.join(actualDirectory, 'Uninstall Wedax.exe')));

        const composed = createWindowsInstallerScript(templates);
        const lookup = isolateRegistry(readFileSync(path.join(repositoryRoot, 'scripts/packaging/nsis-existing-installation.nsh'), 'utf8'));
        const previousUninstaller = readFileSync(path.join(repositoryRoot, 'scripts/packaging/nsis-previous-uninstaller.nsh'), 'utf8')
          .replaceAll('\r\n', '\n')
          .replace('${IfNot} ${Silent}', '${If} $ProbeCase != "uninstaller-nonzero"')
          .replace('${If} ${Silent}\n    System::Call', '${If} $ProbeCase != "slow-uninstaller"\n    System::Call')
          .replace(/^[ \t]*MessageBox MB_RETRYCANCEL[^\r\n]*/m, [
            '    ${If} $ProbeCase == "retry-failed-current-user-scope"',
            '    ${OrIf} $ProbeCase == "retry-target-replaced"',
            '    ${OrIf} $ProbeCase == "retry-registration-removed"',
            '      ${If} $ProbeCase == "retry-target-replaced"',
            '        Rename "$InstallerOldIdentityPath" "$InstallerOldIdentityPath.original"',
            '        CopyFiles /SILENT "$InstallerOldIdentityPath.original" "$InstallerOldIdentityPath"',
            '      ${ElseIf} $ProbeCase == "retry-registration-removed"',
            '        DeleteRegValue HKCU "${UNINSTALL_REGISTRY_KEY}\\user" UninstallString',
            '      ${EndIf}',
            '      Delete "@EXIT_SENTINEL@"',
            '      Goto InstallerOldRetryAccepted',
            '    ${Else}',
            '      Goto InstallerOldRetryDone',
            '    ${EndIf}',
          ].join('\n').replace('@EXIT_SENTINEL@', nsisLiteral(exitNonzero)));
        // Redirect only registry IO to the random fixture HKCU key; retain the
        // production root-selection branches and actual uninstaller execution.
        const readReg = sourceMacro(composed, 'readReg')
          .replace('ReadRegStr "${VAR}" SHELL_CONTEXT "${SUB_KEY}"', 'ReadRegStr "${VAR}" HKCU "${SUB_KEY}\\$ProbeShellScope"')
          .replace('ReadRegStr "${VAR}" HKEY_CURRENT_USER "${SUB_KEY}"', 'ReadRegStr "${VAR}" HKCU "${SUB_KEY}\\user"')
          .replace('ReadRegStr "${VAR}" HKEY_LOCAL_MACHINE "${SUB_KEY}"', 'ReadRegStr "${VAR}" HKCU "${SUB_KEY}\\machine"');
        const uninstall = isolateRegistry(sourceFunction(composed, 'uninstallOldVersion'))
          .replace('  Push "$installationDir"\n  Call InstallerClosePreviousProcesses', [
            '  ReadEnvStr $1 "INSTALLER_FIXTURE_LIVE_SHUTDOWN"',
            '  ${If} $1 == "retry"',
            '  ${AndIf} $InstallerOldAttempt == "2"',
            '    StrCpy $1 "1"',
            '  ${EndIf}',
            '  ${If} $1 == "1"',
            '    Push "$installationDir"', '    Call InstallerClosePreviousProcesses',
            '  ${Else}', '    Push "0"', '  ${EndIf}',
          ].join('\n'))
          .replace(/^(\s*)WriteRegStr HKCU "\$\{INSTALL_REGISTRY_KEY\}\\(?:machine|user)" InstallLocation "\$installationDir"$/gm,
            line => ['  IntOp $ProbeCorrections $ProbeCorrections + 1',
              '  ${If} $ProbeCase == "registration-write-denied"', '    SetErrors',
              '  ${Else}', line, '  ${EndIf}'].join('\n'))
          .replace('StrCpy $uninstallerFileNameTemp "$PLUGINSDIR\\old-$InstallerLookupMode-$InstallerOldAttempt.exe"', [
            'StrCpy $uninstallerFileNameTemp "$PLUGINSDIR\\old-$InstallerLookupMode-$InstallerOldAttempt.exe"',
            '  IntOp $ProbeCopies $ProbeCopies + 1',
            '  ${If} $ProbeCase == "copy-failure-with-existing-file"',
            '    CopyFiles /SILENT "$uninstallerFileName" "$uninstallerFileNameTemp"',
            '  ${EndIf}',
          ].join('\n'))
          .replace('StrCmp $1 0 InstallerPreviousUninstallCopyFailed', [
            'StrCmp $1 0 InstallerPreviousUninstallCopyFailed',
            '  ${If} $ProbeCase == "copied-uninstaller-cannot-start"',
            '    Delete "$uninstallerFileNameTemp"',
            '  ${EndIf}',
          ].join('\n'));
        const initializers = scenarios.flatMap(scenario => [
          `  \${If} $ProbeCase == "${scenario.id}"`,
          `    StrCpy $installMode "${scenario.mode}"`, `    StrCpy $ProbeRootKey "${scenario.rootKey}"`,
          `    StrCpy $ProbeShellScope "${scenario.mode === 'all' ? 'machine' : 'user'}"`,
          `    StrCpy $ProbeLookupScope "${scenario.rootKey === 'HKEY_CURRENT_USER' ? 'user' : scenario.mode === 'all' ? 'machine' : 'user'}"`,
          `    WriteRegStr HKCU "\${INSTALL_REGISTRY_KEY}\\$ProbeLookupScope" InstallLocation "${nsisLiteral(scenario.id === 'already-paired-does-not-write' ? actualDirectory : customDirectory)}"`,
          ...(scenario.arp !== 'absent' ? [
            `    WriteRegStr HKCU "\${UNINSTALL_REGISTRY_KEY}\\$ProbeLookupScope" UninstallString '$\\"${nsisLiteral(path.join(scenario.arp === 'actual' ? actualDirectory : missingDirectory, 'Uninstall Wedax.exe'))}$\\" /existing-arp-option'`,
          ] : []),
          '  ${EndIf}',
        ]);
        const probe = compile('probe', [
          'Unicode true', 'SilentInstall silent', 'RequestExecutionLevel user',
          `OutFile "${nsisLiteral(path.join(fixture, 'probe.exe'))}"`, 'Name "Verified uninstall target fixture"',
          `!addincludedir "${nsisLiteral(path.join(templates, 'include'))}"`,
          `!addplugindir "${nsisLiteral(plugins!)}"`,
          '!include "LogicLib.nsh"', '!include "FileFunc.nsh"', '!include "StdUtils.nsh"', '!include "x64.nsh"',
          ...processDefinitions,
          '!define APP_EXECUTABLE_FILENAME "Wedax.exe"', '!define UNINSTALL_FILENAME "Uninstall Wedax.exe"',
          '!define PRODUCT_FILENAME "Wedax"', '!define BROWSER_AUTHENTICATION_EXECUTABLE "enterpriseauth.exe"',
          '!define INSTALLER_INCOMING_PAYLOAD "Wedax.exe|resources"',
          '!define INSTALLER_SHUTDOWN_ATTEMPTS 4', '!define INSTALLER_PROCESS_WAIT_TIMEOUT 15000',
          '!define AGENT_CLI_EXECUTABLE "wedax-cli.exe"',
          `!define UNINSTALLER_OUT_FILE "${nsisLiteral(embeddedUninstaller)}"`,
          `!define APP_GUID "${appGuid}"`,
          "!define UAC_IsAdmin '0 == 1'",
          `!define PROJECT_DIR "${nsisLiteral(repositoryRoot)}"`,
          `!define INSTALL_REGISTRY_KEY "${registryKey}\\product"`,
          `!define UNINSTALL_REGISTRY_KEY "${registryKey}\\arp"`,
          '!define isDeleteAppData \'$ProbeDeleteAppData == "1"\'',
          ...['installMode', 'appExe', 'ProbeCase', 'ProbeRootKey', 'ProbeErrors', 'ProbeDeleteAppData',
            'ProbeShellScope', 'ProbeLookupScope', 'ProbeCorrections', 'ProbeCopies', 'ProbeWaitSeconds', 'ProbeSawChildIo']
            .map(name => `Var ${name}`),
          '!macro JustDoLogInstallEvent TEXT', '  Push $8',
          `  FileOpen $8 "${nsisLiteral(eventLog)}" a`, '  FileSeek $8 0 END',
          String.raw`  FileWrite $8 "${'${TEXT}'}$\r$\n"`, '  FileClose $8', '  Pop $8', '  ClearErrors', '!macroend',
          ...payloadUpgrade.match(/^!define INSTALLER_UPGRADE(?:_NEXT)?_FOLDER .*$/gm)!,
          ...payloadUpgrade.match(/^!define INSTALLER_SELECTIVE_REMOVAL .*$/gm)!,
          'Var InstallerPayloadLock', 'Var InstallerPayloadSlot', 'Var InstallerPayloadFallbackRoot',
          'Var InstallerPayloadFallbackDirectoryId', 'Var InstallerPayloadFallbackUninstallerId',
          'Var InstallerSelectiveLegacyRemoval',
          '!include "StrFunc.nsh"', '!include "WordFunc.nsh"', '${StrRep}',
          ...['InstallerClearStagingBeforeWrite', 'InstallerRunPayloadHelper', 'InstallerCheckPendingPayloadUpgrade', 'InstallerCheckPayloadSlot',
            'InstallerLockPayloadUpgrade', 'InstallerUnlockPayloadUpgrade',
            'InstallerReportPayloadHelper', 'InstallerCheckLegacyPayloadRemoval'].map(name => sourceMacro(payloadUpgrade, name)),
          '!macro JustDoAddInstallActivity ZH EN', '  DetailPrint "${EN}"', '!macroend',
          '!macro InstallerShowPreviousWait SECONDS', '  StrCpy $ProbeWaitSeconds "${SECONDS}"',
          '  ${If} $InstallerOldIoRecentlyActive == "1"', '    StrCpy $ProbeSawChildIo "1"', '  ${EndIf}', '!macroend',
          '!macro InstallerShowCorePhase ZH EN', '!macroend',
          '!macro InstallerPreviousRetryText TARGET ZH EN', '  StrCpy ${TARGET} "${EN}"', '!macroend',
          '!macro InstallerShowPreviousFailure', '!macroend',
          ...processMacros,
          ...['RequestInstallerQuit', 'WaitForJustDoProcesses', 'RequestAndWaitForInstallerQuit']
            .map(name => sourceMacro(installerInclude, name)),
          sourceFunction(installerInclude, 'InstallerClosePreviousProcesses'),
          'Var InstallerOldChildActive',
          previousUninstaller, lookup, sourceFunction(composed, 'GetInQuotes'), sourceMacro(composed, 'GetInQuotes'),
          readReg, 'Var isTryToKeepShortcuts',
          sourceMacro(composed, 'setIsTryToKeepShortcuts'), uninstall,
          'Function .onInit', '  InitPluginsDir', '  SetRegView 64', '  SetShellVarContext current',
          `  DeleteRegKey HKCU "${registryKey}"`,
          '  ${GetParameters} $0', '  ${GetOptions} $0 "/case=" $ProbeCase',
          `  StrCpy $INSTDIR "${nsisLiteral(actualDirectory)}"`,
          '  ${GetOptions} $0 "/separate-destination" $1',
          '  ${IfNot} ${Errors}', `    StrCpy $INSTDIR "${nsisLiteral(customDirectory)}"`, '  ${EndIf}',
          '  ${GetOptions} $0 "/overlapping-destination" $1',
          '  ${IfNot} ${Errors}', `    StrCpy $INSTDIR "${nsisLiteral(overlappingDestination)}"`, '  ${EndIf}',
          '  ${GetOptions} $0 "/nested-secondary" $1',
          '  ${IfNot} ${Errors}', `    StrCpy $InstallerSecondaryRemovalRoot "${nsisLiteral(nestedTarget)}"`, '  ${EndIf}',
          '  StrCpy $InstallerPayloadFallbackDirectoryId ""',
          '  StrCpy $InstallerPayloadFallbackUninstallerId ""',
          '  StrCpy $ProbeDeleteAppData "0"', '  StrCpy $ProbeCorrections "0"', '  StrCpy $ProbeCopies "0"',
          ...initializers,
          '  ${GetOptions} $0 "/personal-destination" $1',
          '  ${IfNot} ${Errors}',
          `    StrCpy $INSTDIR "${nsisLiteral(overlappingDestination)}"`,
          `    WriteRegStr HKCU "\${INSTALL_REGISTRY_KEY}\\user" InstallLocation "${nsisLiteral(unrelatedResourceDirectory)}"`,
          `    WriteRegStr HKCU "\${UNINSTALL_REGISTRY_KEY}\\user" UninstallString '$\\"${nsisLiteral(path.join(unrelatedResourceDirectory, 'Uninstall Wedax.exe'))}$\\" /currentuser'`,
          '  ${EndIf}',
          '  ${If} $ProbeCase == "already-paired-does-not-write"',
          '  ${OrIf} $ProbeCase == "retry-failed-current-user-scope"',
          '    ${GetOptions} $0 "/fallback" $1',
          '    ${IfNot} ${Errors}',
          '      StrCpy $InstallerPayloadFallbackRoot "' + nsisLiteral(actualDirectory) + '"',
          '    ${EndIf}',
          '    ${If} $InstallerPayloadFallbackRoot != ""',
          '      StrCpy $InstallerOldIdentityKind 16',
          '      StrCpy $InstallerOldIdentityPath "$InstallerPayloadFallbackRoot"',
          '      Call InstallerReadPreviousIdentity',
          '      StrCpy $InstallerPayloadFallbackDirectoryId "$InstallerOldIdentity"',
          '      StrCpy $InstallerOldIdentityKind 0',
          '      StrCpy $InstallerOldIdentityPath "$InstallerPayloadFallbackRoot\\Uninstall Wedax.exe"',
          '      Call InstallerReadPreviousIdentity',
          '      StrCpy $InstallerPayloadFallbackUninstallerId "$InstallerOldIdentity"',
          '      WriteRegStr HKCU "${INSTALL_REGISTRY_KEY}\\user" InstallLocation "$InstallerPayloadFallbackRoot"',
          '      WriteRegStr HKCU "${UNINSTALL_REGISTRY_KEY}\\user" UninstallString \'$\\"$InstallerPayloadFallbackRoot\\Uninstall Wedax.exe$\\" /currentuser\'',
          '      ${GetOptions} $0 "/change-target" $1',
          '      ${IfNot} ${Errors}',
          '        DeleteRegValue HKCU "${UNINSTALL_REGISTRY_KEY}\\user" UninstallString',
          '      ${EndIf}',
          '    ${EndIf}',
          '  ${EndIf}',
          'FunctionEnd',
          'Section', `  StrCpy $appExe "${nsisLiteral(path.join(actualDirectory, 'Wedax.exe'))}"`,
          `  File /oname=$PLUGINSDIR\\justdo-process-helper.ps1 "${nsisLiteral(path.join(repositoryRoot, 'scripts/packaging/nsis-process-helper.ps1'))}"`,
          '  Push "$ProbeRootKey"', '  Call uninstallOldVersion',
          '  StrCpy $ProbeErrors "0"', '  IfErrors 0 +2', '    StrCpy $ProbeErrors "1"',
          `  FileOpen $3 "${nsisLiteral(resultFile)}" w`,
          String.raw`  FileWriteUTF16LE $3 "$ProbeErrors$\t$R0$\t$InstallerLookupMode$\t$InstallerLookupState$\r$\n"`,
          String.raw`  FileWriteUTF16LE $3 "$InstallerLookupDirectory$\r$\n$InstallerLookupUninstallDirectory$\r$\n"`,
          '  ReadRegStr $4 HKCU "${INSTALL_REGISTRY_KEY}\\$ProbeLookupScope" InstallLocation',
          String.raw`  FileWriteUTF16LE $3 "$4$\r$\n$ProbeCorrections$\r$\n$ProbeCopies$\r$\n"`,
          String.raw`  FileWriteUTF16LE $3 "$ProbeWaitSeconds$\r$\n"`,
          String.raw`  FileWriteUTF16LE $3 "$ProbeSawChildIo$\r$\n"`,
          '  FileClose $3', `  DeleteRegKey HKCU "${registryKey}"`, '  SetErrorLevel 0', 'SectionEnd',
        ].join('\n'));

        for (const scenario of scenarios) {
          rmSync(observedFile, { force: true });
          const original = path.join(actualDirectory, 'Uninstall Wedax.exe.original');
          if (existsSync(original)) unlinkSync(original);
          if (scenario.id === 'slow-uninstaller') writeFileSync(slowChild, '');
          else rmSync(slowChild, { force: true });
          const childExit = ['uninstaller-nonzero', 'copied-uninstaller-cannot-start', 'no-embedded-retry-for-secondary-scope']
            .includes(scenario.id) ? 17 : 0;
          if (childExit !== 0 || scenario.id.startsWith('retry-')) writeFileSync(exitNonzero, '');
          else rmSync(exitNonzero, { force: true });
          for (const [directory, live] of [[customDirectory, scenario.customLive], [actualDirectory, scenario.arpLive]] as const) {
            const executable = path.join(directory, 'Wedax.exe');
            if (live) writeFileSync(executable, 'fixture executable');
            else rmSync(executable, { force: true });
          }
          const result = spawnSync(probe, [`/case=${scenario.id}`], {
            windowsHide: true, encoding: 'utf8', timeout: 15_000,
          });
          expect(result.status, `${scenario.id}: ${result.stdout}\n${result.stderr}`).toBe(0);
          const lines = readFileSync(resultFile, 'utf16le').split(/\r?\n/);
          const mode = scenario.rootKey === 'HKEY_CURRENT_USER' ? 'CurrentUser' : scenario.mode;
          const stateAfterLookup = scenario.id === 'retry-registration-removed' ? 'confirmed' : scenario.state;
          expect(lines[0], `${scenario.id}: ${JSON.stringify(lines)}, child=${existsSync(observedFile)}`)
            .toBe(`${scenario.error ? 1 : 0}\t${childExit}\t${scenario.arp === 'absent' ? '' : mode}\t${stateAfterLookup}`);
          expect(lines[1], scenario.id).toBe(scenario.state === 'confirmed'
            ? (scenario.customLive ? customDirectory : actualDirectory) : '');
          expect(lines[2], scenario.id).toBe(scenario.executes || scenario.id === 'registration-write-denied' ? actualDirectory : '');
          expect(lines[3], `${scenario.id}: child=${existsSync(observedFile) ? readFileSync(observedFile, 'utf16le') : 'none'}`)
            .toBe(scenario.executes ? actualDirectory : customDirectory);
          expect(lines[4], scenario.id).toBe(String(scenario.corrections));
          const retrySuccess = scenario.id === 'retry-failed-current-user-scope';
          expect(lines[5], scenario.id).toBe(retrySuccess ? '2' : scenario.executes ? '1' : '0');
          if (scenario.id === 'slow-uninstaller') {
            expect(Number(lines[6])).toBeGreaterThanOrEqual(3);
            expect(lines[7]).toBe('1');
          }
          expect(existsSync(observedFile), scenario.id).toBe(scenario.executes);
          if (scenario.executes) {
            const invocations = readFileSync(observedFile, 'utf16le').trimEnd().split(/\r?\n/);
            expect(invocations, scenario.id).toHaveLength(retrySuccess ? 4 : 2);
            const [directory, command] = invocations;
            expect(directory, scenario.id).toBe(actualDirectory);
            expect(command, scenario.id).toContain(`_?=${actualDirectory}`);
            expect(command, scenario.id).toContain('/KEEP_APP_DATA');
            expect(command, scenario.id).toContain(mode === 'all' ? '/allusers' : '/currentuser');
            expect(command, scenario.id).not.toContain(mode === 'all' ? '/currentuser' : '/allusers');
            expect(command, scenario.id).toContain('--updated');
            expect(command, scenario.id).not.toContain('--delete-app-data');
            const inPlace = scenario.id === 'copied-uninstaller-cannot-start' || scenario.id === 'copy-failure-with-existing-file';
            expect(command, scenario.id).toContain(inPlace
              ? path.join(actualDirectory, 'Uninstall Wedax.exe') : `old-${mode}-1.exe`);
            if (retrySuccess) {
              expect(invocations[2]).toBe(actualDirectory);
              expect(invocations[3]).toContain('old-CurrentUser-2.exe');
              expect(invocations[3]).toContain('/currentuser');
              expect(invocations[3]).not.toContain('/allusers');
            }
          }
          expect(existsSync(path.join(actualDirectory, 'Uninstall Wedax.exe'))).toBe(true);
        }

        rmSync(observedFile, { force: true });
        rmSync(slowChild, { force: true });
        rmSync(exitNonzero, { force: true });
        rmSync(path.join(actualDirectory, 'Uninstall Wedax.exe.original'), { force: true });
        const fallbackArgs = ['/case=already-paired-does-not-write', '/fallback'];
        const fallback = spawnSync(probe, fallbackArgs, { windowsHide: true, timeout: 15_000 });
        expect(fallback.status, String(fallback.error)).toBe(0);
        expect(readFileSync(resultFile, 'utf16le').split(/\r?\n/)[0]).toMatch(/^0\t0\t/);
        expect(existsSync(observedFile)).toBe(true);
        rmSync(observedFile);
        writeFileSync(exitNonzero, 'fail the first attempt');
        const retriedFallback = spawnSync(probe, ['/case=retry-failed-current-user-scope', '/fallback'], {
          windowsHide: true, timeout: 25_000,
        });
        expect(retriedFallback.status, String(retriedFallback.error ?? '')).toBe(0);
        expect(readFileSync(resultFile, 'utf16le').split(/\r?\n/)[0]).toMatch(/^0\t0\t/);
        expect(readFileSync(observedFile, 'utf16le')).toContain('old-CurrentUser-2.exe');
        rmSync(observedFile);
        const changed = spawnSync(probe, [...fallbackArgs, '/change-target'], { windowsHide: true, timeout: 15_000 });
        expect(changed.status, String(changed.error)).toBe(0);
        expect(readFileSync(resultFile, 'utf16le').split(/\r?\n/)[0]).toMatch(/^1\t/);
        expect(existsSync(observedFile)).toBe(false);
        const pending = path.join(actualDirectory, '.upgrade');
        mkdirSync(pending);
        writeFileSync(eventLog, '');
        const recovered = spawnSync(probe, ['/case=repair-without-product-executable'], {
          windowsHide: true, encoding: 'utf8', timeout: 15_000,
        });
        expect(recovered.status, readFileSync(eventLog, 'utf8')).toBe(0);
        expect(existsSync(pending)).toBe(false);
        expect(existsSync(observedFile)).toBe(true);
        rmSync(observedFile);
        mkdirSync(pending);
        writeFileSync(path.join(pending, 'ready'), 'must not be removed');
        const blocked = spawnSync(probe, ['/case=repair-without-product-executable'], {
          windowsHide: true, encoding: 'utf8', timeout: 15_000,
        });
        expect(blocked.status).toBe(2);
        expect(existsSync(observedFile)).toBe(false);
        expect(readFileSync(path.join(pending, 'ready'), 'utf8')).toBe('must not be removed');
        unlinkSync(path.join(pending, 'ready'));
        rmdirSync(pending);
        mkdirSync(nestedTarget, { recursive: true });
        writeFileSync(path.join(nestedTarget, 'keep.txt'), 'nested scope file');
        const nested = spawnSync(probe, ['/case=stale-custom-live-arp', '/nested-secondary'], {
          windowsHide: true, encoding: 'utf8', timeout: 15_000,
        });
        expect(nested.status).toBe(2);
        expect(existsSync(observedFile)).toBe(false);
        expect(readFileSync(path.join(nestedTarget, 'keep.txt'), 'utf8')).toBe('nested scope file');
        const runtimeDirectory = path.join(actualDirectory, 'resources', 'cfmind', 'node-runtime');
        mkdirSync(runtimeDirectory, { recursive: true });
        const runtimeExecutable = path.join(runtimeDirectory, 'node.exe');
        writeFileSync(runtimeExecutable, readFileSync(process.execPath));
        const setupInOldRoot = path.join(actualDirectory, 'downloaded-setup.exe');
        const userFolders = ['projects', 'notes', '资料'];
        const runtime = spawn(runtimeExecutable, ['-e', 'console.log("ready"); setInterval(() => {}, 1000);'], { windowsHide: true });
        const runtimeExited = new Promise(resolve => runtime.once('close', resolve));
        try {
          await new Promise<void>((resolve, reject) => {
            const timeout = setTimeout(() => reject(new Error('Previous runtime did not start.')), 10_000);
            runtime.once('error', error => { clearTimeout(timeout); reject(error); });
            runtime.once('exit', () => { clearTimeout(timeout); reject(new Error('Previous runtime exited before setup started.')); });
            runtime.stdout.once('data', () => { clearTimeout(timeout); resolve(); });
          });
          writeFileSync(exitNonzero, 'fail the first attempt');
          const replacedDuringRetry = spawnSync(probe, ['/case=retry-target-replaced'], {
            windowsHide: true, encoding: 'utf8', timeout: 35_000,
            env: { ...process.env, INSTALLER_FIXTURE_LIVE_SHUTDOWN: 'retry' },
          });
          expect(replacedDuringRetry.status, String(replacedDuringRetry.error ?? '')).toBe(0);
          expect(readFileSync(resultFile, 'utf16le').split(/\r?\n/)[0]).toMatch(/^1\t0\t/);
          expect(() => process.kill(runtime.pid!, 0)).not.toThrow();
          expect(readFileSync(observedFile, 'utf16le').trimEnd().split(/\r?\n/)).toHaveLength(2);
          rmSync(observedFile);
          rmSync(path.join(actualDirectory, 'Uninstall Wedax.exe.original'));

          for (const folder of userFolders) {
            mkdirSync(path.join(actualDirectory, folder));
            writeFileSync(path.join(actualDirectory, folder, 'keep.txt'), folder);
          }
          writeFileSync(setupInOldRoot, readFileSync(probe));
          const protectedUpgrade = spawnSync(setupInOldRoot, ['/case=repair-without-product-executable', '/separate-destination'], {
            cwd: runtimeDirectory, windowsHide: true, encoding: 'utf8', timeout: 35_000,
            env: { ...process.env, INSTALLER_FIXTURE_LIVE_SHUTDOWN: '1' },
          });
          expect(protectedUpgrade.status, String(protectedUpgrade.error ?? '')).toBe(0);
          expect(existsSync(path.join(actualDirectory, 'resources'))).toBe(false);
          await vi.waitFor(() => expect(runtime.exitCode !== null || runtime.signalCode !== null).toBe(true));
        } finally {
          if (runtime.exitCode === null && runtime.signalCode === null) runtime.kill();
          await runtimeExited;
        }
        expect(readFileSync(resultFile, 'utf16le').split(/\r?\n/)[0]).toMatch(/^0\t0\t/);
        expect(readFileSync(observedFile, 'utf16le')).toContain(' --selective-upgrade ');
        expect(existsSync(path.join(actualDirectory, 'Uninstall Wedax.exe'))).toBe(false);
        expect(existsSync(setupInOldRoot)).toBe(true);
        for (const folder of userFolders) {
          expect(readFileSync(path.join(actualDirectory, folder, 'keep.txt'), 'utf8')).toBe(folder);
        }
        expect(readdirSync(actualDirectory).some(name => name.startsWith('preserved-install-files-'))).toBe(false);

        const previousUninstallerFile = path.join(actualDirectory, 'Uninstall Wedax.exe');
        const aliasDirectory = path.join(actualDirectory, 'enterpriseauth.exe');
        mkdirSync(aliasDirectory);
        writeFileSync(path.join(aliasDirectory, 'keep.txt'), 'user files');
        writeFileSync(previousUninstallerFile, readFileSync(embeddedUninstaller));
        rmSync(observedFile);

        const overlapping = spawnSync(probe, ['/case=repair-without-product-executable', '/overlapping-destination'], {
          windowsHide: true, encoding: 'utf8', timeout: 15_000,
        });
        expect(overlapping.status).toBe(2);
        expect(existsSync(observedFile)).toBe(false);
        expect(readFileSync(path.join(aliasDirectory, 'keep.txt'), 'utf8')).toBe('user files');

        const separate = spawnSync(probe, ['/case=repair-without-product-executable', '/separate-destination'], {
          windowsHide: true, encoding: 'utf8', timeout: 30_000,
        });
        expect(separate.status, String(separate.error ?? '')).toBe(0);
        expect(readFileSync(resultFile, 'utf16le').split(/\r?\n/)[0]).toMatch(/^0\t0\t/);
        expect(readFileSync(path.join(aliasDirectory, 'keep.txt'), 'utf8')).toBe('user files');
        expect(readdirSync(actualDirectory).some(name => name.startsWith('preserved-install-files-'))).toBe(false);

        writeFileSync(previousUninstallerFile, readFileSync(embeddedUninstaller));
        const aliasConflict = spawnSync(probe, ['/case=repair-without-product-executable'], {
          windowsHide: true, encoding: 'utf8', timeout: 15_000,
        });
        expect(aliasConflict.status).toBe(0);
        expect(readFileSync(resultFile, 'utf16le').split(/\r?\n/)[0]).toMatch(/^0\t0\t/);
        expect(existsSync(aliasDirectory)).toBe(false);
        const backups = readdirSync(actualDirectory).filter(name => name.startsWith('preserved-install-files-'));
        expect(backups).toHaveLength(1);
        expect(readFileSync(path.join(actualDirectory, backups[0], 'enterpriseauth.exe', 'keep.txt'), 'utf8')).toBe('user files');

        mkdirSync(unrelatedResourceDirectory, { recursive: true });
        writeFileSync(path.join(unrelatedResourceDirectory, 'Uninstall Wedax.exe'), readFileSync(embeddedUninstaller));
        writeFileSync(path.join(unrelatedResourceDirectory, 'notes.txt'), 'personal notes');
        const personal = spawnSync(probe, ['/case=repair-without-product-executable', '/personal-destination'], {
          windowsHide: true, encoding: 'utf8', timeout: 15_000,
        });
        expect(personal.status).toBe(0);
        expect(readFileSync(resultFile, 'utf16le').split(/\r?\n/)[0]).toMatch(/^0\t0\t/);
        expect(readFileSync(path.join(unrelatedResourceDirectory, 'notes.txt'), 'utf8')).toBe('personal notes');
      } finally {
        spawnSync('reg.exe', ['delete', `HKCU\\${registryKey}`, '/f', '/reg:64'], {
          windowsHide: true, timeout: 5_000, stdio: 'ignore',
        });
        expect(path.dirname(path.resolve(fixture))).toBe(buildRoot);
        rmSync(fixture, { recursive: true, force: true });
      }
    }, 180_000);
  },
);
