Unicode true
RequestExecutionLevel user
SetCompressor /SOLID zlib
ManifestDPIAware true

!include "MUI2.nsh"
!include "FileFunc.nsh"
!include "LogicLib.nsh"
!include "WordFunc.nsh"
!include "x64.nsh"

!define UNINSTALL "Software\Microsoft\Windows\CurrentVersion\Uninstall\${PRODUCT}.HarnessDesktop"
!define LOGIN_NAME "${APPID}"
!define CURRENT_VERSION "Software\Microsoft\Windows\CurrentVersion"
!define SHORTCUT "$SMPROGRAMS\${PRODUCT}\${PRODUCT}.lnk"
!define MUI_ICON "${STAGE}\desktop.ico"
!define MUI_UNICON "${STAGE}\desktop.ico"

Name "${PRODUCT}"
OutFile "${STAGE}\desktop-package.exe"
InstallDir "$LOCALAPPDATA\Programs\${PRODUCT}"
VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "${PRODUCT}"
VIAddVersionKey "FileDescription" "${PRODUCT} Setup"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "LegalCopyright" "${PUBLISHER}"

!define MUI_PAGE_CUSTOMFUNCTION_LEAVE CheckFolder
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_RUN "$INSTDIR\${PRODUCT}.exe"
!define MUI_FINISHPAGE_RUN_NOTCHECKED
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "SimpChinese"
!insertmacro MUI_LANGUAGE "English"

LangString FolderError ${LANG_SIMPCHINESE} "请选择空目录，安装路径不超过 ${MAXROOT} 个字符。"
LangString FolderError ${LANG_ENGLISH} "Select an empty folder with a path of at most ${MAXROOT} characters."
LangString Installed ${LANG_SIMPCHINESE} "请先关闭并卸载已安装的 ${PRODUCT}，或移走同名开始菜单快捷方式。"
LangString Installed ${LANG_ENGLISH} "Close and uninstall the existing ${PRODUCT} or move its existing Start menu shortcut first."
LangString Running ${LANG_SIMPCHINESE} "请先关闭 ${PRODUCT}，再卸载。"
LangString Running ${LANG_ENGLISH} "Close ${PRODUCT} before uninstalling."
LangString UpdateError ${LANG_SIMPCHINESE} "无法更新 ${PRODUCT}。请关闭应用，然后重试。"
LangString UpdateError ${LANG_ENGLISH} "Could not update ${PRODUCT}. Close the app and try again."
LangString UpdateBackup ${LANG_SIMPCHINESE} "旧安装目录中保留了文件：$updateBackup"
LangString UpdateBackup ${LANG_ENGLISH} "Files from the previous installation remain at $updateBackup"
LangString AuthenticationAliasError ${LANG_SIMPCHINESE} "无法创建企业浏览器认证程序（${AUTHENTICATION_ALIAS}）。"
LangString AuthenticationAliasError ${LANG_ENGLISH} "Could not create the enterprise browser authentication executable (${AUTHENTICATION_ALIAS})."

!macro PublishBrowserAuthenticationAlias
  ; Open the staged file itself, then publish it without replacing an existing name.
  System::Call 'kernel32::CreateFileW(w "$R3", i 0x10080, i 1, p 0, i 3, i 0x200000, p 0)p.r2'
  StrCpy $0 "0"
  ${If} $2 != -1
    System::Call 'kernel32::GetFileInformationByHandleEx(p r2, i 9, *l .r3, i 8)i.r0'
    ${If} $0 != 0
      IntOp $1 $3 & 0x410
      ${If} $1 != 0
        StrCpy $0 "0"
      ${Else}
        StrCpy $4 "$INSTDIR\${AUTHENTICATION_ALIAS}"
        StrLen $5 $4
        IntOp $5 $5 * 2
        IntOp $6 $5 + 14
        System::Call '*(i 0, p 0, i r5, &w${NSIS_MAX_STRLEN} r4)p.r7'
        ${If} $7 == 0
          StrCpy $0 "0"
        ${Else}
          System::Call 'kernel32::SetFileInformationByHandle(p r2, i 3, p r7, i r6)i.r0'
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

!macro WriteBrowserAuthenticationAlias
!if "${AUTHENTICATION_ALIAS}" != ""
  ; Publish an installed copy without embedding the main executable twice.
  StrCpy $R3 "$INSTDIR\.browser-authentication.tmp"
  System::Call 'kernel32::GetFileAttributesW(w "$INSTDIR\${PRODUCT}.exe")i.r0'
  ${If} $0 == -1
    StrCpy $0 "0"
  ${Else}
    IntOp $1 $0 & 0x410
    ${If} $1 != 0
      StrCpy $0 "0"
    ${Else}
      System::Call 'kernel32::CopyFileExW(w "$INSTDIR\${PRODUCT}.exe", w "$R3", p 0, p 0, p 0, i 0x801)i.r0'
      ${If} $0 != 0
        !insertmacro PublishBrowserAuthenticationAlias
      ${EndIf}
    ${EndIf}
  ${EndIf}
  ${If} $0 == 0
    Delete "$INSTDIR\${PRODUCT}.exe"
    MessageBox MB_ICONSTOP "$(AuthenticationAliasError)" /SD IDOK
    SetErrorLevel 2
    Abort
  ${EndIf}
