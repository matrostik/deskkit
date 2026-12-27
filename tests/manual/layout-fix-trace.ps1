# Runs the layout fix with your own typing and prints, after each word, why it was or was not fixed. Never prints the word.
# Turn off the layout fix in DeskKit first, or both will try to fix the same text. Press Ctrl+C here to stop.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$scripts = Join-Path $PSScriptRoot '..\..\scripts'
$source = 'windows-foreground.cs', 'windows-layout-decider.cs', 'windows-typing-buffer.cs', 'windows-layout-fix.cs' | ForEach-Object { Join-Path $scripts $_ }
Add-Type -Path $source -ReferencedAssemblies System.Core, System.Windows.Forms, UIAutomationClient, UIAutomationTypes, WindowsBase
[LayoutFix]::Trace = $true
[LayoutFix]::Configure($true, $true, 'ctrl-alt-space', @(), @())
Write-Output 'Type a word in the wrong layout in any app, then press Space.'
while ($true) { Start-Sleep -Seconds 1 }
