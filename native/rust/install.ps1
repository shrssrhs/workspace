$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
$env:CARGO_BUILD_JOBS = '2'
if (!(Test-Path 'target\debug\workspace-native.exe') -or $args -notcontains '-UseBuild') {
    cargo build --locked
    if ($LASTEXITCODE) { throw 'Rust build failed.' }
}
$dest = Join-Path $env:LOCALAPPDATA 'WorkspaceNative'
New-Item -ItemType Directory -Force $dest | Out-Null
$exe = Join-Path $dest 'Workspace Native.exe'
Copy-Item 'target\debug\workspace-native.exe' $exe -Force
Copy-Item '..\..\scripts\workspace.ico' $dest -Force
if (Test-Path '..\..\data\windows\node.exe') {
    Copy-Item '..\..\data\windows\node.exe' $dest -Force
}
$shell = New-Object -ComObject WScript.Shell
foreach ($folder in @('Desktop','Programs')) {
    $linkPath = Join-Path ([Environment]::GetFolderPath($folder)) 'Workspace Native.lnk'
    $shortcut = $shell.CreateShortcut($linkPath)
    if ((Test-Path $linkPath) -and $shortcut.TargetPath -ne $exe) { throw "Existing shortcut: $linkPath" }
    $shortcut.TargetPath = $exe
    $shortcut.WorkingDirectory = $dest
    $shortcut.IconLocation = "$dest\workspace.ico,0"
    $shortcut.Save()
    Write-Output $linkPath
}
