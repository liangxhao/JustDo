!include "${PROJECT_DIR}\scripts\packaging\nsis-presentation-dpi.nsh"
!include "FileFunc.nsh"
!include "LogicLib.nsh"
!include "StdUtils.nsh"
!include "TextFunc.nsh"
!include "x64.nsh"
!include "UAC.nsh"
!include "${PROJECT_DIR}\scripts\packaging\nsis-payload-upgrade.nsh"

; NSIS FileOpen ... a only seeks once when opening. Long-lived handles would
; overwrite records appended by callbacks or another installer process. Windows
; FILE_APPEND_DATA without FILE_WRITE_DATA appends each FileWrite atomically.
!macro JustDoOpenAppendLog _HANDLE _PATH
  ClearErrors
  System::Call 'kernel32::CreateFileW(t "${_PATH}", i 0x00000004, i 0x00000003, p 0, i 4, i 0x80, p 0) i.s'
  Pop ${_HANDLE}
  ${If} ${_HANDLE} == -1
    SetErrors
  ${EndIf}
!macroend

!macro JustDoResolveNativePowerShell _OUTPUT
  StrCpy ${_OUTPUT} "$SYSDIR\WindowsPowerShell\v1.0\powershell.exe"
  ${If} ${RunningX64}
    ; The installer process is 32-bit. Sysnative bypasses WOW64 filesystem
    ; redirection so Get-Process can resolve paths for the 64-bit application.
    StrCpy ${_OUTPUT} "$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe"
  ${EndIf}
!macroend

!ifndef BUILD_UNINSTALLER
!include "${PROJECT_DIR}\scripts\packaging\nsis-presentation-state.nsh"
Var InstallerPayloadRoot
!define MUI_CUSTOMFUNCTION_ABORT JustDoInstallerUserAbort
!define JUSTDO_PROGRESS_STYLE 0x50000009
!define JUSTDO_PBM_SETPOS 0x0402
!define JUSTDO_PBM_SETRANGE32 0x0406
!define JUSTDO_PBM_SETBARCOLOR 0x0409
!define JUSTDO_PBM_SETMARQUEE 0x040A
!define JUSTDO_PBM_SETBKCOLOR 0x2001
!define JUSTDO_WM_SETTEXT 0x000C
!define JUSTDO_RDW_ATOMIC_REFRESH 0x0185
!define JUSTDO_LANG_TRADCHINESE 1028
!define JUSTDO_LANG_SIMPCHINESE 2052

Var JustDoProgressBar
Var JustDoInstFilesPage
Var JustDoStatusText
Var JustDoNativeProgressBar
Var JustDoInstallLog
Var JustDoShowLogButton
Var JustDoResourceProgressFile
Var JustDoLastResourceActivity
Var InstallerResourceStage
Var InstallerResourceStarted
Var JustDoInstallLogPath
Var JustDoResourceLogPath
Var JustDoInstallStartedTick
Var JustDoCoreInstallStartedTick
Var JustDoProcessCheckComplete
Var JustDoPristineInstall
Var JustDoInstallTerminalState
Var JustDoInstallerPid
Var JustDoInstallerSessionId
Var JustDoInstallerSessionEnded
Var JustDoLastInstallEvent
Var JustDoInstallMode
Var JustDoInstallLogDirectory
Var JustDoPayloadLogsAllowed
Var JustDoCurrentUserAppData
Var JustDoCurrentUserLocalAppData
Var JustDoCurrentTemp
Var JustDoInstallerDirectory
Var JustDoExtractorTempDirectory
Var JustDoExtractorActive
Var JustDoExtractorEnvironmentConfigured
Var JustDoPreviousTemp
Var JustDoPreviousTmp
Var InstallerUpgradeDirectory
Var InstallerPreviousUninstallRoot
Var InstallerOldChildActive

!include "${PROJECT_DIR}\scripts\packaging\nsis-extractor-launch.nsh"

Function JustDoCleanupExtractorEnvironment
  Push $0
  Push $1
  ${If} $JustDoExtractorEnvironmentConfigured == "1"
    System::Call 'Kernel32::SetEnvironmentVariable(t "TEMP", t "$JustDoPreviousTemp")i.r0'
    System::Call 'Kernel32::SetEnvironmentVariable(t "TMP", t "$JustDoPreviousTmp")i.r0'
    System::Call 'Kernel32::SetEnvironmentVariable(t "JUSTDO_INSTALLER_TEMP_ROOT", t "")i.r0'
    StrCpy $JustDoExtractorEnvironmentConfigured "0"
  ${EndIf}
  ${If} $JustDoExtractorTempDirectory != ""
    System::Call 'Kernel32::GetFileAttributes(t "$JustDoExtractorTempDirectory")i.r0'
    ${If} $0 != -1
      IntOp $1 $0 & 0x400
      ${If} $1 != 0
        ; Never recursively follow a directory junction or other reparse point.
        RMDir "$JustDoExtractorTempDirectory"
      ${Else}
        ; The extractor owns recursive cleanup because it can validate the
        ; complete path tree before deletion. Setup only removes an empty root,
        ; avoiding a check/delete junction-replacement race in a user-writable
        ; installation directory.
        RMDir "$JustDoExtractorTempDirectory"
      ${EndIf}
    ${EndIf}
    System::Call 'Kernel32::GetFileAttributes(t "$JustDoExtractorTempDirectory")i.r0'
    ${If} $0 == -1
      StrCpy $JustDoExtractorTempDirectory ""
    ${EndIf}
  ${EndIf}
  StrCpy $JustDoExtractorActive "0"
  Pop $1
  Pop $0
FunctionEnd

!macro JustDoTryInstallLogDirectory _BASE _DIRECTORY_NAME
  ${If} $JustDoInstallLogDirectory == ""
  ${AndIf} ${_BASE} != ""
    StrCpy $1 "${_BASE}\${_DIRECTORY_NAME}"
    CreateDirectory "$1"
    StrCpy $JustDoInstallLogPath "$1\install-timing.log"
    StrCpy $JustDoResourceLogPath "$1\install-resource.log"
    ClearErrors
    !insertmacro JustDoOpenAppendLog $0 "$JustDoInstallLogPath"
    ${IfNot} ${Errors}
      FileClose $0
      ClearErrors
      !insertmacro JustDoOpenAppendLog $0 "$JustDoResourceLogPath"
      ${IfNot} ${Errors}
        FileClose $0
        StrCpy $JustDoInstallLogDirectory "$1"
      ${EndIf}
    ${EndIf}
    ${If} $JustDoInstallLogDirectory == ""
      StrCpy $JustDoInstallLogPath ""
      StrCpy $JustDoResourceLogPath ""
      ClearErrors
    ${EndIf}
  ${EndIf}
!macroend

Function JustDoSelectInstallLogDirectory
  Push $0
  Push $1
  StrCpy $JustDoInstallLogDirectory ""
  StrCpy $JustDoInstallLogPath ""
  StrCpy $JustDoResourceLogPath ""
  !insertmacro JustDoTryInstallLogDirectory "$JustDoCurrentUserAppData" "${PRODUCT_NAME}"
  ${If} $JustDoInstallLogDirectory == ""
  ${AndIf} $JustDoPayloadLogsAllowed == "1"
    ${If} $InstallerPayloadRoot != ""
      !insertmacro JustDoTryInstallLogDirectory "$InstallerPayloadRoot" "logs"
    ${Else}
      !insertmacro JustDoTryInstallLogDirectory "$INSTDIR" "logs"
    ${EndIf}
  ${EndIf}
  ClearErrors
  Pop $1
  Pop $0
FunctionEnd

Function JustDoWriteInstallEvent
  Exch $0
  Push $1
  Push $2
  Push $3
  Push $4
  Push $5
  Push $6
  Push $7
  Push $8
  Push $9
  Push $R0

  StrCpy $JustDoLastInstallEvent "$0"
  System::Call 'kernel32::GetTickCount()i.r1'
  IntOp $1 $1 - $JustDoInstallStartedTick
  ${GetTime} "" "L" $2 $3 $4 $5 $6 $7 $8
  StrCpy $R0 "$JustDoInstallLogPath"
  ${If} $JustDoInstallLogPath != ""
    ClearErrors
    !insertmacro JustDoOpenAppendLog $9 "$JustDoInstallLogPath"
  ${Else}
    SetErrors
  ${EndIf}
  ${If} ${Errors}
    ; Re-select a directory where both lifecycle and resource logs are writable
    ; so diagnostics never silently split across unrelated locations.
    Call JustDoSelectInstallLogDirectory
    ClearErrors
    !insertmacro JustDoOpenAppendLog $9 "$JustDoInstallLogPath"
  ${EndIf}
  ${IfNot} ${Errors}
    ${If} $R0 != ""
    ${AndIf} $R0 != $JustDoInstallLogPath
      FileWrite $9 "$4-$3-$2 $6:$7:$8 elapsed-ms=$1 pid=$JustDoInstallerPid session=$JustDoInstallerSessionId phase=install-log-relocated previous=$R0 current=$JustDoInstallLogPath$\r$\n"
    ${EndIf}
    FileWrite $9 "$4-$3-$2 $6:$7:$8 elapsed-ms=$1 pid=$JustDoInstallerPid session=$JustDoInstallerSessionId $0$\r$\n"
    FileClose $9
  ${Else}
    StrCpy $JustDoInstallLogPath ""
  ${EndIf}
  ; Diagnostics are best-effort and must never leak their error flag into the
  ; installer flow, where later IfErrors checks control rollback behavior.
  ClearErrors

  Pop $R0
  Pop $9
  Pop $8
  Pop $7
  Pop $6
  Pop $5
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Pop $0
FunctionEnd

Function JustDoWriteInstallSessionEnd
  ${If} $JustDoInstallerSessionId == ""
  ${OrIf} $JustDoInstallerSessionEnded == "1"
    Return
  ${EndIf}
  StrCpy $JustDoInstallerSessionEnded "1"
  Push $0
  Push $1
  Push $2
  Push $3
  Push $4
  Push $5
  Push $6
  Push $7
  ${GetTime} "" "L" $0 $1 $2 $3 $4 $5 $6
  ClearErrors
  !insertmacro JustDoOpenAppendLog $7 "$JustDoInstallLogPath"
  ${IfNot} ${Errors}
    FileWrite $7 "====================================================================================================$\r$\n"
    FileWrite $7 "INSTALL SESSION END | timestamp=$2-$1-$0 $4:$5:$6 | session=$JustDoInstallerSessionId | pid=$JustDoInstallerPid | version=${VERSION} | terminal-state=$JustDoInstallTerminalState$\r$\n"
    FileWrite $7 "====================================================================================================$\r$\n$\r$\n"
    FileClose $7
  ${EndIf}
  ClearErrors
  !insertmacro JustDoOpenAppendLog $7 "$JustDoResourceLogPath"
  ${IfNot} ${Errors}
    FileWrite $7 "====================================================================================================$\r$\n"
    FileWrite $7 "INSTALL SESSION END | timestamp=$2-$1-$0 $4:$5:$6 | session=$JustDoInstallerSessionId | pid=$JustDoInstallerPid | version=${VERSION} | terminal-state=$JustDoInstallTerminalState$\r$\n"
    FileWrite $7 "====================================================================================================$\r$\n$\r$\n"
    FileClose $7
  ${EndIf}
  ClearErrors
  Pop $7
  Pop $6
  Pop $5
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Pop $0
FunctionEnd

!macro JustDoLogInstallEvent _TEXT
  Push "${_TEXT}"
  Call JustDoWriteInstallEvent
!macroend

!include "${PROJECT_DIR}\scripts\packaging\nsis-sandbox-permissions.nsh"

Function JustDoInstallerUserAbort
  ${If} $InstallerPresentationStage == "${INSTALLER_STAGE_COMPLETE}"
    StrCpy $InstallerOpenOnFinish "0"
    Call InstallerRecordSuccess
    Call InstallerPresentationCloseMotion
    SetErrorLevel 0
    Quit
  ${EndIf}
  ${If} $InstallerOldChildActive == "1"
    MessageBox MB_OK|MB_ICONINFORMATION "旧版卸载尚未结束。请等待此步骤完成后再关闭安装器。 The previous uninstaller is still running. Wait for this step to finish before closing setup." /SD IDOK
    Abort
  ${EndIf}
  ${If} $JustDoExtractorActive == "1"
    MessageBox MB_OK|MB_ICONINFORMATION "安装文件仍在写入和校验中，请等待此步骤完成后再关闭安装程序。 Installation files are still being written and verified; wait for this step to finish before closing setup." /SD IDOK
    Abort
  ${EndIf}
  StrCpy $JustDoInstallTerminalState "user-cancelled"
  !insertmacro JustDoLogInstallEvent "phase=installer-cancel reason=wizard-user-abort"
  Call InstallerPresentationCloseMotion
