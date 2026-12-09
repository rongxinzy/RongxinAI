!include "FileFunc.nsh"
!include "LogicLib.nsh"
!ifdef PROJECT_DIR
!include "${PROJECT_DIR}\scripts\installer-shell\retain-uninstaller.nsh"
!include "${PROJECT_DIR}\build-tar\windows-components\nsis-components.nsh"
!endif

; Isolate Enterprise edition data and offline runtime paths from Standard edition.
!ifdef APP_ID
  !if "${APP_ID}" == "com.zhiyuanagent.enterprise"
    !define ZY_APPDATA_DIR "$APPDATA\ZhiYuanAgentEnterprise"
    !define ZY_RUNTIME_DIR "$LOCALAPPDATA\ZhiYuanAgentEnterprise\runtimes"
  !else
    !define ZY_APPDATA_DIR "$APPDATA\ZhiYuanAgent"
    !define ZY_RUNTIME_DIR "$LOCALAPPDATA\ZhiYuanAgent\runtimes"
  !endif
!else
  !define ZY_APPDATA_DIR "$APPDATA\ZhiYuanAgent"
  !define ZY_RUNTIME_DIR "$LOCALAPPDATA\ZhiYuanAgent\runtimes"
!endif

!ifndef BUILD_UNINSTALLER
Var /GLOBAL preparedInstallRoot
Var /GLOBAL detachedOldInstallDir
!endif
; Used by customUnInstall in the uninstaller pass to mirror uninstaller.nsh's
; delete-app-data decision for the real userData directory. Uninstaller pass
; only: in the installer pass the variable would be unused and -WX promotes
; makensis warning 6001 to an error.
!ifdef BUILD_UNINSTALLER
Var /GLOBAL zyDeleteRealAppData
!endif

!define /ifndef INSTALL_REGISTRY_KEY "Software\${APP_GUID}"
!define /ifndef UNINSTALL_REGISTRY_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\${UNINSTALL_APP_KEY}"

; Every bundled NSIS language needs an entry per LangString (-WX promotes
; warning 6040 to an error); untranslated LCIDs share the English text.
!macro ZY_LangStringEn NAME VALUE
  LangString ${NAME} 1033 "${VALUE}"
  LangString ${NAME} 1031 "${VALUE}"
  LangString ${NAME} 1036 "${VALUE}"
  LangString ${NAME} 3082 "${VALUE}"
  LangString ${NAME} 1041 "${VALUE}"
  LangString ${NAME} 1042 "${VALUE}"
  LangString ${NAME} 1040 "${VALUE}"
  LangString ${NAME} 1043 "${VALUE}"
  LangString ${NAME} 1030 "${VALUE}"
  LangString ${NAME} 1053 "${VALUE}"
  LangString ${NAME} 1044 "${VALUE}"
  LangString ${NAME} 1035 "${VALUE}"
  LangString ${NAME} 1049 "${VALUE}"
  LangString ${NAME} 2070 "${VALUE}"
  LangString ${NAME} 1046 "${VALUE}"
  LangString ${NAME} 1045 "${VALUE}"
  LangString ${NAME} 1058 "${VALUE}"
  LangString ${NAME} 1029 "${VALUE}"
  LangString ${NAME} 1038 "${VALUE}"
  LangString ${NAME} 1025 "${VALUE}"
  LangString ${NAME} 1055 "${VALUE}"
  LangString ${NAME} 1054 "${VALUE}"
  LangString ${NAME} 1066 "${VALUE}"
  LangString ${NAME} 1051 "${VALUE}"
!macroend

!macro ZY_LangString NAME ZHCN ZHTW EN
  LangString ${NAME} 2052 "${ZHCN}"
  LangString ${NAME} 1028 "${ZHTW}"
  !insertmacro ZY_LangStringEn ${NAME} "${EN}"
!macroend

!insertmacro ZY_LangString ZY_INSTALL_ROOT_INVALID \
  "所选目录不安全或不属于知远。操作已停止，未更改该目录。" \
  "所選目錄不安全或不屬於知遠。操作已停止，未變更該目錄。" \
  "This directory is unsafe or does not belong to ZhiYuan. The operation stopped without changing it."
!insertmacro ZY_LangString ZY_PROCESS_STOP_FAILED \
  "无法安全关闭应用进程。请退出知远后重试。" \
  "無法安全關閉應用程式。請結束知遠後重試。" \
  "Application processes could not be stopped safely. Exit ZhiYuan and try again."
!insertmacro ZY_LangString ZY_LOW_INTEGRITY \
  "安装器当前以受限（低完整性）权限运行，无法写入用户目录。请将安装包复制到“下载”或桌面等普通文件夹后重新运行。" \
  "安裝器目前以受限（低完整性）權限執行，無法寫入使用者目錄。請將安裝包複製到「下載」或桌面等一般資料夾後重新執行。" \
  "Setup is running with restricted (low integrity) permissions and cannot write to your user folders. Copy the installer to a normal folder such as Downloads or the Desktop and run it again."
!ifndef BUILD_UNINSTALLER
!insertmacro ZY_LangString ZY_SKILL_MIGRATION_FAILED \
  "未能保留用户创建的 Skills。安装已停止，原安装目录保持不变。请检查访问权限后重新运行安装器。" \
  "無法保留使用者建立的 Skills。安裝已停止，原安裝目錄保持不變。請檢查存取權限後重新執行安裝程式。" \
  "User-created Skills could not be preserved. Setup stopped without changing the existing installation directory. Check access permissions and run setup again."
!insertmacro ZY_LangString ZY_INTEGRITY_VERIFY_FAILED \
  "安装后的应用程序完整性级别校验失败（低完整性标签会导致启动崩溃）。请改选普通安装目录或以正常用户权限重试安装：" \
  "安裝後的應用程式完整性層級驗證失敗（低完整性標籤會導致啟動崩潰）。請改選一般安裝目錄或以正常使用者權限重試安裝：" \
  "Installed application integrity verification failed (a Low Mandatory Level label prevents startup). Choose a normal install directory or run setup at normal user integrity:"
