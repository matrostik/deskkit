# Lists the connected audio devices and changes the default output or microphone.
#
# Input lines:   LIST   SWITCH <request number> <device id>   or   QUIT
# Output lines:  {"type":"state","state":"ready","devices":[{"id","kind":"output|microphone","name","adapter","isDefault"}]}
#                {"type":"switched","request":<number>,"ok":true|false}   or   {"type":"error","message":"..."}
#
# The list is sent at the start, after LIST, and whenever it changes.
# Closing standard input (DeskKit quit or crashed) ends the process.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

try {
    Add-Type -ReferencedAssemblies System -Path (Join-Path $PSScriptRoot 'windows-audio-interfaces.cs'), (Join-Path $PSScriptRoot 'windows-audio-devices.cs') -ErrorAction Stop
    [AudioDeviceService]::Start()
    while ($true) {
        $line = [Console]::ReadLine()
        if ($null -eq $line) { break }
        $trimmed = $line.Trim()
        if ($trimmed -ceq 'QUIT') { break }
        if ($trimmed -ceq 'LIST') {
            [AudioDeviceService]::RequestReport()
        } elseif ($trimmed -cmatch '^SWITCH (\d{1,9}) (\S+)$') {
            [AudioDeviceService]::Switch([int]$matches[1], $matches[2])
        }
    }
} catch {
    [Console]::WriteLine((@{ type = 'error'; message = $_.Exception.GetBaseException().Message } | ConvertTo-Json -Compress))
    exit 1
}