FunctionEnd

Function InstallerRecordSuccess
  StrCpy $JustDoInstallTerminalState "success"
  !insertmacro JustDoLogInstallEvent "phase=installer-success status=completed version=${VERSION} install-mode=$JustDoInstallMode install-dir=$INSTDIR core-validation=passed"
  Call JustDoWriteInstallSessionEnd
FunctionEnd

Function .onInstSuccess
  Call InstallerRecordSuccess
  Call InstallerPresentationCloseMotion
  Call InstallerLaunchApplication
FunctionEnd

Function .onGUIEnd
  Call InstallerSetupDestroy
  Call InstallerPresentationDestroy
  ${If} $JustDoInstallTerminalState == ""
    StrCpy $JustDoInstallTerminalState "ended-before-pre-init"
  ${ElseIf} $JustDoInstallTerminalState == "running"
    StrCpy $JustDoInstallTerminalState "closed-without-success-callback"
  ${EndIf}
  !insertmacro JustDoLogInstallEvent "phase=installer-session-end terminal-state=$JustDoInstallTerminalState last-event=$JustDoLastInstallEvent"
  ${If} $JustDoExtractorActive != "1"
    ${If} $JustDoResourceProgressFile != ""
      Delete "$JustDoResourceProgressFile.error"
      Delete "$JustDoResourceProgressFile"
      StrCpy $JustDoResourceProgressFile ""
    ${EndIf}
    Call JustDoCleanupExtractorEnvironment
    ${If} $JustDoExtractorTempDirectory != ""
      !insertmacro JustDoLogInstallEvent "phase=extractor-temp-cleanup-incomplete"
    ${EndIf}
  ${EndIf}
  Call JustDoWriteInstallSessionEnd
FunctionEnd

!macro JustDoSetInstallStatus _ZH_TEXT _EN_TEXT
  ${If} $LANGUAGE == ${JUSTDO_LANG_SIMPCHINESE}
  ${OrIf} $LANGUAGE == ${JUSTDO_LANG_TRADCHINESE}
    SendMessage $JustDoStatusText ${JUSTDO_WM_SETTEXT} 0 "STR:${_ZH_TEXT}"
  ${Else}
    SendMessage $JustDoStatusText ${JUSTDO_WM_SETTEXT} 0 "STR:${_EN_TEXT}"
  ${EndIf}
!macroend

Function JustDoPollResourceProgress
  Push $0
  Push $1
  Push $2
  Push $3
  Push $4
  Call InstallerPresentationTick

  ${If} $JustDoResourceProgressFile != ""
  ${AndIf} ${FileExists} "$JustDoResourceProgressFile"
    ClearErrors
    FileOpen $0 "$JustDoResourceProgressFile" r
    ${IfNot} ${Errors}
      FileRead $0 $1
      FileRead $0 $2
      StrCpy $4 ""
      FileRead $0 $4
      FileRead $0 $3
      FileClose $0
      ClearErrors
      ${TrimNewLines} "$1" $1
      ${TrimNewLines} "$2" $2
      ${TrimNewLines} "$3" $3
      ${TrimNewLines} "$4" $4
      ${If} $4 != $InstallerResourceStage
        StrCpy $InstallerResourceStage "$4"
        !insertmacro InstallerMarkPhase
      ${EndIf}

      ${If} $1 == "determinate"
      ${AndIf} $2 != ""
        ShowWindow $JustDoNativeProgressBar 5
        SendMessage $JustDoNativeProgressBar ${JUSTDO_PBM_SETRANGE32} 0 100
        SendMessage $JustDoNativeProgressBar ${JUSTDO_PBM_SETPOS} $2 0
      ${Else}
        ShowWindow $JustDoNativeProgressBar 0
      ${EndIf}

      ${If} $4 == "archive"
        !insertmacro JustDoSetInstallStatus "正在读取离线资源归档：$2%…" "Reading offline archive: $2%…"
      ${ElseIf} $4 == "entries"
        ${If} $2 != ""
          !insertmacro JustDoSetInstallStatus "正在处理离线资源条目：$2%…" "Processing resource entries: $2%…"
        ${Else}
          !insertmacro JustDoSetInstallStatus "正在逐项处理离线资源…" "Processing resource entries…"
        ${EndIf}
      ${ElseIf} $4 == "writing"
        !insertmacro JustDoSetInstallStatus "归档已读完，正在等待文件写入结束…" "Archive read. Waiting for file writes…"
      ${ElseIf} $4 == "validating"
        !insertmacro JustDoSetInstallStatus "正在校验离线运行时文件…" "Verifying offline runtime files…"
      ${ElseIf} $4 == "recovering"
        !insertmacro JustDoSetInstallStatus "正在恢复上次中断的安装…" "Recovering an interrupted installation…"
      ${ElseIf} $4 == "rollback"
        !insertmacro JustDoSetInstallStatus "解压未完成，正在恢复旧运行时文件…" "Extraction did not finish. Restoring previous runtime files…"
      ${ElseIf} $4 == "backup"
        !insertmacro JustDoSetInstallStatus "正在备份旧运行时…" "Backing up the previous runtime…"
      ${ElseIf} $4 == "compatible"
        !insertmacro JustDoSetInstallStatus "正在使用兼容方式解压离线资源…" "Using the compatible resource extractor…"
      ${ElseIf} $4 == "opening"
        !insertmacro JustDoSetInstallStatus "正在打开离线资源归档…" "Opening the offline resource archive…"
      ${ElseIf} $4 == "preparing"
        !insertmacro JustDoSetInstallStatus "正在准备运行时替换…" "Preparing to replace the runtime files…"
      ${ElseIf} $4 == "expanding"
        !insertmacro JustDoSetInstallStatus "正在展开离线资源…" "Expanding offline resources…"
      ${ElseIf} $4 == "cleanup"
        !insertmacro JustDoSetInstallStatus "正在清理运行时临时备份…" "Removing temporary runtime backups…"
      ${ElseIf} $4 == "verified"
        !insertmacro JustDoSetInstallStatus "核心资源已验证，正在完成安装…" "Core resources verified. Finishing setup…"
      ${ElseIf} $4 == "failed"
        !insertmacro JustDoSetInstallStatus "离线资源处理失败，正在收集错误详情…" "Resource setup failed. Collecting error details…"
      ${Else}
        !insertmacro JustDoSetInstallStatus "正在准备或展开离线资源…" "Preparing or expanding offline resources…"
      ${EndIf}

      ${If} $3 != ""
      ${AndIf} $3 != $JustDoLastResourceActivity
        StrCpy $JustDoLastResourceActivity $3
        SetDetailsPrint listonly
        DetailPrint "$3"
        SetDetailsPrint none
      ${EndIf}
    ${EndIf}
  ${EndIf}

  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Pop $0
FunctionEnd

!macro JustDoAddInstallActivity _ZH_TEXT _EN_TEXT
  SetDetailsPrint listonly
  ${If} $LANGUAGE == ${JUSTDO_LANG_SIMPCHINESE}
  ${OrIf} $LANGUAGE == ${JUSTDO_LANG_TRADCHINESE}
    DetailPrint "${_ZH_TEXT}"
  ${Else}
    DetailPrint "${_EN_TEXT}"
  ${EndIf}
  SetDetailsPrint none
!macroend

!macro InstallerShowCorePhase _ZH_TEXT _EN_TEXT
  ${IfNot} ${Silent}
    ShowWindow $JustDoNativeProgressBar 0
    !insertmacro InstallerMarkPhase
    !insertmacro JustDoSetInstallStatus "${_ZH_TEXT}" "${_EN_TEXT}"
    !insertmacro JustDoAddInstallActivity "${_ZH_TEXT}" "${_EN_TEXT}"
    System::Call 'user32::UpdateWindow(p $JustDoStatusText)i'
  ${EndIf}
!macroend

!macro InstallerShowPreviousWait _SECONDS
  ${IfNot} ${Silent}
    ShowWindow $JustDoNativeProgressBar 0
    ${If} $InstallerOldIoRecentlyActive == "1"
      !insertmacro JustDoSetInstallStatus "检测到卸载程序活动（${_SECONDS} 秒）…" "Previous uninstaller active (${_SECONDS} s)…"
    ${ElseIf} $InstallerOldAttempt == 2
      !insertmacro JustDoSetInstallStatus "正在重试清理旧版（已等待 ${_SECONDS} 秒）…" "Retrying previous-version removal (${_SECONDS} s)…"
    ${Else}
      !insertmacro JustDoSetInstallStatus "正在等待旧版卸载（${_SECONDS} 秒）…" "Waiting for previous-version removal (${_SECONDS} s)…"
    ${EndIf}
    ${If} ${_SECONDS} == 0
      !insertmacro InstallerMarkPhase
      ${If} $InstallerOldScope == "HKEY_LOCAL_MACHINE"
        !insertmacro JustDoAddInstallActivity "正在清理所有用户的旧版安装" "Removing the previous all-users installation"
      ${Else}
        !insertmacro JustDoAddInstallActivity "正在清理当前用户的旧版安装" "Removing the previous current-user installation"
      ${EndIf}
      !insertmacro JustDoAddInstallActivity "显示已用时间和检测到的卸载程序活动，请保持安装器打开" "Showing elapsed time and detected uninstaller activity. Keep setup open."
    ${ElseIf} ${_SECONDS} == 60
      !insertmacro JustDoAddInstallActivity "旧版卸载程序尚未退出；安装器仍在等待，尚未写入新文件" "The previous uninstaller has not exited. Setup is waiting and has not written new application files."
    ${EndIf}
  ${EndIf}
!macroend

!macro InstallerPreviousRetryText _TARGET _ZH _EN
  ${If} $LANGUAGE == ${JUSTDO_LANG_SIMPCHINESE}
  ${OrIf} $LANGUAGE == ${JUSTDO_LANG_TRADCHINESE}
    StrCpy ${_TARGET} "${_ZH}$\r$\n请关闭旧应用和占用安装目录的窗口，然后点击“重试”。安装器将重新核对位置，并继续清理旧版，不会恢复已删除的程序文件。"
  ${Else}
    StrCpy ${_TARGET} "${_EN}$\r$\nClose the old app and any programs using its installation folder, then choose Retry. Setup will verify the old location and retry removal, not restore files already removed."
  ${EndIf}
!macroend

!macro InstallerShowPreviousFailure
  !insertmacro InstallerMarkPhase
  !insertmacro JustDoSetInstallStatus "旧版未能移除，等待重试或取消…" "Previous version was not removed. Waiting for Retry or Cancel…"
!macroend

!include "${PROJECT_DIR}\scripts\packaging\nsis-previous-uninstaller.nsh"

!macro InstallerLogArchiveStageResult _PHASE
  ${If} ${Errors}
    !insertmacro JustDoLogInstallEvent "phase=${_PHASE}-stage-returned result=write-error"
    SetErrors
  ${Else}
    !insertmacro JustDoLogInstallEvent "phase=${_PHASE}-stage-returned result=ok"
  ${EndIf}
!macroend

!macro InstallerPublishBrowserAuthenticationAlias
  StrCpy $R2 "open-staged-file"
  System::Call 'kernel32::CreateFileW(w "$R3", i 0x10080, i 1, p 0, i 3, i 0x200000, p 0)p.r2 ?e'
  Pop $1
  StrCpy $0 "0"
  ${If} $2 != -1
    StrCpy $R2 "check-staged-file"
    System::Call 'kernel32::GetFileInformationByHandleEx(p r2, i 9, *l .r3, i 8)i.r0 ?e'
    Pop $1
    ${If} $0 != 0
      IntOp $1 $3 & 0x410
      ${If} $1 != 0
        StrCpy $0 "0"
        StrCpy $1 "not-regular-file"
      ${Else}
        StrCpy $R2 "publish"
        StrCpy $4 "$INSTDIR\${BROWSER_AUTHENTICATION_EXECUTABLE}"
        StrLen $5 $4
        IntOp $5 $5 * 2
        IntOp $6 $5 + 14
        System::Call '*(i 0, p 0, i r5, &w${NSIS_MAX_STRLEN} r4)p.r7'
        ${If} $7 == 0
          StrCpy $0 "0"
          StrCpy $1 "rename-buffer-allocation-failed"
        ${Else}
          System::Call 'kernel32::SetFileInformationByHandle(p r2, i 3, p r7, i r6)i.r0 ?e'
          Pop $1
          System::Free $7
        ${EndIf}
      ${EndIf}
    ${EndIf}
    ${If} $0 == 0
      System::Call 'kernel32::SetFileInformationByHandle(p r2, i 4, *i 1, i 1)i'
    ${EndIf}
    System::Call 'kernel32::CloseHandle(p r2)i'
  ${EndIf}
!macroend

