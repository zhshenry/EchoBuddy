@echo off
setlocal
for /f "usebackq delims=" %%i in (`"%ProgramFiles(x86)%\Microsoft Visual Studio\Installer\vswhere.exe" -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath`) do set "probeVS=%%i"
if not defined probeVS exit /b 1
call "%probeVS%\VC\Auxiliary\Build\vcvars64.bat" >nul || exit /b 1
set "probeOut=%~dp0..\..\dist-native\tsf-probe"
if not exist "%probeOut%" mkdir "%probeOut%" || exit /b 1
pushd "%probeOut%" || exit /b 1
set "probeFlags=/nologo /std:c++17 /utf-8 /W4 /EHsc /O2 /MT /DUNICODE /D_UNICODE"
cl %probeFlags% /LD "%~dp0service.cpp" /Fe:EchoBuddySpeechProbe.dll /link /NOIMPLIB /EXPORT:DllGetClassObject,PRIVATE /EXPORT:DllCanUnloadNow,PRIVATE user32.lib ole32.lib oleaut32.lib uuid.lib runtimeobject.lib || exit /b 1
cl %probeFlags% "%~dp0probe.cpp" /Fe:tsf-probe.exe /link user32.lib ole32.lib oleaut32.lib uuid.lib /MANIFEST:EMBED /MANIFESTINPUT:"%~dp0fixture.manifest" || exit /b 1
if /i not "%~1"=="chromium" goto done
for /f "delims=" %%v in ('node -p "require('../../node_modules/electron/package.json').version"') do set "probeElectron=%%v"
set "probeHeaders=%USERPROFILE%\.electron-gyp\%probeElectron%"
if not exist "%probeHeaders%\include\node\node_api.h" exit /b 1
cl %probeFlags% /LD /DHOST_BINARY=\"node.exe\" /I"%probeHeaders%\include\node" "%~dp0chromium-host.cpp" "%~dp0..\..\node_modules\node-gyp\src\win_delay_load_hook.cc" /Fe:chromium-host.node /link /NOIMPLIB /DELAYLOAD:node.exe "%probeHeaders%\x64\node.lib" delayimp.lib user32.lib ole32.lib uuid.lib || exit /b 1
:done
popd
