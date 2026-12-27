# Blocks the left and/or right Windows key with a low-level keyboard hook.
#
# Input lines:   CONFIG <left|right|both> <fullscreen|always>   or   QUIT
# Output lines:  {"type":"state","state":"armed|blocking"}      or   {"type":"error","message":"..."}
#
# Key presses are never stored or reported. The hook belongs to this process, so Windows removes it
# when the process ends, and closing standard input (DeskKit quit or crashed) ends the process.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

try {
    Add-Type -Path (Join-Path $PSScriptRoot 'windows-foreground.cs'), (Join-Path $PSScriptRoot 'windows-key-lock.cs') -ErrorAction Stop
    [WinKeyLock]::Start()
    while ($true) {
        $line = [Console]::ReadLine()
        if ($null -eq $line -or $line.Trim() -eq 'QUIT') { break }
        if ($line.Trim() -cmatch '^CONFIG (left|right|both) (fullscreen|always)$') {
            [WinKeyLock]::Configure($matches[1], $matches[2])
        }
    }
} catch {
    [Console]::WriteLine((@{ type = 'error'; message = $_.Exception.GetBaseException().Message } | ConvertTo-Json -Compress))
    exit 1
}
