# Called by npm run pack on a Windows x64 build host.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$root = Join-Path $PWD 'dist\tauri-assets'
$out = Join-Path $root 'windows'
$cache = Join-Path $root '.archives'
New-Item -Force -ItemType Directory -Path $out,$cache | Out-Null
function Get-PinnedZip($Url, $Hash) {
  $file = Join-Path $cache "$Hash.zip"
  if (!(Test-Path $file)) {
    & curl.exe --retry 3 -fsSL --max-time 180 -o "$file.part" $Url
    if ($LASTEXITCODE) { throw 'Resource download failed' }
    Move-Item "$file.part" $file -Force
  }
  if ((Get-FileHash $file).Hash -ne $Hash) { throw "Invalid digest for $Url" }
  Expand-Archive -Path $file -DestinationPath "$file.dir" -Force
  return "$file.dir"
}
$wv = Get-PinnedZip 'https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/1.0.3650.58/microsoft.web.webview2.1.0.3650.58.nupkg' '911A472128C82AC8BAA0C486C23342CC9DD6E7DC50D754E676726642CA065C60'
$wt = Get-PinnedZip 'https://www.wintun.net/builds/wintun-0.14.1.zip' '07C256185D6EE3652E09FA55C0B673E2624B565E02C4B9091C79CA7D2F24EF51'
Copy-Item "$wt\wintun\bin\amd64\wintun.dll" "$root\mihomo\wintun.dll"
Copy-Item "$wt\wintun\LICENSE.txt" "$root\mihomo\Wintun-LICENSE.txt"
Copy-Item "$wv\build\native\x64\WebView2Loader.dll" $out
Copy-Item "$wv\lib\net462\Microsoft.Web.WebView2.Core.dll","$wv\lib\net462\Microsoft.Web.WebView2.WinForms.dll" $out
Get-ChildItem $wv -Filter "*license*" -File | ForEach-Object { Copy-Item $_.FullName "$out\WebView2-LICENSE.txt" }
Copy-Item 'src-tauri\src\browser\home.html' $out
$vswhere = Join-Path ([Environment]::GetFolderPath('ProgramFilesX86')) 'Microsoft Visual Studio\Installer\vswhere.exe'
$csc = & $vswhere -latest -products '*' -find 'MSBuild\Current\Bin\Roslyn\csc.exe' | Select-Object -First 1
if (!$csc) { throw 'Install Visual Studio Build Tools with Roslyn' }
$common = @('/nologo','/platform:x64','/optimize+','/deterministic','/utf8output','/codepage:65001','/r:System.Web.Extensions.dll')
& $csc @common /target:winexe "/out:$out\TitoraRoute.exe" "$PSScriptRoot\Route.cs"
if ($LASTEXITCODE) { throw 'Route build failed' }
& $csc @common /target:winexe "/out:$out\TitoraBrowser.exe" /r:System.Windows.Forms.dll /r:System.Drawing.dll "/r:$out\Microsoft.Web.WebView2.Core.dll" "/r:$out\Microsoft.Web.WebView2.WinForms.dll" "$PSScriptRoot\Browser.cs"
if ($LASTEXITCODE) { throw 'Browser build failed' }
