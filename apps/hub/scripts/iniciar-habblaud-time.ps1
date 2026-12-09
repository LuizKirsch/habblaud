<#
.SYNOPSIS
  Inicia/para o Habblaud do time em segundo plano (Windows). Uso: powershell -File iniciar-habblaud-time.ps1 [iniciar|parar|status]
.DESCRIPTION
  Lê %USERPROFILE%\.habblaud-time\config.env (fora do repositório). Nunca imprime o token.
  "parar" encerra só o PID gravado e só se a linha de comando do processo for a deste Habblaud (dist\server\index.js
  do repositório); nunca por nome de processo.
#>
param([ValidateSet("iniciar", "parar", "status")][string]$Acao = "iniciar")
$ErrorActionPreference = "Stop"

$dirConf = if ($env:HABBLAUD_TIME_DIR) { $env:HABBLAUD_TIME_DIR } else { Join-Path $HOME ".habblaud-time" }
$conf = Join-Path $dirConf "config.env"
$pidArq = Join-Path $dirConf "habblaud.pid"
$log = Join-Path $dirConf "habblaud.log"
$logErr = Join-Path $dirConf "habblaud.err.log"   # Start-Process não aceita os dois fluxos no mesmo arquivo

function Falha($msg) { Write-Host "ERRO: $msg" -ForegroundColor Red; exit 1 }

if (-not (Test-Path $conf)) { if ($Acao -eq "iniciar") { Falha "falta $conf (modelo em hub\INICIO-AUTOMATICO.md)" } }

# Lê CHAVE=valor sem executar nada.
$c = @{}
if (Test-Path $conf) {
  foreach ($linha in Get-Content $conf) {
    if ($linha -match '^\s*(#|$)') { continue }
    $i = $linha.IndexOf("=")
    if ($i -lt 1) { continue }
    $c[$linha.Substring(0, $i).Trim()] = $linha.Substring($i + 1).Trim().Trim('"').Trim("'")
  }
}
$repo = if ($c["HABBLAUD_DIR"]) { $c["HABBLAUD_DIR"] } else { (Resolve-Path (Join-Path $PSScriptRoot "..\..\..")).Path }
$entrada = Join-Path $repo "dist\server\index.js"

# O PID só vale se a linha de comando do processo é o node deste Habblaud: o número pode ter sido reaproveitado
# pelo Windows e há vários node na máquina. Sem casar, descarta o PID velho (nunca mata).
function Get-ProcessoHabblaud {
  if (-not (Test-Path $pidArq)) { return $null }
  $id = (Get-Content $pidArq -Raw).Trim()
  if ($id -notmatch '^\d+$') { Remove-Item $pidArq -ErrorAction SilentlyContinue; return $null }
  $w = Get-CimInstance Win32_Process -Filter "ProcessId=$id" -ErrorAction SilentlyContinue
  if ($w -and $w.Name -eq "node.exe" -and $w.CommandLine -and $w.CommandLine.Contains($entrada)) {
    return Get-Process -Id ([int]$id) -ErrorAction SilentlyContinue
  }
  Remove-Item $pidArq -ErrorAction SilentlyContinue
  return $null
}

if ($Acao -eq "parar") {
  $p = Get-ProcessoHabblaud
  if (-not $p) { Write-Host "Não está rodando (ou o PID gravado não é do Habblaud)."; exit 0 }
  Stop-Process -Id $p.Id; Remove-Item $pidArq -ErrorAction SilentlyContinue
  Write-Host "Parado."; exit 0
}
if ($Acao -eq "status") {
  $p = Get-ProcessoHabblaud
  if ($p) { Write-Host "Rodando (PID $($p.Id))."; exit 0 } else { Write-Host "Parado."; exit 1 }
}

foreach ($k in "HABBLAUD_HUB_URL", "HABBLAUD_HUB_TOKEN", "HABBLAUD_HUB_NOME") { if (-not $c[$k]) { Falha "$k vazio em $conf" } }

$porta = if ($c["HABBLAUD_PORT"]) { $c["HABBLAUD_PORT"] } else { "4747" }
if ($porta -notmatch '^\d+$') { Falha "HABBLAUD_PORT inválida" }
$dados = if ($c["HABBLAUD_DATA_DIR"]) { $c["HABBLAUD_DATA_DIR"] } else { Join-Path $dirConf "dados" }

if (Get-ProcessoHabblaud) { Write-Host "Já está rodando."; exit 0 }
$cliente = New-Object System.Net.Sockets.TcpClient
try { $cliente.Connect("127.0.0.1", [int]$porta); $ocupada = $true } catch { $ocupada = $false } finally { $cliente.Close() }
if ($ocupada) { Falha "a porta $porta já está em uso; escolha outra em HABBLAUD_PORT (ex.: 4749)" }
if (-not (Test-Path $entrada)) { Falha "sem dist\server\index.js em $repo; rode 'npm run build' lá" }
if (-not (Get-Command node -ErrorAction SilentlyContinue)) { Falha "node não encontrado no PATH" }
New-Item -ItemType Directory -Force -Path $dados | Out-Null

# Variáveis só para o node filho: definidas aqui para ele herdar e restauradas no finally, para o token não ficar
# no shell de quem chamou (herdado por tudo que abrir depois). Nada vai para a linha de comando.
$novas = @{
  HABBLAUD_PORT = $porta; HABBLAUD_HOST = "127.0.0.1"; HABBLAUD_DATA_DIR = $dados; HABBLAUD_UPDATE_CHECK = "0"
  HABBLAUD_HUB_URL = $c["HABBLAUD_HUB_URL"]; HABBLAUD_HUB_TOKEN = $c["HABBLAUD_HUB_TOKEN"]; HABBLAUD_HUB_NOME = $c["HABBLAUD_HUB_NOME"]
  HABBLAUD_HUB_NIVEL = if ($c["HABBLAUD_HUB_NIVEL"]) { $c["HABBLAUD_HUB_NIVEL"] } else { "discreto" }
}
$antigas = @{}
foreach ($k in $novas.Keys) { $antigas[$k] = [Environment]::GetEnvironmentVariable($k, "Process") }
try {
  foreach ($k in $novas.Keys) { [Environment]::SetEnvironmentVariable($k, $novas[$k], "Process") }
  # Caminho absoluto na linha de comando: é o que o parar/status usam para reconhecer o processo.
  $p = Start-Process -FilePath "node" -ArgumentList "`"$entrada`"" -WorkingDirectory $repo -WindowStyle Hidden `
    -RedirectStandardOutput $log -RedirectStandardError $logErr -PassThru
} finally {
  foreach ($k in $novas.Keys) { [Environment]::SetEnvironmentVariable($k, $antigas[$k], "Process") }
}
Set-Content -Path $pidArq -Value $p.Id
Start-Sleep -Seconds 3
if (-not (Get-ProcessoHabblaud)) { Falha "o processo caiu ao iniciar; veja $log e $logErr" }
Write-Host "Habblaud do time no ar: http://127.0.0.1:$porta (PID $($p.Id)). Log: $log"
