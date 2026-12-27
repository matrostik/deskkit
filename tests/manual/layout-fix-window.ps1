# Types into a small test window with the real keyboard hook running, and reports whether each fix worked.
# Needs English (US), Hebrew and Ukrainian layouts. Takes the focus for about 30 seconds; do not type meanwhile.
# -From starts at the case with that name.
param([string]$From = '')
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$scripts = Join-Path $PSScriptRoot '..\..\scripts'
$source = 'windows-foreground.cs', 'windows-layout-decider.cs', 'windows-typing-buffer.cs', 'windows-layout-fix.cs' | ForEach-Object { Join-Path $scripts $_ }
Add-Type -Path ($source + (Join-Path $PSScriptRoot 'layout-fix-window.cs')) -ReferencedAssemblies System.Core, System.Drawing, System.Windows.Forms, UIAutomationClient, UIAutomationTypes, WindowsBase
[ForegroundApp]::UseRealPixels()
if ([ForegroundApp]::IsFullscreen()) { Write-Output 'STOP  a full-screen app is in front; close it first'; exit 1 }
$results = [LayoutFixWindow]::RunTests($From)
$results
if (-not $results -or ($results -match '^(FAIL|STOP)')) { exit 1 }
