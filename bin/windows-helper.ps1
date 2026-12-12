$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
while ($null -ne ($line = [Console]::ReadLine())) {
    try {
        $inputRequest = $line | ConvertFrom-Json
        if ($inputRequest.operation -eq 'processes') {
            $rows = if ($inputRequest.pid) { Get-CimInstance Win32_Process -Filter "ProcessId = $($inputRequest.pid)" } else { Get-CimInstance Win32_Process }
            $value = @($rows | ForEach-Object { if ($_.CreationDate -and $_.ProcessId -gt 0) { @{ pid=[int]$_.ProcessId; parentPid=[int]$_.ParentProcessId; createdAt=$_.CreationDate.ToUniversalTime().ToString('o') } } })
        } else {
            $value = (& "$PSScriptRoot/windows-context.ps1" -InputRequest $inputRequest) | ConvertFrom-Json
        }
        @{ ok=$true; value=$value } | ConvertTo-Json -Depth 12 -Compress
    } catch {
        @{ ok=$false; error=$_.Exception.Message } | ConvertTo-Json -Compress
    }
}
