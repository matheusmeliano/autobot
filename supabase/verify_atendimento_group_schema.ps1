$ErrorActionPreference = "Stop"

$workspaceRoot = "c:\Users\matheus.silva\Downloads\Projetos\AutoBot"
$envPath = Join-Path $workspaceRoot ".env"
$fixMigrationPath = Join-Path $workspaceRoot "supabase\migrations\20261116120000_finalize_atendimento_group_schema.sql"

if (-not (Test-Path $envPath)) {
  throw "Arquivo .env nao encontrado em $envPath"
}

$envContent = Get-Content -Raw $envPath
$supabaseUrl = ([regex]::Match($envContent, "(?m)^VITE_SUPABASE_URL=(.+)$").Groups[1].Value).Trim()
$serviceRoleKey = ([regex]::Match($envContent, "(?m)^SUPABASE_SERVICE_ROLE_KEY=(.+)$").Groups[1].Value).Trim()

if ([string]::IsNullOrWhiteSpace($supabaseUrl) -or [string]::IsNullOrWhiteSpace($serviceRoleKey)) {
  throw "VITE_SUPABASE_URL ou SUPABASE_SERVICE_ROLE_KEY nao encontrados no .env"
}

$headers = @{
  apikey        = $serviceRoleKey
  Authorization = "Bearer $serviceRoleKey"
}

$openApiHeaders = @{
  apikey        = $serviceRoleKey
  Authorization = "Bearer $serviceRoleKey"
  Accept        = "application/openapi+json"
}

function Invoke-SupabaseProbe {
  param(
    [Parameter(Mandatory = $true)]
    [string]$Name,
    [Parameter(Mandatory = $true)]
    [string]$Url
  )

  try {
    $response = Invoke-WebRequest -Uri $Url -Headers $headers -Method Get -UseBasicParsing
    return [pscustomobject]@{
      Name    = $Name
      Ok      = $true
      Status  = [int]$response.StatusCode
      Message = "OK"
    }
  } catch {
    $status = 0
    $message = $_.Exception.Message

    if ($_.Exception.Response) {
      $status = [int]$_.Exception.Response.StatusCode
      $reader = New-Object System.IO.StreamReader($_.Exception.Response.GetResponseStream())
      $body = $reader.ReadToEnd()
      if (-not [string]::IsNullOrWhiteSpace($body)) {
        $message = $body
      }
    }

    return [pscustomobject]@{
      Name    = $Name
      Ok      = $false
      Status  = $status
      Message = $message
    }
  }
}

function Test-RpcPath {
  param(
    [Parameter(Mandatory = $true)]
    [string]$Name,
    [Parameter(Mandatory = $true)]
    [string]$RpcPath
  )

  try {
    $response = Invoke-RestMethod -Uri "$supabaseUrl/rest/v1/" -Headers $openApiHeaders -Method Get -UseBasicParsing
    $exists = $response.paths.PSObject.Properties.Name -contains $RpcPath
    return [pscustomobject]@{
      Name    = $Name
      Ok      = $exists
      Status  = if ($exists) { 200 } else { 404 }
      Message = if ($exists) { "OK" } else { "RPC ausente no OpenAPI do PostgREST" }
    }
  } catch {
    $message = $_.Exception.Message
    if ($_.ErrorDetails.Message) {
      $message = $_.ErrorDetails.Message
    }

    return [pscustomobject]@{
      Name    = $Name
      Ok      = $false
      Status  = 0
      Message = $message
    }
  }
}

$checks = @(
  Invoke-SupabaseProbe -Name "PostgREST ready" -Url "$supabaseUrl/rest-admin/v1/ready"
  Invoke-SupabaseProbe -Name "Tabela group classes" -Url "$supabaseUrl/rest/v1/atendimento_experimental_group_classes?select=id&limit=1"
  Invoke-SupabaseProbe -Name "Tabela group members" -Url "$supabaseUrl/rest/v1/atendimento_experimental_group_class_members?select=id&limit=1"
  Invoke-SupabaseProbe -Name "Colunas novas em atendimento_leads" -Url "$supabaseUrl/rest/v1/atendimento_leads?select=id,experimental_class_group_class_id,experimental_class_group_status&limit=1"
  Test-RpcPath -Name "RPC legada de atribuicao" -RpcPath "/rpc/assign_atendimento_experimental_group_member"
)

$checks | Format-Table Name, Ok, Status, Message -Wrap -AutoSize

$failedChecks = @($checks | Where-Object { -not $_.Ok })

if ($failedChecks.Count -eq 0) {
  Write-Host ""
  Write-Host "STATUS FINAL: OK"
  Write-Host "O schema remoto de aulas em grupo esta acessivel pela Data API."
  exit 0
}

Write-Host ""
Write-Host "STATUS FINAL: FALHA"
Write-Host "O projeto remoto ainda nao expoe completamente o schema de aulas em grupo."
Write-Host "Migration recomendada: $fixMigrationPath"
Write-Host "Se os objetos ja existirem no banco, execute tambem: NOTIFY pgrst, 'reload schema';"
exit 1
