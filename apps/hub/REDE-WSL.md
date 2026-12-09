# Hub do Habblaud no WSL2 (modo NAT): acesso pela rede local

Situação: o hub roda em Docker Engine dentro de uma distro WSL2 (Windows 11, rede NAT), porta **4800**. Os colegas, no
mesmo Wi-Fi, acessam pelo **IP do Windows**. No modo NAT o WSL tem IP próprio (privado, atrás do Windows), então o
Windows precisa encaminhar a porta 4800 para ele (`portproxy`) e liberar essa porta no firewall.

Nada aqui foi executado por quem escreveu o documento. Os comandos seguem a documentação da Microsoft; onde há dúvida,
está dito.

Fluxo: `colega -> IP-do-Windows:4800 -> (portproxy) -> IP-do-WSL:4800 -> contêiner do hub`.

Pré-requisito: o hub já sobe e responde dentro do WSL (`curl http://localhost:4800/saude` -> `{"ok":true}`).

---

## 1. Descobrir os IPs

**IP do WSL** (dentro da distro):

```sh
hostname -I | awk '{print $1}'
```

Ou, do PowerShell do Windows (troque `Ubuntu` pelo nome da sua distro; veja com `wsl -l -v`):

```powershell
wsl -d Ubuntu hostname -I
```

Se aparecer mais de um IP, o do WSL é o primeiro. O IP `172.x.x.x` do Docker (ponte `docker0`) não serve.

**IP do Windows na rede local** (PowerShell):

```powershell
# Interface da rota padrão (a que sai para o Wi-Fi/roteador)
$idx = (Get-NetRoute -DestinationPrefix 0.0.0.0/0 | Sort-Object RouteMetric | Select-Object -First 1).InterfaceIndex
Get-NetIPAddress -InterfaceIndex $idx -AddressFamily IPv4 | Select-Object IPAddress, PrefixLength
```

Ou simplesmente `ipconfig` e leia "Adaptador de Rede sem Fio Wi-Fi" -> "Endereço IPv4". Este é o IP que vai para os
colegas. Ignore os adaptadores `vEthernet (WSL)`, `vEthernet (Default Switch)` e similares.

**O IP do WSL muda a cada reinício** (ou depois de `wsl --shutdown`). Consequência: o `portproxy` aponta para um IP
velho e para de funcionar. Solução: rodar o script da seção 3 depois de cada reinício. Não há flag de IP fixo para o
WSL em NAT que eu possa garantir; por isso o script, ou o modo `mirrored` (seção 4).

**O IP do Windows também pode mudar** (DHCP do roteador). Se mudar, os colegas precisam do novo endereço. Se o roteador
permitir, reserve o IP do PC por MAC no DHCP do roteador (feito no painel do roteador, varia por modelo).

---

## 2. Portproxy e firewall (PowerShell como Administrador)

Abra "Windows PowerShell" com botão direito -> "Executar como administrador". Substitua os dois IPs.

```powershell
$ipWindows = "192.168.0.10"   # IP do Windows no Wi-Fi (seção 1)
$ipWsl     = "172.24.80.5"    # IP do WSL (seção 1)

# Encaminha ipWindows:4800 -> ipWsl:4800
netsh interface portproxy add v4tov4 listenaddress=$ipWindows listenport=4800 connectaddress=$ipWsl connectport=4800

# Conferir
netsh interface portproxy show v4tov4
```

Pontos de atenção:

- Use o **IP do Windows** em `listenaddress`, não `0.0.0.0`. Assim o encaminhamento atende só a placa de rede local e
  não disputa a porta com o repasse de `localhost` do próprio WSL. (Escolha conservadora; `0.0.0.0` costuma funcionar,
  mas não testei.)
- O `portproxy` depende do serviço "Auxiliar de IP" (`iphlpsvc`). Se ele estiver parado, o encaminhamento não funciona:
  `Get-Service iphlpsvc` (deve estar `Running`).
- O `portproxy` é TCP puro, então serve para HTTP e para WebSocket (`/coletar`) sem configuração extra.