!endif

; electron-builder's CHECK_APP_RUNNING treats any process whose image path
; starts with $INSTDIR as "app still running". Sidecars (cc-connect,
; llama-server, python, git) survive a force-killed main process, so kill by
; install-root/runtime-cache path prefix instead of by process name; otherwise
; orphaned sidecars keep the "cannot be closed" retry dialog up forever.
; The caller itself is excluded: an in-place uninstaller runs from $INSTDIR.
!macro StageInstallSafetyScripts
  InitPluginsDir
  SetOutPath "$PLUGINSDIR"
  File /oname=validate-install-root.ps1 "${PROJECT_DIR}\scripts\installer\validate-install-root.ps1"
  File /oname=manage-install-processes.ps1 "${PROJECT_DIR}\scripts\installer\manage-install-processes.ps1"
!macroend

!macro ValidateInstallRoot MODE
  nsExec::ExecToStack 'powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\validate-install-root.ps1" -InstallDir "$INSTDIR" -ExecutableName "${PRODUCT_FILENAME}.exe" -RuntimeRoot "${ZY_RUNTIME_DIR}" -AppDataRoot "${ZY_APPDATA_DIR}" -Mode ${MODE}'
  Pop $0
  Pop $1
  ${If} $0 != "0"
    IfSilent +2
      MessageBox MB_OK|MB_ICONSTOP "$(ZY_INSTALL_ROOT_INVALID)$\r$\n$1"
    SetErrorLevel 1
    Quit
  ${EndIf}
!macroend

!macro StopAppProcesses
  System::Call 'kernel32::GetCurrentProcessId()i .r9'
  StrCpy $R7 0
  ${Do}
    IntOp $R7 $R7 + 1
    nsExec::ExecToStack 'powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\manage-install-processes.ps1" -InstallDir "$INSTDIR" -RuntimeRoot "${ZY_RUNTIME_DIR}" -SelfPid $9 -Mode stop'
    Pop $0
    Pop $1
    ${If} $0 == "0"
      ${ExitDo}
    ${EndIf}
    ${If} $R7 >= 3
      ${ExitDo}
    ${EndIf}
    Sleep 500
  ${Loop}
  DetailPrint "$1"
  ${If} $0 != "0"
    IfSilent +2
      MessageBox MB_OK|MB_ICONSTOP "$(ZY_PROCESS_STOP_FAILED)$\r$\n$1"
    SetErrorLevel 1
    Quit
  ${EndIf}
!macroend

; Exit status is the bounded process count; no stdout parsing is needed.
!macro CountInstallDirProcesses RESULT
  System::Call 'kernel32::GetCurrentProcessId()i .r9'
  nsExec::ExecToStack 'powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\manage-install-processes.ps1" -InstallDir "$INSTDIR" -RuntimeRoot "${ZY_RUNTIME_DIR}" -SelfPid $9 -Mode count'
  Pop ${RESULT}
  ; Discard the captured stdout without clobbering ${RESULT} or caller's error register ($R8)
  Pop $R6
!macroend

; Replace stock CHECK_APP_RUNNING: its raw prefix/inline PowerShell path
; handling is unsafe. Silent un.onInit calls this before customUnInit, so it
; must stage its own helpers and validate before touching any process.
!macro customCheckAppRunning
  !insertmacro StageInstallSafetyScripts
  !ifdef BUILD_UNINSTALLER
    !insertmacro ValidateInstallRoot uninstall
  !else
    !insertmacro ValidateInstallRoot install
  !endif
  !insertmacro StopAppProcesses
!macroend

; electron-builder's uninstallOldVersion launches the previous uninstaller and
; treats any non-zero exit as "cannot be closed", retrying five times before
; quitting the install. The previous version is already detached (renamed
; away) here, so that uninstaller is redundant. Only entries pointing at
; $INSTDIR are touched; ${INSTALL_REGISTRY_KEY} is kept so InstallLocation
; survives an interrupted install.
!macro ForgetOldInstallRegistry TOKEN
  ReadRegStr $R7 HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
  StrCmp $R7 "" ForgetOldInstallRegistry_Do_${TOKEN}
  StrCmp $R7 $INSTDIR ForgetOldInstallRegistry_Do_${TOKEN} ForgetOldInstallRegistry_Done_${TOKEN}
  ForgetOldInstallRegistry_Do_${TOKEN}:
    SetRegView 64
    DeleteRegKey HKCU "${UNINSTALL_REGISTRY_KEY}"
    DeleteRegKey HKLM "${UNINSTALL_REGISTRY_KEY}"
    SetRegView 32
    DeleteRegKey HKCU "${UNINSTALL_REGISTRY_KEY}"
    DeleteRegKey HKLM "${UNINSTALL_REGISTRY_KEY}"
    SetRegView 64
    !ifdef UNINSTALL_REGISTRY_KEY_2
      SetRegView 32
      DeleteRegKey HKCU "${UNINSTALL_REGISTRY_KEY_2}"
      DeleteRegKey HKLM "${UNINSTALL_REGISTRY_KEY_2}"
      SetRegView 64
    !endif
  ForgetOldInstallRegistry_Done_${TOKEN}:
!macroend

!ifndef BUILD_UNINSTALLER
!ifdef PROJECT_DIR
  !include "${PROJECT_DIR}\scripts\installer\nsis-integrity.nsh"
!else
  !include "installer\nsis-integrity.nsh"
!endif

!macro OpenTimingLogForAppend HANDLE
  ; NSIS append mode preserves existing data but starts at offset zero.
  FileOpen ${HANDLE} "${ZY_APPDATA_DIR}\install-timing.log" a
  FileSeek ${HANDLE} 0 END
!macroend