!macro InstallerWriteBrowserAuthenticationAlias
!if "${BROWSER_AUTHENTICATION_EXECUTABLE}" != ""
!if "${APP_EXECUTABLE_FILENAME}" != "${BROWSER_AUTHENTICATION_EXECUTABLE}"
  !insertmacro InstallerShowCorePhase "正在准备企业认证组件…" "Preparing enterprise authentication…"
  !insertmacro JustDoLogInstallEvent "phase=browser-authentication-alias-start name=${BROWSER_AUTHENTICATION_EXECUTABLE}"
  StrCpy $R3 "$INSTDIR\.browser-auth-$JustDoInstallerSessionId.tmp"
  StrCpy $R2 "check-source"
  System::Call 'kernel32::GetFileAttributesW(w "$INSTDIR\${APP_EXECUTABLE_FILENAME}")i.r0 ?e'
  Pop $1
  ${If} $0 == -1
    StrCpy $0 "0"
  ${Else}
    IntOp $1 $0 & 0x410
    ${If} $1 != 0
      StrCpy $0 "0"
      StrCpy $1 "not-regular-file"
    ${Else}
      StrCpy $R2 "copy"
      System::Call 'kernel32::CopyFileExW(w "$INSTDIR\${APP_EXECUTABLE_FILENAME}", w "$R3", p 0, p 0, p 0, i 0x801)i.r0 ?e'
      Pop $1
      ${If} $0 != 0
        !insertmacro InstallerPublishBrowserAuthenticationAlias
      ${EndIf}
    ${EndIf}
  ${EndIf}
  ${If} $0 == 0
    !insertmacro JustDoLogInstallEvent "phase=browser-authentication-alias-failed operation=$R2 result=$1 name=${BROWSER_AUTHENTICATION_EXECUTABLE}"
    ${If} $LANGUAGE == ${JUSTDO_LANG_SIMPCHINESE}
    ${OrIf} $LANGUAGE == ${JUSTDO_LANG_TRADCHINESE}
      StrCpy $0 "无法写入企业认证组件（${BROWSER_AUTHENTICATION_EXECUTABLE}，错误 $1）。诊断日志：$\r$\n$JustDoInstallLogPath"
    ${Else}
      StrCpy $0 "Could not write the enterprise authentication executable (${BROWSER_AUTHENTICATION_EXECUTABLE}, error $1). Diagnostic log:$\r$\n$JustDoInstallLogPath"
    ${EndIf}
    MessageBox MB_OK|MB_ICONSTOP "$0" /SD IDOK
    SetErrorLevel 2
    Abort "Could not write the enterprise authentication executable."
  ${EndIf}
  !insertmacro JustDoLogInstallEvent "phase=browser-authentication-alias-complete name=${BROWSER_AUTHENTICATION_EXECUTABLE}"
!endif
!endif
!macroend

!include "${PROJECT_DIR}\scripts\packaging\nsis-install-presentation.nsh"
!include "${PROJECT_DIR}\scripts\packaging\nsis-shell-extraction.nsh"

Function JustDoInstFilesShow
  Call InstallerSetupResetForProgress
  Call InstallerPresentationShow
FunctionEnd

; Keep the native install page as the final result page. Its primary action
; opens the installed application; Close and the window's X only dismiss setup.
!macro customFinishPage
  Function InstallerLaunchApplication
    ${If} ${Silent}
    ${OrIf} $InstallerPresentationStage != "${INSTALLER_STAGE_COMPLETE}"
    ${OrIf} $InstallerOpenOnFinish != "1"
      Return
    ${EndIf}
    StrCpy $InstallerOpenOnFinish "0"
    Push $0
    Push $1
    ${If} ${isUpdated}
      StrCpy $1 "--updated"
    ${Else}
      StrCpy $1 ""
    ${EndIf}
    ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" "$1"
    !insertmacro JustDoLogInstallEvent "phase=application-open-request result=$0"
    ${If} $0 != "ok"
      MessageBox MB_OK|MB_ICONINFORMATION "安装已完成，但无法自动打开应用。请从桌面或开始菜单打开。$\r$\n$\r$\nInstallation is complete, but setup could not open the application. Open it from the desktop or Start menu." /SD IDOK
    ${EndIf}
    Pop $1
    Pop $0
  FunctionEnd
!macroend

!macro customPageAfterChangeDir
  !ifdef MUI_PAGE_CUSTOMFUNCTION_PRE
    !undef MUI_PAGE_CUSTOMFUNCTION_PRE
  !endif
  !define MUI_PAGE_CUSTOMFUNCTION_PRE JustDoInstFilesPre
  !define MUI_PAGE_CUSTOMFUNCTION_SHOW JustDoInstFilesShow
  !define MUI_PAGE_CUSTOMFUNCTION_LEAVE InstallerPresentationLeave
  ; Keep setup lifecycle helpers available when the build has no editable
  ; directory page. The combined page normally includes them earlier.
  !include "${PROJECT_DIR}\scripts\packaging\nsis-setup-presentation.nsh"

  Function InstallerRestoreUpgradeDirectory
    StrCpy $InstallerUpgradeDirectory ""
    ; A stale registration cannot override the user's selected directory.
    StrCpy $InstallerLookupMode "$installMode"
    Call InstallerResolveRegisteredDirectory
    StrCpy $InstallerUpgradeDirectory "$InstallerLookupDirectory"
    ${If} $InstallerUpgradeDirectory != ""
      StrCpy $INSTDIR "$InstallerUpgradeDirectory"
    ${EndIf}
  FunctionEnd

  Function JustDoInstFilesPre
    ; The combined page commits INSTDIR before advancing. Restore a registered
    ; location once more, preserving historical paths exactly.
    ${If} $InstallerCombinedLockedMode != ""
      StrCpy $installMode "$InstallerCombinedLockedMode"
      StrCpy $InstallerCombinedMode "$InstallerCombinedLockedMode"
      ${If} $installMode == "all"
        SetShellVarContext all
      ${Else}
        SetShellVarContext current
      ${EndIf}
    ${EndIf}
    Call InstallerRestoreUpgradeDirectory
    ${If} $InstallerUpgradeDirectory == ""
      !ifdef allowToChangeInstallationDirectory
        Call instFilesPre
      !endif
    ${EndIf}
    StrCpy $JustDoInstallMode "$installMode"
  FunctionEnd
!macroend
!endif

!macro FindJustDoProcesses _RESULT _FILTER
  ; Return 0 only for a matching process under this installation. Upgrade
  ; checks select product executables, so setup and other files are not matched.
  System::Call 'Kernel32::GetCurrentProcessId()i.r0'
  System::Call 'Kernel32::SetEnvironmentVariable(t, t)i ("JUSTDO_INSTALL_ROOT", "$INSTDIR").r1'
  System::Call 'Kernel32::SetEnvironmentVariable(t, t)i ("JUSTDO_CALLER_PID", "$0").r1'
  System::Call 'Kernel32::SetEnvironmentVariable(t, t)i ("JUSTDO_APP_PROCESS_NAME", "${APP_FILENAME}").r1'
  !insertmacro JustDoResolveNativePowerShell $R8
  nsExec::ExecToStack /TIMEOUT=15000 '"$R8" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\justdo-process-helper.ps1" -Action Find ${_FILTER} -AgentCliExecutable "${AGENT_CLI_EXECUTABLE}" ${BROWSER_AUTHENTICATION_PROCESS_ARGUMENT}'
  Pop ${_RESULT}
  Pop $R9
  System::Call 'Kernel32::SetEnvironmentVariable(t "JUSTDO_INSTALL_ROOT", t "")i'
  System::Call 'Kernel32::SetEnvironmentVariable(t "JUSTDO_CALLER_PID", t "")i'
  System::Call 'Kernel32::SetEnvironmentVariable(t "JUSTDO_APP_PROCESS_NAME", t "")i'
!macroend

!macro WaitForJustDoProcesses _RESULT _MAX_ATTEMPTS
  ; Poll inside one PowerShell process. Re-launching PowerShell for each 500 ms
  ; check would make graceful shutdown noticeably slower.
  System::Call 'Kernel32::GetCurrentProcessId()i.r0'
  System::Call 'Kernel32::SetEnvironmentVariable(t, t)i ("JUSTDO_INSTALL_ROOT", "$INSTDIR").r1'
  System::Call 'Kernel32::SetEnvironmentVariable(t, t)i ("JUSTDO_CALLER_PID", "$0").r1'
  System::Call 'Kernel32::SetEnvironmentVariable(t, t)i ("JUSTDO_APP_PROCESS_NAME", "${APP_FILENAME}").r1'
  !insertmacro JustDoResolveNativePowerShell $R8
  nsExec::ExecToStack /TIMEOUT=${INSTALLER_PROCESS_WAIT_TIMEOUT} '"$R8" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\justdo-process-helper.ps1" -Action Wait -MaxAttempts ${_MAX_ATTEMPTS} -VerifiedExecutablesOnly -AgentCliExecutable "${AGENT_CLI_EXECUTABLE}" ${BROWSER_AUTHENTICATION_PROCESS_ARGUMENT}'
  Pop ${_RESULT}
  Pop $R9
  System::Call 'Kernel32::SetEnvironmentVariable(t "JUSTDO_INSTALL_ROOT", t "")i'
  System::Call 'Kernel32::SetEnvironmentVariable(t "JUSTDO_CALLER_PID", t "")i'
  System::Call 'Kernel32::SetEnvironmentVariable(t "JUSTDO_APP_PROCESS_NAME", t "")i'
!macroend

!macro RequestInstallerQuit _RESULT
  System::Call 'Kernel32::GetCurrentProcessId()i.r0'
  System::Call 'Kernel32::SetEnvironmentVariable(t, t)i ("JUSTDO_INSTALL_ROOT", "$INSTDIR").r1'
  System::Call 'Kernel32::SetEnvironmentVariable(t, t)i ("JUSTDO_CALLER_PID", "$0").r1'
  System::Call 'Kernel32::SetEnvironmentVariable(t, t)i ("JUSTDO_APP_PROCESS_NAME", "${APP_FILENAME}").r1'
  !insertmacro JustDoResolveNativePowerShell $R8
  nsExec::ExecToStack /TIMEOUT=15000 '"$R8" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\justdo-process-helper.ps1" -Action RequestQuit -VerifiedExecutablesOnly -AgentCliExecutable "${AGENT_CLI_EXECUTABLE}" ${BROWSER_AUTHENTICATION_PROCESS_ARGUMENT}'
  Pop ${_RESULT}
  Pop $R9
  System::Call 'Kernel32::SetEnvironmentVariable(t "JUSTDO_INSTALL_ROOT", t "")i'
  System::Call 'Kernel32::SetEnvironmentVariable(t "JUSTDO_CALLER_PID", t "")i'
  System::Call 'Kernel32::SetEnvironmentVariable(t "JUSTDO_APP_PROCESS_NAME", t "")i'
!macroend

!macro RequestAndWaitForInstallerQuit _RESULT
  !insertmacro RequestInstallerQuit ${_RESULT}
  !insertmacro JustDoLogInstallEvent "phase=graceful-shutdown-request result=${_RESULT} detail=$R9"
  ${If} ${_RESULT} == "0"
    !insertmacro WaitForJustDoProcesses ${_RESULT} ${INSTALLER_SHUTDOWN_ATTEMPTS}
  ${ElseIf} ${_RESULT} == "1"
    ; RequestQuit found that the existing process tree had already exited.
    StrCpy ${_RESULT} "0"
  ${ElseIf} ${_RESULT} == "3"
    ; Legacy version or orphan children: still running, with no quit endpoint.
    StrCpy ${_RESULT} "1"
  ${EndIf}
!macroend

!macro StopJustDoProcesses _RESULT _FILTER
  ; Only stop processes whose executable is inside the current installation.
  ; Matching by process name or a loose "*JustDo*" path can terminate unrelated
  ; applications and development servers.
  StrCpy ${_RESULT} "0"
  ${If} "$INSTDIR" != ""
    ${If} ${FileExists} "$INSTDIR\*.*"
      ; Pass the path through the process environment instead of embedding it in
      ; PowerShell source. This preserves every Windows-legal Unicode/special path.
      System::Call 'Kernel32::GetCurrentProcessId()i.r0'
      System::Call 'Kernel32::SetEnvironmentVariable(t, t)i ("JUSTDO_INSTALL_ROOT", "$INSTDIR").r1'
      System::Call 'Kernel32::SetEnvironmentVariable(t, t)i ("JUSTDO_CALLER_PID", "$0").r1'
      System::Call 'Kernel32::SetEnvironmentVariable(t, t)i ("JUSTDO_APP_PROCESS_NAME", "${APP_FILENAME}").r1'
      !insertmacro JustDoResolveNativePowerShell $R8
      nsExec::ExecToStack /TIMEOUT=15000 '"$R8" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\justdo-process-helper.ps1" -Action Stop ${_FILTER} -AgentCliExecutable "${AGENT_CLI_EXECUTABLE}" ${BROWSER_AUTHENTICATION_PROCESS_ARGUMENT}'
      Pop ${_RESULT}
      Pop $R9
      System::Call 'Kernel32::SetEnvironmentVariable(t "JUSTDO_INSTALL_ROOT", t "")i'
      System::Call 'Kernel32::SetEnvironmentVariable(t "JUSTDO_CALLER_PID", t "")i'
      System::Call 'Kernel32::SetEnvironmentVariable(t "JUSTDO_APP_PROCESS_NAME", t "")i'
    ${EndIf}
  ${EndIf}
