param([switch]$FullSuite)

$ErrorActionPreference = "Stop"
$repositoryRoot = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
Push-Location $repositoryRoot
try {
  # Establish actual host capabilities before starting process-lifecycle tests.
  $processRow = Get-CimInstance Win32_Process -Filter "ProcessId = $PID"
  if (-not $processRow.CreationDate) { throw "Windows process identity is unavailable." }
  Resolve-DnsName api.anthropic.com | Out-Null
  $stamp = Get-Date -Format "yyyyMMdd-HHmmss"
  $evidenceRoot = Join-Path $repositoryRoot ".live-verification/host-$stamp"
  New-Item -ItemType Directory -Path $evidenceRoot | Out-Null
  Write-Host "Evidence: $evidenceRoot"
  & node node_modules/typescript/bin/tsc
  if ($LASTEXITCODE -ne 0) { throw "TypeScript build failed." }
  & node --test test/windows-backends.test.mjs test/worktrunk.test.mjs test/orca.test.mjs 2>&1 |
    Tee-Object -FilePath (Join-Path $evidenceRoot "backends.log")
  if ($LASTEXITCODE -ne 0) { throw "Backend verification failed; inspect backends.log." }
  & orca status --json 2>&1 | Tee-Object -FilePath (Join-Path $evidenceRoot "orca-status.json")
  if ($LASTEXITCODE -ne 0) { throw "Orca runtime is unavailable; inspect orca-status.json." }
  if ($FullSuite) {
    & pnpm test 2>&1 | Tee-Object -FilePath (Join-Path $evidenceRoot "full-tests.log")
    if ($LASTEXITCODE -ne 0) { throw "Full suite failed; inspect full-tests.log." }
  }
} finally {
  Pop-Location
}
