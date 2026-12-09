#Requires -RunAsAdministrator
<#
.SYNOPSIS
  Encaminha a porta do hub do Windows para o WSL2 (NAT) e garante a regra de firewall. Idempotente.
.DESCRIPTION
  O IP do WSL muda a cada reinício; por isso o portproxy precisa ser recriado. Só altera a regra de
  portproxy e a regra de firewall "Habblaud Hub <porta>"; não mexe em contêiner, .wslconfig nem em outras regras.
.PARAMETER Distro
  Nome da distro (wsl -l -v). Vazio = distro padrão.
.PARAMETER Porta
  Porta publicada pelo hub (HUB_PUBLICAR). Padrão 4800.
.PARAMETER IniciarDocker
  Roda "service docker start" como root na distro (só para quem NÃO usa systemd no WSL; com systemd o Docker já sobe).
.PARAMETER ManterWsl
  Deixa um "sleep infinity" oculto na distro para o WSL não desligar por ociosidade.
#>
param(
  [string]$Distro = "",
  [int]$Porta = 4800,
  [switch]$IniciarDocker,
  [switch]$ManterWsl
)
$ErrorActionPreference = "Stop"
$regra = "Habblaud Hub $Porta"
$argsDistro = @(); if ($Distro) { $argsDistro = @("-d", $Distro) }

try {
  if ($IniciarDocker) { & wsl.exe @argsDistro -u root -- service docker start | Out-Null }
  if ($ManterWsl) { Start-Process -WindowStyle Hidden -FilePath wsl.exe -ArgumentList ($argsDistro + @("--", "sleep", "infinity")) }

  # O wsl.exe sobe a distro se estiver parada; o IP pode demorar alguns segundos, então tenta de novo.
  $ipWsl = $null
  for ($i = 0; $i -lt 15 -and -not $ipWsl; $i++) {
    $ipWsl = ((& wsl.exe @argsDistro hostname -I) -split '\s+' | Where-Object { $_ -match '^\d+\.\d+\.\d+\.\d+$' })[0]
    if (-not $ipWsl) { Start-Sleep -Seconds 2 }
  }
  if (-not $ipWsl) { throw "Não consegui ler o IP do WSL (distro '$Distro'). Confira com: wsl -l -v" }

  # IP do Windows na interface da rota padrão (a que os colegas alcançam).
  $idx = (Get-NetRoute -DestinationPrefix 0.0.0.0/0 | Sort-Object RouteMetric | Select-Object -First 1).InterfaceIndex
  $ipWindows = (Get-NetIPAddress -InterfaceIndex $idx -AddressFamily IPv4 | Select-Object -First 1).IPAddress
  if (-not $ipWindows) { throw "Não consegui ler o IP do Windows (sem rede?)." }

  # delete falha se a entrada não existe; o erro é esperado e ignorado.
  & netsh.exe interface portproxy delete v4tov4 listenaddress=$ipWindows listenport=$Porta 2>&1 | Out-Null
  & netsh.exe interface portproxy add v4tov4 listenaddress=$ipWindows listenport=$Porta connectaddress=$ipWsl connectport=$Porta
  if ($LASTEXITCODE -ne 0) { throw "netsh add falhou (código $LASTEXITCODE). O serviço iphlpsvc está rodando?" }

  # Só rede Privada e só a sub-rede local: o hub não tem TLS.
  if (Get-NetFirewallRule -DisplayName $regra -ErrorAction SilentlyContinue) { Remove-NetFirewallRule -DisplayName $regra }
  New-NetFirewallRule -DisplayName $regra -Direction Inbound -Action Allow -Protocol TCP -LocalPort $Porta -Profile Private -RemoteAddress LocalSubnet | Out-Null

  Write-Host "OK: Windows ${ipWindows}:$Porta -> WSL ${ipWsl}:$Porta"
  Write-Host "Colegas usam: http://${ipWindows}:$Porta  e  ws://${ipWindows}:$Porta"
  & netsh.exe interface portproxy show v4tov4
}
catch {
  Write-Host "ERRO: $($_.Exception.Message)" -ForegroundColor Red
  exit 1
}
