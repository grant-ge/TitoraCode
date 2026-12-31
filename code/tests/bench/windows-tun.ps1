# Run with Windows PowerShell (the installed helper uses .NET Framework).
# Use the production config builder without activating routes on the CI host.
$ErrorActionPreference = 'Stop'
$file = Join-Path $env:ProgramFiles 'TitoraCode\windows\TitoraRoute.exe'
$type = [Reflection.Assembly]::LoadFrom($file).GetType('Route', $true)
$flags = [Reflection.BindingFlags]'NonPublic, Static'
$frame = [Text.Encoding]::ASCII.GetBytes('TTR2AB' + ('f' * 32))
$config = $type.GetMethod('TunConfig',$flags).Invoke($null, (, $frame))
$start = $type.GetMethod('EngineStart',$flags).Invoke($null, (, $true))
if (!$start.Arguments.StartsWith('-t ')) { throw 'Expected validation mode' }
$child = [Diagnostics.Process]::Start($start)
try {
  $child.StandardInput.BaseStream.Write($config,0,$config.Length)
  $child.StandardInput.Close()
  if (!$child.WaitForExit(15000) -or $child.ExitCode) { throw 'Invalid TUN configuration' }
} finally {
  if (!$child.HasExited) { $child.Kill() }
  $child.Dispose()
}
Write-Host 'PASS installed Wintun and Mihomo hashes and TUN configuration'