**Firewall**: regra de entrada só para a porta 4800, só no perfil Privado e só para a sub-rede local:

```powershell
New-NetFirewallRule -DisplayName "Habblaud Hub 4800" -Direction Inbound -Action Allow -Protocol TCP -LocalPort 4800 -Profile Private -RemoteAddress LocalSubnet

# Conferir
Get-NetFirewallRule -DisplayName "Habblaud Hub 4800" | Format-List DisplayName, Enabled, Direction, Action, Profile
```

- `-Profile Private`: a regra só vale quando a rede está marcada como Privada (ver seção 5 para trocar o perfil).
- `-RemoteAddress LocalSubnet`: palavra-chave do Windows Firewall que limita à sub-rede do adaptador. Se preferir
  explícito, use o CIDR da sua rede, ex.: `-RemoteAddress 192.168.0.0/24`.

---

## 3. Script idempotente (`hub-wsl-portproxy.ps1`)

Recria o portproxy com o IP atual do WSL e garante a regra de firewall. Pode rodar quantas vezes quiser. Rode como
Administrador, depois de reiniciar o PC/WSL. Ajuste `$distro`.

```powershell
#Requires -RunAsAdministrator
$ErrorActionPreference = "Stop"

$distro = "Ubuntu"   # nome da distro: wsl -l -v
$porta  = 4800
$regra  = "Habblaud Hub $porta"

# IP do WSL (primeiro da lista). O wsl.exe sobe a distro se estiver parada.
$ipWsl = ((wsl -d $distro hostname -I) -split '\s+' | Where-Object { $_ })[0]
if (-not $ipWsl) { throw "Não consegui ler o IP do WSL (distro '$distro')." }

# IP do Windows na interface da rota padrão
$idx = (Get-NetRoute -DestinationPrefix 0.0.0.0/0 | Sort-Object RouteMetric | Select-Object -First 1).InterfaceIndex
$ipWindows = (Get-NetIPAddress -InterfaceIndex $idx -AddressFamily IPv4 | Select-Object -First 1).IPAddress
if (-not $ipWindows) { throw "Não consegui ler o IP do Windows." }

# Portproxy: apaga a entrada antiga (se houver) e recria. delete falha se não existir, por isso o try/catch.
try { netsh interface portproxy delete v4tov4 listenaddress=$ipWindows listenport=$porta | Out-Null } catch {}
netsh interface portproxy add v4tov4 listenaddress=$ipWindows listenport=$porta connectaddress=$ipWsl connectport=$porta
if ($LASTEXITCODE -ne 0) { throw "netsh add falhou." }

# Firewall: recria a regra (mesmos parâmetros da seção 2)
if (Get-NetFirewallRule -DisplayName $regra -ErrorAction SilentlyContinue) { Remove-NetFirewallRule -DisplayName $regra }
New-NetFirewallRule -DisplayName $regra -Direction Inbound -Action Allow -Protocol TCP -LocalPort $porta -Profile Private -RemoteAddress LocalSubnet | Out-Null

Write-Host "Windows $ipWindows`:$porta -> WSL $ipWsl`:$porta"
Write-Host "Colegas usam: http://$ipWindows`:$porta  e  ws://$ipWindows`:$porta"
netsh interface portproxy show v4tov4
```

Limitações do script:

- Se o IP do **Windows** mudou desde a última vez, a entrada com o IP antigo fica sobrando no portproxy. Veja com
  `netsh interface portproxy show v4tov4` e apague com a seção 6.
- Se o PowerShell bloquear a execução de scripts: `powershell -ExecutionPolicy Bypass -File .\hub-wsl-portproxy.ps1`
  (afeta só essa execução).
- Rodar automaticamente no logon (Agendador de Tarefas) é possível, mas não detalho aqui: o WSL precisa estar de pé
  e o Docker dentro dele também.

---

## 4. Alternativa: `networkingMode=mirrored`

No modo espelhado o WSL passa a compartilhar a interface e o IP do Windows. O contêiner publicado em `0.0.0.0:4800`
no WSL fica acessível direto pelo IP do Windows, **sem portproxy e sem depender do IP do WSL**.

Requisitos: Windows 11 22H2 ou superior e WSL recente (`wsl --update`).

Arquivo `C:\Users\<seu-usuario>\.wslconfig` (crie se não existir):

```ini
[wsl2]
networkingMode=mirrored
```

Aplicar: `wsl --shutdown` no PowerShell e abrir a distro de novo. Confira com `hostname -I` dentro do WSL: deve mostrar
o IP do Windows.

Firewall: no modo espelhado, o tráfego de entrada para o WSL passa também pelo **firewall do Hyper-V**, além do
firewall do Windows. A regra da seção 2 continua necessária. Conforme a documentação da Microsoft, pode ser preciso
também liberar o Hyper-V (PowerShell como Administrador):

```powershell
# Libera TODA entrada ao WSL (amplo demais para deixar permanente)
Set-NetFirewallHyperVVMSetting -Name '{40E0AC32-46A5-438A-A0B2-2B479E8F2E90}' -DefaultInboundAction Allow

