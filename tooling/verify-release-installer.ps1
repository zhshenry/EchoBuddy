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
$expectedSource = $env:RELEASE_SOURCE_COMMIT
if (!$expectedSource) { $expectedSource = $env:GITHUB_SHA }
$setup = Get-Item (Join-Path $folder 'EchoBuddy-Setup-0.3.2-x64.exe')
$release = Get-Content (Join-Path $folder 'release.json') -Raw | ConvertFrom-Json
$asset = $release.assets | Where-Object name -eq 'EchoBuddy-Setup-0.3.2-x64.exe'
Check ($release.tag_name -eq 'v0.3.2' -and !$release.draft -and $release.target_commitish -eq $expectedSource) 'Public candidate release is bound to the frozen source'
Check ((Get-FileHash -Algorithm SHA256 $setup.FullName).Hash.ToLowerInvariant() -eq $asset.digest.Substring(7)) 'Candidate SHA256 matches the uploaded asset'
$feed = Get-Content (Join-Path $folder 'latest.yml') -Raw
$hash = [Convert]::ToBase64String([Convert]::FromHexString((Get-FileHash -Algorithm SHA512 $setup.FullName).Hash))
Check ($feed.Contains($hash) -and $feed.Contains($setup.Length.ToString()) -and $feed.Contains('isAdminRightsRequired: true')) 'The update feed matches the installer and requires elevation'
$previous = (Get-ChildItem "$env:RUNNER_TEMP/previous" -Filter '*.exe').FullName
Check ((Get-FileHash -Algorithm SHA256 $previous).Hash.ToLowerInvariant() -eq 'f3cd9be154b183d8bfafd1a148b16c2fd25e805805ce64f597175c538a7077d4') 'The previous stable installer hash matches v0.3.1'
Run-Setup $previous '/S'
$uninstallKey = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\d35cd355-d5df-5c36-8df5-a7f09a0c61f5'
Check ((Get-ItemPropertyValue "HKLM:\$uninstallKey" DisplayVersion) -eq '0.3.1') 'The previous machine-wide release is installed'
$preferences = Join-Path $env:APPDATA 'echobuddy/qa-preserve-me.txt'
New-Item (Split-Path $preferences) -ItemType Directory -Force | Out-Null
Set-Content $preferences 'my-settings-marker' -NoNewline
$appDir = Join-Path $env:ProgramFiles 'EchoBuddy'
$speechRoot = Join-Path $env:CommonProgramFiles 'EchoBuddy Speech'
$clsid = '{D49EA415-EBD5-47BA-AE3A-AE59D73FCA46}'
$class = "HKLM:\SOFTWARE\Classes\CLSID\$clsid\InprocServer32"
$profiles = "HKLM:\SOFTWARE\Microsoft\CTF\TIP\$clsid\LanguageProfile"
function Check-Installation {
    Check ((Get-ItemPropertyValue "HKLM:\$uninstallKey" DisplayVersion) -eq '0.3.2') 'The new version is installed for all users'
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
& node (Join-Path $env:GITHUB_WORKSPACE 'tooling/verify-installed-engine.cjs') $appDir $folder
Check ($LASTEXITCODE -eq 0) 'Installed native speech runtime and models load successfully'
Run-Setup $setup.FullName '/S'
$second = Check-Installation
Check ($second -ne $first) 'Reinstall selects a separate component directory'
function Stop-TestApp {
    $processes = @(Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'EchoBuddy.exe' -and $_.ExecutablePath -eq (Join-Path $appDir 'EchoBuddy.exe') -and $_.CommandLine -notmatch '--type=' })
    foreach ($process in $processes) {
        $running = Get-Process -Id $process.ProcessId
        & node (Join-Path $env:GITHUB_WORKSPACE 'tooling/verify-installed-ui.mjs') 'quit' $folder
        Check ($LASTEXITCODE -eq 0) 'The test requests the normal tray quit action'
        Check ($running.WaitForExit(8000)) 'Installed app exits normally'
    }
}
Stop-TestApp
foreach ($stage in @('first','second')) {
    Start-Process -FilePath (Join-Path $appDir 'EchoBuddy.exe') -ArgumentList @('--remote-debugging-port=20320', '--inspect=127.0.0.1:20321') -WindowStyle Hidden | Out-Null
    & node (Join-Path $env:GITHUB_WORKSPACE 'tooling/verify-installed-ui.mjs') $stage $folder
    Check ($LASTEXITCODE -eq 0) "Installed UI and BETA preferences ($stage)"
    $saved = Get-Content (Join-Path $env:APPDATA 'EchoBuddy/settings.json') -Raw | ConvertFrom-Json
    Check ($saved.allowPrerelease -eq ($stage -eq 'first')) "BETA preference persisted to disk ($stage)"
    Stop-TestApp
}
Check ((Get-Content $preferences -Raw) -eq 'my-settings-marker') 'The installed app and upgrade preserved user data'
[pscustomobject]@{version='0.3.2';previous='0.3.1';source=$expectedSource;validationSource=$env:GITHUB_SHA;installerSha256=$asset.digest.Substring(7);upgrade=$true;reinstall=$true;com=$true;ui=$true;preserved=$true} | ConvertTo-Json | Set-Content (Join-Path $folder 'installer-proof.json') -Encoding utf8
Run-Setup (Join-Path $appDir 'Uninstall EchoBuddy.exe') ('/S _?=' + $appDir)
Check (!(Test-Path $class) -and !(Test-Path $profiles)) 'Uninstall removes the COM class and the speech profiles'
Check ((Get-Content $preferences -Raw) -eq 'my-settings-marker') 'Uninstall retains per-user data'