!endif
!macroend

!macro RemoveBrowserAuthenticationExecutables
  ; Keep both files open until both delete dispositions succeed.
  System::Call 'kernel32::CreateFileW(w "$INSTDIR\${PRODUCT}.exe", i 0x10000, i 0, p 0, i 3, i 0x200000, p 0)p.r8 ?e'
  Pop $1
  StrCpy $9 "-1"
  StrCpy $0 "1"
  ${If} $8 != -1
  ${OrIf} $1 == 2
    System::Call 'kernel32::CreateFileW(w "$INSTDIR\${AUTHENTICATION_ALIAS}", i 0x10000, i 0, p 0, i 3, i 0x200000, p 0)p.r9 ?e'
    Pop $1
    ${If} $9 != -1
      System::Call 'kernel32::SetFileInformationByHandle(p r9, i 4, *i 1, i 1)i.r0'
    ${ElseIf} $1 != 2
      StrCpy $0 "0"
    ${EndIf}
    ${If} $0 != 0
    ${AndIf} $8 != -1
      System::Call 'kernel32::SetFileInformationByHandle(p r8, i 4, *i 1, i 1)i.r0'
      ${If} $0 == 0
      ${AndIf} $9 != -1
        System::Call 'kernel32::SetFileInformationByHandle(p r9, i 4, *i 0, i 1)i'
      ${EndIf}
    ${EndIf}
  ${Else}
    StrCpy $0 "0"
  ${EndIf}
  ${If} $8 != -1
    System::Call 'kernel32::CloseHandle(p r8)i'
  ${EndIf}
  ${If} $9 != -1
    System::Call 'kernel32::CloseHandle(p r9)i'
  ${EndIf}
  ${If} $0 == 0
    MessageBox MB_ICONSTOP "$(Running)" /SD IDOK
    SetErrorLevel 3
    Abort
  ${EndIf}
!macroend

Var extractOnly
Var updating
Var updateTarget
Var updateStage
Var updateBackup

Function UpdateFailed
  SetOutPath "$TEMP"
  ${If} $updateStage != ""
    RMDir /r "$updateStage"
  ${EndIf}
  ${If} $updateTarget != ""
  ${AndIf} ${FileExists} "$updateTarget\resources\install.path"
    Exec '"$updateTarget\${PRODUCT}.exe"'
  ${EndIf}
  MessageBox MB_ICONSTOP "$(UpdateError)" /SD IDOK
  SetErrorLevel 3
  Abort
FunctionEnd

Function PrepareUpdate
  ; This process is started after the app has shut down its services.
  ; Wait for the old executable to release its own installation files.
  ${If} $R1 <= 0
    Call UpdateFailed
  ${EndIf}
  StrCpy $1 $R1
  System::Call 'kernel32::OpenProcess(i 0x100000, i 0, i r1)p.r2 ?e'
  Pop $3
  ${If} $2 != 0
    System::Call 'kernel32::WaitForSingleObject(p r2, i 120000)i.r3'
    System::Call 'kernel32::CloseHandle(p r2)i'
    ${If} $3 != 0
      Call UpdateFailed
    ${EndIf}
  ${ElseIf} $3 != 87 ; ERROR_INVALID_PARAMETER is returned if the process has already exited.
    Call UpdateFailed
  ${EndIf}

  ReadRegStr $INSTDIR HKCU "${UNINSTALL}" "InstallLocation"
  ReadRegStr $0 HKCU "${UNINSTALL}" "DisplayVersion"
  ReadEnvStr $2 APP_UPDATE_INSTALLED_ROOT
  ${If} $INSTDIR != "$2"
    Call UpdateFailed
  ${EndIf}
  ${VersionCompare} "${VERSION}" "$0" $1
  ${If} $INSTDIR == ""
  ${OrIf} $0 == ""
  ${OrIf} $1 != 1
    Call UpdateFailed
  ${EndIf}
  StrLen $0 "$INSTDIR"
  ${If} $0 > ${MAXROOT}
    Call UpdateFailed
  ${EndIf}
  ClearErrors
  FileOpen $0 "$INSTDIR\resources\install.path" r
  ${If} ${Errors}
    Call UpdateFailed
  ${EndIf}
  FileReadUTF16LE $0 $1
  FileClose $0
  ${If} $1 != "${PRODUCT}|$INSTDIR"
    Call UpdateFailed
  ${EndIf}
  ${IfNot} ${FileExists} "$INSTDIR\Uninstall.exe"
    Call UpdateFailed
  ${EndIf}
  StrCpy $updating "1"