# Mais restrito: regra só para a 4800 (confirme os parâmetros com Get-Help New-NetFirewallHyperVRule antes de usar)
New-NetFirewallHyperVRule -Name "HabblaudHub4800" -DisplayName "Habblaud Hub 4800" -Direction Inbound -VMCreatorId '{40E0AC32-46A5-438A-A0B2-2B479E8F2E90}' -Protocol TCP -LocalPorts 4800
```

Prefira a regra restrita. Não tenho certeza de que ela cobre todos os casos; se não funcionar, teste a primeira só
para diagnosticar e volte a restringir.

Prós:

- Sem script de reinício, sem portproxy, sem IP do WSL para rastrear.
- O WSL enxerga a rede local do Windows (e `localhost` nos dois sentidos).

Contras:

- Exige Windows 11 22H2+; é recurso mais novo e com mais arestas (VPNs, firewall do Hyper-V, portas em conflito com
  o Windows).
- Muda a rede de **todos** os usos do WSL (Docker, outras ferramentas). Uma porta já ocupada no Windows não pode ser
  usada no WSL, e vice-versa.
- O WSL fica exposto na rede local conforme as regras de firewall, não mais escondido atrás do NAT.

**Reverter**: apague a linha `networkingMode=mirrored` (ou troque por `networkingMode=nat`) no `.wslconfig`, rode
`wsl --shutdown` e volte ao fluxo das seções 2 e 3. Se criou regra no Hyper-V: `Remove-NetFirewallHyperVRule -Name "HabblaudHub4800"`
(ou volte `-DefaultInboundAction` ao valor anterior; consulte-o antes de mudar com `Get-NetFirewallHyperVVMSetting -PolicyStore ActiveStore -Name '{40E0AC32-46A5-438A-A0B2-2B479E8F2E90}'`).

---

## 5. Testar de outro PC e diagnosticar

Do PC do colega (mesmo Wi-Fi), trocando pelo IP do Windows do dono:

```sh
curl http://192.168.0.10:4800/saude        # esperado: {"ok":true}
```

No navegador: `http://192.168.0.10:4800/?token=<HUB_TOKEN>`.

No PowerShell do colega (Windows), teste só a porta: `Test-NetConnection 192.168.0.10 -Port 4800` -> `TcpTestSucceeded : True`.

O WebSocket (`/coletar`) é testado pelo próprio Habblaud do colega (`HABBLAUD_HUB_URL=ws://192.168.0.10:4800`, ver
`LEIA-ME-TIME.md`): o log mostra "Compartilhando com ...". Se `/saude` responde, o WebSocket vai pelo mesmo caminho.

**Checklist, na ordem** (pare no primeiro que falhar):

1. **Hub de pé no WSL?** Dentro do WSL: `curl http://localhost:4800/saude` e `docker ps`. Se falha aqui, o problema é o
   hub, não a rede.
