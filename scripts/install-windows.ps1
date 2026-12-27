$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root
if (!(Test-Path dist/index.html)) { throw 'Run pnpm build first.' }
$node = (Get-Command node.exe).Source
$bin = (New-Item -ItemType Directory -Force data/windows).FullName
$exe = Join-Path $bin 'Workspace.exe'
$icon = Join-Path $PSScriptRoot 'workspace.ico'
$compiler = "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
& $compiler /nologo /target:winexe "/win32icon:$icon" "/out:$exe" /reference:System.Windows.Forms.dll (Join-Path $PSScriptRoot 'Workspace.cs')
if ($LASTEXITCODE) { throw 'Could not compile the Windows launcher.' }
$runtime = Join-Path $bin 'node.exe'
if (!(Test-Path $runtime) -or (Get-Item $runtime).VersionInfo.FileVersion -ne (Get-Item $node).VersionInfo.FileVersion) {
    Copy-Item $node $runtime -Force
}
$shell = New-Object -ComObject WScript.Shell
foreach ($folder in @('Desktop', 'Programs')) {
    foreach ($label in @('Workspace', 'Workspace Phone')) {
        $dest = Join-Path ([Environment]::GetFolderPath($folder)) "$label.lnk"
        $link = $shell.CreateShortcut($dest)
        if ((Test-Path $dest) -and $link.TargetPath -ne $exe) { throw "Shortcut already exists: $dest" }
        $link.TargetPath = $exe
        $link.Arguments = if ($label -eq 'Workspace Phone') { '--phone' } else { '' }
        $link.WorkingDirectory = $root
        $link.IconLocation = "$exe,0"
        $link.Save()
        Write-Output $dest
    }
}