!macroend

!macro customHeader
  ; Show the native log directly; presentation hides its redundant reveal button.
  ShowInstDetails show
  !ifndef BUILD_UNINSTALLER
    Function .onInstFailed
      GetErrorLevel $1
      System::Call 'kernel32::GetLastError()i.r0'
      StrCpy $JustDoInstallTerminalState "failed"
      !insertmacro JustDoLogInstallEvent "phase=installer-failed status=terminated-before-success error-level=$1 win32-last-error=$0"
      Call JustDoCleanupExtractorEnvironment
      ${If} $InstallerPayloadRoot != ""
        !insertmacro JustDoLogInstallEvent "phase=payload-upgrade-recovery-pending path=$InstallerPayloadRoot"
      ${EndIf}
      Push "failed"
      Call InstallerPresentationSetStage
      ${If} $JustDoExtractorTempDirectory != ""
        !insertmacro JustDoLogInstallEvent "phase=extractor-temp-cleanup-incomplete"
      ${EndIf}
      !insertmacro JustDoLogInstallEvent "phase=installer-failed-cleanup-complete"
      Call JustDoWriteInstallSessionEnd
      Call InstallerPresentationCloseMotion
    FunctionEnd
  !endif
!macroend

!ifndef BUILD_UNINSTALLER
Function InstallerClosePreviousProcesses
  Exch $INSTDIR
  Push $0
  Push $1
  Push $R8
  Push $R9
  !insertmacro FindJustDoProcesses $0 "-VerifiedExecutablesOnly"
  !insertmacro JustDoLogInstallEvent "phase=previous-installation-process-check path=$INSTDIR result=$0 detail=$R9"
  ${If} $0 == "0"
    !insertmacro InstallerShowCorePhase "正在关闭旧版应用及运行时…" "Closing the previous application and its runtimes…"
    !insertmacro RequestAndWaitForInstallerQuit $0
    ${If} $0 != "0"
      !insertmacro StopJustDoProcesses $0 "-VerifiedExecutablesOnly"
    ${EndIf}
    !insertmacro JustDoLogInstallEvent "phase=previous-installation-process-close path=$INSTDIR result=$0 detail=$R9"
    ${If} $0 != "1"
      StrCpy $0 "recheck"
    ${EndIf}
  ${Else}
    StrCpy $0 "0"
  ${EndIf}
  ; A shutdown can take long enough for the registered target to change.
  Pop $R9
  Pop $R8
  Pop $1
  Exch $0
  Exch 1
  Pop $INSTDIR
FunctionEnd

Function JustDoCheckAppRunning
  ${If} $JustDoProcessCheckComplete == "1"
    Return
  ${EndIf}
  ; Check before the large application archive is extracted. Waiting until the
  ; later atomic copy would make users sit through extraction before learning
  ; that the running app must be closed. Match only executables located under
  ; this installation root so another installation or portable copy is safe.
  !insertmacro JustDoLogInstallEvent "phase=process-check-start install-dir=$INSTDIR"
  InitPluginsDir
  File /oname=$PLUGINSDIR\justdo-process-helper.ps1 "${PROJECT_DIR}\scripts\packaging\nsis-process-helper.ps1"
  ; A pristine installation has no process tree to close. Do not make it
  ; depend on a machine-wide process inventory. This literal is the default
  ; electron-builder multi-user key; INSTALL_REGISTRY_KEY is defined only
  ; after the custom include has been parsed.
  StrCpy $JustDoPristineInstall "0"
  ReadRegStr $R8 HKCU "Software\${APP_GUID}" InstallLocation
  ReadRegStr $R7 HKLM "Software\${APP_GUID}" InstallLocation
  ${If} $R8 == ""
  ${AndIf} $R7 == ""
  ${AndIfNot} ${FileExists} "$INSTDIR\*.*"
    StrCpy $JustDoPristineInstall "1"
    !insertmacro JustDoLogInstallEvent "phase=process-check-skipped reason=pristine-install"
    Goto JustDoInstallProcessReady
  ${EndIf}
  ${If} ${Silent}
    !insertmacro FindJustDoProcesses $0 "-VerifiedExecutablesOnly"
    !insertmacro JustDoLogInstallEvent "phase=process-check-result mode=silent result=$0 detail=$R9"
    ${If} $0 == "0"
      !insertmacro JustDoLogInstallEvent "phase=graceful-shutdown-start mode=silent"
      !insertmacro RequestAndWaitForInstallerQuit $0
      !insertmacro JustDoLogInstallEvent "phase=graceful-shutdown-result mode=silent result=$0 detail=$R9"
      ${If} $0 == "1"
        !insertmacro StopJustDoProcesses $0 "-VerifiedExecutablesOnly"
        !insertmacro JustDoLogInstallEvent "phase=forced-shutdown-result mode=silent result=$0 detail=$R9"
      ${EndIf}
      ${If} $0 == "1"
        !insertmacro JustDoLogInstallEvent "phase=installer-abort reason=app-still-running"
        SetErrorLevel 2
        Abort "${PRODUCT_NAME} is still running after setup tried to close it."
      ${ElseIf} $0 != "0"
        ; Process enumeration is advisory. The old-version removal and atomic
        ; copy below are the authority on whether installed files are actually
        ; busy, so an inspection failure alone must not block an upgrade.
        !insertmacro JustDoLogInstallEvent "phase=process-check-degraded reason=process-inspection-failed action=continue-to-filesystem-replacement"
      ${EndIf}
    ${ElseIf} $0 != "1"
      !insertmacro JustDoLogInstallEvent "phase=process-check-degraded reason=initial-process-inspection-failed action=continue-to-filesystem-replacement"
    ${EndIf}
  ${Else}
    JustDoInstallProcessCheck:
      !insertmacro FindJustDoProcesses $0 "-VerifiedExecutablesOnly"
      !insertmacro JustDoLogInstallEvent "phase=process-check-result mode=interactive result=$0 detail=$R9"
      ${If} $0 == "0"
        ${If} $LANGUAGE == ${JUSTDO_LANG_SIMPCHINESE}
        ${OrIf} $LANGUAGE == ${JUSTDO_LANG_TRADCHINESE}
          StrCpy $1 "${PRODUCT_NAME} 正在运行。$\r$\n$\r$\n点击“是”：自动关闭旧版并继续安装。未保存的操作可能会丢失。$\r$\n点击“否”：我已从系统托盘手动退出，重新检测。$\r$\n点击“取消”：退出安装程序。"
        ${Else}
          StrCpy $1 "${PRODUCT_NAME} is running.$\r$\n$\r$\nYes: close the old version automatically and continue. Unsaved work may be lost.$\r$\nNo: I quit it manually from the system tray; check again.$\r$\nCancel: exit setup."
        ${EndIf}
        MessageBox MB_YESNOCANCEL|MB_ICONEXCLAMATION "$1" IDYES JustDoInstallAutoClose IDNO JustDoInstallProcessRetry
        StrCpy $JustDoInstallTerminalState "user-cancelled"
        !insertmacro JustDoLogInstallEvent "phase=installer-cancel reason=user-cancelled-running-app-dialog"
        Quit

        JustDoInstallProcessRetry:
          !insertmacro JustDoLogInstallEvent "phase=process-check-retry requested-by=user"
          Sleep 500
          Goto JustDoInstallProcessCheck

        JustDoInstallAutoClose:
          !insertmacro JustDoSetInstallStatus "正在等待旧应用退出…" "Waiting for the previous application to close…"
          !insertmacro InstallerMarkPhase
          !insertmacro JustDoAddInstallActivity "正在请求旧应用退出，退出后才会开始清理" "Requesting shutdown before removing the previous version"
          ; Signal existing Main directly. Never launch the installed EXE: old
          ; versions and cross-account launches may open the startup UI instead.
          ; Versions without an endpoint use the already-confirmed scoped stop.
          !insertmacro JustDoLogInstallEvent "phase=graceful-shutdown-start mode=interactive"
          !insertmacro RequestAndWaitForInstallerQuit $0
          !insertmacro JustDoLogInstallEvent "phase=graceful-shutdown-result mode=interactive result=$0 detail=$R9"
          ${If} $0 == "0"
            Goto JustDoInstallProcessClosed
          ${EndIf}

          ${If} $0 == "1"
            !insertmacro JustDoSetInstallStatus "正在结束仍占用安装目录的进程…" "Closing processes still using the installation…"
            !insertmacro InstallerMarkPhase
            !insertmacro JustDoLogInstallEvent "phase=forced-shutdown-start reason=graceful-timeout"
            !insertmacro StopJustDoProcesses $0 "-VerifiedExecutablesOnly"
            !insertmacro JustDoLogInstallEvent "phase=forced-shutdown-result result=$0 detail=$R9"
          ${EndIf}
          ${If} $0 == "0"
            Goto JustDoInstallProcessClosed
          ${EndIf}
          ${If} $0 == "1"
            !insertmacro JustDoLogInstallEvent "phase=installer-abort reason=app-still-running"
            SetErrorLevel 2
            ${If} $LANGUAGE == ${JUSTDO_LANG_SIMPCHINESE}
            ${OrIf} $LANGUAGE == ${JUSTDO_LANG_TRADCHINESE}
              Abort "${PRODUCT_NAME} 仍在运行，安装已停止。请从系统托盘退出应用后重试。"
            ${Else}
              Abort "${PRODUCT_NAME} is still running. Setup has stopped. Quit it from the system tray and try again."
            ${EndIf}
          ${EndIf}

          Goto JustDoInstallInspectionFailed

        JustDoInstallProcessClosed:
          !insertmacro JustDoLogInstallEvent "phase=process-check-complete result=closed"
      ${ElseIf} $0 != "1"
        JustDoInstallInspectionFailed:
          ; Do not trap users in a retry loop merely because process metadata
          ; is unavailable. A real file lock will be detected by removal/copy.
          !insertmacro JustDoLogInstallEvent "phase=process-check-degraded reason=process-inspection-failed action=continue-to-filesystem-replacement"
      ${EndIf}
  ${EndIf}
  JustDoInstallProcessReady:
  Push "shell"
  Call InstallerPresentationSetStage
  !insertmacro JustDoLogInstallEvent "phase=process-check-complete result=ready"
  System::Call 'kernel32::GetTickCount()i.r0'
  StrCpy $JustDoCoreInstallStartedTick $0
  !insertmacro JustDoLogInstallEvent "phase=electron-builder-core-start steps=old-version-cleanup,archive-staging,archive-extraction,registry,shortcuts"
  System::Call 'user32::UpdateWindow(p $JustDoInstFilesPage)i.r0'
  System::Call 'user32::UpdateWindow(p $HWNDPARENT)i.r0'
  StrCpy $JustDoProcessCheckComplete "1"
FunctionEnd

Function JustDoReadDesktopUserPaths
  StrCpy $0 "$JustDoCurrentUserAppData"
  StrCpy $1 "$JustDoCurrentUserLocalAppData"
  StrCpy $3 "$JustDoCurrentTemp"
FunctionEnd

; electron-builder normally Quits after a failed previous-version uninstall.
; Abort the worker instead, retaining its failed native result and details.
; A launch failure is also fatal: never write over an installation that setup
; could not safely remove. Capture the error flag before best-effort logging.
Function InstallerCheckPreviousUninstall
  IfErrors InstallerPreviousUninstallLaunchFailed
  ${If} $R0 == 0
    !insertmacro JustDoLogInstallEvent "phase=previous-installation-removal-result root=$InstallerPreviousUninstallRoot result=success exit=$R0"
    Return
  ${EndIf}
  !insertmacro JustDoLogInstallEvent "phase=previous-installation-removal-result root=$InstallerPreviousUninstallRoot result=failed reason=uninstaller-exit exit=$R0"
  ${If} $LANGUAGE == ${JUSTDO_LANG_SIMPCHINESE}
  ${OrIf} $LANGUAGE == ${JUSTDO_LANG_TRADCHINESE}
    StrCpy $0 "无法移除旧版本（退出码 $R0）。请关闭占用安装目录的程序后重试；安装详情已保留。"
  ${Else}
    StrCpy $0 "The previous version could not be removed (exit code $R0). Close programs using the installation folder and try again. The installation details have been retained."
  ${EndIf}
  Goto InstallerPreviousUninstallFailed

  InstallerPreviousUninstallLaunchFailed:
  !insertmacro JustDoLogInstallEvent "phase=previous-installation-removal-result root=$InstallerPreviousUninstallRoot result=failed reason=uninstaller-launch"
  ${If} $LANGUAGE == ${JUSTDO_LANG_SIMPCHINESE}
  ${OrIf} $LANGUAGE == ${JUSTDO_LANG_TRADCHINESE}
    StrCpy $0 "无法确认旧版本已安全移除，安装已停止。请查看安装详情，关闭占用安装目录的程序后重试。"
  ${Else}
    StrCpy $0 "Setup could not confirm removal of the previous version. See the installation details, close programs using the installation folder, and try again."
  ${EndIf}

  InstallerPreviousUninstallFailed:
  SetDetailsPrint both
  SetErrorLevel 2
  Abort "$0"
