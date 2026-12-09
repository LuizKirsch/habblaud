# Início automático do Habblaud Hub e do Habblaud do time

Nada aqui roda sozinho: são scripts e passos para você executar. Os `.ps1` e o fluxo de logon **não foram executados**
pelo autor (só relidos; o `.sh` passou em `bash -n`); teste como descrito em cada seção.

Scripts em `apps/hub/scripts/`:

| Arquivo | Quem usa | Para quê |
|---|---|---|
| `hub-wsl-portproxy.ps1` | dono | recria o portproxy com o IP atual do WSL e a regra de firewall |
| `registrar-tarefa-hub.ps1` | dono | copia o script acima para `%ProgramData%\HabblaudHub\` (protegida) e cria a tarefa de logon apontando para a cópia |
| `iniciar-habblaud-time.sh` | colega (Linux/WSL/macOS) | inicia/para o Habblaud do time |
| `iniciar-habblaud-time.ps1` | colega (Windows) | idem |

---

## Parte 1: dono (hub no Windows + WSL2 NAT)

### O que precisa subir depois de reiniciar o PC

1. **O WSL.** Não sobe sozinho: o logon do Windows precisa chamar `wsl.exe` (a tarefa faz isso).
2. **O Docker Engine dentro do WSL.** Com `systemd=true` em `/etc/wsl.conf` (seção `[boot]`), o `docker.service` sobe junto
   com a distro. Sem systemd, use `-IniciarDocker` (roda `service docker start` como root).
3. **O contêiner do hub.** O `apps/hub/docker-compose.yml` já tem `restart: unless-stopped`: o Docker o religa sozinho,
   desde que você não o tenha parado com `docker compose down`/`docker stop`.
4. **O portproxy.** O IP do WSL muda a cada reinício; o script recria a regra e a de firewall.

O script usa `-ManterWsl` (na tarefa) para deixar um `sleep infinity` oculto na distro, evitando que o WSL desligue por
ociosidade. Não foi possível testar se, no seu WSL, isso é necessário.

### Passo a passo (PowerShell como Administrador, na pasta `hub\scripts`)

```powershell
# 1. Teste o script à mão primeiro (ajuste -Distro: wsl -l -v; omita para a distro padrão)
powershell -ExecutionPolicy Bypass -File .\hub-wsl-portproxy.ps1 -Distro "<nome-da-distro>"

# 2. Registre a tarefa de logon
powershell -ExecutionPolicy Bypass -File .\registrar-tarefa-hub.ps1 -Distro "<nome-da-distro>"
#    opções: -Porta 4800 (padrão), -IniciarDocker (WSL sem systemd)
```

**Por que a tarefa não aponta para o repositório.** Ela roda elevada (`RunLevel Highest`, sem UAC). Um script que fica
numa pasta que o seu usuário (ou qualquer processo dele: `postinstall` de npm, `git pull`, um agente) consegue alterar
viraria administrador no logon seguinte. Por isso o registro:

1. cria `%ProgramData%\HabblaudHub\` com ACL própria: dono Administradores, **sem herança**, Administradores controle
   total, SYSTEM leitura/execução; pasta que já existia é retomada e esvaziada (e recusada se for um link);
2. copia `hub-wsl-portproxy.ps1` para lá e confere o SHA256 da cópia contra o original (o hash é impresso);
3. gera `executar.ps1`, **sem parâmetros**, com `Distro`, `Porta` e as opções fixados no registro, e a tarefa roda só
   esse arquivo. `Distro` só aceita letras, números, `.`, `_` e `-`; `Porta` é 1 a 65535;
4. usa `-ExecutionPolicy RemoteSigned` (não `Bypass`): os arquivos são locais e desbloqueados (`Unblock-File`), então
   não pedem assinatura. Se uma política de grupo da empresa exigir `AllSigned`, a tarefa não roda: nesse caso assine os
   dois arquivos da pasta.

**Atualizar a cópia** (depois de mudar `hub-wsl-portproxy.ps1` no repositório): rode o registro de novo, com os mesmos
parâmetros. Ele recopia, reconfere o hash e reaplica a ACL. Alterar o script no repositório **não** muda o que a tarefa
roda até esse passo, de propósito.

### Como testar

1. Agora: `Start-ScheduledTask -TaskName "Habblaud Hub - portproxy"`, aguarde ~30 s e rode
   `netsh interface portproxy show v4tov4` (deve listar a porta 4800 com o IP atual do WSL).
2. Reinicie o PC, faça logon, espere ~1 min. No Windows: `curl http://<ip-do-windows>:4800/saude` deve dar `{"ok":true}`.
   De outro PC da rede, a mesma URL. Falhou? Veja a seção "Se der errado" e o checklist de `apps/hub/REDE-WSL.md`.

