# Revisão de segurança 2: mudanças desde `5e53bdc`

Data: 2026-12-02. Branch `time`, árvore sem commit. Revisor independente, somente leitura: o único arquivo criado no repositório é este.
Provas descartáveis em pasta temporária fora do repositório (`prova.mts`, `cmd.mts`, `redos.mts`), rodadas com `node_modules/.bin/tsx <arquivo>` a partir da raiz do fork. Todas sobem o hub em porta 0 (127.0.0.1), uma por vez.

## Resumo

- A autenticação por pessoa está correta. O token de visita não publica, nome inexistente e token errado dão a mesma resposta pelo mesmo caminho de código, o mapa recusa nome e token repetidos e o modo antigo continua igual.
- Os comandos com "/" não têm bypass da lista de permitidos. O hub, o uplink, páginas web e a porta remota não chegam a eles.
- O achado grave é novo e foi trazido pelo próprio diff: `servidor.maxConnections = 256`, sem prazo para socket ocioso. Isso dá um DoS do hub inteiro **sem token** e desfaz na prática a correção 1 da primeira revisão.
- Dois achados médios dependem do ambiente em que o hub roda de fato:
  - Atrás do portproxy do WSL, todos os clientes chegam com o mesmo IP, e os limites "por IP" viram limites do time todo.
  - A tarefa agendada roda elevada um script que fica numa pasta que o usuário pode alterar.

Contagem: **Alto 1 · Médio 2 · Baixo 6 · Info 3**.

## Correções da 1ª revisão (1–5): seguem de pé?

| # | Situação |
|---|---|
| 1 (DoS do `/coletar`) | Código no lugar: recusa de `Origin` e vagas pré-hello por IP e no total (`gateway.ts:193-200`). **Mas é anulada pelo achado A1** (o teto global de sockets barra o upgrade antes) e pelo M1 (atrás do portproxy, "por IP" quer dizer "por time"). |
| 2 (ReDoS) | De pé. Medido de novo com 40 KB (letras, base64, `a.`, `token…`, `mysql …`, `senha da …`): de 0 a 3 ms cada. |
| 3 (hub confia no snapshot) | De pé: `validarSnapshot` reconstrói o snapshot antes de `loja.atualizar` (`gateway.ts:165`). |
| 4 (token único / sequestro de nome) | Resolvido **quando `HUB_TOKENS` está preenchido** (é opt-in). Sem ele, o sequestro continua como antes, inclusive com homóglifos. |
| 5 (lacunas do mascaramento) | De pé: `pass`, `pw`, `-P`, `-k`, `docker login -p`, `Authorization: <esquema>`, `\"` escapado e CPF/CNPJ aparecem em `shared/hub/filter.ts`. |

## Achados

