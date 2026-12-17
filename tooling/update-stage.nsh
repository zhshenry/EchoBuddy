; The running app supplies only a random pipe name. Both directories are fixed
; siblings under Program Files. No caller-provided files are run or copied.
Var stagePipe
Var stageOwner
Var stageDir
Var previousDir

!macro VerifyEchoFile name digest
  ${StdUtils.HashFile} $0 "SHA2-256" "$stageDir\${name}"
  StrCmp $0 "${digest}" +2
  Goto discard_stage
!macroend

Function EchoStage
  SetErrorLevel 1
  System::Call 'ole32::CLSIDFromString(w r0, g .r1)i.r2'
  StrCmp $2 0 0 stage_end
  StrCmp $0 $1 0 stage_end
  StrCpy $stageDir "$INSTDIR.stage-$1"
  StrCpy $previousDir "$INSTDIR.previous-$1"
  ; SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION prevents server impersonation.
  System::Call 'kernel32::CreateFileW(w "\\.\pipe\EchoBuddy-stage-$1", i 0xc0000000, i 0, p 0, i 3, i 0x110000, p 0)p.r2'
  StrCmp $2 -1 stage_end
  StrCpy $stagePipe $2
  System::Call 'kernel32::GetNamedPipeServerProcessId(p r2, *i .r3)i.r4'
  StrCmp $4 0 stage_end
  System::Call 'kernel32::OpenProcess(i 0x101000, i 0, i r3)p.r4'
  StrCmp $4 0 stage_end
  StrCpy $stageOwner $4
  System::Call 'kernel32::QueryFullProcessImageNameW(p r4, i 0, w .r5, *i ${NSIS_MAX_STRLEN})i.r6'
  StrCmp $6 0 stage_end
  StrCpy $appExe "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
  StrCmp $5 "$appExe" 0 stage_end
  System::Call 'kernel32::CreateDirectoryW(w "$stageDir", p 0)i.r0'
  StrCmp $0 0 stage_end
  InitPluginsDir
  SetOutPath "$stageDir"
  SetCompress off
  !insertmacro x64_app_files
  !ifdef COMPRESS
    SetCompress "${COMPRESS}"
  !endif
  Nsis7z::Extract "$PLUGINSDIR\app-64.7z"
  !include "${PROJECT_DIR}\release\nsis-template\stage-checks.nsh"
  ClearErrors
  File "/oname=${UNINSTALL_FILENAME}" "${UNINSTALLER_OUT_FILE}"
  !ifdef UNINSTALLER_ICON
    File /oname=uninstallerIcon.ico "${UNINSTALLER_ICON}"
  !endif
  IfErrors discard_stage
  SetOutPath "$PLUGINSDIR"
  Delete "$PLUGINSDIR\app-64.7z"

  ; R = ready. Only an explicit C = commit followed by process exit can activate.
  System::Call 'kernel32::WriteFile(p $stagePipe, *i 82, i 1, *i .r1, p 0)i.r2'
  StrCmp $2 0 discard_stage
  System::Call 'kernel32::ReadFile(p $stagePipe, *i .r0, i 1, *i .r1, p 0)i.r2'
  StrCmp $2 0 discard_stage
  StrCmp $1 1 0 discard_stage
  IntOp $0 $0 & 255
  StrCmp $0 67 0 discard_stage
  System::Call 'kernel32::WriteFile(p $stagePipe, *i 65, i 1, *i .r1, p 0)i.r2'
  StrCmp $2 0 discard_stage
  System::Call 'kernel32::WaitForSingleObject(p $stageOwner, i 60000)i.r0'
  StrCmp $0 0 0 discard_stage

  ; Let the renderer and speech workers release their handles without killing them.
  StrCpy $0 50
  retry_switch:
    ClearErrors
    Rename "$INSTDIR" "$previousDir"
    IfErrors 0 switch_ready
    Sleep 100
    IntOp $0 $0 - 1
    IntCmp $0 0 restart_previous restart_previous retry_switch
  switch_ready:
    ClearErrors
    Rename "$stageDir" "$INSTDIR"
    IfErrors restore_previous
    !insertmacro InstallEchoSpeech "Goto rollback_speech"
    !insertmacro registryAddInstallInfo
    SetErrorLevel 0
    ${StdUtils.ExecShellAsUser} $0 "$appExe" "open" "--updated"
    RMDir /r "$previousDir"
    Return
  rollback_speech:
    SetOutPath "$PLUGINSDIR"
    Rename "$INSTDIR" "$stageDir"
  restore_previous:
    Rename "$previousDir" "$INSTDIR"
  restart_previous:
    ${StdUtils.ExecShellAsUser} $0 "$appExe" "open" ""
  discard_stage:
    SetOutPath "$PLUGINSDIR"
    RMDir /r "$stageDir"
    Sleep 250
    RMDir "$stageDir"
  stage_end:
FunctionEnd
