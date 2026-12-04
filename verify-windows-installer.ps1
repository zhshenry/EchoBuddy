$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or $env:RUNNER_OS -ne 'Windows') {
    throw 'Requires a disposable GitHub-hosted Windows runner'
}
function Check($condition, $description) {
    if (!$condition) { throw $description }
    Write-Host "Passed - $description"
}
function Run-Setup($exe, $arguments) {
    $p = Start-Process -FilePath $exe -ArgumentList $arguments -WindowStyle Hidden -Wait -PassThru
    Check ($p.ExitCode -eq 0) "Process exited successfully ($exe)"
}
$folder = Join-Path $env:RUNNER_TEMP 'candidate'
$setup = Get-Item (Join-Path $folder 'EchoBuddy-Setup-0.3.0-x64.exe')
Check ((Get-FileHash -Algorithm SHA256 $setup.FullName).Hash -eq '4e55ce917388983821415cf31c0acca5c66fa5c4996b5ffab582b0257bdc42bf') 'The candidate is the locally verified binary'
$feed = Get-Content (Join-Path $folder 'latest.yml') -Raw
$hash = [Convert]::ToBase64String([Convert]::FromHexString((Get-FileHash -Algorithm SHA512 $setup.FullName).Hash))
Check ($feed.Contains($hash) -and $feed.Contains($setup.Length.ToString()) -and $feed.Contains('isAdminRightsRequired: true')) 'The update feed matches the installer and requires elevation'
$previous = (Get-ChildItem "$env:RUNNER_TEMP/previous" -Filter '*.exe').FullName
Run-Setup $previous '/S /currentuser'
$uninstallKey = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\d35cd355-d5df-5c36-8df5-a7f09a0c61f5'
Check ((Get-ItemPropertyValue "HKCU:\$uninstallKey" DisplayVersion) -eq '0.2.10') 'The previous per-user release is installed'
$preferences = Join-Path $env:APPDATA 'echobuddy/qa-preserve-me.txt'
New-Item (Split-Path $preferences) -ItemType Directory -Force | Out-Null
Set-Content $preferences 'my-settings-marker' -NoNewline
$appDir = Join-Path $env:ProgramFiles 'EchoBuddy'
$speechRoot = Join-Path $env:CommonProgramFiles 'EchoBuddy Speech'
$clsid = '{D49EA415-EBD5-47BA-AE3A-AE59D73FCA46}'
$class = "HKLM:\SOFTWARE\Classes\CLSID\$clsid\InprocServer32"
$profiles = "HKLM:\SOFTWARE\Microsoft\CTF\TIP\$clsid\LanguageProfile"
function Check-Installation {
    Check ((Get-ItemPropertyValue "HKLM:\$uninstallKey" DisplayVersion) -eq '0.3.0') 'The new version is installed for all users'
    $id = (Get-Content (Join-Path $appDir 'resources/speech-service.id') -Raw).Trim()
    Check ($id -eq ([guid]::Parse($id)).ToString('B')) 'The application marker is a canonical GUID'
    $protected = Join-Path $speechRoot $id
    $dll = Join-Path $protected 'echo-speech.dll'
    Check ((Test-Path $dll) -and (Test-Path (Join-Path $protected 'echo-input.exe'))) 'The DLL and its input helper are installed together'
    Check ((Get-Item $class).GetValue('') -eq $dll) '64-bit COM resolves to this exact DLL'
    Check ((Test-Path "$profiles\0x00000804") -and (Test-Path "$profiles\0x00000409")) 'Both language profiles are registered'
    Check ((Get-Content $preferences -Raw) -eq 'my-settings-marker') 'Per-user data is preserved'
    return $protected
}
Run-Setup $setup.FullName '/S'
$first = Check-Installation
$instance = [Activator]::CreateInstance([type]::GetTypeFromCLSID([guid]$clsid))
Check ($null -ne $instance) 'Windows can create the installed COM service'
[void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($instance)
Run-Setup $setup.FullName '/S'
$second = Check-Installation
Check ($second -ne $first) 'Reinstall selects a separate component directory'
Run-Setup (Join-Path $appDir 'Uninstall EchoBuddy.exe') ('/S _?=' + $appDir)
Check (!(Test-Path $class) -and !(Test-Path $profiles)) 'Uninstall removes the COM class and the speech profiles'
Check ((Get-Content $preferences -Raw) -eq 'my-settings-marker') 'Uninstall retains per-user data'