; Destructive pre-extraction steps: stop the running application, migrate
; user-created Skills, detach the previous installation. They must NOT run
; from .onInit — the wizard has not been shown yet, and a cancel on any page
; would leave the user with a killed app and a renamed install directory.
; Interactive installs run this on entering MUI_PAGE_INSTFILES (after the user
; commits to installing); silent installs (/S) invoke it directly from .onInit.
!macro PrepareExistingInstallForExtraction TOKEN
  ${If} $preparedInstallRoot != $INSTDIR
    ; Ownership and filesystem boundaries are checked before any process is
    ; stopped, migration starts, or the existing directory is detached.
    !insertmacro ValidateInstallRoot install
    StrCpy $preparedInstallRoot $INSTDIR

    DetailPrint "[Installer] Stopping running 知远 processes"
    System::Call 'kernel32::GetTickCount()i .r7'
    !insertmacro StopAppProcesses
    System::Call 'kernel32::GetTickCount()i .r6'
    IntOp $5 $6 - $7
    !insertmacro OpenTimingLogForAppend $8
    FileWrite $8 "phase=process-stop-complete elapsed_ms=$5 exit=$0$\r$\n"
    FileClose $8

    DetailPrint "[Installer] Migrating user-created Skills"
    System::Call 'kernel32::GetTickCount()i .r7'
    nsExec::ExecToStack 'powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\migrate-user-skills.ps1" -Source "$INSTDIR\resources\SKILLs" -Destination "${ZY_APPDATA_DIR}\SKILLs"'
    Pop $0
    Pop $1
    System::Call 'kernel32::GetTickCount()i .r6'
    IntOp $5 $6 - $7
    !insertmacro OpenTimingLogForAppend $8
    FileWrite $8 "phase=skill-migration-complete elapsed_ms=$5 exit=$0 output=$1$\r$\n"
    FileClose $8
    ${If} $0 != "0"
      ; Do not detach or unregister the old application until every missing
      ; user-created Skill file has been preserved. Retrying resumes safely.
      IfSilent +2
        MessageBox MB_OK|MB_ICONSTOP "$(ZY_SKILL_MIGRATION_FAILED)$\r$\n$1"
      SetErrorLevel 1
      Quit
    ${EndIf}

    ; Rename the old application quickly. Its directory junctions do not copy the
    ; shared resource pack, and physical cleanup is delayed until installation ends.
    DetailPrint "[Installer] Detaching previous application version"
    System::Call 'kernel32::GetTickCount()i .r7'
    CreateDirectory "${ZY_APPDATA_DIR}\installer-tmp"
    System::Call 'kernel32::SetCurrentDirectory(t "${ZY_APPDATA_DIR}\installer-tmp")'
    OldInstallDetachRetry_${TOKEN}:
    StrCpy $detachedOldInstallDir ""
    ${If} ${FileExists} "$INSTDIR\*.*"
      System::Call 'kernel32::GetTickCount()i .r4'
      StrCpy $3 "$INSTDIR.old.$4"
      StrCpy $R7 0
      RenameRetry_${TOKEN}:
      System::Call 'kernel32::MoveFileExW(w "$INSTDIR", w "$3", i 0) i .r0 ?e'
      Pop $R8
      ${If} $0 == 0
        IntOp $R7 $R7 + 1
        ${If} $R7 < 10
          Sleep 500
          Goto RenameRetry_${TOKEN}
        ${EndIf}
        !insertmacro CountInstallDirProcesses $R0
        ${If} $R0 > 0
          DetailPrint "[Installer] Detach blocked by $R0 running app processes"
          !insertmacro StopAppProcesses
          MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(ZY_APP_UNCLOSABLE)" /SD IDCANCEL IDRETRY OldInstallDetachRetry_${TOKEN}
        ${Else}
          DetailPrint "[Installer] Detach blocked: install directory is in use by another program (error $R8)"
          MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(ZY_DIR_OCCUPIED)" /SD IDCANCEL IDRETRY OldInstallDetachRetry_${TOKEN}
        ${EndIf}
        StrCpy $3 "result=detach-aborted error=$R8 processes=$R0"
        !insertmacro OpenTimingLogForAppend $8
        FileWrite $8 "phase=old-install-detach-aborted $3$\r$\n"
        FileClose $8
        SetErrorLevel 1
        Quit
      ${EndIf}
      StrCpy $detachedOldInstallDir "$3"
      FileOpen $8 "${ZY_APPDATA_DIR}\old-install-path.txt" w
      FileWriteUTF16LE /BOM $8 "$3"
      FileClose $8
      StrCpy $3 "result=detached path=$3"
    ${Else}
      StrCpy $3 "result=no-previous-install"
    ${EndIf}
    System::Call 'kernel32::GetTickCount()i .r6'
    IntOp $5 $6 - $7
    !insertmacro OpenTimingLogForAppend $8
    FileWrite $8 "phase=old-install-detached elapsed_ms=$5 $3$\r$\n"
    FileClose $8
    ; Ensure $INSTDIR carries an explicit Medium Mandatory Level ((OI)(CI)M)
    ; via native Win32 System::Call before unregistering the old version or
    ; extracting files. Otherwise a Low-IL parent directory propagates Low IL
    ; to extracted EXEs, crashing Electron/V8 with exit code 3.
    CreateDirectory "$INSTDIR"
    Push "$INSTDIR"
    Push "S:(ML;OICI;NW;;;ME)"
    Call ZY_SetMediumIntegrity
    ${If} $0 == "0"
      Push "$INSTDIR"
      Call ZY_VerifyMediumIntegrity
    ${EndIf}
    ${If} $0 != "0"
      DetailPrint "[Installer] Failed to ensure Medium integrity on $INSTDIR: $1"
      ${If} $detachedOldInstallDir != ""
        RMDir "$INSTDIR"
        System::Call 'kernel32::MoveFileExW(w "$detachedOldInstallDir", w "$INSTDIR", i 0) i .r2'
        ${If} $2 != 0
          Delete "${ZY_APPDATA_DIR}\old-install-path.txt"
          StrCpy $detachedOldInstallDir ""
        ${EndIf}
      ${EndIf}
      IfSilent +2
        MessageBox MB_OK|MB_ICONSTOP "$(ZY_LOW_INTEGRITY)$\r$\n$1"
      SetErrorLevel 2
      Quit
    ${EndIf}
    !insertmacro ForgetOldInstallRegistry ${TOKEN}
  ${EndIf}
