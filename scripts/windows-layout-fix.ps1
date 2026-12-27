# Replaces text typed in the wrong keyboard layout and switches to the right one.
#
# Input lines:   CONFIG {"automatic":true,"pauseFullscreen":true,"hotkey":"ctrl-alt-space|pause",
#                        "excludedLanguages":["he"],"pausedApps":["app.exe"]}   or   QUIT     (ASCII only)
# Output lines:  {"type":"state","state":"active|paused","app":"app.exe","languages":[{"tag":"en","name":"English","hasDictionary":true}]}
#                or   {"type":"error","message":"..."}
#
# Typed keys are kept only in memory, for the last few words, and are never reported. The hook belongs to this process,
# so Windows removes it when the process ends, and closing standard input (DeskKit quit or crashed) ends the process.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

try {
    $sources = 'windows-foreground.cs', 'windows-layout-decider.cs', 'windows-typing-buffer.cs', 'windows-layout-fix.cs' | ForEach-Object { Join-Path $PSScriptRoot $_ }
    Add-Type -Path $sources -ReferencedAssemblies System.Core, System.Windows.Forms, UIAutomationClient, UIAutomationTypes, WindowsBase -ErrorAction Stop
    while ($true) {
        $line = [Console]::ReadLine()
        if ($null -eq $line -or $line.Trim() -eq 'QUIT') { break }
        if ($line -cmatch '^CONFIG (\{.*\})\s*$') {
            $config = $matches[1] | ConvertFrom-Json
            [LayoutFix]::Configure($config.automatic, $config.pauseFullscreen, $config.hotkey, @($config.excludedLanguages), @($config.pausedApps))
        }
    }
} catch {
    [Console]::WriteLine((@{ type = 'error'; message = $_.Exception.GetBaseException().Message } | ConvertTo-Json -Compress))
    exit 1
}