### Como desfazer

```powershell
powershell -ExecutionPolicy Bypass -File .\registrar-tarefa-hub.ps1 -Remover      # remove a tarefa e a pasta %ProgramData%\HabblaudHub
```
O portproxy e a regra de firewall continuam até você apagá-los (`apps/hub/REDE-WSL.md`, seção 6). Para o hub não subir mais
sozinho: `docker compose down` em `apps/hub/`.

---

## Parte 2: colega (Habblaud do fork em Node)

Pré-requisito: a instalação da skill `/instalacao-client` (Node 22.12+, repositório clonado, `npm ci` e `npm run build`
feitos). Os scripts só **iniciam** o que já foi construído.

### Arquivo de configuração (fora do repositório)

Crie `~/.habblaud-time/config.env` (Windows: `%USERPROFILE%\.habblaud-time\config.env`). Valores fictícios:

```
HABBLAUD_HUB_URL=http://192.168.0.10:4800
HABBLAUD_HUB_TOKEN=troque-pelo-token-que-o-dono-passou
HABBLAUD_HUB_NOME=Ana
HABBLAUD_HUB_NIVEL=discreto
HABBLAUD_PORT=4747
HABBLAUD_DATA_DIR=/home/ana/.habblaud-time/dados
```

- Nível: `fechado`, `discreto`, `status` ou `aberto` (ver `LEIA-ME-TIME.md`). Porta: `4747`; use `4749` se a 4747 já está
  ocupada por outro Habblaud. Opcional: `HABBLAUD_DIR=` (caminho do repositório; por padrão, o repositório do script).
- Sem aspas e sem `export`; uma variável por linha. O script lê o arquivo como texto, não o executa.
- Permissão: Linux/WSL/macOS `chmod 600 ~/.habblaud-time/config.env` (o script **recusa** iniciar se não for 600).
  Windows: `icacls "$HOME\.habblaud-time\config.env" /inheritance:r /grant:r "$($env:USERNAME):F"`.

### Usar

```sh
apps/hub/scripts/iniciar-habblaud-time.sh            # iniciar (padrão); também: parar | status
```
```powershell
powershell -ExecutionPolicy Bypass -File hub\scripts\iniciar-habblaud-time.ps1 [iniciar|parar|status]
```
Chame sempre com `powershell -File` (processo novo). O script também restaura as variáveis de ambiente ao sair, então o
token não fica no PowerShell aberto nem mesmo se você usar `.\iniciar-habblaud-time.ps1`; ele só existe no ambiente do
node filho e nunca na linha de comando.

O script confere se a porta está livre, inicia em segundo plano com `HABBLAUD_HOST=127.0.0.1`, grava `habblaud.pid` e
`habblaud.log` em `~/.habblaud-time/` e nunca imprime o token. `parar` encerra só o PID gravado, e só se a linha de
comando desse PID contiver `<repositório>/dist/server/index.js` (Linux: `/proc/<pid>/cmdline`; macOS: `ps -o command=`;
Windows: `Win32_Process`). Se não casar, recusa e apaga o arquivo de PID velho. O node é iniciado com o caminho absoluto
do `index.js` justamente para isso; um Habblaud iniciado por versão antiga dos scripts (caminho relativo) não é
reconhecido: encerre-o uma vez pelo PID. Confirme com `grep Compartilhando ~/.habblaud-time/habblaud.log`.