!macroend
!endif

!define ELEVATED_ACTION_SCRIPT "nsis-elevated-actions.ps1"
!define ELEVATED_ACTION_RESULT "elevated-action-result.txt"

; Safety net for any path where electron-builder still runs the previous
; uninstaller (e.g. it lives in a different install directory).
!macro customUnInstallCheck
  IfErrors 0 +3
    DetailPrint "[Installer] Previous uninstaller could not be launched; continuing with in-place upgrade"
    Return
  ${if} $R0 != 0
    DetailPrint "[Installer] Previous uninstaller exited with code $R0; continuing with in-place upgrade"
    !insertmacro OpenTimingLogForAppend $8
    FileWrite $8 "phase=previous-uninstall-ignored exit=$R0$\r$\n"
    FileClose $8
  ${endIf}
  Return
!macroend

!macro customUnInstallCheckCurrentUser
  !insertmacro customUnInstallCheck
!macroend

!ifndef BUILD_UNINSTALLER

!macro ExtractElevatedActionScript
  SetOutPath "$PLUGINSDIR"
  File /oname=${ELEVATED_ACTION_SCRIPT} "${PROJECT_DIR}\scripts\nsis-elevated-actions.ps1"
!macroend

!macro RunElevatedAction TOKEN ACTION TARGET
  Delete "$PLUGINSDIR\${ELEVATED_ACTION_RESULT}"
  StrCpy $0 "error"
  StrCpy $1 ""
  ClearErrors
  ExecShellWait "runas" "$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" '-NoProfile -NonInteractive -ExecutionPolicy Bypass -File $\"$PLUGINSDIR\${ELEVATED_ACTION_SCRIPT}$\" -Action ${ACTION} -Target $\"${TARGET}$\" -ResultPath $\"$PLUGINSDIR\${ELEVATED_ACTION_RESULT}$\"' SW_HIDE $0
  IfErrors ElevatedActionResult_${TOKEN}
  IfFileExists "$PLUGINSDIR\${ELEVATED_ACTION_RESULT}" 0 ElevatedActionResult_${TOKEN}
    FileOpen $2 "$PLUGINSDIR\${ELEVATED_ACTION_RESULT}" r
    FileRead $2 $1
    FileClose $2
  ElevatedActionResult_${TOKEN}:
!macroend

!macro customHeader
  ManifestDPIAware true
  ; The application and immutable runtime cache are per-user. Elevated helper
  ; processes are used only for the VC++ runtime installer below.
  RequestExecutionLevel user
  ShowInstDetails show
  CRCCheck off
  !insertmacro ZY_LangString ZY_APP_UNCLOSABLE \
    "检测到知远进程仍在运行，且无法自动关闭。$\r$\n$\r$\n可能是以管理员身份运行的。请手动退出知远（右键点击任务栏托盘图标并选择退出），然后点击“重试”。" \
    "偵測到知遠處理程序仍在執行，且無法自動關閉。$\r$\n$\r$\n可能是以系統管理員身分執行的。請手動結束知遠（在工作列通知區域圖示上按一下右鍵並選擇結束），然後按一下「重試」。" \
    "ZhiYuan is still running and could not be closed automatically.$\r$\n$\r$\nIt may have been started with administrator rights. Exit ZhiYuan manually (right-click its system tray icon and choose Exit), then click Retry."
  !insertmacro ZY_LangString ZY_DIR_OCCUPIED \
    "无法更新安装目录，目录正被其他程序占用。$\r$\n$\r$\n未检测到正在运行的知远进程。最常见的原因是文件资源管理器正在浏览该目录：$\r$\n$INSTDIR$\r$\n$\r$\n请关闭占用该目录的窗口或程序，然后点击“重试”。" \
    "無法更新安裝目錄，目錄正被其他程式佔用。$\r$\n$\r$\n未偵測到正在執行的知遠處理程序。最常見的原因是檔案總管正在瀏覽該目錄：$\r$\n$INSTDIR$\r$\n$\r$\n請關閉佔用該目錄的視窗或程式，然後按一下「重試」。" \
    "The installation directory cannot be updated because it is in use by another program.$\r$\n$\r$\nNo running ZhiYuan process was detected. The most common cause is a File Explorer window browsing this directory:$\r$\n$INSTDIR$\r$\n$\r$\nClose the window or program using this directory, then click Retry."
!macroend

; Runs right before MUI_PAGE_INSTFILES starts extraction (after instFilesPre
; has finalized $INSTDIR) for interactive stock-MUI NSIS builds (e.g. xiaoruan).
!macro customPageAfterChangeDir
  !define MUI_PAGE_CUSTOMFUNCTION_SHOW ZYPrepareForInstall
  Function ZYPrepareForInstall
    !insertmacro PrepareExistingInstallForExtraction INTERACTIVE
  FunctionEnd
!macroend
!endif

; The application and its runtime cache are per-user, so the install-mode
; page is skipped unless a per-machine installation actually exists.
!macro customInstallMode
  ${if} $hasPerMachineInstallation != "1"
    StrCpy $isForceCurrentInstall "1"
  ${endIf}
!macroend