FunctionEnd

!macro customUnInstallCheck
  StrCpy $InstallerPreviousUninstallRoot "$rootKey_uninstallResult"
  Call InstallerCheckPreviousUninstall
!macroend

!macro customUnInstallCheckCurrentUser
  StrCpy $InstallerPreviousUninstallRoot "$rootKey_uninstallResult"
  Call InstallerCheckPreviousUninstall
!macroend

!macro customCheckAppRunning
  Call JustDoCheckAppRunning
!macroend
!endif

!ifndef BUILD_UNINSTALLER
!macro preInit
  ; An interactive installer can be started with credentials from another local
  ; account (for example by "Run as administrator"). Per-user shell constants
  ; would then point at that credentialed account. Re-enter once through the
  ; current desktop shell before reading APPDATA/LOCALAPPDATA. A later explicit
  ; "all users" selection still follows electron-builder's normal UAC flow.
  ${If} ${UAC_IsAdmin}
  ${AndIfNot} ${UAC_IsInnerInstance}
    ${GetParameters} $0
    ClearErrors
    StrCpy $2 "0"
    ${GetOptions} $0 "/currentuser" $1
    ${IfNot} ${Errors}
      StrCpy $2 "1"
    ${EndIf}
    ClearErrors
    ${GetOptions} $0 "/allusers" $1
    ${IfNot} ${Errors}
    ${AndIf} $2 != "1"
      Goto JustDoAccountBootstrapComplete
    ${EndIf}
    ClearErrors
    ${GetOptions} $0 "--justdo-current-user-bootstrap" $1
    ${If} ${Errors}
      ${If} ${Silent}
        ; Unattended installs run as the invoking account. Let electron-builder
        ; honor /currentuser, /allusers and its normal registry-based selection.
        ; A desktop shell is not required for deployment or update automation.
        Goto JustDoAccountBootstrapComplete
      ${EndIf}
      ${StdUtils.ExecShellAsUser} $1 "$EXEPATH" "open" '--justdo-current-user-bootstrap $0'
      ${If} $1 == "ok"
        Quit
      ${EndIf}
      ${If} $2 != "1"
      ${AndIfNot} ${Silent}
        MessageBox MB_YESNO|MB_ICONEXCLAMATION "无法访问当前桌面账户。点击“是”将改为所有用户安装；点击“否”退出。 The current desktop account is unavailable. Click Yes to install for all users, or No to exit." IDYES JustDoBootstrapAllUsers IDNO JustDoBootstrapFailed
        JustDoBootstrapAllUsers:
          Exec '"$EXEPATH" --justdo-current-user-bootstrap /allusers $0'
          Quit
      ${EndIf}
      JustDoBootstrapFailed:
      MessageBox MB_OK|MB_ICONSTOP "无法以当前桌面账户启动安装程序。请关闭此窗口，然后直接双击安装包；不要使用“以管理员身份运行”。$\r$\n$\r$\nSetup could not restart under the current desktop account. Close this window and double-click the installer instead of using Run as administrator." /SD IDOK
      SetErrorLevel 2
      Quit
    ${EndIf}
    JustDoAccountBootstrapComplete:
  ${EndIf}

  ; Resolve the initiating user's paths before selecting or writing any log.
  ; An elevated inner instance can belong to a different credential account;
  ; its APPDATA is not the outer desktop user's profile. Synchronize before
  ; opening handles because UAC_SYNCREGISTERS replaces all general registers.
  ; Outer instances retain the invoking account's paths, including silent runs.
  ${If} ${UAC_IsInnerInstance}
    !insertmacro UAC_AsUser_Call Function JustDoReadDesktopUserPaths ${UAC_SYNCREGISTERS}
    StrCpy $JustDoCurrentUserAppData $0
    StrCpy $JustDoCurrentUserLocalAppData $1
    StrCpy $JustDoCurrentTemp $3
  ${Else}
    ; Capture before initMultiUser can switch to the machine shell context.
    StrCpy $JustDoCurrentUserAppData "$APPDATA"
    StrCpy $JustDoCurrentUserLocalAppData "$LOCALAPPDATA"
    StrCpy $JustDoCurrentTemp "$TEMP"
  ${EndIf}
  StrCpy $JustDoInstallerDirectory "$EXEDIR"
  System::Call 'kernel32::GetTickCount()i.r0'
  StrCpy $JustDoInstallStartedTick $0
  StrCpy $JustDoCoreInstallStartedTick 0
  StrCpy $JustDoProcessCheckComplete "0"
  StrCpy $JustDoInstallTerminalState "running"
  StrCpy $JustDoPayloadLogsAllowed "0"
  System::Call 'kernel32::GetCurrentProcessId()i.r0'
  StrCpy $JustDoInstallerPid $0
  StrCpy $JustDoInstallerSessionId "$JustDoInstallerPid-$JustDoInstallStartedTick"
  StrCpy $JustDoLastInstallEvent "pre-init-not-yet-logged"

  ; Keep prior sessions in append-only files: retries and normal same-account
  ; UAC outer/inner instances must not erase the evidence from one another.
  ; Start diagnostics before architecture, mutex and multi-user checks because
  ; each of those electron-builder template paths can terminate setup early.
  Call JustDoSelectInstallLogDirectory
  ClearErrors
  !insertmacro JustDoOpenAppendLog $2 "$JustDoInstallLogPath"
  ${If} ${Errors}
    ; Logging must never prevent an otherwise valid installation.
    FileOpen $2 "NUL" w
    ClearErrors
  ${EndIf}
  ${GetTime} "" "L" $3 $4 $5 $6 $7 $8 $9
  FileWrite $2 "$\r$\n====================================================================================================$\r$\n"
  FileWrite $2 "INSTALL SESSION START | timestamp=$5-$4-$3 $7:$8:$9 | session=$JustDoInstallerSessionId | pid=$JustDoInstallerPid | version=${VERSION} | installer=$EXEPATH$\r$\n"
  FileWrite $2 "====================================================================================================$\r$\n"
  FileWrite $2 "pre-init-start: $5-$4-$3 $7:$8:$9$\r$\n"
  FileWrite $2 "log-format-version: 4$\r$\n"
  FileWrite $2 "installer-pid: $JustDoInstallerPid$\r$\n"
  FileWrite $2 "installer-session-id: $JustDoInstallerSessionId$\r$\n"
  FileWrite $2 "product: ${PRODUCT_NAME} ${VERSION}$\r$\n"
  FileWrite $2 "app-filename: ${APP_FILENAME}$\r$\n"
  FileWrite $2 "app-executable: ${APP_EXECUTABLE_FILENAME}$\r$\n"
  FileWrite $2 "installer-exe: $EXEPATH$\r$\n"
  ClearErrors
  FileOpen $0 "$EXEPATH" r
  ${IfNot} ${Errors}
    FileSeek $0 0 END $1
    FileClose $0
    FileWrite $2 "installer-size-bytes: $1$\r$\n"
  ${Else}
    FileWrite $2 "installer-size-bytes: unavailable$\r$\n"
  ${EndIf}
  FileWrite $2 "command-line: omitted-for-privacy$\r$\n"
  FileWrite $2 "initial-instdir: $INSTDIR$\r$\n"
  FileWrite $2 "captured-current-user-appdata: $JustDoCurrentUserAppData$\r$\n"
  FileWrite $2 "captured-current-user-localappdata: $JustDoCurrentUserLocalAppData$\r$\n"
  FileWrite $2 "captured-temp: $JustDoCurrentTemp$\r$\n"
  FileWrite $2 "install-log-directory: $JustDoInstallLogDirectory$\r$\n"
  ${If} ${RunningX64}
    FileWrite $2 "running-x64: yes$\r$\n"
  ${Else}
    FileWrite $2 "running-x64: no$\r$\n"
  ${EndIf}
  ${If} ${Silent}
    FileWrite $2 "silent: yes$\r$\n"
  ${Else}
    FileWrite $2 "silent: no$\r$\n"
  ${EndIf}
  ${If} ${UAC_IsAdmin}
    FileWrite $2 "uac-admin: yes$\r$\n"
  ${Else}
    FileWrite $2 "uac-admin: no$\r$\n"
  ${EndIf}
  ${If} ${UAC_IsInnerInstance}
    FileWrite $2 "uac-inner-instance: yes$\r$\n"
  ${Else}
    FileWrite $2 "uac-inner-instance: no$\r$\n"
  ${EndIf}
  FileWrite $2 "resource-detail-log: $JustDoResourceLogPath$\r$\n"
  FileClose $2
  ClearErrors
  !insertmacro JustDoOpenAppendLog $2 "$JustDoResourceLogPath"
  ${IfNot} ${Errors}
    FileWrite $2 "$\r$\n====================================================================================================$\r$\n"
    FileWrite $2 "INSTALL SESSION START | timestamp=$5-$4-$3 $7:$8:$9 | session=$JustDoInstallerSessionId | pid=$JustDoInstallerPid | version=${VERSION} | installer=$EXEPATH$\r$\n"
    FileWrite $2 "====================================================================================================$\r$\n"
    FileClose $2
  ${EndIf}
  ClearErrors
  !insertmacro JustDoLogInstallEvent "phase=installer-pre-init-complete"
!macroend
!endif

!macro customInit
  ; Multi-user state is only valid after electron-builder's initMultiUser macro.
  ; Append it to the session started by preInit instead of truncating early logs.
  ClearErrors
  !insertmacro JustDoOpenAppendLog $2 "$JustDoInstallLogPath"
  ${If} ${Errors}
    !insertmacro JustDoLogInstallEvent "phase=install-log-recovery trigger=custom-init-reopen"
    ClearErrors
    !insertmacro JustDoOpenAppendLog $2 "$JustDoInstallLogPath"
  ${EndIf}
  ${If} ${Errors}
    FileOpen $2 "NUL" w
    ClearErrors
  ${EndIf}
  FileWrite $2 "detected-per-user-installation: $hasPerUserInstallation$\r$\n"
  FileWrite $2 "detected-per-machine-installation: $hasPerMachineInstallation$\r$\n"
  FileWrite $2 "installer-language-id: $LANGUAGE$\r$\n"
  FileWrite $2 "post-multiuser-instdir: $INSTDIR$\r$\n"
  ; The assisted install-mode and directory pages have not run yet. Capture the
  ; final mode in JustDoInstFilesPre instead of caching this initial default.
  ReadRegStr $0 HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
  FileWrite $2 "registry-hkcu-install-location: $0$\r$\n"
  ReadRegStr $0 HKLM "${INSTALL_REGISTRY_KEY}" InstallLocation
  FileWrite $2 "registry-hklm-install-location: $0$\r$\n"
  FileClose $2
  ClearErrors
  !insertmacro JustDoLogInstallEvent "phase=installer-init-complete"
  !insertmacro InstallerRecoverPayloadUpgrade
  ${If} ${Silent}
    ${If} ${isUpdated}
      ${If} ${UAC_IsInnerInstance}
        ; The upstream silent UAC handoff only elevates all-users installs.
        ; Re-confirm that scope, without selecting the administrator's HKCU.
        StrCpy $InstallerCombinedMode "all"
        Call InstallerCombinedApplyUpgradeMode
      ${Else}
        Call InstallerCombinedPrepareUpgradeMode
      ${EndIf}
      ${If} $InstallerCombinedUpgradeReady != "1"
        !insertmacro JustDoLogInstallEvent "phase=installer-abort reason=update-target-unconfirmed"
        SetErrorLevel 2
        Abort "The update installation target could not be confirmed."
      ${EndIf}
    ${EndIf}
    StrCpy $JustDoInstallMode "$installMode"
  ${EndIf}
!macroend