FunctionEnd

Function .onInit
  SetShellVarContext current
  ${IfNot} ${RunningX64}
    MessageBox MB_ICONSTOP "Windows x64 required." /SD IDOK
    Abort
  ${EndIf}
  SetRegView 64
  ${GetParameters} $R0
  ClearErrors
  ${GetOptions} $R0 "/UPDATEPID=" $R1
  ${IfNot} ${Errors}
    Call PrepareUpdate
    Return
  ${EndIf}
  ClearErrors
  ${GetOptions} $R0 "/EXTRACT" $R1
  ${IfNot} ${Errors}
    StrCpy $extractOnly "1"
    Return
  ${EndIf}
  ReadRegStr $0 HKCU "${UNINSTALL}" "InstallLocation"
  ${If} $0 != ""
  ${OrIf} ${FileExists} "${SHORTCUT}"
    MessageBox MB_ICONSTOP "$(Installed)" /SD IDOK
    Abort
  ${EndIf}
FunctionEnd

Function .onInstSuccess
  ${If} $updating == "1"
    Exec '"$INSTDIR\${PRODUCT}.exe"'
  ${EndIf}
FunctionEnd

Function CheckFolder
  StrLen $0 "$INSTDIR"
  ${If} $0 > ${MAXROOT}
    Goto invalid
  ${EndIf}
  FindFirst $0 $1 "$INSTDIR\*"
  ${DoWhile} $1 != ""
    ${If} $1 != "."
    ${AndIf} $1 != ".."
      FindClose $0
      Goto invalid
    ${EndIf}
    FindNext $0 $1
  ${Loop}
  FindClose $0
  ClearErrors
  Return
  invalid:
    MessageBox MB_ICONSTOP "$(FolderError)" /SD IDOK
    Abort
FunctionEnd

Section "Install"
  ${If} $updating == "1"
    StrCpy $updateTarget $INSTDIR
    ${GetParent} "$updateTarget" $0
    ; Stage on the destination volume, so neither switch requires a copy.
    ClearErrors
    GetTempFileName $updateStage "$0"
    GetTempFileName $updateBackup "$0"
    ${If} ${Errors}
      Call UpdateFailed
    ${EndIf}
    Delete "$updateStage"
    Delete "$updateBackup"
    StrLen $1 "$updateStage"
    ${If} ${Errors}
    ${OrIf} $1 > ${MAXROOT}
      Call UpdateFailed
    ${EndIf}
    StrCpy $INSTDIR "$updateStage"
  ${Else}
    Call CheckFolder
  ${EndIf}
  SetOutPath "$INSTDIR"
  SetOverwrite off
  ClearErrors
  !include "${STAGE}\files.nsh"
  ${If} ${Errors}
    Call UpdateFailed
  ${EndIf}
  SetOutPath "$INSTDIR"
  FileOpen $0 "$INSTDIR\resources\install.path" w
  ${If} $extractOnly == "1"
    FileWriteUTF16LE $0 "${PRODUCT}|$INSTDIR|extract"
  ${ElseIf} $updating == "1"
    FileWriteUTF16LE $0 "${PRODUCT}|$updateTarget"
  ${Else}
    FileWriteUTF16LE $0 "${PRODUCT}|$INSTDIR"
  ${EndIf}
  FileClose $0
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  ${If} ${Errors}
    Call UpdateFailed
  ${EndIf}
  ${If} $updating == "1"
    Call ActivateUpdate
    ClearErrors
    WriteRegStr HKCU "${UNINSTALL}" "DisplayVersion" "${VERSION}"
    ${If} ${Errors}
      Call UpdateFailed
    ${EndIf}
    Call RemoveUpdateBackup
    Return
  ${EndIf}
  ${If} $extractOnly != "1"
    CreateDirectory "$SMPROGRAMS\${PRODUCT}"
    CreateShortCut "${SHORTCUT}" "$INSTDIR\${PRODUCT}.exe"
    WriteRegStr HKCU "${UNINSTALL}" "DisplayName" "${PRODUCT}"
    WriteRegStr HKCU "${UNINSTALL}" "Publisher" "${PUBLISHER}"
    WriteRegStr HKCU "${UNINSTALL}" "DisplayVersion" "${VERSION}"
    WriteRegStr HKCU "${UNINSTALL}" "InstallLocation" "$INSTDIR"
    WriteRegStr HKCU "${UNINSTALL}" "DisplayIcon" "$INSTDIR\${PRODUCT}.exe"
    WriteRegStr HKCU "${UNINSTALL}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
    WriteRegDWORD HKCU "${UNINSTALL}" "NoModify" 1
    WriteRegDWORD HKCU "${UNINSTALL}" "NoRepair" 1
  ${EndIf}
