param(
  [string]$ProjectRef = "wancechxapezliwiwlke",
  [string]$DbPassword = "",
  [string]$AccessToken = ""
)

$ErrorActionPreference = "Stop"

$workspaceRoot = "c:\Users\matheus.silva\Downloads\Projetos\AutoBot"
$migrationPath = Join-Path $workspaceRoot "supabase\migrations\20261116120000_finalize_atendimento_group_schema.sql"
$verifyScriptPath = Join-Path $workspaceRoot "supabase\verify_atendimento_group_schema.ps1"

if (-not (Test-Path $migrationPath)) {
  throw "Migration nao encontrada em $migrationPath"
}

$resolvedAccessToken = if ([string]::IsNullOrWhiteSpace($AccessToken)) {
  [string]$env:SUPABASE_ACCESS_TOKEN
} else {
  $AccessToken
}

$resolvedDbPassword = if ([string]::IsNullOrWhiteSpace($DbPassword)) {
  [string]$env:SUPABASE_DB_PASSWORD
} else {
  $DbPassword
}

$pushArgs = @(
  "supabase",
  "db",
  "push",
  "--workdir",
  $workspaceRoot,
  "--remote=$ProjectRef",
  "--include-all",
  "--yes"
)

if (-not [string]::IsNullOrWhiteSpace($resolvedDbPassword)) {
  $pushArgs += @("--password", $resolvedDbPassword)
}

if (-not [string]::IsNullOrWhiteSpace($resolvedAccessToken)) {
  $env:SUPABASE_ACCESS_TOKEN = $resolvedAccessToken
}

Write-Host "Aplicando migrations no projeto Supabase $ProjectRef..."
Write-Host "Migration alvo: $migrationPath"

if ([string]::IsNullOrWhiteSpace($resolvedAccessToken) -and [string]::IsNullOrWhiteSpace($resolvedDbPassword)) {
  throw "Defina SUPABASE_ACCESS_TOKEN ou SUPABASE_DB_PASSWORD para aplicar a migration remotamente."
}

& npx @pushArgs
if ($LASTEXITCODE -ne 0) {
  throw "Falha ao aplicar migrations remotamente."
}

Write-Host ""
Write-Host "Rodando verificacao final do schema remoto..."
& powershell -ExecutionPolicy Bypass -File $verifyScriptPath
exit $LASTEXITCODE