!macro customInstall
  Push "resources"
  Call InstallerPresentationSetStage
  !insertmacro InstallerShowCorePhase "正在核对应用文件…" "Checking the application files…"
  ; The final installation directory now exists and old-version removal is
  ; finished. Only log files may use this fallback when Roaming is unavailable.
  StrCpy $JustDoPayloadLogsAllowed "1"
  ${If} $JustDoInstallLogDirectory == ""
    Call JustDoSelectInstallLogDirectory
    !insertmacro JustDoLogInstallEvent "phase=install-log-fallback directory=$JustDoInstallLogDirectory"
  ${EndIf}

  System::Call 'kernel32::GetTickCount()i.r0'
  ${If} $JustDoCoreInstallStartedTick != 0
    IntOp $1 $0 - $JustDoCoreInstallStartedTick
    !insertmacro JustDoLogInstallEvent "phase=electron-builder-core-returned duration-ms=$1"
  ${Else}
    !insertmacro JustDoLogInstallEvent "phase=electron-builder-core-returned duration-ms=unavailable"
  ${EndIf}

  ; Nsis7z historically reports success even when it cannot decode a filter in
  ; the embedded application archive. Verify critical Electron payloads before
  ; the runtime extractor turns selective omissions into unrelated errors. This
  ; also catches endpoint security quarantining files during installation.
  StrCpy $R6 ""
  StrCpy $R7 ""
  ${IfNot} ${FileExists} "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
    StrCpy $R6 "main-executable"
    StrCpy $R7 "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
!if "${BROWSER_AUTHENTICATION_EXECUTABLE}" != ""
  ${ElseIf} "${APP_EXECUTABLE_FILENAME}" != "${BROWSER_AUTHENTICATION_EXECUTABLE}"
  ${AndIfNot} ${FileExists} "$INSTDIR\${BROWSER_AUTHENTICATION_EXECUTABLE}"
    StrCpy $R6 "browser-authentication-executable"
    StrCpy $R7 "$INSTDIR\${BROWSER_AUTHENTICATION_EXECUTABLE}"