!macro ApplyRequestedInstallerLanguage
  Push $0
  Push $1
  ${GetParameters} $0
  ClearErrors
  ${GetOptions} $0 "/LANGUAGE=" $1
  ${IfNot} ${Errors}
    ${If} $1 == "2052"
    ${OrIf} $1 == "1028"
    ${OrIf} $1 == "1033"
      StrCpy $LANGUAGE $1
    ${Else}
      SetErrorLevel 87
      Quit
    ${EndIf}
  ${EndIf}
  ClearErrors
  Pop $1
  Pop $0
!macroend

!macro customInit
  !insertmacro ApplyRequestedInstallerLanguage
  !insertmacro StageInstallSafetyScripts
  SetDetailsPrint textonly
  CreateDirectory "${ZY_APPDATA_DIR}"
  ClearErrors
  FileOpen $2 "${ZY_APPDATA_DIR}\.write-probe" w
  IfErrors LowIntegrityDetected
  FileClose $2
  Delete "${ZY_APPDATA_DIR}\.write-probe"
  Call ZY_CheckProcessIntegrity
  ${If} $0 != "0"
    DetailPrint "[Installer] Process integrity check failed: $1"
    Goto LowIntegrityDetected
  ${EndIf}
  Goto LowIntegrityProbeDone
  LowIntegrityDetected:
    IfSilent +2
      MessageBox MB_OK|MB_ICONSTOP "$(ZY_LOW_INTEGRITY)"
    SetErrorLevel 2
    Quit
  LowIntegrityProbeDone:
  SetOutPath "$PLUGINSDIR"
  File /oname=migrate-user-skills.ps1 "${PROJECT_DIR}\scripts\installer\migrate-user-skills.ps1"
  System::Call 'kernel32::GetTickCount()i .r9'
  FileOpen $8 "${ZY_APPDATA_DIR}\install-start-tick.txt" w
  FileWrite $8 "$9"
  FileClose $8
  StrCpy $5 "interactive"
  ${If} ${Silent}
    StrCpy $5 "silent"
  ${EndIf}
  !insertmacro OpenTimingLogForAppend $8
  FileWrite $8 "phase=run-start tick_ms=$9 mode=$5 instdir=$INSTDIR$\r$\n"
  FileClose $8

  ${If} ${Silent}
    !insertmacro PrepareExistingInstallForExtraction SILENT
  ${EndIf}
!macroend

!macro StageOfflineComponentMetadata KEY
  SetOutPath "$PLUGINSDIR"
  File /oname=component-${KEY}.version "${PROJECT_DIR}\build-tar\windows-components\${KEY}.version"
  File /oname=component-${KEY}.sha256 "${PROJECT_DIR}\build-tar\windows-components\${KEY}.sha256"
  File /oname=component-${KEY}.sentinel-sha256 "${PROJECT_DIR}\build-tar\windows-components\${KEY}.sentinel-sha256"
!macroend

!macro QueueOfflineComponent TOKEN KEY LABEL
  DetailPrint "[Installer] Checking ${LABEL}"
  System::Call 'kernel32::GetTickCount()i .r7'
  IfFileExists "$PLUGINSDIR\component-${KEY}.cache-valid" ComponentCacheHit_${TOKEN} ComponentCacheMiss_${TOKEN}
  ComponentCacheHit_${TOKEN}:
    DetailPrint "[Installer] Reusing ${LABEL}"
    !insertmacro OpenTimingLogForAppend $2
    FileWrite $2 "phase=component-cache-hit component=${KEY}$\r$\n"
    FileClose $2
    Goto ComponentQueued_${TOKEN}

  ComponentCacheMiss_${TOKEN}:
    DetailPrint "[Installer] Expanding ${LABEL}"
    !insertmacro OpenTimingLogForAppend $2
    FileWrite $2 "phase=component-cache-miss component=${KEY}$\r$\n"
    FileClose $2
    SetOutPath "$PLUGINSDIR"
    SetCompress off
    File /oname=component-${KEY}.7z "${PROJECT_DIR}\build-tar\windows-components\${KEY}.7z"
    SetCompress auto
  ComponentQueued_${TOKEN}:
!macroend

!macro RecordOfflineComponentReady KEY
  FileOpen $2 "$PLUGINSDIR\component-${KEY}.version" r
  IfErrors OfflineComponentInstallFailed
  FileRead $2 $R1
  FileClose $2
  StrCpy $R1 $R1 64
  !insertmacro OpenTimingLogForAppend $2
  FileWrite $2 "phase=component-ready component=${KEY} content_id=$R1 validation=batch$\r$\n"
  FileClose $2
!macroend

