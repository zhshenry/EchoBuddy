!include "x64.nsh"

; Install the speech DLL and its authenticated helper outside the app update tree.
; Each install gets its own folder so a DLL already loaded by another editor can drain safely.
!macro customInit
  StrCpy $INSTDIR "$PROGRAMFILES64\EchoBuddy"
!macroend

!macro customInstall
  SetRegView 64
  ReadRegStr $R7 HKLM "SOFTWARE\Classes\CLSID\{D49EA415-EBD5-47BA-AE3A-AE59D73FCA46}\InprocServer32" ""
  System::Call 'ole32::CoCreateGuid(g .r0)i.r1'
  ${If} $1 != 0
    Abort "Could not create the EchoBuddy speech installation."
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
    Abort "Windows could not install the EchoBuddy speech service."
  speech_install_ready:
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
