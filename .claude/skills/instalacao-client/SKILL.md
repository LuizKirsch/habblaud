---
name: instalacao-client
description: Instala e coloca no ar o Habblaud do time (fork com envio ao Habblaud Hub) na máquina de quem rodou o comando, e confere se o escritório aparece no hub. Uso: /instalacao-client <url-do-hub> <token> <nome> [nivel]
disable-model-invocation: true
---

# Instalação do Habblaud do time (client)

Você está ajudando um colega do time a ligar o Habblaud dele ao hub do time. O hub é **somente leitura**: ele só mostra o
escritório desta máquina aos colegas. Nada é executado por comando vindo do hub.

Argumentos recebidos (`$ARGUMENTS`): `<url-do-hub> <token> <nome> [nivel]`. Exemplo: `http://192.168.0.10:4800 TOKEN Ana aberto`.
Se faltar algum, **pergunte** (URL, token, nome de 3 a 20 caracteres). O `<token>` é o que o dono mandou **para esta
pessoa**: o token pessoal, se o hub usa um por pessoa, ou o token do time. O nome tem de ser exatamente o combinado com o dono. `nivel` é opcional; veja a etapa 3.

Regras desta skill:
- Responda em português. Explique cada etapa em uma linha, sem enrolar.
- **Nunca** grave o token em arquivo do repositório, em commit, em log ou em mensagem de PR. Ele só vai para variáveis de
  ambiente do processo e, se o colega aceitar, para o script de início **fora do repositório** (etapa 6).
- **Nunca** faça `git commit`, `git push` nem altere o remoto. Só `git clone`/`git pull`/`git checkout`.
- Não mexa no Habblaud que o colega já usa (porta 4747, contêiner ou processo). Esta instalação roda ao lado.
- Se uma etapa falhar, pare, mostre o erro em uma frase e diga o que o colega precisa fazer. Não improvise com `sudo`.

## 1. Ambiente

1. Descubra onde você está: `uname -a` (Linux/WSL/macOS) ou, no Windows nativo, `$PSVersionTable`.
2. O Claude Code do colega precisa rodar **no mesmo ambiente** onde o Habblaud vai rodar (WSL com WSL, Windows com
   Windows). Esta skill instala **no ambiente em que você está agora**; confirme isso com o colega em uma frase.
3. Node: rode `node --version`. Precisa ser **22.12 ou superior**.
   - Se não tiver ou for antigo: diga como instalar (`nvm install 22` no Linux/WSL/macOS, ou o instalador do nodejs.org
     no Windows) e **pare**: o colega instala e roda `/instalacao-client` de novo.
4. `git --version` precisa existir. Se não, pare e peça a instalação.

## 2. Código

Repositório: `https://github.com/LuizKirsch/habblaud.git`, branch `time`.

- Se o diretório atual já é esse repositório (`git remote -v` mostra `LuizKirsch/habblaud` e existe `apps/server/hub/`): use-o e
  rode `git pull --ff-only`.
- Senão: clone em `~/habblaud-time` (`git clone --branch time https://github.com/LuizKirsch/habblaud.git ~/habblaud-time`)
  e, se a pasta já existir, `git -C ~/habblaud-time pull --ff-only`. Se o clone pedir login, o repositório está privado:
  pare e diga ao colega para pedir acesso ao dono.
- Confirme que existe `apps/server/hub/uplink.ts`. Se não existir, a branch errada foi baixada: pare e avise.

Depois, **dentro do repositório**:

```sh
npm ci --no-audit --no-fund
npm run build
```

Esses comandos demoram alguns minutos; avise antes. Se o `npm run build` falhar, mostre as últimas linhas do erro.

## 3. Configuração (confirme com o colega antes de ligar)

Mostre este resumo e peça um "ok" explícito antes de iniciar:

- Hub: a URL recebida. Nome: o recebido.
- **Nível de compartilhamento** (se o colega não passou, pergunte; padrão `discreto`):
  - `fechado`: não aparece na lista.
  - `discreto`: só contagens (agentes, trabalhando, esperando).
  - `status`: + nome do projeto e o que cada agente está esperando.
  - `aberto`: + atividade atual (comandos e nomes de arquivo), título, tarefas, branch, modelo.
- Avise: no `aberto` e no `status` a máscara de segredos **não é perfeita**; não cole senha, token ou chave em prompts ou
  comandos enquanto estiver compartilhando. O caminho completo, a conversa, o terminal, o e-mail e o `sessionId` **nunca** saem.
- Avise: o tráfego com o hub é HTTP/WebSocket **sem criptografia**, e o token anda em texto puro na rede local. Só use em
  rede de confiança.

## 4. Verificar o hub antes de iniciar

Troque `ws://` por `http://` se necessário e rode:

```sh
curl -s -m 5 <url-do-hub>/saude
```

Esperado: `{"ok":true}`. Se falhar, pare e diga: "o hub não está acessível daqui; confira se está no mesmo Wi-Fi do dono,
se o PC dele está ligado e se a URL está certa". Não tente contornar.

## 5. Iniciar