!endif
  ${ElseIfNot} ${FileExists} "$INSTDIR\resources\app.asar"
    StrCpy $R6 "app-asar"
    StrCpy $R7 "$INSTDIR\resources\app.asar"
  ${ElseIfNot} ${FileExists} "$INSTDIR\resources\unpack-cfmind.cjs"
    StrCpy $R6 "resource-unpack-script"
    StrCpy $R7 "$INSTDIR\resources\unpack-cfmind.cjs"
  ${ElseIfNot} ${FileExists} "$INSTDIR\resources\win-resources.tar.zst"
    StrCpy $R6 "resource-archive"
    StrCpy $R7 "$INSTDIR\resources\win-resources.tar.zst"
  ${EndIf}
  ${If} $R6 != ""
    !insertmacro JustDoLogInstallEvent "phase=installer-abort reason=core-payload-missing component=$R6 path=$R7"
    ${If} $LANGUAGE == ${JUSTDO_LANG_SIMPCHINESE}
    ${OrIf} $LANGUAGE == ${JUSTDO_LANG_TRADCHINESE}
      StrCpy $1 "必需的应用文件未能写入安装目录（$R6）。安装包可能损坏，或文件被安全软件拦截。请重新下载安装包并重试。诊断日志可能包含本机文件路径，请确认后再提供给技术支持。"
    ${Else}
      StrCpy $1 "A required application file could not be written ($R6). The installer may be damaged, or security software may have blocked the file. Download setup again and retry. Diagnostic logs can contain local file paths; review them before sharing with support."
    ${EndIf}
    ${If} $JustDoInstallLogPath != ""
    ${AndIf} ${FileExists} "$JustDoInstallLogPath"
      StrCpy $1 "$1$\r$\n$\r$\n$JustDoInstallLogPath"
    ${EndIf}
    MessageBox MB_OK|MB_ICONSTOP "$1" /SD IDOK
    Abort "Core application extraction failed: required payload missing."
  ${EndIf}
  !insertmacro JustDoLogInstallEvent "phase=electron-builder-core-validation-complete result=passed"

  !insertmacro InstallerShowCorePhase "正在配置应用启动权限…" "Configuring application access…"
  !insertmacro InstallerRequireSandboxReadAccess

  ; Re-probe both logs together before the long resource phase. If either path
  ; became unavailable, try relocating the pair. Diagnostics remain best-effort.
  StrCpy $R5 "0"
  StrCpy $R4 "$JustDoInstallLogPath"
  ClearErrors
  !insertmacro JustDoOpenAppendLog $0 "$JustDoInstallLogPath"
  ${If} ${Errors}
    StrCpy $R5 "1"
  ${Else}
    FileClose $0
  ${EndIf}
  ClearErrors
  !insertmacro JustDoOpenAppendLog $0 "$JustDoResourceLogPath"
  ${If} ${Errors}
    StrCpy $R5 "1"
  ${Else}
    FileClose $0
  ${EndIf}
  ${If} $R5 == "1"
    Call JustDoSelectInstallLogDirectory
  ${EndIf}
  ${If} $R5 == "1"
    !insertmacro JustDoLogInstallEvent "phase=install-log-relocated trigger=custom-install-probe previous=$R4 current=$JustDoInstallLogPath"
  ${EndIf}
  ClearErrors
  !insertmacro JustDoOpenAppendLog $2 "$JustDoInstallLogPath"
  ${If} ${Errors}
    FileOpen $2 "NUL" w
    ClearErrors
  ${EndIf}

  ${GetTime} "" "L" $3 $4 $5 $6 $7 $8 $9
  FileWrite $2 "custom-install-start: $5-$4-$3 $7:$8:$9$\r$\n"
  ; The worker reports a percentage only for a specific measurable operation.
  StrCpy $InstallerResourceStage ""
  ${If} $JustDoProgressBar != ""
    SendMessage $JustDoProgressBar ${JUSTDO_PBM_SETMARQUEE} 0 0
    ShowWindow $JustDoProgressBar 0
  ${EndIf}
  ShowWindow $JustDoNativeProgressBar 0
  SendMessage $JustDoNativeProgressBar ${JUSTDO_PBM_SETRANGE32} 0 100
  !insertmacro JustDoSetInstallStatus \
    "应用文件已就绪，正在配置运行环境（安装程序仍在运行）…" \
    "Application files are ready. Configuring the runtime; setup is still working…"
  !insertmacro InstallerMarkPhase
  !insertmacro JustDoAddInstallActivity \
    "应用文件写入完成" \
    "Application files written"
  !insertmacro JustDoAddInstallActivity \
    "正在配置本地运行环境" \
    "Configuring the local runtime"
  FileWrite $2 "install-mode: $installMode$\r$\n"
  FileWrite $2 "final-instdir: $INSTDIR$\r$\n"
  FileWrite $2 "app-exe-path: $INSTDIR\${APP_EXECUTABLE_FILENAME}$\r$\n"
  FileWrite $2 "resources-dir: $INSTDIR\resources$\r$\n"
  FileWrite $2 "launch-link: $launchLink$\r$\n"
  FileWrite $2 "resource-detail-log: $JustDoResourceLogPath$\r$\n"
  FileWrite $2 "extract-done: $5-$4-$3 $7:$8:$9$\r$\n"
  ReadRegStr $0 HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
  FileWrite $2 "post-install-registry-hkcu-install-location: $0$\r$\n"
  ReadRegStr $0 HKLM "${INSTALL_REGISTRY_KEY}" InstallLocation
  FileWrite $2 "post-install-registry-hklm-install-location: $0$\r$\n"
  ${If} ${FileExists} "$INSTDIR\*.*"
    FileWrite $2 "install-dir: exists$\r$\n"
  ${Else}
    FileWrite $2 "install-dir: missing$\r$\n"
  ${EndIf}
  ${If} ${FileExists} "$INSTDIR\resources\*.*"
    FileWrite $2 "resources-dir: exists$\r$\n"
  ${Else}
    FileWrite $2 "resources-dir: missing$\r$\n"
  ${EndIf}
  ${If} ${FileExists} "$INSTDIR\resources\app.asar"
    FileWrite $2 "app-asar: exists$\r$\n"
  ${Else}
    FileWrite $2 "app-asar: missing $INSTDIR\resources\app.asar$\r$\n"
  ${EndIf}
  ${If} ${FileExists} "$INSTDIR\resources\cfmind\*.*"
    FileWrite $2 "pre-existing-cfmind-dir: exists$\r$\n"
  ${Else}
    FileWrite $2 "pre-existing-cfmind-dir: missing$\r$\n"
  ${EndIf}

  ; ─── Extract combined resource archive (win-resources.tar.zst) ───
  ; All large resource directories (cfmind/, skills/, python-win/) are packed
  ; into one pre-compressed file. NSIS writes it without a second compression
  ; pass; Electron/Node decodes zstd into a Windows native tar input stream.

  SetDetailsPrint none

  FileWrite $2 "set-details-print: none$\r$\n"
  FileWrite $2 "set-electron-run-as-node: start$\r$\n"
  System::Call 'Kernel32::SetEnvironmentVariable(t "ELECTRON_RUN_AS_NODE", t "1")i.r0'
  FileWrite $2 "set-electron-run-as-node: result=$0$\r$\n"
  ${If} $0 == 0
    System::Call 'kernel32::GetLastError()i.r1'
    !insertmacro JustDoLogInstallEvent "phase=installer-abort reason=extractor-env-failed name=ELECTRON_RUN_AS_NODE win32=$1"
    FileClose $2
    Abort "Setup cannot launch its resource extractor. Retry the installation."
  ${EndIf}

  ; Keep temporary artifacts created by the extractor and its direct children
  ; inside the selected install root. Free-space observations never gate setup.
  ReadEnvStr $JustDoPreviousTemp "TEMP"
  ReadEnvStr $JustDoPreviousTmp "TMP"
  StrCpy $JustDoExtractorEnvironmentConfigured "1"
  StrCpy $JustDoExtractorTempDirectory "$INSTDIR\.justdo-installer-temp-$JustDoInstallerSessionId"
  System::Call 'Kernel32::GetFileAttributes(t "$JustDoExtractorTempDirectory")i.r0'
  ${If} $0 != -1
    !insertmacro JustDoLogInstallEvent "phase=installer-abort reason=extractor-temp-collision"
    StrCpy $JustDoExtractorTempDirectory ""
    Abort "Setup cannot create its protected temporary directory. Retry the installation."
  ${EndIf}
  ClearErrors
  CreateDirectory "$JustDoExtractorTempDirectory"
  ${If} ${Errors}
    System::Call 'kernel32::GetLastError()i.r1'
    !insertmacro JustDoLogInstallEvent "phase=installer-abort reason=extractor-temp-create-failed path=$JustDoExtractorTempDirectory win32=$1"
    StrCpy $JustDoExtractorTempDirectory ""
    Abort "Setup cannot create its protected temporary directory. Check the installation path and retry."
  ${EndIf}
  System::Call 'Kernel32::SetEnvironmentVariable(t "TEMP", t "$JustDoExtractorTempDirectory")i.r0'
  ${If} $0 == 0
    System::Call 'kernel32::GetLastError()i.r1'
    !insertmacro JustDoLogInstallEvent "phase=installer-abort reason=extractor-env-failed name=TEMP win32=$1"
    Call JustDoCleanupExtractorEnvironment
    Abort "Setup cannot isolate its temporary files. Retry the installation."
  ${EndIf}
  System::Call 'Kernel32::SetEnvironmentVariable(t "TMP", t "$JustDoExtractorTempDirectory")i.r0'
  ${If} $0 == 0
    System::Call 'kernel32::GetLastError()i.r1'
    !insertmacro JustDoLogInstallEvent "phase=installer-abort reason=extractor-env-failed name=TMP win32=$1"
    Call JustDoCleanupExtractorEnvironment
    Abort "Setup cannot isolate its temporary files. Retry the installation."
  ${EndIf}
  System::Call 'Kernel32::SetEnvironmentVariable(t "JUSTDO_INSTALLER_TEMP_ROOT", t "$JustDoExtractorTempDirectory")i.r0'
  ${If} $0 == 0
    System::Call 'kernel32::GetLastError()i.r1'
    !insertmacro JustDoLogInstallEvent "phase=installer-abort reason=extractor-env-failed name=JUSTDO_INSTALLER_TEMP_ROOT win32=$1"
    Call JustDoCleanupExtractorEnvironment
    Abort "Setup cannot isolate its temporary files. Retry the installation."
  ${EndIf}
  FileWrite $2 "extractor-temp-root: $JustDoExtractorTempDirectory$\r$\n"

  ${GetTime} "" "L" $3 $4 $5 $6 $7 $8 $9
  FileWrite $2 "tar-extract-start: $5-$4-$3 $7:$8:$9$\r$\n"
  !insertmacro InstallerShowCorePhase "正在启动离线资源解压工具…" "Starting the offline resource extractor…"
  FileWrite $2 "tar-extract-command: $INSTDIR\${APP_EXECUTABLE_FILENAME} $INSTDIR\resources\unpack-cfmind.cjs $INSTDIR\resources\win-resources.tar.zst $INSTDIR\resources <reserved> $INSTDIR\resources\win-resources-metadata.json <progress-file> $JustDoResourceLogPath <session-id> ${VERSION}$\r$\n"
  FileWrite $2 "tar-extract-detail-log: $JustDoResourceLogPath$\r$\n"
  ${If} ${FileExists} "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
    FileWrite $2 "app-exe: exists$\r$\n"
  ${Else}
    FileWrite $2 "app-exe: missing $INSTDIR\${APP_EXECUTABLE_FILENAME}$\r$\n"
  ${EndIf}
  ${If} ${FileExists} "$INSTDIR\resources\unpack-cfmind.cjs"
    FileWrite $2 "unpack-script: exists$\r$\n"
  ${Else}
    FileWrite $2 "unpack-script: missing $INSTDIR\resources\unpack-cfmind.cjs$\r$\n"
  ${EndIf}
  ${If} ${FileExists} "$INSTDIR\resources\win-resources.tar.zst"
    FileWrite $2 "resource-tar: exists$\r$\n"
  ${Else}
    FileWrite $2 "resource-tar: missing $INSTDIR\resources\win-resources.tar.zst$\r$\n"
  ${EndIf}
  ${If} ${FileExists} "$INSTDIR\resources\win-resources-metadata.json"
    FileWrite $2 "resource-metadata: exists$\r$\n"
  ${Else}
    FileWrite $2 "resource-metadata: missing $INSTDIR\resources\win-resources-metadata.json$\r$\n"
  ${EndIf}

  ; Capture output from process creation onward, including Electron/bootstrap or
  ; script load errors that happen before the extractor's own logger can start.
  ; Direct CreateProcessW is hidden, asynchronous, and never reparses paths as shell text.
  StrCpy $JustDoResourceProgressFile "$JustDoExtractorTempDirectory\justdo-resource-progress.txt"
  StrCpy $JustDoLastResourceActivity ""
  Delete "$JustDoResourceProgressFile"
  ${If} $JustDoProgressBar != ""
    SendMessage $JustDoProgressBar ${JUSTDO_PBM_SETMARQUEE} 0 0
    ShowWindow $JustDoProgressBar 0
  ${EndIf}
  StrCpy $JustDoExtractorExecutable "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
  StrCpy $JustDoExtractorCommandLine '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" "$INSTDIR\resources\unpack-cfmind.cjs" "$INSTDIR\resources\win-resources.tar.zst" "$INSTDIR\resources" "" "$INSTDIR\resources\win-resources-metadata.json" "$JustDoResourceProgressFile" "$JustDoResourceLogPath" "$JustDoInstallerSessionId" "${VERSION}"'
  StrCpy $JustDoExtractorStdioLog "$INSTDIR\resources\install-extractor-stdio-$JustDoInstallerSessionId.log"
  Call JustDoLaunchResourceExtractor
  FileWrite $2 "tar-extract-stdio-log: $JustDoExtractorStdioLog$\r$\n"
  ${If} $JustDoExtractorStdioError != ""
    FileWrite $2 "tar-extract-stdio-unavailable: $JustDoExtractorStdioError action=continue-with-extractor-diagnostics$\r$\n"
  ${EndIf}
  ${If} $JustDoExtractorLaunchError != ""
    FileWrite $2 "tar-extract-launch-error: $JustDoExtractorLaunchError$\r$\n"
    StrCpy $0 "launch-$JustDoExtractorLaunchError"
    Goto TarExtractFailed
  ${EndIf}
  StrCpy $JustDoExtractorActive "1"
  System::Call 'kernel32::GetProcessId(p $JustDoExtractorProcessHandle)i.r1'
  FileWrite $2 "tar-extract-child-launched: session=$JustDoInstallerSessionId pid=$1$\r$\n"
  System::Call 'kernel32::GetTickCount()i.r1'
  StrCpy $InstallerResourceStarted $1

  ${If} ${Silent}
    System::Call 'kernel32::WaitForSingleObject(p $JustDoExtractorProcessHandle, i -1)i.r0'
  ${Else}
    JustDoResourceWait:
    System::Call 'kernel32::WaitForSingleObject(p $JustDoExtractorProcessHandle, i 250)i.r0'
    ${If} $0 == 258
      Call JustDoPollResourceProgress
      ${If} $InstallerResourceStarted != ""
        System::Call 'kernel32::GetTickCount()i.r1'
        IntOp $1 $1 - $InstallerResourceStarted
        ${If} $1 >= 60000
          !insertmacro JustDoAddInstallActivity "核心资源仍在处理；请保持安装器打开" "Core resources are still being processed. Keep setup open."
          StrCpy $InstallerResourceStarted ""
        ${EndIf}
      ${EndIf}
      Goto JustDoResourceWait
    ${ElseIf} $0 != 0
      System::Call 'kernel32::GetLastError()i.r1'
      FileWrite $2 "tar-extract-poll-error: wait=$0 win32=$1; using blocking fallback$\r$\n"
      System::Call 'kernel32::WaitForSingleObject(p $JustDoExtractorProcessHandle, i -1)i.r0'
    ${EndIf}
  ${EndIf}
  ${If} $0 == 0
    System::Call 'kernel32::GetExitCodeProcess(p $JustDoExtractorProcessHandle, *i .r0)i.r1'
    ${If} $1 == 0
      System::Call 'kernel32::GetLastError()i.r1'
      FileWrite $2 "tar-extract-exit-code-error: win32=$1$\r$\n"
      StrCpy $0 "exit-code-win32-$1"
    ${EndIf}
  ${Else}
    System::Call 'kernel32::GetLastError()i.r1'
    FileWrite $2 "tar-extract-wait-error: wait=$0 win32=$1$\r$\n"
    StrCpy $0 "wait-win32-$1"
  ${EndIf}
  System::Call 'kernel32::GetProcessId(p $JustDoExtractorProcessHandle)i.r1'
  System::Call 'kernel32::CloseHandle(p $JustDoExtractorProcessHandle)i'
  StrCpy $JustDoExtractorProcessHandle "0"
  FileWrite $2 "tar-extract-child-wait-returned: session=$JustDoInstallerSessionId pid=$1 result=$0$\r$\n"
  Call JustDoPollResourceProgress
  StrCpy $JustDoExtractorActive "0"
  !insertmacro InstallerShowCorePhase "正在整理资源解压日志…" "Collecting the resource extraction log…"
  Call JustDoAppendExtractorStdioLog
  FileWrite $2 "tar-extract-stdio-appended: result=$JustDoExtractorStdioCopied error=$JustDoExtractorStdioCopyError path=$JustDoExtractorStdioLog$\r$\n"

  StrCmp $0 "0" TarExtractOK
    TarExtractFailed:
    ${If} $JustDoProgressBar != ""
      SendMessage $JustDoProgressBar ${JUSTDO_PBM_SETMARQUEE} 0 0
    ${EndIf}
    FileWrite $2 "tar-extract-error: exit=$0$\r$\n"
    ${If} $LANGUAGE == ${JUSTDO_LANG_SIMPCHINESE}
    ${OrIf} $LANGUAGE == ${JUSTDO_LANG_TRADCHINESE}
      StrCpy $1 "核心资源展开失败（退出码 $0）。诊断日志可能包含本机文件路径，请确认后提供给技术支持。"
    ${Else}
      StrCpy $1 "Core resource extraction failed (exit code $0). Diagnostic logs can contain local file paths; review them before sharing with support."
    ${EndIf}
    ClearErrors
    FileOpen $3 "$JustDoResourceProgressFile.error" r
    ${IfNot} ${Errors}
      FileReadUTF16LE $3 $4
      FileClose $3
      FileWrite $2 "tar-extract-failure-detail: $4$\r$\n"
      StrCpy $1 "$1$\r$\n$4"
    ${EndIf}
    ${If} $JustDoInstallLogPath != ""
    ${AndIf} ${FileExists} "$JustDoInstallLogPath"
      StrCpy $1 "$1$\r$\n$JustDoInstallLogPath"
    ${EndIf}
    ${If} $JustDoResourceLogPath != ""
    ${AndIf} ${FileExists} "$JustDoResourceLogPath"
      StrCpy $1 "$1$\r$\n$JustDoResourceLogPath"
    ${EndIf}
    ${If} ${FileExists} "$JustDoExtractorStdioLog"
      StrCpy $1 "$1$\r$\n$JustDoExtractorStdioLog"
    ${EndIf}
    StrCpy $4 "$INSTDIR\resources\install-resource.log"
    ${If} $4 != $JustDoResourceLogPath
    ${AndIf} $4 != $JustDoInstallLogPath
    ${AndIf} ${FileExists} "$4"
      StrCpy $1 "$1$\r$\n$4"
    ${EndIf}
    MessageBox MB_OK|MB_ICONEXCLAMATION "$1" /SD IDOK
    System::Call 'Kernel32::SetEnvironmentVariable(t "ELECTRON_RUN_AS_NODE", t "")i.r0'
    Delete "$JustDoResourceProgressFile.error"
    Delete "$JustDoResourceProgressFile"
    StrCpy $JustDoResourceProgressFile ""
    Call JustDoCleanupExtractorEnvironment
    ${If} $JustDoExtractorTempDirectory != ""
      FileWrite $2 "extractor-temp-cleanup: incomplete path=$JustDoExtractorTempDirectory$\r$\n"
    ${EndIf}
    SetDetailsPrint both
    FileClose $2
    SetErrorLevel 2
    Abort "Resource extraction failed."
  TarExtractOK:
  Push "finalizing"
  Call InstallerPresentationSetStage
  ${If} $JustDoExtractorStdioCopied == "1"
    Delete "$JustDoExtractorStdioLog"
  ${EndIf}
  Delete "$JustDoResourceProgressFile"
  StrCpy $JustDoResourceProgressFile ""

  ${GetTime} "" "L" $3 $4 $5 $6 $7 $8 $9
  FileWrite $2 "tar-extract-done: $5-$4-$3 $7:$8:$9 exit=$0$\r$\n"
  !insertmacro InstallerShowCorePhase "正在清理安装压缩包和临时文件…" "Removing the installation archive and temporary files…"
  !insertmacro JustDoAddInstallActivity \
    "核心资源准备完成" \
    "Core resources prepared"
  ${If} ${FileExists} "$INSTDIR\resources\cfmind\*.*"
    FileWrite $2 "cfmind-dir-after-tar: exists$\r$\n"
  ${Else}
    FileWrite $2 "cfmind-dir-after-tar: missing$\r$\n"
  ${EndIf}
  ${If} ${FileExists} "$INSTDIR\resources\skills\*.*"
    FileWrite $2 "skills-dir-after-tar: exists$\r$\n"
  ${Else}
    FileWrite $2 "skills-dir-after-tar: missing$\r$\n"
  ${EndIf}
  ${If} ${FileExists} "$INSTDIR\resources\python-win\python.exe"
    FileWrite $2 "python-runtime-after-tar: exists$\r$\n"
  ${Else}
    FileWrite $2 "python-runtime-after-tar: missing$\r$\n"
  ${EndIf}
  ${If} ${FileExists} "$INSTDIR\resources\mingit\cmd\git.exe"
    FileWrite $2 "mingit-after-tar: exists$\r$\n"
  ${Else}
    FileWrite $2 "mingit-after-tar: missing$\r$\n"
  ${EndIf}

  ; User-data preparation belongs to the first application launch.

  FileWrite $2 "delete-resource-tar: start$\r$\n"
  Delete "$INSTDIR\resources\win-resources.tar.zst"
  Delete "$INSTDIR\resources\win-resources-metadata.json"
  ${If} ${FileExists} "$INSTDIR\resources\win-resources.tar.zst"
    FileWrite $2 "delete-resource-tar: still-exists$\r$\n"
  ${Else}
    FileWrite $2 "delete-resource-tar: removed$\r$\n"
  ${EndIf}

  FileWrite $2 "clear-electron-run-as-node: start$\r$\n"
  System::Call 'Kernel32::SetEnvironmentVariable(t "ELECTRON_RUN_AS_NODE", t "")i.r0'
  Call JustDoCleanupExtractorEnvironment
  ${If} $JustDoExtractorTempDirectory != ""
    FileWrite $2 "extractor-temp-cleanup: incomplete path=$JustDoExtractorTempDirectory$\r$\n"
  ${EndIf}
  FileWrite $2 "clear-electron-run-as-node: result=$0$\r$\n"

  ; Marks installations completed by NSIS. Packaged-but-uninstalled win-unpacked
  ; directories do not contain this file and must not enable auto-update.
  StrCpy $R5 "0"
  ClearErrors
  FileOpen $0 "$INSTDIR\resources\.justdo-nsis-installed" w
  ${IfNot} ${Errors}
    StrCpy $R5 "1"
    FileWrite $0 "${VERSION}$\r$\n"
  ${EndIf}
  ${If} ${Errors}
    ${If} $R5 == "1"
      FileClose $0
    ${EndIf}
    FileWrite $2 "nsis-install-marker: write-failed path=$INSTDIR\resources\.justdo-nsis-installed$\r$\n"
  ${Else}
    FileClose $0
    FileWrite $2 "nsis-install-marker: written$\r$\n"
  ${EndIf}
  !insertmacro InstallerShowCorePhase "正在完成最后的安装配置…" "Finishing the installation configuration…"
  !insertmacro JustDoAddInstallActivity \
    "本机配置已保存" \
    "Local configuration saved"

  ; Fallback for installations whose normal window cannot load.
  CreateShortCut "$INSTDIR\Repair Mode.lnk" "$INSTDIR\${APP_EXECUTABLE_FILENAME}" "--repair-mode"
  ClearErrors

  ; Clean up the unpack script — no longer needed after installation
  FileWrite $2 "delete-unpack-script: start$\r$\n"
  Delete "$INSTDIR\resources\unpack-cfmind.cjs"
  ${If} ${FileExists} "$INSTDIR\resources\unpack-cfmind.cjs"
    FileWrite $2 "delete-unpack-script: still-exists$\r$\n"
  ${Else}
    FileWrite $2 "delete-unpack-script: removed$\r$\n"
  ${EndIf}

  FileClose $2
