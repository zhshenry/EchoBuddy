!include "x64.nsh"

; Install the speech DLL and its authenticated helper outside the app update tree.
; Each install gets its own folder so a DLL already loaded by another editor can drain safely.
!macro customInit
  StrCpy $INSTDIR "$PROGRAMFILES64\EchoBuddy"
  ${StdUtils.GetParameter} $0 "echo-stage" ""
  ${If} $0 != ""
    SetSilent silent
    Call EchoStage
    Quit
  ${EndIf}
!macroend

!macro customInstall
  !insertmacro InstallEchoSpeech 'Abort "Windows could not install the EchoBuddy speech service."'
!macroend

; Only installation work can require a restart. Sample the flag before deferred
; removal of the previous speech DLL, which may still be loaded by an editor.
!macro RecordEchoReboot
  StrCpy $4 "$INSTDIR\resources\reboot-required.id"
  Delete "$4"
  StrCpy $R4 0
  ${If} ${RebootFlag}
    ; Keep the native installer warning if the app cannot take over.
    StrCpy $R4 1
    ClearErrors
    FileOpen $3 "$4" w
    ${IfNot} ${Errors}
      FileWrite $3 "$0"
      FileClose $3
      ${IfNot} ${Errors}
        ; Windows removes this installation's marker at the next boot.
        System::Call 'kernel32::MoveFileExW(w r4, p 0, i 4)i.r3'
        ${If} $3 != 0
          StrCpy $R4 0
        ${EndIf}
      ${EndIf}
      ${If} $R4 == 1
        Delete "$4"
      ${EndIf}
    ${EndIf}
  ${EndIf}
  ClearErrors
!macroend

!macro InstallEchoSpeech failure
  SetRegView 64
  ReadRegStr $R7 HKLM "SOFTWARE\Classes\CLSID\{D49EA415-EBD5-47BA-AE3A-AE59D73FCA46}\InprocServer32" ""
  System::Call 'ole32::CoCreateGuid(g .r0)i.r1'
  ${If} $1 != 0
    ${failure}
  ${EndIf}
  StrCpy $2 "$COMMONFILES64\EchoBuddy Speech\$0"
  SetOutPath "$2"
  File "/oname=echo-input.exe" "${PROJECT_DIR}\dist-native\echo-input.exe"
  File "/oname=echo-speech.dll" "${PROJECT_DIR}\dist-native\echo-speech.dll"
  SetOutPath "$INSTDIR"
  ClearErrors
  FileOpen $3 "$INSTDIR\resources\speech-service.id" w
  IfErrors speech_install_failed
  FileWrite $3 "$0"
  FileClose $3
  IfErrors speech_install_failed
  ${DisableX64FSRedirection}
  StrCpy $1 -1
  ExecWait '"$SYSDIR\regsvr32.exe" /s "$2\echo-speech.dll"' $1
  ${EnableX64FSRedirection}
  ${If} $1 != 0
    Goto speech_install_failed
  ${EndIf}
  !insertmacro RecordEchoReboot
  ${GetParent} "$R7" $R6
  ${GetFileName} "$R6" $R5
  StrCpy $5 "$R5"
  System::Call 'ole32::CLSIDFromString(w r5, g .r4)i.r3'
  ${If} $3 == 0
  ${AndIf} "$R7" == "$COMMONFILES64\EchoBuddy Speech\$4\echo-speech.dll"
  ${AndIf} "$R6" != "$2"
    Delete /REBOOTOK "$R6\echo-speech.dll"
    Delete /REBOOTOK "$R6\echo-input.exe"
    RMDir /REBOOTOK "$R6"
  ${EndIf}
  Goto speech_install_ready
  speech_install_failed:
    Delete "$INSTDIR\resources\speech-service.id"
    Delete /REBOOTOK "$2\echo-speech.dll"
    Delete /REBOOTOK "$2\echo-input.exe"
    RMDir /REBOOTOK "$2"
    SetErrorLevel 1
  ${failure}
  speech_install_ready:
  ; Never offer a system restart just for deferred cleanup.
  ${If} $R4 == 0
    SetRebootFlag false
  ${EndIf}
!macroend

!macro customUnInstall
  ${If} ${isUpdated}
    Goto speech_remove_done
  ${EndIf}
  ClearErrors
  FileOpen $3 "$INSTDIR\resources\speech-service.id" r
  IfErrors speech_remove_done
  FileRead $3 $0 40
  FileClose $3
  ; Round-trip the GUID before using a marker as a directory name.
  System::Call 'ole32::CLSIDFromString(w r0, g .r1)i.r2'
  ${If} $2 != 0
  ${OrIf} $1 != $0
    Goto speech_remove_done
  ${EndIf}
  StrCpy $2 "$COMMONFILES64\EchoBuddy Speech\$1"
  ${If} ${FileExists} "$2\echo-speech.dll"
    ${DisableX64FSRedirection}
    StrCpy $1 -1
    ExecWait '"$SYSDIR\regsvr32.exe" /s /u "$2\echo-speech.dll"' $1
    ${EnableX64FSRedirection}
    ${If} $1 != 0
      SetErrorLevel 1
      Abort "Windows could not unregister the EchoBuddy speech service."
    ${EndIf}
  ${EndIf}
  Delete /REBOOTOK "$2\echo-input.exe"
  Delete /REBOOTOK "$2\echo-speech.dll"
  RMDir /REBOOTOK "$2"
  RMDir /REBOOTOK "$COMMONFILES64\EchoBuddy Speech"
  speech_remove_done:
!macroend
