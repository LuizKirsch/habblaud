#Requires -RunAsAdministrator
<#
.SYNOPSIS
  Cria (ou remove, com -Remover) a tarefa agendada que, ao fazer logon, sobe o WSL e recria o portproxy do hub.
.DESCRIPTION
  A tarefa roda ELEVADA. Por isso ela nunca aponta para o repositório (que o usuário e qualquer processo dele podem
  alterar): o registro copia hub-wsl-portproxy.ps1 para %ProgramData%\HabblaudHub\ (só Administradores/SYSTEM alteram),
  gera ali um executar.ps1 sem parâmetros (valores fixados no registro) e a tarefa aponta para ele.
  Para atualizar a cópia depois de mudar o script no repositório, rode este registro de novo.
.PARAMETER Distro / Porta / IniciarDocker
  Fixados no executar.ps1 gerado (mesmo significado do hub-wsl-portproxy.ps1).
.PARAMETER Remover
  Apaga a tarefa e a pasta %ProgramData%\HabblaudHub. Não desfaz o portproxy nem a regra de firewall (veja apps/hub/INICIO-AUTOMATICO.md).
#>
param(
  [string]$Distro = "",
  [int]$Porta = 4800,
  [switch]$IniciarDocker,
  [switch]$Remover,
  [string]$NomeTarefa = "Habblaud Hub - portproxy"
)
$ErrorActionPreference = "Stop"
$pasta = Join-Path $env:ProgramData "HabblaudHub"

# Recusa junction/link: apagar ou gravar "dentro" dela atingiria outro lugar.
function Confere-SemLink($caminho) {
  $i = Get-Item -LiteralPath $caminho -Force -ErrorAction SilentlyContinue
  if ($i -and ($i.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw "$caminho é um link; recusado. Apague-o à mão e rode de novo." }
}

try {
  if ($Remover) {
    if (Get-ScheduledTask -TaskName $NomeTarefa -ErrorAction SilentlyContinue) {
      Unregister-ScheduledTask -TaskName $NomeTarefa -Confirm:$false
      Write-Host "OK: tarefa '$NomeTarefa' removida."
    } else { Write-Host "Tarefa '$NomeTarefa' não existe; nada a fazer." }
    if (Test-Path -LiteralPath $pasta) {
      Confere-SemLink $pasta
      Remove-Item -LiteralPath $pasta -Recurse -Force
      Write-Host "OK: pasta '$pasta' apagada."
    }
    exit 0
  }

  if ($Porta -lt 1 -or $Porta -gt 65535) { throw "Porta inválida." }
  # Distro vai para um script elevado: só caracteres de nome de distro, nada de aspas ou separadores.
  if ($Distro -and $Distro -notmatch '^[A-Za-z0-9._-]+$') { throw "Distro inválida (use só letras, números, ponto, _ e -)." }

  $origem = Join-Path $PSScriptRoot "hub-wsl-portproxy.ps1"
  if (-not (Test-Path $origem)) { throw "Não achei $origem" }

  # SIDs (independem do idioma do Windows): Administradores, SYSTEM.
  $admins = New-Object Security.Principal.SecurityIdentifier "S-1-5-32-544"
  $system = New-Object Security.Principal.SecurityIdentifier "S-1-5-18"
  $herda = [Security.AccessControl.InheritanceFlags]"ContainerInherit,ObjectInherit"
  $nada = [Security.AccessControl.PropagationFlags]::None
  $permite = [Security.AccessControl.AccessControlType]::Allow

  # A pasta pode ter sido criada antes por um usuário comum (ProgramData permite): retoma o dono, zera a ACL
  # e esvazia, para não herdar arquivo plantado.
  Confere-SemLink $pasta
  if (-not (Test-Path -LiteralPath $pasta)) { New-Item -ItemType Directory -Path $pasta | Out-Null }
  $acl = New-Object Security.AccessControl.DirectorySecurity
  $acl.SetOwner($admins)
  $acl.SetAccessRuleProtection($true, $false)   # sem herança, sem copiar regras herdadas
  $acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($admins, "FullControl", $herda, $nada, $permite)))
  $acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($system, "ReadAndExecute", $herda, $nada, $permite)))
  Set-Acl -LiteralPath $pasta -AclObject $acl
  Get-ChildItem -LiteralPath $pasta -Force | ForEach-Object { Confere-SemLink $_.FullName; Remove-Item -LiteralPath $_.FullName -Recurse -Force }

  # Cópia (herda a ACL da pasta) e conferência por hash.
  $copia = Join-Path $pasta "hub-wsl-portproxy.ps1"
  Copy-Item -LiteralPath $origem -Destination $copia
  if ((Get-FileHash $origem -Algorithm SHA256).Hash -ne (Get-FileHash $copia -Algorithm SHA256).Hash) { throw "A cópia não confere com o original (hash diferente)." }

  # Sem parâmetros: nada passado na linha de comando da tarefa (nem por quem a editar sem ser admin) altera o que roda.
  $distroLit = "'" + $Distro + "'"
  $linhas = @(
    "# Gerado por registrar-tarefa-hub.ps1; não edite (reaplique o registro).",
    "`$parametros = @{ Distro = $distroLit; Porta = $Porta; ManterWsl = `$true; IniciarDocker = [bool]$([int][bool]$IniciarDocker) }",
    "& (Join-Path `$PSScriptRoot 'hub-wsl-portproxy.ps1') @parametros",
    "exit `$LASTEXITCODE"
  )
  $executar = Join-Path $pasta "executar.ps1"
  Set-Content -LiteralPath $executar -Value $linhas -Encoding UTF8
  # Se o repositório veio de download (marca de internet), RemoteSigned bloquearia a cópia.
  Unblock-File -LiteralPath $copia; Unblock-File -LiteralPath $executar
  # Se a conferência acima passou, o arquivo é idêntico ao do repositório no momento do registro.
  Write-Host "Cópia em '$pasta' (SHA256 $((Get-FileHash $copia -Algorithm SHA256).Hash))."

  # RemoteSigned basta: os arquivos são locais e sem marca de internet. Não precisa de Bypass.
  $argumentos = "-NoProfile -ExecutionPolicy RemoteSigned -File `"$executar`""
  $acao = New-ScheduledTaskAction -Execute "powershell.exe" -Argument $argumentos
  # Logon do usuário que está registrando; "Highest" = elevado, sem pedir confirmação a cada logon.
  $gatilho = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
  $principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Highest
  $config = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 10)

  Register-ScheduledTask -TaskName $NomeTarefa -Action $acao -Trigger $gatilho -Principal $principal -Settings $config -Force | Out-Null
  Write-Host "OK: tarefa '$NomeTarefa' criada (roda ao fazer logon). Para testar agora: Start-ScheduledTask -TaskName '$NomeTarefa'"
}
catch {
  Write-Host "ERRO: $($_.Exception.Message)" -ForegroundColor Red
  exit 1
}