2. **Funciona no próprio Windows?** `curl http://<ip-do-windows>:4800/saude` no Windows. Se falha: portproxy errado ou
   IP do WSL desatualizado (rode o script da seção 3), ou `iphlpsvc` parado.
3. **Porta ocupada no Windows?** `netstat -ano | findstr :4800`. Se outro processo escuta nessa porta/IP, o
   encaminhamento colide. Mude `HUB_PUBLICAR` e a porta no portproxy, ou encerre o processo.
4. **Perfil de rede Público?** `Get-NetConnectionProfile`. Se `NetworkCategory` for `Public`, a regra (só Privado) não
   vale. Para trocar: `Set-NetConnectionProfile -InterfaceAlias "Wi-Fi" -NetworkCategory Private` (como Administrador;
   ajuste o alias). Em Wi-Fi de lugar público, não faça isso: use outra rede.
5. **Regra de firewall ativa?** `Get-NetFirewallRule -DisplayName "Habblaud Hub 4800"`. Teste temporário: desative a
   regra de bloqueio de terceiros só se souber o que faz; não desligue o firewall inteiro.
6. **Antivírus/firewall de terceiros** (Kaspersky, ESET, Norton etc.) têm firewall próprio que ignora a regra do
   Windows. Libere a 4800 lá, ou desative o módulo de firewall para teste.
7. **Isolamento de clientes (AP/client isolation) no Wi-Fi.** Muitos roteadores, redes de convidados e Wi-Fi corporativo
   impedem um cliente de falar com outro. Sintoma: dá ping/porta no Windows do dono a partir dele mesmo, mas nada
   chega de outro dispositivo. Teste com `ping` do PC do colega ao Windows do dono; se nem ping vai, é isolamento ou
   firewall. Solução: desativar a opção no roteador, ou usar rede cabeada/outra rede. Se for Wi-Fi da empresa,
   fale com o TI.
8. **IP errado/sub-redes diferentes?** Os dois devem estar na mesma faixa (ex.: ambos 192.168.0.x). Wi-Fi 2,4 GHz e
   5 GHz do mesmo roteador às vezes caem em redes separadas.
9. **VPN ativa** no PC do dono ou do colega pode desviar o tráfego local. Desligue para testar.

---

## 6. Desfazer tudo (PowerShell como Administrador)

```powershell
# Ver o que existe
netsh interface portproxy show v4tov4

# Remover o encaminhamento (use o IP do Windows que aparece na listagem)
netsh interface portproxy delete v4tov4 listenaddress=192.168.0.10 listenport=4800

# Remover a regra de firewall
Remove-NetFirewallRule -DisplayName "Habblaud Hub 4800"
```

Se houver várias entradas antigas e quiser limpar todas as do portproxy: `netsh interface portproxy reset` (apaga
**todas** as regras de portproxy da máquina, inclusive as de outros usos; confira com `show` antes).

Se usou o modo espelhado: reverta conforme a seção 4 (`.wslconfig` + `wsl --shutdown` + regra do Hyper-V).

Para parar o hub: `docker compose down` dentro de `apps/hub/`.

---

## 7. Avisos

- O tráfego é **HTTP e WebSocket sem TLS**. O `HUB_TOKEN` (na URL e no cookie) e o conteúdo do escritório trafegam
  **em texto puro**. Quem estiver no mesmo Wi-Fi e capturar pacotes consegue ler o token.
- Use só em rede local **de confiança** (casa/escritório), nunca em Wi-Fi público ou de convidados.
- **Não exponha à internet.** Não faça port-forward da 4800 no roteador, não use DMZ, não abra a regra de firewall para
  "Qualquer rede" nem para o perfil Público.
- Trate o token como senha de rede local: gere novo (`openssl rand -hex 24`) se suspeitar de vazamento e reinicie o
  hub (`docker compose up -d` após editar o `.env`).
- Terminou o teste ou o expediente? Desfaça (seção 6) ou pare o hub.
