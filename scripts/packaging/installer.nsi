Unicode true
RequestExecutionLevel user
SetCompressor /SOLID zlib
ManifestDPIAware true

!include "MUI2.nsh"
!include "FileFunc.nsh"
!include "LogicLib.nsh"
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

Var extractOnly

Function .onInit
  SetShellVarContext current
  ${IfNot} ${RunningX64}
    MessageBox MB_ICONSTOP "Windows x64 required." /SD IDOK
    Abort
  ${EndIf}
  SetRegView 64
  ${GetParameters} $R0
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
  Call CheckFolder
  SetOutPath "$INSTDIR"
  SetOverwrite off
  !include "${STAGE}\files.nsh"
  SetOutPath "$INSTDIR"
  FileOpen $0 "$INSTDIR\resources\install.path" w
  ${If} $extractOnly == "1"
    FileWriteUTF16LE $0 "${PRODUCT}|$INSTDIR|extract"
  ${Else}
    FileWriteUTF16LE $0 "${PRODUCT}|$INSTDIR"
  ${EndIf}
  FileClose $0
  WriteUninstaller "$INSTDIR\Uninstall.exe"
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

Section "Uninstall"
  SetShellVarContext current
  SetRegView 64
  SetOutPath "$TEMP"
  FileOpen $0 "$INSTDIR\resources\install.path" r
  FileReadUTF16LE $0 $1
  FileClose $0
  ${If} $1 == "${PRODUCT}|$INSTDIR|extract"
    StrCpy $extractOnly "1"
  ${ElseIf} $1 != "${PRODUCT}|$INSTDIR"
    Abort
  ${EndIf}
  ClearErrors
  Delete "$INSTDIR\${PRODUCT}.exe"
  ${If} ${Errors}
    MessageBox MB_ICONSTOP "$(Running)" /SD IDOK
    Abort
  ${EndIf}
  Delete "$INSTDIR\resources\install.path"
  !include "${STAGE}\remove.nsh"
  ${If} $extractOnly != "1"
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