1. Escolha a porta: **`4747` (o padrão) se estiver livre** (`ss -ltn` no Linux/WSL, `netstat -ano` no Windows). É a que
   os plugins de chat (etapa 5b) procuram sem configuração. Se a `4747` estiver ocupada (o colega já usa outro
   Habblaud), use `4749` (depois `4751`...) e **avise**: para o chat funcionar, o Claude Code dele precisa ser aberto
   com `HABBLAUD_PORT=<porta>` no ambiente. Nos comandos abaixo, troque `4749` pela porta escolhida. Use dados
   separados: `HABBLAUD_DATA_DIR=~/.habblaud-time`.
2. Inicie em segundo plano, a partir do repositório, com `HABBLAUD_HOST=127.0.0.1` (acesso só local), `HABBLAUD_UPDATE_CHECK=0`
   e as variáveis do hub:

```sh
mkdir -p ~/.habblaud-time
HABBLAUD_PORT=4749 HABBLAUD_HOST=127.0.0.1 HABBLAUD_DATA_DIR=$HOME/.habblaud-time HABBLAUD_UPDATE_CHECK=0 \
HABBLAUD_HUB_URL=<url-do-hub> HABBLAUD_HUB_TOKEN=<token> HABBLAUD_HUB_NOME=<nome> HABBLAUD_HUB_NIVEL=<nivel> \
nohup node dist/server/index.js > ~/.habblaud-time/habblaud.log 2>&1 &
echo $! > ~/.habblaud-time/habblaud.pid
```

   No Windows nativo (PowerShell), o equivalente é definir as variáveis com `$env:NOME = "valor"` e usar
   `Start-Process node -ArgumentList "dist/server/index.js" -RedirectStandardOutput ...` (ou rodar `node dist/server/index.js`
   numa janela separada que o colega deixa aberta).
3. Espere uns 8 segundos e leia o log (`~/.habblaud-time/habblaud.log`). Procure a linha
   `Compartilhando com <url> como <nome> (nível <nivel>)`. Se aparecer "desligado: ... ausente ou inválida", corrija a
   variável citada e reinicie (mate só o PID gravado em `habblaud.pid`, nunca por padrão de nome).

## 6. Conferir que apareceu no hub

```sh
curl -s -m 5 -H "Cookie: hub_token=<token>" <url-do-hub-em-http>/api/lista
```

A resposta deve conter o `<nome>` do colega. Se não contiver, espere 5 segundos e tente de novo; se ainda não, mostre o
log (sem o token) e pare.

## 6b. Chat pelo escritório (opcional, **pergunte antes**)

Explique em duas linhas: "o chat deixa você responder e mandar mensagens para as suas sessões do Claude Code pelo
Habblaud (`http://127.0.0.1:<porta>`), só neste computador. Ele instala plugins no seu Claude Code (muda o
`settings.json` das suas contas, com backup)". Só continue com um "sim" explícito. Requisitos: Claude Code **2.1.287 ou
superior** (`claude --version`) e o comando `claude` no PATH; se faltar, pare esta etapa e diga como atualizar.

```sh
npm run mod:install -- --sem-permissoes
```

- Instala o mod e o plugin de **mensagens**. `--sem-permissoes` deixa de fora o plugin que **aprova pedidos de
  permissão** pelo navegador: é mais poder, então só instale **sem** essa opção se o colega pedir.
- Teste antes com `npm run mod:install -- --dry-run` se ele quiser ver o que muda. `npm run mod:status` mostra o estado e
  `npm run mod:uninstall` desfaz tudo.
- Depois: o colega **abre uma sessão nova** do Claude Code (ou roda `/reload-plugins`). O chat só chega às sessões
  abertas depois da instalação.
- Se a porta escolhida na etapa 5 não foi a `4747`, o Claude Code dele precisa ser aberto com `HABBLAUD_PORT=<porta>`.
- Mensagem que começa com `/` é recusada por padrão (ela executaria um comando como o usuário). Opt-in: abrir o Claude Code com `HABBLAUD_MENSAGENS_COMANDOS=1` libera só `/compact /clear /context /cost /model /help /status`, em uma linha, e só pelo Habblaud local.
- As mensagens só valem no Habblaud do próprio colega. Os visitantes do hub **não** podem escrever nada: o hub é somente leitura.

Opcional, **pergunte antes**: criar `~/.habblaud-time/iniciar.sh` (permissão `600`, fora do repositório) com os comandos
da etapa 5, para o colega religar depois com um comando só. Esse arquivo guarda o token; diga isso.

## 7. Fechamento

Entregue ao colega, curto:

- O Habblaud dele (com compartilhamento) está em `http://127.0.0.1:<porta escolhida>` (4747 se estava livre).
- Se instalou o chat (6b): abrir uma sessão nova do Claude Code e testar mandando uma mensagem pelo escritório.
- O prédio do time (todos os escritórios): `<url-do-hub em http>/?token=<token>`. Avise que o link contém o token e não
  deve ser repassado fora do time.
- No Habblaud dele, o botão "Visitar o time" (Configurações > Time) abre o prédio; no hub, "Meu ambiente" volta ao dele.
- Para atualizar depois: `/atualizar-client`.
- Como parar de compartilhar: `kill $(cat ~/.habblaud-time/habblaud.pid)`.
- Para religar depois: `~/.habblaud-time/iniciar.sh` (se foi criado) ou repetir `/instalacao-client`.
- Lembrar: o compartilhamento só funciona no mesmo Wi-Fi do dono, enquanto o PC dele estiver ligado.