SectionEnd

Function ActivateUpdate
  SetOutPath "$TEMP"
  ClearErrors
  Rename "$updateTarget" "$updateBackup"
  ${If} ${Errors}
    Call UpdateFailed
  ${EndIf}
  Rename "$updateStage" "$updateTarget"
  ${If} ${Errors}
    ClearErrors
    Rename "$updateBackup" "$updateTarget"
    ${If} ${Errors}
      MessageBox MB_ICONSTOP "$(UpdateBackup)" /SD IDOK
    ${EndIf}
    Call UpdateFailed
  ${EndIf}
  StrCpy $updateStage ""
  StrCpy $INSTDIR "$updateTarget"
FunctionEnd

Function RemoveUpdateBackup
  ; Use the old file list. The upgrade lane leaves OS registrations in place.
  ClearErrors
  InitPluginsDir
  CopyFiles /SILENT "$updateBackup\Uninstall.exe" "$PLUGINSDIR"
  ${IfNot} ${Errors}
    ExecWait '"$PLUGINSDIR\Uninstall.exe" /S /UPGRADE="$updateTarget" _?=$updateBackup' $0
    ${IfNot} ${Errors}
    ${AndIf} $0 == 0
    ${AndIf} ${FileExists} "$updateBackup\*"
      ; Copy only remaining user files. Preserve collisions in the backup.
      ExecWait '"$SYSDIR\robocopy.exe" "$updateBackup" "$updateTarget" /E /MOVE /XC /XN /XO /XJ /R:0 /W:0'
      RMDir "$updateBackup"
    ${EndIf}
  ${EndIf}
  ${If} ${FileExists} "$updateBackup\*"
    MessageBox MB_ICONINFORMATION "$(UpdateBackup)" /SD IDOK
  ${EndIf}
FunctionEnd

Function un.onInit
  ${GetParameters} $R0
  ClearErrors
  ${GetOptions} $R0 "/UPGRADE=" $updateTarget
  ${IfNot} ${Errors}
    StrCpy $updating "1"
  ${EndIf}
FunctionEnd

Section "Uninstall"
  SetShellVarContext current
  SetRegView 64
  SetOutPath "$TEMP"
  FileOpen $0 "$INSTDIR\resources\install.path" r
  FileReadUTF16LE $0 $1
  FileClose $0
  ${If} $updating == "1"
    ReadRegStr $0 HKCU "${UNINSTALL}" "InstallLocation"
    ${If} $0 == "$INSTDIR"
    ${OrIf} $0 != "$updateTarget"
    ${OrIf} $1 != "${PRODUCT}|$updateTarget"
      SetErrorLevel 3
      Abort
    ${EndIf}
  ${ElseIf} $1 == "${PRODUCT}|$INSTDIR|extract"
    StrCpy $extractOnly "1"
  ${ElseIf} $1 != "${PRODUCT}|$INSTDIR"
    SetErrorLevel 3
    Abort
  ${EndIf}
  ClearErrors
!if "${AUTHENTICATION_ALIAS}" != ""
  !insertmacro RemoveBrowserAuthenticationExecutables
!else
  Delete "$INSTDIR\${PRODUCT}.exe"
  ${If} ${Errors}
    MessageBox MB_ICONSTOP "$(Running)" /SD IDOK
    SetErrorLevel 3
    Abort
  ${EndIf}
!endif
  Delete "$INSTDIR\resources\install.path"
  !include "${STAGE}\remove.nsh"
  ${If} $extractOnly != "1"
  ${AndIf} $updating != "1"
    ReadRegStr $0 HKCU "${UNINSTALL}" "InstallLocation"
    ${If} $0 == "$INSTDIR"
      ReadRegStr $1 HKCU "${CURRENT_VERSION}\Run" "${LOGIN_NAME}"
      ${If} $1 == '"$INSTDIR\${PRODUCT}.exe"'
      ${OrIf} $1 == "$INSTDIR\${PRODUCT}.exe"
        DeleteRegValue HKCU "${CURRENT_VERSION}\Run" "${LOGIN_NAME}"
        DeleteRegValue HKCU "${CURRENT_VERSION}\Explorer\StartupApproved\Run" "${LOGIN_NAME}"
        ClearErrors
      ${EndIf}
      Delete "${SHORTCUT}"
      RMDir "$SMPROGRAMS\${PRODUCT}"
      DeleteRegKey HKCU "${UNINSTALL}"
      SetRegView 32
      DeleteRegKey HKCU "Software\Google\Chrome\NativeMessagingHosts\com.browser_control.harness"
      SetRegView 64
    ${EndIf}
  ${EndIf}
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
SectionEnd