### Iniciar no logon (nada disso é feito pelos scripts; registre você)

**Linux/WSL com systemd: `~/.config/systemd/user/habblaud-time.service`**

```ini
[Unit]
Description=Habblaud do time

[Service]
Type=forking
PIDFile=%h/.habblaud-time/habblaud.pid
ExecStart=%h/habblaud-time/hub/scripts/iniciar-habblaud-time.sh iniciar
ExecStop=%h/habblaud-time/hub/scripts/iniciar-habblaud-time.sh parar

[Install]
WantedBy=default.target
```
Ajuste o caminho do repositório. Ative com `systemctl --user daemon-reload && systemctl --user enable --now habblaud-time`.
Para subir sem login aberto: `loginctl enable-linger $USER`. Desfazer: `systemctl --user disable --now habblaud-time`
e apague o arquivo.

**Linux/WSL/macOS sem systemd: cron.** `crontab -e` e acrescente (ajuste o caminho):
```
@reboot sleep 20 && /home/ana/habblaud-time/hub/scripts/iniciar-habblaud-time.sh iniciar
```
No WSL, o cron só roda se o serviço estiver ativo (`sudo service cron start`). Desfazer: apague a linha.

**Windows: Agendador de Tarefas** (PowerShell, sem precisar de Administrador):
```powershell
$acao = New-ScheduledTaskAction -Execute powershell.exe -Argument "-NoProfile -ExecutionPolicy Bypass -File `"C:\caminho\habblaud-time\hub\scripts\iniciar-habblaud-time.ps1`""
Register-ScheduledTask -TaskName "Habblaud do time" -Action $acao -Trigger (New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME")
```
Desfazer: `Unregister-ScheduledTask -TaskName "Habblaud do time" -Confirm:$false`.

---

## Se der errado

| Sintoma | O que fazer |
|---|---|
| Hub não responde depois do reinício | No WSL: `docker ps`. Vazio: o Docker não subiu (systemd? use `-IniciarDocker`) ou o contêiner foi parado de propósito (`docker compose up -d` em `apps/hub/`). |
| `/saude` ok no WSL, falha no Windows | O portproxy está com IP antigo: rode `hub-wsl-portproxy.ps1` à mão e veja a saída. |
| A tarefa não rodou | Agendador de Tarefas, "Histórico"/"Última execução"; rode `Start-ScheduledTask` e leia a janela do script. Confira se o logon é do mesmo usuário que a registrou. |
| Colega: "permissão ... é 644" | `chmod 600` no `config.env`. |
| Colega: "porta já em uso" | Já há um Habblaud nela: use `HABBLAUD_PORT=4749` no `config.env` (e abra o Claude Code com `HABBLAUD_PORT=4749` se usar o chat). |
| Colega: "o processo caiu" | Leia `~/.habblaud-time/habblaud.log` (Windows também `habblaud.err.log`). "ausente ou inválida" = variável faltando/errada no `config.env`. |
| Sem "Compartilhando com" no log | URL/token/nome errados, ou hub fora do ar: `curl <url>/saude`. Checklist de rede em `apps/hub/REDE-WSL.md`, seção 5. |
| `parar` diz que não está rodando mas a porta está ocupada | O PID gravado se perdeu; ache o processo certo em `ss -ltnp` / `Get-NetTCPConnection -LocalPort <porta>` e encerre-o pelo PID, nunca por nome. |

## Avisos

- O `config.env` guarda o **token em texto puro**. Mantenha `600`, nunca o coloque no repositório, em print ou em chat.
- O tráfego com o hub é HTTP/WebSocket **sem TLS**: o token e o conteúdo do escritório são legíveis por quem captura
  pacotes na mesma rede. Só use em rede local de confiança e nunca exponha a porta à internet.
- No Windows o token fica em variável de ambiente do processo do Habblaud (não na linha de comando); ainda assim é visível
  a quem administra a máquina.
