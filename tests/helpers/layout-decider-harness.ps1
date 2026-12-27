# Reads test cases as JSON (ASCII only) from standard input and writes the results as JSON.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -ReferencedAssemblies System.Core -Path (Join-Path $PSScriptRoot '..\..\scripts\windows-layout-decider.cs'), (Join-Path $PSScriptRoot '..\..\scripts\windows-typing-buffer.cs'), (Join-Path $PSScriptRoot 'layout-decider-harness.cs')
$results = foreach ($case in ([Console]::In.ReadToEnd() | ConvertFrom-Json)) {
    if ($null -ne $case.events) { [DeciderHarness]::RunModifiers(@($case.keysDown), @($case.events)); continue }
    if ($null -ne $case.actions) { [DeciderHarness]::RunBuffer($case.actions); continue }
    [DeciderHarness]::Run($case.tags, $case.maps, $case.dictionaries, $case.deadKeys, $case.typed, $case.startsTyping, $case.ignored, $case.mark)
}
[Console]::WriteLine((ConvertTo-Json -Compress -InputObject @($results)))