!macro customInstall
  WriteRegStr SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY}" "InstallLocation" "$INSTDIR"
  CreateDirectory "${ZY_APPDATA_DIR}"
  CreateDirectory "${ZY_RUNTIME_DIR}"
  FileOpen $2 "${ZY_APPDATA_DIR}\install-start-tick.txt" r
  IfErrors CustomInstallStartMarked
  FileRead $2 $R5
  FileClose $2
  System::Call 'kernel32::GetTickCount()i .r6'
  IntOp $R6 $6 - $R5
  !insertmacro OpenTimingLogForAppend $2
  FileWrite $2 "phase=custom-install-start app_files_ms=$R6$\r$\n"
  FileClose $2
  CustomInstallStartMarked:
  ; Enforce Medium Mandatory Level on the install root, runtime root, and
  ; extracted executables via native Win32 System::Call (zero PowerShell /
  ; Add-Type / %TEMP% writes), then read back the mandatory label RID to
  ; guarantee no Low-IL binary can ever ship as a successful install.
  DetailPrint "[Installer] Ensuring Medium integrity level on installed files"
  Push "$INSTDIR"
  Push "S:(ML;OICI;NW;;;ME)"
  Call ZY_SetMediumIntegrity
  ${If} $0 == "0"
    Push "$INSTDIR"
    Call ZY_VerifyMediumIntegrity
  ${EndIf}
  ${If} $0 != "0"
    StrCpy $R9 "$(ZY_INTEGRITY_VERIFY_FAILED) $1"
    Goto OfflineComponentInstallFailed
  ${EndIf}
  Push "${ZY_RUNTIME_DIR}"
  Push "S:(ML;OICI;NW;;;ME)"
  Call ZY_SetMediumIntegrity
  ${If} $0 == "0"
    Push "${ZY_RUNTIME_DIR}"
    Call ZY_VerifyMediumIntegrity
  ${EndIf}
  ${If} $0 != "0"
    StrCpy $R9 "$(ZY_INTEGRITY_VERIFY_FAILED) $1"
    Goto OfflineComponentInstallFailed
  ${EndIf}
  Push "$INSTDIR\${PRODUCT_FILENAME}.exe"
  Push "S:(ML;;NW;;;ME)"
  Call ZY_SetMediumIntegrity
  ${If} $0 == "0"
    Push "$INSTDIR\${PRODUCT_FILENAME}.exe"
    Call ZY_VerifyMediumIntegrity
  ${EndIf}
  ${If} $0 != "0"
    StrCpy $R9 "$(ZY_INTEGRITY_VERIFY_FAILED) $1"
    Goto OfflineComponentInstallFailed
  ${EndIf}
  ${If} ${FileExists} "$INSTDIR\Uninstall ${PRODUCT_FILENAME}.exe"
    Push "$INSTDIR\Uninstall ${PRODUCT_FILENAME}.exe"
    Push "S:(ML;;NW;;;ME)"
    Call ZY_SetMediumIntegrity
    ${If} $0 == "0"
      Push "$INSTDIR\Uninstall ${PRODUCT_FILENAME}.exe"
      Call ZY_VerifyMediumIntegrity
    ${EndIf}
    ${If} $0 != "0"
      StrCpy $R9 "$(ZY_INTEGRITY_VERIFY_FAILED) $1"
      Goto OfflineComponentInstallFailed
    ${EndIf}
  ${EndIf}
  SetOutPath "$PLUGINSDIR"
  !insertmacro ExtractElevatedActionScript
  File /oname=7za.exe "${PROJECT_DIR}\node_modules\7zip-bin\win\x64\7za.exe"
  File /oname=7za.sha256 "${PROJECT_DIR}\build-tar\windows-components\7za.sha256"
  File /oname=component-manifest.json "${PROJECT_DIR}\build-tar\windows-components\manifest.json"
  File /oname=recover-component-switch.ps1 "${PROJECT_DIR}\scripts\installer\recover-component-switch.ps1"
  File /oname=validate-offline-components.ps1 "${PROJECT_DIR}\scripts\installer\validate-offline-components.ps1"
  File /oname=activate-components.ps1 "${PROJECT_DIR}\scripts\installer\activate-components.ps1"
  File /oname=link-runtime-junctions.ps1 "${PROJECT_DIR}\scripts\installer\link-runtime-junctions.ps1"
  File /oname=cleanup-after-install.ps1 "${PROJECT_DIR}\scripts\installer\cleanup-after-install.ps1"
  File /oname=uninstall-cleanup.ps1 "${PROJECT_DIR}\scripts\installer\uninstall-cleanup.ps1"
  File /oname=component-targets.json "${PROJECT_DIR}\build-tar\windows-components\nsis-targets.json"
  nsExec::ExecToStack 'powershell -NoProfile -NonInteractive -Command "(Get-FileHash -LiteralPath \"$PLUGINSDIR\7za.exe\" -Algorithm SHA256).Hash.ToLowerInvariant()"'
  Pop $0
  Pop $1
  StrCmp $0 "0" 0 OfflineComponentInstallFailed
  FileOpen $2 "$PLUGINSDIR\7za.sha256" r
  IfErrors OfflineComponentInstallFailed
  FileRead $2 $R7
  FileClose $2
  StrCpy $R7 $R7 64
  StrCpy $1 $1 64
  StrCmp $1 $R7 0 OfflineComponentInstallFailed
  ; Keep the journal in the persistent cache: $PLUGINSDIR is deleted after a forced quit.
  nsExec::ExecToStack 'powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\recover-component-switch.ps1" -RuntimeRoot "${ZY_RUNTIME_DIR}"'
  Pop $0
  Pop $1
  StrCmp $0 "0" 0 OfflineComponentInstallFailed

  !insertmacro StageEditionComponents

  nsExec::ExecToStack 'powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\validate-offline-components.ps1" -Mode cache -PluginDir "$PLUGINSDIR" -RuntimeRoot "${ZY_RUNTIME_DIR}" -ComponentTargetsPath "$PLUGINSDIR\component-targets.json" -SevenZipPath "$PLUGINSDIR\7za.exe" -TimingLogPath "${ZY_APPDATA_DIR}\install-timing.log"'
  Pop $0
  Pop $1
  StrCmp $0 "0" ComponentCacheValidated
    StrCpy $R9 "安装包缺少有效离线组件校验信息：$1"
    Goto OfflineComponentInstallFailed
  ComponentCacheValidated:

  !insertmacro QueueEditionComponents

  DetailPrint "[Installer] Validating and expanding offline components"
  nsExec::ExecToStack 'powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\validate-offline-components.ps1" -Mode expand -PluginDir "$PLUGINSDIR" -RuntimeRoot "${ZY_RUNTIME_DIR}" -ComponentTargetsPath "$PLUGINSDIR\component-targets.json" -SevenZipPath "$PLUGINSDIR\7za.exe" -TimingLogPath "${ZY_APPDATA_DIR}\install-timing.log"'
  Pop $0
  Pop $1
  StrCmp $0 "0" ComponentBatchExpanded
  StrCmp $0 "3" ComponentBatchArchiveUnsafe
  StrCmp $0 "4" ComponentBatchExtractFailed
  StrCmp $0 "5" ComponentBatchVerificationFailed
    StrCpy $R9 "离线组件批处理失败：$1"
    Goto OfflineComponentInstallFailed

  ComponentBatchArchiveUnsafe:
    StrCpy $R9 "离线组件归档包含不安全路径或链接元数据。"
    Goto OfflineComponentInstallFailed
  ComponentBatchExtractFailed:
    StrCpy $R9 "离线组件展开失败：$1。请检查磁盘空间或安全软件后重试。"
    Goto OfflineComponentInstallFailed
  ComponentBatchVerificationFailed:
    StrCpy $R9 "离线组件健康检查失败，哨兵文件缺失或校验不匹配。"
    Goto OfflineComponentInstallFailed
  ComponentBatchExpanded:

  !insertmacro RecordEditionComponents

  DetailPrint "[Installer] Activating offline components"
  nsExec::ExecToStack 'powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\activate-components.ps1" -PluginDir "$PLUGINSDIR" -RuntimeRoot "${ZY_RUNTIME_DIR}" -ManifestPath "$PLUGINSDIR\component-manifest.json" -TargetsPath "$PLUGINSDIR\component-targets.json" -StatePath "${ZY_RUNTIME_DIR}\component-switch-state.txt"'
  Pop $0
  Pop $1
  StrCmp $0 "0" ComponentPointersReady
    StrCpy $R9 "离线组件切换失败：$1"
    Goto OfflineComponentInstallFailed
  ComponentPointersReady:

  DetailPrint "[Installer] Connecting bundled runtimes"
  SetOutPath "$INSTDIR"
  nsExec::ExecToStack 'powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\link-runtime-junctions.ps1" -ResourceRoot "$INSTDIR\resources" -RuntimeRoot "${ZY_RUNTIME_DIR}" -ManifestPath "$PLUGINSDIR\component-manifest.json"'
  Pop $0
  Pop $1
  StrCmp $0 "0" RuntimeLinksReady
    !insertmacro OpenTimingLogForAppend $2
    FileWrite $2 "phase=runtime-link-failed exit=$0 output=$1$\r$\n"
    FileClose $2
    StrCpy $R9 "离线运行环境连接失败：$1"
    Goto OfflineComponentInstallFailed
  RuntimeLinksReady:

  DetailPrint "[Installer] Verifying bundled runtimes"
  IfFileExists "$INSTDIR\resources\python-win\python.exe" 0 InstalledRuntimeVerificationFailed
  IfFileExists "$INSTDIR\resources\uv-win\uv.exe" 0 InstalledRuntimeVerificationFailed
  IfFileExists "$INSTDIR\resources\channel-runtime\cc-connect-sidecar.exe" 0 InstalledRuntimeVerificationFailed
  Goto OfflineComponentsReady
  InstalledRuntimeVerificationFailed:
    StrCpy $R9 "离线运行环境连接校验失败。请重新运行安装器。"
    Goto OfflineComponentInstallFailed

  OfflineComponentInstallFailed:
    nsExec::ExecToLog 'powershell -NoProfile -NonInteractive -Command "\
      $$runtimeRoot = \"${ZY_RUNTIME_DIR}\";\
      $$statePath = Join-Path $$runtimeRoot \"component-switch-state.txt\";\
      if (Test-Path -LiteralPath $$statePath) {\
        $$states = @(Get-Content -LiteralPath $$statePath | Where-Object { $$_ -match \"^[^=|]+\\|(?:True|False)\\z\" });\
        [array]::Reverse($$states);\
        foreach ($$state in $$states) {\
          $$parts = $$state.Split(\"|\");\
          $$root = Join-Path $$runtimeRoot $$parts[0];\
          $$current = Join-Path $$root \"current\";\
          $$previous = Join-Path $$root \"current.previous\";\
          if ($$parts[1] -eq \"True\") {\
            if (Test-Path -LiteralPath $$previous) {\
              if (Test-Path -LiteralPath $$current) { [IO.Directory]::Delete($$current) };\
              Rename-Item -LiteralPath $$previous -NewName \"current\"\
            }\
          } elseif (Test-Path -LiteralPath $$current) {\
            [IO.Directory]::Delete($$current)\
          }\
        }\
      }"'
    Pop $0
    StrCpy $R5 "none"
    ${If} $detachedOldInstallDir != ""
      ${If} ${FileExists} "$detachedOldInstallDir\*.*"
        CreateDirectory "${ZY_APPDATA_DIR}\installer-tmp"
        SetOutPath "${ZY_APPDATA_DIR}\installer-tmp"
        System::Call 'kernel32::SetEnvironmentVariableW(w "ZY_ROLLBACK_INSTDIR", w "$INSTDIR")'
        nsExec::ExecToLog 'powershell -NoProfile -NonInteractive -Command "\
          $$d = $$env:ZY_ROLLBACK_INSTDIR;\
          $$b = [string][char]92; $$lp = $$b + $$b + \"?\" + $$b; $$u = $$b + $$b;\
          function lp([string]$$p) { if ($$p.StartsWith($$lp)) { return $$p }; if ($$p.StartsWith($$u)) { return $$lp + \"UNC\" + $$b + $$p.Substring(2) }; return $$lp + $$p };\
          function rm([string]$$p) {\
            $$l = lp $$p;\
            if ([IO.Directory]::Exists($$l)) {\
              if (([IO.File]::GetAttributes($$l) -band [IO.FileAttributes]::ReparsePoint) -ne 0) { [IO.Directory]::Delete($$l); return };\
              foreach ($$c in [IO.Directory]::GetFileSystemEntries($$l)) { rm $$c };\
              [IO.Directory]::Delete($$l); return\
            };\
            if (-not [IO.File]::Exists($$l)) { return };\
            if (([IO.File]::GetAttributes($$l) -band [IO.FileAttributes]::ReparsePoint) -ne 0) { [IO.File]::Delete($$l); return };\
            if (([IO.File]::GetAttributes($$l) -band [IO.FileAttributes]::ReadOnly) -ne 0) { [IO.File]::SetAttributes($$l, [IO.FileAttributes]::Normal) };\
            [IO.File]::Delete($$l)\
          };\
          if ($$d -and [IO.Directory]::Exists($$d)) { rm $$d }"'
        Pop $0
        System::Call 'kernel32::SetEnvironmentVariableW(w "ZY_ROLLBACK_INSTDIR", i 0)'
        StrCpy $R7 0
        RestoreDetachedInstallRetry:
        System::Call 'kernel32::MoveFileExW(w "$detachedOldInstallDir", w "$INSTDIR", i 0) i .r0 ?e'
        Pop $R8
        ${If} $0 == 0
          IntOp $R7 $R7 + 1
          ${If} $R7 < 5
            Sleep 300
            Goto RestoreDetachedInstallRetry
          ${EndIf}
          StrCpy $R5 "failed(error=$R8)"
        ${Else}
          Delete "${ZY_APPDATA_DIR}\old-install-path.txt"
          StrCpy $detachedOldInstallDir ""
          StrCpy $R5 "restored"
        ${EndIf}
      ${EndIf}
    ${EndIf}
    !insertmacro OpenTimingLogForAppend $2
    FileWrite $2 "phase=component-set-rollback reason=$R9 restore=$R5$\r$\n"
    FileClose $2
    IfSilent OfflineComponentInstallFailedSilent 0
      MessageBox MB_OK|MB_ICONSTOP "$R9"
    OfflineComponentInstallFailedSilent:
    SetErrorLevel 1
    Abort

  OfflineComponentsReady:

  DetailPrint "[Installer] Checking Microsoft Visual C++ Runtime"
  SetRegView 64
  ClearErrors
  ReadRegDWORD $0 HKLM "SOFTWARE\Microsoft\VisualStudio\14.0\VC\Runtimes\x64" "Installed"
  IfErrors InstallVcRuntime
  IntCmp $0 1 VcRuntimeReady InstallVcRuntime InstallVcRuntime
  InstallVcRuntime:
    IfFileExists "$INSTDIR\resources\vc_redist.x64.exe" 0 VcRuntimeReady
    DetailPrint "[Installer] Installing Microsoft Visual C++ Runtime"
    !insertmacro RunElevatedAction INSTALL_VC install-vc-runtime "$INSTDIR\resources\vc_redist.x64.exe"
    StrCmp $0 "0" VcRuntimeReady
    StrCmp $0 "1638" VcRuntimeReady
    StrCmp $0 "3010" VcRuntimeReady
    StrCmp $0 "1223" VcRuntimeReady
      !insertmacro OpenTimingLogForAppend $2
      FileWrite $2 "phase=vc-runtime-install-failed exit=$0 output=$1$\r$\n"
      FileClose $2
      IfSilent +2
        MessageBox MB_OK|MB_ICONEXCLAMATION "Microsoft Visual C++ Runtime 未能自动安装。知远仍会完成安装，但部分本地组件可能暂时不可用。"
  VcRuntimeReady:

  Delete "${ZY_APPDATA_DIR}\pending-local-inference-install"

  DetailPrint "[Installer] Scheduling previous version cleanup"
  DetailPrint "[Installer] Cleaning unused offline component versions"
  System::Call 'kernel32::GetTickCount()i .r7'
  nsExec::ExecToLog 'powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\cleanup-after-install.ps1" -InstallDir "$INSTDIR" -RuntimeRoot "${ZY_RUNTIME_DIR}" -ManifestPath "$PLUGINSDIR\component-manifest.json" -OldInstallPathFile "${ZY_APPDATA_DIR}\old-install-path.txt"'
  Pop $0
  System::Call 'kernel32::GetTickCount()i .r6'
  IntOp $5 $6 - $7
  !insertmacro OpenTimingLogForAppend $2
  FileWrite $2 "phase=component-cleanup-complete elapsed_ms=$5 exit=$0$\r$\n"
  FileClose $2
  Delete "${ZY_RUNTIME_DIR}\component-switch-state.txt"

  FileOpen $2 "${ZY_APPDATA_DIR}\install-start-tick.txt" r
  IfErrors InstallTimingDone
  FileRead $2 $R5
  FileClose $2
  System::Call 'kernel32::GetTickCount()i .r6'
  IntOp $R6 $6 - $R5
  !insertmacro OpenTimingLogForAppend $2
  FileWrite $2 "phase=install-complete total_ms=$R6 component_set=ready$\r$\n"
  FileClose $2
  Delete "${ZY_APPDATA_DIR}\install-start-tick.txt"
  InstallTimingDone:
  DetailPrint "Installation complete"