| # | Sev. | Onde | Problema | Como reproduzir | Correção sugerida |
|---|---|---|---|---|---|
| A1 | **Alto** | `hub/src/http.ts:506-508` | **Slowloris sem token derruba o hub inteiro.** `maxConnections = 256` conta todos os sockets (HTTP, SSE e o upgrade do coletor). `headersTimeout` e `requestTimeout` só começam a contar depois do primeiro byte: um socket TCP que conecta e não manda nada **não expira nunca** (`server.timeout` é 0). Com 256 conexões ociosas, qualquer máquina da LAN tira do ar a lista, as visitas e **todos os coletores**, mesmo os que têm token. Não precisa reabrir as conexões. Isso desfaz a correção 1. | `prova.mts`: depois de 256 `net.connect` mudos, `coletor legítimo: erro socket hang up`, `GET /saude: falha UND_ERR_SOCKET` e, 45 s depois, `ainda abertos: 256`. | (a) Prazo para o primeiro byte: em `servidor.on('connection', s => s.setTimeout(5000, () => s.destroy()))`, zerar o prazo (`s.setTimeout(0)`) quando a requisição chega ou no upgrade. (b) Não usar teto global baixo, ou reservar vagas: aceitar o socket e recusar só a requisição não autenticada que passar de um teto próprio. (c) Teto por IP no evento `connection` (ver M1 para a ressalva). |
| M1 | **Médio** | `hub/src/gateway.ts:188-197` (vagas pré-hello por IP), `hub/src/http.ts:296-297` (SSE por IP), `hub/scripts/hub-wsl-portproxy.ps1:46` | **Atrás do portproxy, os limites "por IP" valem para o time todo.** O `netsh portproxy` é um proxy TCP em espaço de usuário: no WSL, toda conexão chega com o IP do Windows na vEthernet. O Docker preserva esse IP no DNAT. Resultado: (1) **8 abas de visita no time inteiro**, e a 9ª recebe 503; (2) **4 sockets mudos** de qualquer colega ou atacante na LAN fazem todo coletor que reconectar receber 429 (prazo de hello de 5 s, e o atacante reabre). Esse é exatamente o cenário de produção descrito em `INICIO-AUTOMATICO.md`. | Leitura de código e do comportamento do portproxy. Para confirmar no ambiente real: ponha um log temporário de `req.socket.remoteAddress` no hub e abra o hub de dois PCs: os dois mostram o mesmo `172.x.x.1`. | Documentar a limitação e subir os tetos quando o IP for o do proxy. Melhor: usar o modo de rede *mirrored* do WSL (`networkingMode=mirrored`), que preserva o IP de origem, ou rodar o hub direto no Windows. Para o coletor, a defesa principal é o prazo curto de hello mais o A1(a), não o teto por IP. |
| M2 | **Médio** | `hub/scripts/registrar-tarefa-hub.ps1:27-37` | **Escalada de privilégio local pela tarefa agendada.** A tarefa roda com `RunLevel Highest` (administrador, sem UAC) e `-ExecutionPolicy Bypass` o script `hub-wsl-portproxy.ps1` **direto da pasta do repositório**. Quando o repositório fica no WSL (`\\wsl.localhost\…`) ou numa pasta do usuário, qualquer processo do usuário pode alterar esse script: um agente Claude sem sandbox, um `postinstall` de npm ou um `git pull` de commit malicioso. No logon seguinte, o código alterado roda como administrador do Windows. | Leitura de código: `$script = Join-Path $PSScriptRoot …` vira o argumento da ação elevada. | Copiar o script para uma pasta que só administradores alteram (ex.: `%ProgramData%\HabblaudHub\`, ACL `Administrators:F`, `Users:RX`) e apontar a tarefa para essa cópia. Opcionalmente, conferir o hash antes de rodar. |
| B1 | Baixo | `hub/src/http.ts:373`, `:392` | **`/baixar` no modo por pessoa ensina errado.** A página manda colocar o token de **visita** em `HABBLAUD_HUB_TOKEN`, mas esse token já não publica, e ainda o chama de "segredo do time". Isso empurra o dono a distribuir tokens pessoais pelo chat do time. | Subir o hub com `HUB_TOKENS` e abrir `/baixar`. | Com `tokensPorNome`, trocar a linha por `HABBLAUD_HUB_TOKEN='<seu token pessoal, peça ao dono>'` e ajustar o aviso. |
| B2 | Baixo | `server/spawn/spawn.ts:108` | **Token do hub herdado pelo "Novo agente" (`claude --bg`).** `execFile` roda sem `env`, então herda `HABBLAUD_HUB_TOKEN` e `HABBLAUD_HUB_URL`. Só o pty os apaga (`server/pty/manager.ts:402`). No modo por pessoa esse token passa a ser a **identidade** da pessoa no hub. É resto do achado 10 da 1ª revisão. | Leitura de código. | Passar `env` sem as duas variáveis, como em `manager.ts:399-403`, ou `delete process.env.HABBLAUD_HUB_TOKEN` logo depois de `parseHubConfig`. |
| B3 | Baixo | `hub/scripts/iniciar-habblaud-time.ps1:8`, `:66-69` | **Token fica no shell de quem chamou.** O próprio cabeçalho sugere `.\iniciar-habblaud-time.ps1`, e assim o script roda no processo do PowerShell aberto. O `$env:HABBLAUD_HUB_TOKEN` continua nessa sessão depois que o script termina e passa para tudo o que for aberto ali depois (`claude` etc.). Rodando com `powershell -File`, como no `INICIO-AUTOMATICO.md`, isso não acontece. | No PowerShell: `.\iniciar-habblaud-time.ps1; $env:HABBLAUD_HUB_TOKEN` mostra o token. | Montar um `System.Diagnostics.ProcessStartInfo` com `Environment[...]` só para o filho, ou remover as variáveis (`Remove-Item Env:HABBLAUD_HUB_*`) depois do `Start-Process`. Trocar o exemplo do cabeçalho para `powershell -File`. |
| B4 | Baixo | `iniciar-habblaud-time.ps1:20-27`, `iniciar-habblaud-time.sh:35-41` | **`parar` pode matar o processo errado.** No PowerShell só se confere `ProcessName -eq "node"`, e numa máquina de dev há vários processos node (o Habblaud principal na 4747, servidores de linguagem). Depois de um reboot, um PID reaproveitado faz o `parar` matar outro node, ou faz o `iniciar` dizer "Já está rodando" e não subir. No `.sh` sem `/proc` (macOS) só existe `kill -0`. | Leitura de código. | PowerShell: conferir a `CommandLine` com `Get-CimInstance Win32_Process -Filter "ProcessId=$id"` (contém `dist/server/index.js` **e** o `HABBLAUD_DATA_DIR`/porta deste perfil) e checar se `StartTime` é posterior ao horário em que o PID foi gravado. macOS: `ps -o command= -p $pid`. |
| B5 | Baixo | `hub/src/http.ts:220-224` | **O `?p=` não resolve o achado 13 da 1ª revisão.** Nada no cliente manda `?p=` (busca em `client/src` sem ocorrência), então o SSE continua usando o cookie global `hub_visita` e a troca entre abas continua. Não é IDOR: `?p=` só vale depois do token, e quem tem o token já pode visitar qualquer pessoa de qualquer jeito. | `grep -rn "?p=" client/src`: vazio. | Fazer o cliente (ou a faixa injetada) acrescentar `?p=<nome>` às chamadas `/api/*` da visita. |
| B6 | Baixo | `shared/hub/protocol.ts:105-111` | **Achado 8 da 1ª revisão continua.** `parseMensagemColetor` responde `versao`/`nome` **antes** de o gateway checar o token. Não vaza quais nomes existem no `HUB_TOKENS`: nome bem formado e inexistente recebe `token`. Mas revela a versão do protocolo e o formato aceito de nome. | Hello com `v:2` e token errado devolve `versao`. | Mover as checagens de versão e de nome para depois do token, no gateway. |
| I1 | Info | `server/messages/comandos.ts:23` | `QUEBRA` não cobre os controles C1 (U+0080–U+009F, como o NEL U+0085). Não é explorável hoje: `\S+` junta o NEL ao nome, que falha em `NOME`, e o `args` vai inteiro para `$.command.run` como um texto só. Fica como defesa em profundidade. | `cmd.mts`: `"/compact\u0085/clear"` dá `comando inválido`. | Acrescentar `\u0080-\u009f` à classe (no servidor e no plugin). |
| I2 | Info | `server/http/hub-link.ts`, `server/http/app.ts:404` | `/api/access` expõe `hubUrl` (só a origem, sem token, sem caminho e sem query) também para a porta remota com login. Só revela o IP:porta do hub na LAN. | Leitura de código. | Aceitável. Se incomodar, mandar só quando `!remote`. |
| I3 | Info | `realpathSync` em `hub/src/http.ts:263` | Há TOCTOU entre o `realpath` e o `createReadStream`, mas explorar exige escrever em `clienteDir`, que é somente leitura na imagem. | Leitura de código. | Nada a fazer agora. Para fechar de vez: abrir com `fs.open` e conferir com `fstat`. |

## O que tentei e NÃO consegui quebrar

- **Token por pessoa** (`prova.mts`):
  - token de visita com o nome "Ana" dá `token`;
  - token da Ana com o nome "Bia" (inexistente) dá `token`;
  - token errado com "Ana" dá `token`;
  - `"  Ana "` com o token certo dá `welcome`, porque o NFC e o trim são feitos antes, em `parseNomePessoa`, pela mesma função que monta a chave do mapa;
  - homóglifo (`Lаura`) não está no mapa, então é recusado.

  Nome inexistente e token errado seguem o mesmo caminho (dois sha256 mais `timingSafeEqual` contra um valor aleatório) e dão a mesma resposta. Fora o `Map.get`, de nanossegundos, não há diferença observável. `index.ts` recusa subir quando `HUB_TOKEN` é igual a algum token pessoal. `parseTokensPessoas` recusa nome repetido depois do NFC, token repetido, token com espaço, `,` ou `=`, e token com menos de 16 caracteres. As mensagens de erro citam a posição ou o nome, nunca o token. Os tokens pessoais não abrem o HTTP (a visita só aceita `HUB_TOKEN`). O modo antigo continua com o mesmo código (`igualTempoConstante(token, opcoes.token)`).
- **Comandos com "/"** (`cmd.mts` e leitura):
  - A lista de permitidos resiste a `/COMPACT` (vira `compact`, permitido, e é o nome normalizado que vai ao `$.command.run`), `/compact:x`, `/K…` (o sinal Kelvin vira `kompact` e é recusado), `/compact​`, quebras de linha, U+2028/2029 e mais de 500 caracteres.
  - Os argumentos (`/model opus /permissions`) vão como **um** texto de argumentos, não como um segundo comando.
  - Opt-in desligado por padrão: vazio, `0` ou lista com nome inválido dão `undefined`.
  - A porta remota recebe 403 com a mesma função `ehComando` que o plugin usa.
  - O hub e o uplink não mandam mensagem: `server/hub/` não mudou e o hub só envia welcome, ack, erro e pong.
  - Página web: a trava de `Host` loopback barra DNS rebinding. A exigência de JSON mais `Origin` local barra CSRF, e nenhum preflight é autorizado.
  - O feed mostra só `/nome`, sem os argumentos.
  - Observação honesta: quem já pode mandar mensagem já pode pedir qualquer coisa ao agente. Os comandos não ampliam esse poder, só acrescentam `/clear` e `/model`, que mexem no estado da conversa.
- **HTTP do hub:**
  - Em `/lista.js` e `/faixa.js`, a porta só vira `href` depois de passar por `^\d{1,5}$` e pela faixa 1–65535, e o resto do texto é fixo.
  - A CSP `script-src 'self'` continua; a faixa usa `<script src>`, não script inline.
  - O nome na faixa passa por `escaparHtml`.
  - O limite de SSE usa `req.socket.remoteAddress`, não `X-Forwarded-For`, então não dá para falsificar o IP.
  - O SSE só abre depois do token.
  - O link simbólico do achado 12 foi corrigido com `realpath` dos dois lados.
- **`hubUrl`:** devolve só `origin` (`normalizarUrlDoHub` já recusa usuário, senha e query) e troca para http(s). O link usa `rel="noopener noreferrer"`.
- **Scripts `.sh`:**
  - `config.env` é lido como texto e só chaves de uma lista fixa entram, via `printf -v`, sem `eval` nem `source`;
  - exige permissão 600;
  - o token não vai para o argv, só como atribuição de ambiente;
  - `$!` do `nohup … &` é o PID do node.

## Fora do escopo / limites

- Não executei os `.ps1` nem o portproxy de verdade. O M1 e o M2 vêm da leitura do código e do comportamento conhecido do `netsh portproxy` e do Agendador.
- Não testei o hub dentro do Docker nem o Claude Code real com `$.command.run`. O comportamento da API foi tirado de `NOTAS-COMANDOS.md`.
- A prova do slowloris foi em loopback e durou 45 s. Pela documentação do Node, o socket sem nenhum byte não tem prazo nenhum enquanto `server.timeout` for 0.