!macroend

!macro InstallerCompleteInstall
  !insertmacro JustDoLogInstallEvent "phase=install-done"
  ${If} $JustDoProgressBar != ""
    SendMessage $JustDoProgressBar ${JUSTDO_PBM_SETMARQUEE} 0 0
    ShowWindow $JustDoProgressBar 0
  ${EndIf}
  ShowWindow $JustDoNativeProgressBar 5
  SendMessage $JustDoNativeProgressBar ${JUSTDO_PBM_SETPOS} 100 0
  !insertmacro JustDoSetInstallStatus \
    "安装完成。" \
    "Installation complete."
  !insertmacro JustDoAddInstallActivity \
    "安装完成" \
    "Installation complete"
  Push "complete"
  Call InstallerPresentationSetStage

  SetDetailsPrint both
!macroend

!macro customUnInit
  ; The upstream legacy switch bypasses the safe optional cleanup section and
  ; can delete an elevated credential account's data. Keep deletion in the
  ; explicit interactive option, with normal and upgrade uninstalls unchanged.
  ${GetParameters} $0
  ClearErrors
  ${GetOptions} $0 "--delete-app-data" $1
  ${IfNot} ${Errors}
    DetailPrint "The legacy --delete-app-data option is unsupported. Use the uninstall data checkbox."
    ${IfNot} ${Silent}
      MessageBox MB_OK|MB_ICONINFORMATION "To delete ${PRODUCT_NAME} data, run the uninstaller without --delete-app-data and select the user-data deletion option.$\r$\n$\r$\n若要删除 ${PRODUCT_NAME} 数据，请去掉 --delete-app-data 参数重新运行卸载程序，并勾选删除用户数据选项。"
    ${EndIf}
    SetErrorLevel 2
    Quit
  ${EndIf}
  ClearErrors
  !ifdef ONE_CLICK
    !insertmacro InstallerCheckUninstallProcesses
  !else
    ${If} ${Silent}
      !insertmacro InstallerCheckUninstallProcesses
    ${EndIf}
  !endif
!macroend

!macro customUnInstall
  !insertmacro InstallerLockPayloadUpgrade "1"
  !insertmacro InstallerCheckPendingPayloadUpgrade "$INSTDIR" "locked"
!macroend

!macro InstallerVerifySelectiveRemoval _EXPECTED_ROOT
  GetFullPathName $0 "${_EXPECTED_ROOT}\."
  GetFullPathName $1 "$INSTDIR\."
  ${IfNot} ${Silent}
  ${OrIfNot} ${isUpdated}
  ${OrIf} $0 == ""
  ${OrIf} $0 != $1
    SetErrorLevel 2
    Abort "Could not verify the installation for selective removal."
  ${EndIf}
!macroend

!macro InstallerRemoveManagedPayload
  !insertmacro InstallerRunPayloadHelper "RemoveManagedPayload" "$INSTDIR" ""
  Pop $0
  Pop $1
  ${If} $0 != 0
    DetailPrint "$1"
    SetErrorLevel 2
    Abort "The previous program files could not be removed."
  ${EndIf}
!macroend

!macro InstallerCheckUninstallProcesses
  InitPluginsDir
  File /oname=$PLUGINSDIR\justdo-process-helper.ps1 "${PROJECT_DIR}\scripts\packaging\nsis-process-helper.ps1"
  ${If} ${Silent}
    ${If} ${isUpdated}
      !insertmacro FindJustDoProcesses $0 "-VerifiedExecutablesOnly"
      ${If} $0 == "0"
        SetErrorLevel 2
        Abort "The previous application is still using this installation."
      ${EndIf}
    ${Else}
      !insertmacro StopJustDoProcesses $0 ""
      ${If} $0 == "1"
        SetErrorLevel 2
        Abort "The application is still using this installation."
      ${EndIf}
    ${EndIf}
  ${Else}
    JustDoUninstallProcessCheck:
      !insertmacro FindJustDoProcesses $0 ""
      ${If} $0 == "0"
        ${If} $LANGUAGE == ${LANG_SIMPCHINESE}
        ${OrIf} $LANGUAGE == ${LANG_TRADCHINESE}
          StrCpy $1 "${PRODUCT_NAME} 正在运行。请先关闭应用，然后点击“重试”继续卸载；点击“取消”退出卸载程序。"
        ${Else}
          StrCpy $1 "${PRODUCT_NAME} is currently running. Close the app, then click Retry to continue uninstalling, or click Cancel to exit."
        ${EndIf}
        MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$1" IDRETRY JustDoUninstallProcessRetry
        Quit

        JustDoUninstallProcessRetry:
          Sleep 500
          Goto JustDoUninstallProcessCheck
      ${EndIf}
  ${EndIf}
!macroend

!ifdef BUILD_UNINSTALLER
!ifndef ONE_CLICK
!macro customCheckAppRunning
  ${IfNot} ${Silent}
    !insertmacro InstallerCheckUninstallProcesses
  ${EndIf}
!macroend
!endif
!endif

!ifdef BUILD_UNINSTALLER
Function un.JustDoDeleteCurrentUserData
  ; Dispatching this function to the non-elevated UAC outer process keeps the
  ; shell environment bound to the desktop user even when another account's
  ; administrator credentials were entered for an all-users uninstall.
  InitPluginsDir
  File /oname=$PLUGINSDIR\justdo-user-data-helper.ps1 "${PROJECT_DIR}\scripts\packaging\nsis-user-data-helper.ps1"
  StrCpy $2 ""
  ${If} ${UAC_IsAdmin}
    StrCpy $2 "-RequireDesktopUser"
  ${EndIf}
  nsExec::ExecToStack '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\justdo-user-data-helper.ps1" -Names "${PRODUCT_NAME}|${APP_FILENAME}|${APP_PACKAGE_NAME}|${APP_PACKAGE_NAME}-updater" $2'
  Pop $0
  Pop $1
FunctionEnd
!endif

; Assisted uninstall shows the standard components page when this macro is
; present. Keep data deletion optional and unchecked: uninstalling the app is
; reversible, while deleting local state, transcripts and credentials is not.
; Silent upgrade uninstallers do not select this section, and electron-builder
; also passes --updated, so upgrades always preserve user data.
!macro customUnInstallSection
  LangString JustDoDeleteUserData 1033 "Delete all local user data (settings, chat history, browser data, and downloaded models)"
  LangString JustDoDeleteUserData 1031 "Delete all local user data (settings, chat history, browser data, and downloaded models)"
  LangString JustDoDeleteUserData 1036 "Delete all local user data (settings, chat history, browser data, and downloaded models)"
  LangString JustDoDeleteUserData 3082 "Delete all local user data (settings, chat history, browser data, and downloaded models)"
  LangString JustDoDeleteUserData 2052 "删除所有本机用户数据（设置、聊天记录、浏览器数据和已下载模型）"
  LangString JustDoDeleteUserData 1028 "刪除所有本機使用者資料（設定、聊天記錄、瀏覽器資料和已下載模型）"
  LangString JustDoDeleteUserData 1041 "Delete all local user data (settings, chat history, browser data, and downloaded models)"
  LangString JustDoDeleteUserData 1042 "Delete all local user data (settings, chat history, browser data, and downloaded models)"
  LangString JustDoDeleteUserData 1040 "Delete all local user data (settings, chat history, browser data, and downloaded models)"
  LangString JustDoDeleteUserData 1043 "Delete all local user data (settings, chat history, browser data, and downloaded models)"
  LangString JustDoDeleteUserData 1030 "Delete all local user data (settings, chat history, browser data, and downloaded models)"
  LangString JustDoDeleteUserData 1053 "Delete all local user data (settings, chat history, browser data, and downloaded models)"
  LangString JustDoDeleteUserData 1044 "Delete all local user data (settings, chat history, browser data, and downloaded models)"
  LangString JustDoDeleteUserData 1035 "Delete all local user data (settings, chat history, browser data, and downloaded models)"
  LangString JustDoDeleteUserData 1049 "Delete all local user data (settings, chat history, browser data, and downloaded models)"
  LangString JustDoDeleteUserData 2070 "Delete all local user data (settings, chat history, browser data, and downloaded models)"
  LangString JustDoDeleteUserData 1046 "Delete all local user data (settings, chat history, browser data, and downloaded models)"
  LangString JustDoDeleteUserData 1045 "Delete all local user data (settings, chat history, browser data, and downloaded models)"
  LangString JustDoDeleteUserData 1058 "Delete all local user data (settings, chat history, browser data, and downloaded models)"
  LangString JustDoDeleteUserData 1029 "Delete all local user data (settings, chat history, browser data, and downloaded models)"
  LangString JustDoDeleteUserData 1051 "Delete all local user data (settings, chat history, browser data, and downloaded models)"
  LangString JustDoDeleteUserData 1038 "Delete all local user data (settings, chat history, browser data, and downloaded models)"
  LangString JustDoDeleteUserData 1025 "Delete all local user data (settings, chat history, browser data, and downloaded models)"
  LangString JustDoDeleteUserData 1055 "Delete all local user data (settings, chat history, browser data, and downloaded models)"
  LangString JustDoDeleteUserData 1054 "Delete all local user data (settings, chat history, browser data, and downloaded models)"
  LangString JustDoDeleteUserData 1066 "Delete all local user data (settings, chat history, browser data, and downloaded models)"

  Section /o "un.$(JustDoDeleteUserData)" un.JustDoDeleteUserData
    ; Deliberately never touch ~/${APP_FILENAME}/project, session cwd values,
    ; downloads, or any other user-selected workspace. The helper only removes
    ; exact children of the current desktop user's Roaming/Local bases and
    ; never traverses a junction or symbolic link.
    ${If} ${isUpdated}
      Goto JustDoDeleteUserDataDone
    ${EndIf}

    JustDoDeleteUserDataRetry:
    DetailPrint "Deleting local ${PRODUCT_NAME} user data..."
    ${If} $installMode == "all"
    ${AndIf} ${UAC_IsInnerInstance}
      !insertmacro UAC_AsUser_Call Function un.JustDoDeleteCurrentUserData ${UAC_SYNCREGISTERS}
    ${Else}
      Call un.JustDoDeleteCurrentUserData
    ${EndIf}
    ${If} $0 == "3"
      DetailPrint "User data preserved: desktop account could not be confirmed."
      ${IfNot} ${Silent}
        MessageBox MB_OK|MB_ICONINFORMATION "${PRODUCT_NAME} was uninstalled. User data was kept because this elevated account could not be confirmed as the desktop user.$\r$\n$\r$\n${PRODUCT_NAME} 已卸载。无法确认管理员账户是否为当前桌面用户，已保留用户数据。"
      ${EndIf}
    ${ElseIf} $0 != "0"
      ${If} ${Silent}
        SetErrorLevel 3
      ${Else}
        MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "Some ${PRODUCT_NAME} data could not be deleted. Close programs using the data and click Retry, or click Cancel to keep the remaining files and finish uninstalling.$\r$\n$\r$\n部分 ${PRODUCT_NAME} 数据无法删除。请关闭正在使用这些数据的程序后点击“重试”，或点击“取消”保留剩余文件并完成卸载。" IDRETRY JustDoDeleteUserDataRetry
      ${EndIf}
    ${EndIf}
    JustDoDeleteUserDataDone:
  SectionEnd
!macroend