!macroend

!macro customUnInit
  !insertmacro StageInstallSafetyScripts
  !insertmacro ValidateInstallRoot uninstall
  SetOutPath "$PLUGINSDIR"
  File /oname=uninstall-cleanup.ps1 "${PROJECT_DIR}\scripts\installer\uninstall-cleanup.ps1"
!macroend

!macro customUnInstall
  !insertmacro ValidateInstallRoot uninstall
  !insertmacro StopAppProcesses
  SetOutPath "$TEMP"
  nsExec::ExecToLog 'powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\uninstall-cleanup.ps1" -InstallDir "$INSTDIR" -RuntimeRoot "${ZY_RUNTIME_DIR}"'
  Pop $0

  StrCpy $zyDeleteRealAppData "0"
  ClearErrors
  ${GetParameters} $R0
  ${GetOptions} $R0 "--delete-app-data" $R1
  ${ifNot} ${Errors}
    StrCpy $zyDeleteRealAppData "1"
  ${endif}
  ${if} $zyDeleteRealAppData == "1"
    ${if} $installMode == "all"
      SetShellVarContext current
    ${endif}
    RMDir /r "${ZY_APPDATA_DIR}"
    ${if} $installMode == "all"
      SetShellVarContext all
    ${endif}
  ${endif}

!macroend
