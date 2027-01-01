# Reports and changes the volume of the default output device.
#
# Input lines:   SET <0-100> <connection>   MUTE <true|false> <connection>   or   QUIT
# Output lines:  {"type":"init|change|refused","volume":0-100,"muted":true|false,"connection":<number>}
#
# "init" also has "isDisplay" and "manufacturer" (null if unknown), which describe the connected device.
# "refused" has the volume that stayed after the device did not accept a change.
# "init" is sent each time a device is connected: at the start, after a wake-up and when the default changes.
# Each "init" has a new connection number. A change sent with an older number was meant for another device and is ignored.
# Closing standard input (DeskKit quit or crashed) ends the process.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

Add-Type -ReferencedAssemblies System -Path (Join-Path $PSScriptRoot 'windows-audio-interfaces.cs'), (Join-Path $PSScriptRoot 'windows-audio-listener.cs') -ErrorAction Stop
[OsAudioService]::Start()
while ($true) {
    $line = [Console]::ReadLine()
    if ($null -eq $line) { break }
    $trimmed = $line.Trim()
    if ($trimmed -eq 'QUIT') { break }
    if ($trimmed -match '^SET\s+(\d{1,3})\s+(\d{1,9})$') {
        [OsAudioService]::SetVolume([int]$matches[1], [int]$matches[2])
    } elseif ($trimmed -match '^MUTE\s+(true|false)\s+(\d{1,9})$') {
        [OsAudioService]::SetMute([bool]::Parse($matches[1]), [int]$matches[2])
    }
}
[OsAudioService]::Stop()
