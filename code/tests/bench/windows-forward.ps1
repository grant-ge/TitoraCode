$ErrorActionPreference = 'Stop'
# Compile only the isolated fixture build into the temporary runner directory.
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:TITORA_RUNNER -ne 'github-hosted') { throw 'Hosted runner only' }
$root = Join-Path $env:RUNNER_TEMP 'route-fixture'
$folder = Join-Path $root 'windows'
New-Item -Type Directory -Path $folder -Force | Out-Null
Copy-Item "dist\tauri-assets\mihomo" $root -Recurse
$vswhere = Join-Path ([Environment]::GetFolderPath('ProgramFilesX86')) 'Microsoft Visual Studio\Installer\vswhere.exe'
$csc = & $vswhere -latest -products '*' -find 'MSBuild\Current\Bin\Roslyn\csc.exe' | Select-Object -First 1
& $csc /nologo /target:winexe /platform:x64 /define:TUN_FIXTURE /r:System.Web.Extensions.dll "/out:$folder\RouteFixture.exe" helper\windows\Route.cs
if ($LASTEXITCODE) { throw 'Fixture compilation failed' }
