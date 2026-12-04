param(
    [Parameter(Mandatory)][ValidateSet('Install','Remove','RemoveAtRestart','TimedTrial')][string]$Action,
    [guid]$TrialId
)
$ErrorActionPreference = 'Stop'
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = New-Object Security.Principal.WindowsPrincipal($identity)
if (-not [Environment]::Is64BitProcess -or -not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'Use a 64-bit administrator PowerShell on the test PC.'
}
$folder = Join-Path ([Environment]::GetFolderPath('ProgramFiles')) 'EchoBuddy TSF Probe'
$dll = Join-Path $folder 'EchoBuddySpeechProbe.dll'
$exe = Join-Path $folder 'tsf-probe.exe'
$cls = 'HKLM:\SOFTWARE\Classes\CLSID\{3BD4A540-8095-42E4-A607-8463971A41B2}'
$machineTip = 'HKLM:\SOFTWARE\Microsoft\CTF\TIP\{3BD4A540-8095-42E4-A607-8463971A41B2}'
$server = Join-Path $cls 'InprocServer32'
if ((Test-Path -LiteralPath $folder) -and ((Get-Item -LiteralPath $folder).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    throw 'The staging folder is a reparse point.'
}
function Remove-TrialFiles {
    foreach ($file in @($exe,$dll)) {
        if (Test-Path -LiteralPath $file -PathType Leaf) { Remove-Item -LiteralPath $file }
    }
    if ((Test-Path -LiteralPath $folder) -and @(Get-ChildItem -LiteralPath $folder -Force).Count -eq 0) {
        Remove-Item -LiteralPath $folder
    }
}
function Get-PendingTrialOperations {
    (Get-ItemProperty -LiteralPath 'HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager' -Name PendingFileRenameOperations -ErrorAction SilentlyContinue).PendingFileRenameOperations
}
function Remove-AtRestart {
    if ((Test-Path -LiteralPath $cls) -or (Test-Path -LiteralPath $machineTip)) { throw 'Unregister the trial with Remove first.' }
    if (-not (Test-Path -LiteralPath $folder)) { return }
    $files = @(Get-ChildItem -LiteralPath $folder -Force)
    if ($files.Count -eq 0) { Remove-Item -LiteralPath $folder; return }
    if ($files.Count -ne 1 -or $files[0].FullName -ne $dll -or $files[0].PSIsContainer -or
            ($files[0].Attributes -band [IO.FileAttributes]::ReparsePoint) -or
            (Get-FileHash -LiteralPath $dll).Hash -ne (Get-FileHash -LiteralPath (Join-Path $PSScriptRoot 'EchoBuddySpeechProbe.dll')).Hash) {
        throw 'Expected only the unregistered DLL from this trial.'
    }
    if (-not ('EchoBuddyTrialRemoval' -as [type])) {
        Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
public static class EchoBuddyTrialRemoval {
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
    private static extern bool MoveFileExW(string file, IntPtr destination, uint flags);
    public static void DeleteAtRestart(string file) {
        if (!MoveFileExW(file, IntPtr.Zero, 4)) throw new Win32Exception(Marshal.GetLastWin32Error());
    }
}
'@
    }
    $pending = @(Get-PendingTrialOperations)
    foreach ($path in @($dll,$folder)) {
        if ($pending -notcontains ('\??\' + $path)) { [EchoBuddyTrialRemoval]::DeleteAtRestart($path) }
    }
    Write-Output 'Windows will remove the trial DLL and its empty folder at the next restart.'
}
function Install-Trial {
    if (Test-Path -LiteralPath $cls) { throw 'The trial COM class already exists.' }
    $pending = @(Get-PendingTrialOperations)
    if ($pending -contains ('\??\' + $dll) -or $pending -contains ('\??\' + $folder)) { throw 'The previous trial is pending removal at restart.' }
    foreach ($name in @('tsf-probe.exe','EchoBuddySpeechProbe.dll')) {
        if (-not (Test-Path -LiteralPath (Join-Path $PSScriptRoot $name) -PathType Leaf)) { throw "Missing $name" }
    }
    $retained = Test-Path -LiteralPath $folder
    if ($retained) {
        $contents = @(Get-ChildItem -LiteralPath $folder -Force)
        if ($contents.Count -ne 2) { throw 'Unexpected existing trial folder contents.' }
        foreach ($file in $contents) {
            if ($file.Name -notin @('tsf-probe.exe','EchoBuddySpeechProbe.dll') -or
                    ($file.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
                    (Get-FileHash -LiteralPath $file.FullName).Hash -ne (Get-FileHash -LiteralPath (Join-Path $PSScriptRoot $file.Name)).Hash) {
                throw 'Existing files do not match this trial.'
            }
        }
    } else { $null = New-Item -ItemType Directory -Path $folder }
    $createdClass = $false
    try {
        if (-not $retained) {
            Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'tsf-probe.exe') -Destination $exe
            Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'EchoBuddySpeechProbe.dll') -Destination $dll
        }
        $null = New-Item -Path $cls
        $createdClass = $true
        $null = New-Item -Path $server -Value $dll
        $null = New-ItemProperty -LiteralPath $server -Name ThreadingModel -Value Apartment
        & $exe install-profile
        if ($LASTEXITCODE -ne 0) { throw 'Windows did not register the speech profile.' }
    } catch {
        if ($createdClass) {
            if (Test-Path -LiteralPath $server) { Remove-Item -LiteralPath $server }
            Remove-Item -LiteralPath $cls
        }
        if (-not $retained) { Remove-TrialFiles }
        throw
    }
    Write-Output 'Installed disabled. Run tsf-probe.exe enable from an ordinary user terminal for the trial.'
}
function Uninstall-Trial {
    if ((Test-Path -LiteralPath $cls) -and (-not (Test-Path -LiteralPath $server) -or (Get-Item -LiteralPath $server).GetValue('') -ne $dll)) {
        throw 'This COM class does not identify the expected trial DLL.'
    }
    if ((Test-Path -LiteralPath $cls) -or (Test-Path -LiteralPath $machineTip)) {
        if (-not (Test-Path -LiteralPath $exe -PathType Leaf)) { throw 'Missing trial registration tool.' }
        & $exe disable
        & $exe remove-profile
        if ($LASTEXITCODE -ne 0) { throw 'Could not remove the TSF profile. Trial files have been kept.' }
    }
    if (Test-Path -LiteralPath $server) { Remove-Item -LiteralPath $server }
    if (Test-Path -LiteralPath $cls) { Remove-Item -LiteralPath $cls }
    $userTip = 'HKCU:\Software\Microsoft\CTF\TIP\{3BD4A540-8095-42E4-A607-8463971A41B2}'
    $languages = Join-Path $userTip LanguageProfile
    $chinese = Join-Path $languages '0x00000804'
    foreach ($key in @((Join-Path $chinese '{69A01FE0-B09C-467B-AA53-51333EE6ABB1}'), $chinese, $languages, $userTip)) {
        if ((Test-Path -LiteralPath $key) -and (Get-Item -LiteralPath $key).SubKeyCount -eq 0) { Remove-Item -LiteralPath $key }
    }
    Remove-TrialFiles
    Write-Output 'Trial removed.'
}
if ($Action -eq 'Install') { Install-Trial; return }
if ($Action -eq 'Remove') { Uninstall-Trial; return }
if ($Action -eq 'RemoveAtRestart') { Remove-AtRestart; return }
if (-not $TrialId -or $TrialId -eq [guid]::Empty) { throw 'Missing trial ID.' }
$endTrial = [Threading.EventWaitHandle]::OpenExisting("Local\EchoBuddy.TsfProbe.End.$TrialId")
try {
    Install-Trial
    try { [void]$endTrial.WaitOne([TimeSpan]::FromMinutes(15)) }
    finally { Uninstall-Trial }
} finally { $endTrial.Dispose() }
