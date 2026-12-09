# Notas do cliente: o que um servidor que não é o Habblaud precisa responder

Análise somente leitura de `apps/web/src/**` e `apps/server/http/*` (branch `time`). Referências no formato arquivo:linha.

## Resumo (as 3 descobertas mais importantes)

1. **Risco de loop de recarga: `meta.build`.** O cliente compara o nome do bundle da própria página (`/bundle/main-XXXX.js`)
   com `snapshot.meta.build`; se diferem, mostra o aviso "O Habblaud foi atualizado" e faz `location.reload()` sozinho
   após 5 s (`apps/web/src/net/store.ts:397-404`, `apps/web/src/ui/update.ts:11,34-40`). Depois do reload o snapshot traz o
   mesmo `build` e a página recarrega de novo, para sempre. O `build` que vem do coletor é o do Habblaud DA PESSOA (outro
   hash). **O hub deve REMOVER `meta.build` do snapshot** (sem `build`, `checkBuild` retorna na hora,
   `store.ts:398-399`) ou sobrescrevê-lo com o hash do `index.html` que o próprio hub serve.
2. **Nunca responder 401 a `/api/access`**: o cliente faz `location.assign('/login')` (`apps/web/src/net/access.ts:47-49`),
   e o hub não tem `/login`. Responder 200 com JSON todo `false` (ver tabela). Isso, mais `meta.terminal` ausente e
   `meta.messages` ausente, esconde composer, terminal, renomear sala, editor de personagem, permissões e "Novo agente".
3. **O cliente só precisa de `/api/stream` (e dois GETs opcionais).** No carregamento, as únicas chamadas são
   `GET /api/access` (opcional, tem fallback) e `GET /api/stream`; mais `GET /assets/manifest.json` e estáticos. Todo o
   resto é por ação do usuário ou gated por campos do snapshot. Omitindo `meta.world` e `meta.pty`, nenhuma rota
   `/api/world/*` nem `/api/pty/*` é chamada.

---

## 1. Requisições no carregamento (antes de qualquer ação)

Ordem: `index.html` -> `/bundle/main-*.js` (e chunks, ex. dicionário de idioma) -> `app.start()`
(`apps/web/src/main.ts:13`, `apps/web/src/app.ts:16`). Em `start()`: `loadAccess().finally(() => store.connect())`
(`app.ts:38-39`): o SSE só abre depois do `/api/access` responder ou estourar 5 s.

| Requisição | Quando | O que o cliente faz | 404 / 403 / 200 vazio |
|---|---|---|---|
| `GET /api/access` (`credentials: same-origin`, `no-store`, timeout 5 s) `access.ts:46` | antes de conectar e a cada reconexão do SSE (`app.ts:43-50`) | Valida que `remote, local, permissions, messages, terminal` são booleanos (`access.ts:34-37`); `spawn` vira `=== true`. Guarda e usa em gating de UI. | 404/403/500/timeout/corpo inválido: ignora e usa `fallbackAccess(hostname)` (`access.ts:30-32`): em `localhost`/127.x vira `local=true, permissions=true, messages=true, terminal=true` (!), em outro host tudo `false`. **401: redireciona para `/login`.** Por isso o hub deve responder 200 com tudo `false` (no hub o host será IP/nome da LAN, mas não confie nisso). |
| `GET /api/stream` (EventSource) `store.ts:431` | após `/api/access` | ver abaixo | Status != 200 ou content-type errado: EventSource vai a CLOSED; o cliente agenda reconexão com backoff 2 s -> 30 s (`store.ts:56-61,481`). A UI mostra "desconectado" (sem quebrar). |
| `GET /assets/manifest.json` (`cache: no-cache`) `apps/web/src/world/assets.ts:60` | carregamento do mundo | Exige `ok` e `content-type` contendo `json`; carrega as imagens de quadros de parede listadas. | Qualquer falha: devolve `null`, desenha sem quadros. **Não quebra**, mas o hub deve servir `dist/client/assets/**` normalmente (é `apps/web/public`). Se um dia `index.html` voltar como fallback (200 text/html), o check de content-type também trata como `null`. |
| `GET /assets/art/*`, `/assets/brand/*`, `/assets/og-image.png`, `/manifest.webmanifest` | `index.html` | imagens/ícones; o `manifest.webmanifest` é buscado pelo navegador sem cookies | 401 no manifest só gera ruído no console; recomendado liberar sem token. |

Chamadas que o cliente NÃO faz no carregamento (confirmado por grep): `/api/health`, `/api/snapshot`, `/api/stats*`,
`/api/updates*`, `/api/world/*`, `/api/sessions/*`, `/api/timeline/*`, `/api/deliveries`, `/api/spawn*`. Detalhe:

- `/api/health` e `/api/snapshot`: nenhuma chamada em `apps/web/src` (só `/api/snapshot` existe para o mod/ferramentas).
- `/api/stats`, `/api/stats/days`: só ao ABRIR a janela "Meu dia" (`ui/daystats.ts:201`; 404/400 mostra "Não foi possível carregar as estatísticas do dia" com botão "Tentar de novo", `daystats.ts:62-64,268-271`).
- `/api/updates/check` (POST): só pelo botão "Verificar agora" em Sobre (`ui/version.ts:205`). `/api/updates` (GET) o cliente não chama; a info vem de `snapshot.meta.updates`.
- `/api/world/*`: só com `meta.world` com `enabled && configured && state != 'off'` e `access.local` (`ui/world/world-model.ts:43-47`). **Omitir `meta.world` no snapshot = nenhuma chamada.** Também `access.world` não é lido pelo cliente em `apps/web/src` além do tipo.
- `/api/dictation` (GET): **sim, é chamado** por cada caixa de mensagem a cada render, com cache de 30 s (`ui/composer.ts:157`, `ui/dictation.ts:92`). Só se `canRecord()` (navegador tem MediaRecorder). Qualquer erro/404 = `false` (some o botão de microfone), sem erro visível. Responda 404 JSON ou `{available:false}`.
- `/api/deliveries`: só com `access().remote && access().terminal && meta.terminal` (`deliveries.ts:204`); com `remote:false` nunca chama (polling de 30 s fica desligado).
- Polling periódico: nenhum contra o servidor além do SSE (os `setInterval` de `ui/index.ts:373-378` são só relógio local; `deliveries` só no caso acima).

### `/api/stream` — formato exato

O servidor real (`apps/server/http/sse.ts:73-82,143`) escreve:

```
HTTP/1.1 200
Content-Type: text/event-stream; charset=utf-8
Cache-Control: no-cache, no-transform
Connection: keep-alive
X-Accel-Buffering: no

retry: 2000\n\n
event: snapshot\ndata: <JSON OfficeSnapshot em uma linha>\n\n
event: feed\ndata: <JSON FeedItem[]>\n\n
```

- `frame(event, data)` = `` `event: ${event}\ndata: ${JSON.stringify(data)}\n\n` `` (`sse.ts:143-145`). Sem `id:`.
- Depois, a cada mudança: `event: snapshot` (escritório inteiro, throttle ~200 ms), `event: feed` (lote de novos itens),
  `event: notice` (aviso `Notice`). Keep-alive: comentário `: ping\n\n` a cada 15 s (`sse.ts:31,42-43`).
- Cliente escuta `open`, `error`, `snapshot`, `feed`, `notice` (`store.ts:440-472`). JSON corrompido é ignorado
  (`store.ts:416-422`), sem derrubar o stream. `feed` com `[]` é aceito (`applyFeed` retorna cedo, `store.ts:405-407`).
  Eventos com outro nome são ignorados.
- **Regra de revisão:** `applySnapshot` descarta snapshot com `rev` MENOR que o atual se `meta.startedAt` for igual
  (`store.ts:380`). O hub deve manter `rev` monotônico por conexão do navegador (ou repassar o `startedAt` real da
  pessoa, que muda quando o Habblaud dela reinicia). Se o hub trocar de pessoa/recomeçar rev baixo com o mesmo
  `startedAt`, o cliente ignora tudo em silêncio.
- Campos obrigatórios do snapshot para o cliente não quebrar: `rev, serverTime, rooms[], agents[], accounts[]` (pode
  ser `[]`), `meta.{demo, sources[], startedAt, version}`. `serverTime` do hub deve ser "agora" (a UI acerta o relógio por
  ele). `ptys` é opcional. `meta.version` só precisa casar `^\d+\.\d+\.\d+` para aparecer em Sobre (`ui/version.ts:21`).

### `/api/snapshot`, `/api/health`

Nenhum dos dois é chamado pelo cliente (grep em `apps/web/src`). `GET /api/snapshot` devolve `hub.current()` com
`serverTime` de agora (`app.ts:358-362`); `/api/health` (`app.ts:363-389`) é para o `docker`/monitoração. O hub pode
implementar `/api/snapshot` por simetria (SPEC) e `/api/health` mínimo `{ok:true}`.

---

## 2. `GET /api/agents/:id`

`app.ts:648-664`: só GET/HEAD (senão 405 `{error}`); `id` via `decodeURIComponent` (inválido: 400 `{error}`); chama
`office.detail(id)`; 404 `{error:"agente não encontrado"}` se não existir.

Corpo 200 (`Office.detail`, `apps/server/model/office.ts:299-304`; tipo `AgentDetail`, `packages/protocol/types.ts:434-438`):

```json
{ "agent": <AgentInfo completo, clone>, "history": [<Activity>, ...] }
```

`history` = histórico mais longo (máx ~200, mais antigo primeiro); para agente de demo é o `recent` do agente.

**O que a gaveta realmente usa:** só `history`. O único consumidor é `OfficeStore.agentHistory` (`store.ts:170-176`):
`if (!res.ok) return agent.recent; return detail.history`, e `drawer.ts:457-466` mescla com `recent` do snapshot via
`mergeHistory(hist, this.history, 200, ...)` e ignora erros (`.catch(() => {})`). O campo `agent` NÃO é lido.
Chamada: toda vez que uma gaveta abre/troca de agente (`drawer.ts:446-449`).

Consequência para o hub: `GET /api/agents/:id` pode devolver `{"agent": <AgentInfo do snapshot>, "history": <agent.recent>}`
(o hub não tem o histórico longo), ou 404: com 404 o cliente cai em `agent.recent` do snapshot sem mensagem de erro.
Se `history` vier, cada item precisa ser `Activity` válido (campos `at`, `text`, `detail?` etc.); `history` ausente com
200 faz `mergeHistory(undefined, ...)` quebrar (cai no `.catch`, ainda sem erro visível, mas melhor sempre mandar array).
O `id` deve ser seguro em URL e **sem `/`**; evite o prefixo `demo:` (`isDemoId`, `packages/protocol/timeline.ts:233`) que o cliente trata como agente de demonstração (esconde edição e muda comportamento).

---

## 3. Requisições por ação do usuário

Em todos os casos abaixo, com `access` todo `false` e sem `meta.terminal`/`meta.messages`/`meta.pty`/`meta.world`, a UI nem
oferece a ação (botão oculto ou desabilitado com dica), então elas só chegam ao hub por teclado/console. Mesmo assim:

| Ação / rota | Onde | Gating que esconde a UI | Se chegasse ao hub (sugestão) |
|---|---|---|---|
| `POST /api/messages`, `GET /api/messages/:id` (composer) | `store.ts:310-336`, `ui/composer.ts:128` | `meta.messages` ausente => composer desabilitado/oculto | 405 JSON `{error}`; UI mostra a mensagem de erro do servidor (`store.ts:316-326`). Nunca 2xx. |
| `GET/POST /api/permissions/:id[/decision]` (aprovar/negar) | `store.ts:241-262`, `drawer.ts:586` | exige `meta.terminal && access.permissions` | 405 JSON; erro mostrado como texto do servidor. Em AgentInfo, **`permission.input` deve ser removido** pelo filtro (o drawer só abre o detalhe com acesso local). |
| `POST /api/rooms/rename` | `ui/roomrename.ts:17-26,31` (clique direito na sala) | `meta.terminal && access.local` => menu não abre | 405 JSON `{error}`; o campo mostra erro (`is-error`). |
| `PUT/DELETE /api/agents/:id/character` | `store.ts:273-300`, `character-editor.ts:76` | `meta.terminal && access.local` => lápis oculto | 405 JSON `{error}`. |
| `POST /api/agents/:id/takeover`, `/stop`; `POST /api/pty`, `/api/pty/:id/{input,resize,close}`, `GET /api/pty/:id/stream`; `GET /api/agents/:id/terminal`; `GET /api/sessions/*` | `ui/ptyapi.ts`, `ptypane.ts:55`, `terminal.ts:100-105,925`, `history.ts:18,261` | `meta.pty` ausente; `meta.terminal`/`access.terminal` falsos. Atenção: o botão Terminal da gaveta fica visível mas desabilitado com a dica `TERMINAL_UNAVAILABLE_HINT` (`drawer.ts:695-716`, `index.ts:478`). A aba "Histórico" (`/api/sessions/recent`, `history.ts:261`) é aberta pelo usuário; ver nota abaixo. | 404 JSON `{error:'rota desconhecida'}` (como o servidor real faz no fallback) ou 403 `{error}`. **`GET /api/pty/:id/stream` e `/terminal` devem responder 404/403 JSON (não SSE aberto)**; o EventSource do terminal trata CLOSED mostrando erro no painel. |
| `POST /api/spawn`, `GET /api/spawn/folders`, `POST /api/spawn/attachments` ("Novo agente") | `ui/spawn.ts:86,245,361-377` | `access.spawn` (`=== true`) => botão oculto | 403/404 JSON. |
| `POST /api/dictation` | `ui/dictation.ts:219` | `/api/dictation` GET devolve `available:false` | 404 JSON. |
| `POST /api/demo` (Configurações > "Modo demonstração"; também em `overlays.ts:120`, "Ligar demonstração" na tela vazia) | `store.ts:181`, `settings.ts:322` | **NÃO é gated por acesso.** O botão aparece. | Responder `403 {error}`: `setDemo` devolve `res.ok`=false e a UI diz "Não foi possível mudar o modo demonstração." (sem erro feio). Não use 405 nem 200. Um 404 também cai nisso. **Cuidado:** o cliente não reflete o demo no hub; o hub nunca deve ligar demo. |
| `POST /api/updates/check` ("Verificar agora") | `store.ts:192`, `ui/version.ts:205` | a seção Sobre mostra isso quando há `meta.version` válida | Responder 200 `{version, state:'off', available:false}` ou 403: com `!ok` a UI mostra "Não deu para falar com o servidor do Habblaud." Preferir 200 `state:'off'` (a linha vira "Este servidor não verifica versões novas"). Omitir `meta.updates` no snapshot dá o mesmo texto. |
| `GET /api/stats`, `/api/stats/days` ("Meu dia", ícone na barra) | `daystats.ts:62-64,201`, `daystats-model.ts:351-355` | **visível sempre** | Janela mostra erro "Não foi possível carregar..." + "Tentar de novo". Melhor degradar: 404 JSON `{error:'estatísticas indisponíveis'}` (é o que o servidor real faz sem o serviço, `stats.ts:66-69`); a mensagem vem do campo `error`. Ocultar o ícone exigiria mudar o cliente (fora do MVP). |
| `GET /api/timeline/days`, `/api/timeline/:day` (botão timelapse) | `net/timeline.ts:38,47` | visível | 404 JSON; a UI do timelapse mostra erro de carregamento (`timelapse.ts:258,364`). Recomendado 404 `{error}`. |
| `GET /api/deliveries[/file/:id]` | `deliveries.ts:243` | só com `access.remote && access.terminal && meta.terminal` | Nunca chamado (acesso falso). 404 por segurança. |
| `POST /api/remote/logout` | `access.ts:69` | só na porta remota logada | N/A; 404. |
| `/api/world/*` (conta, cena Mundo, cmd, stream) | `net/world.ts`, `world-stream.ts` | `meta.world` ausente/`enabled:false` => seção e botão Mundo ocultos | 404 JSON `{error}` (igual ao servidor com `HABBLAUD_WORLD=0`, `app.ts:341-345`). |

Regra geral para qualquer rota `/api/*` desconhecida ou proibida: **sempre JSON `{"error":"texto"}`** com 404/403/405 (o
cliente lê `error` do corpo em vários lugares; HTML ou texto puro faz `res.json()` falhar e vira "erro 404"). **Nunca
401**: só `/api/access` redireciona, mas outras telas podem tratar 401 como "sessão vencida". Usar `Allow: GET` no 405.

Nota sobre token/cookie: o hub com 401 sem token vale para a navegação e para `/api/*` do hub, mas como o cookie
`hub_token` é enviado automaticamente nas requisições same-origin (inclusive `EventSource`), o cliente não precisa tratar
nada. Liberar sem token apenas `/saude` e (opcional) `/manifest.webmanifest`.

---

## 4. Build do cliente

- `vite.config.ts:9-19`: `root: client/`, `build.outDir = dist/client`, `emptyOutDir: true`, `assetsDir: 'bundle'`,
  `assetsInlineLimit: 0`, entrada única `apps/web/index.html` (nome `main`). Resultado: `dist/client/index.html`,
  `dist/client/bundle/main-<hash>.js` (+ chunks e css com hash em `bundle/`), e o conteúdo de `apps/web/public/` copiado
  na raiz (`dist/client/assets/**`, `dist/client/manifest.webmanifest`).
- O servidor real serve `dist/client` com `createStaticHandler` (`apps/server/http/static.ts:73-129`):
  - Só GET/HEAD; outros métodos 405 `Allow: GET, HEAD` texto puro.
  - Sem `index.html` no disco: 503 `no-store` "Cliente não compilado".
  - Path traversal: `decodeURIComponent` (400 se inválido), `resolve(root, '.'+rel)` e exige `file.startsWith(root + sep)`.
  - Arquivo existente: `200` com `Content-Type` por extensão (tabela `MIME`, `static.ts:10-30`, `application/octet-stream`
    como padrão), `Content-Length`, `ETag` fraco `W/"<size hex>-<mtimeMs hex>"`, `Last-Modified`, `X-Content-Type-Options: nosniff`,
    `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`; `304` se `If-None-Match` (prioridade) ou `If-Modified-Since` casar.
  - **Cache:** `/bundle/*` => `public, max-age=31536000, immutable`; todo o resto => `no-cache` (revalida).
  - Não achou o arquivo: se começar com `/assets/` ou `/bundle/` => 404 texto `no-store` (NÃO cai no index);
    qualquer outra rota => fallback SPA: `index.html` com `no-cache`.
  - O hub pode reutilizar `createStaticHandler` (é um módulo puro do `apps/server/http`, sem estado), ou replicar essas regras.
    Se injetar a faixa "HUB · visita a ..." no `index.html`, cuidar de recalcular `Content-Length`/ETag e manter
    `no-cache`; não reescrever nomes de bundle.
- **Como o cliente descobre o build da página** (`store.ts:27-34`): `pageBuild()` extrai de `import.meta.url` do módulo
  `store` o trecho `/\/bundle\/(main-[\w-]+)\.js$/`. Isso só casa se o código do `store` estiver NO bundle principal
  `main-<hash>.js` (hoje é o caso). Em dev (`/src/net/store.ts`) retorna `undefined` e nunca avisa.
- **Como o servidor descobre o build** (`apps/server/build.ts:11-33`): lê `dist/client/index.html` e extrai
  `/bundle\/(main-[\w-]+)\.js/`; vai em `snapshot.meta.build` (`office.ts:1001`). Sem o arquivo => `undefined`.
- **Se não bate:** `checkBuild` (`store.ts:398-404`) emite `update` uma única vez por carga de página; `UpdateBanner`
  (`ui/update.ts`) mostra o aviso e `location.reload()` em 5 s (botão "Depois" cancela). **Confirmado: o cliente recarrega
  sozinho. Como o `meta.build` do snapshot de cada pessoa é o do Habblaud DELA (hash diferente do hub), isso vira loop de
  recarga a cada ~5 s no hub.** Mitigações (escolher uma, no filtro ou no `http.ts`):
  1. remover `meta.build` do snapshot enviado ao navegador (recomendado; o filtro de privacidade deve descartá-lo de
     qualquer jeito, pois é identificação de versão); ou
  2. no hub, ler o `index.html` servido, extrair o `main-<hash>` com a mesma regex e sobrescrever `meta.build`.
  Também ignorado: `mock` (`?mock=1`) e `build` vazio.
- Teste manual rápido do loop: abrir o hub e observar se aparece "O Habblaud foi atualizado. Recarregando em 5 s…".

---

## 5. Layout das salas e dependências de dados que o filtro troca

- **O cliente só desenha o que vem no snapshot.** `Sim` consome `snap.rooms/agents/accounts` e nada local sobre salas
  (`world/sim/sim.ts:172`, `RoomInfo` em `packages/protocol/types.ts:191-210`). A posição da sala deriva de `RoomInfo.slot`
  (`world/layout/room.ts:70-71`, `geometry slotRect/slotSide`); o cliente compacta as vagas livres (`Sim.compact`) e usa
  `slot` apenas como ordem (coluna = floor(vaga/2), par = norte, ímpar = sul). Não há consulta a servidor, arquivo local ou
  cwd. O `localStorage` guarda só preferências de UI (ordem/ocultar salas por id, `ui/roomorder.ts`, `prefs.ts`): com ids
  opacos novos por visita, essas preferências ficam órfãs, sem erro.
- **IDs de sala e de agente** são strings opacas para o cliente: chaves de mapas (`roomIndex`, `agentIndex`),
  `agent.roomId` deve referenciar um `room.id` existente. Regras: **sem `/`** nos ids de agente (as rotas de agente
  assumem isso, `app.ts:99-106`), seguros em URL, estáveis entre snapshots da mesma pessoa (senão a gaveta aberta e as
  animações reiniciam) e **sem o prefixo `demo:`** (`isDemoId` trata como demo).
- **`RoomInfo.path`** = nome (opaco): usado só para exibição (`sidebar.ts:253-254`, `shortPath` para o rótulo e title;
  `roomrename.ts:48` usa `path.split(/[\\/]/).pop()` para a dica de renomear; `terminal.ts:871`). Qualquer string funciona.
  `name`, `seed`, `slot` (número inteiro >= 0), `createdAt` (número) são obrigatórios.
- **`AgentInfo.sessionId` e `account`:** o cliente usa `account` como chave para `snap.accounts` (cor/etiqueta da conta,
  `overlay.ts:874,908`, `widgets.ts:19-27`) e como parte do identificador de sessão do histórico (`history.ts`) e do
  terminal (`/api/sessions/:account/:sessionId/terminal`). **`accounts: []` é seguro**: quando a conta não existe no mapa
  o código usa `acc ?` / `fallbackShort(id)` e cor padrão `#8b98b3` (a etiqueta mostra as iniciais do id da conta).
  `sessionId` opaco não quebra nada além do histórico, que não funcionará (não oferecido).
  Se quiser ocultar a "etiqueta de conta" estranha, mantenha `account` como string curta fixa (ex. `"."`); ainda sem entrada
  em `accounts` o cliente desenha o chip com a cor neutra.
- **`ptys` omitido**: opcional (`packages/protocol/types.ts:338`, `office.ts:988-993` só o inclui se existir). `meta.pty` ausente
  = terminal interativo desligado. Seguro.
- **`meta.terminal` falso/ausente**: seguro; é o estado do "Habblaud acessível além do loopback" (a UI explica que o
  terminal está indisponível). **`meta.messages` ausente**: seguro.
- **`meta.sources`**: tem que ser array (pode ser `[]`); o cliente o lê na barra de status (`topbar`), não usa o conteúdo
  para desenhar.
- **`meta.world`, `meta.updates`**: omitir os dois (ver seções 1 e 3).
- **`meta.demo`**: `false` (se `true`, o selo "DEMO" aparece na barra, `topbar.ts:194`).
- **Campos de agente com dado pessoal que o filtro deve limpar:** `recent[].text/detail` (comandos, caminhos),
  `tasks`, `shells[].command`, `permission` (`input`), `asking`, `waitingFor`, `canMessage`. O cliente tolera arrays
  vazios e campos opcionais ausentes (`recent: []` e `tasks: []` são o padrão de agente recém-criado, `office.ts:331-345`).
- **Nada quebra com:** ids opacos, `path`=nome, `sessionId`/`account` opacos, `accounts: []`, `ptys` ausente. O que
  quebra silenciosamente: `rev` regressivo com o mesmo `startedAt` (snapshot ignorado), `agent.roomId` sem sala
  correspondente (o agente some), `slot` duplicado entre salas (sobreposição visual), `meta.build` divergente (loop de
  recarga) e `/api/access` 401 (redireciona para `/login`).

---

## 6. Stubs recomendados (hub somente leitura)

Todas as respostas JSON com `Content-Type: application/json; charset=utf-8`. Erro sempre `{"error":"..."}`.

| Rota | Resposta mínima |
|---|---|
| `GET /` + SPA fallback (`/v/<pessoa>` etc.) | `index.html` do build (`no-cache`), com faixa HUB; `/bundle/*` `immutable`; `/assets/*` e `/bundle/*` inexistentes = 404 |
| `GET /api/stream` | SSE: `retry: 2000\n\n`, `event: snapshot` (filtrado, **sem `meta.build`**), `event: feed` com `[]`, ping `: ping\n\n` a cada 15 s; snapshot novo a cada mudança. Pessoa offline: snapshot vazio (`rooms:[]`, `agents:[]`, `accounts:[]`), nunca erro HTTP |
| `GET /api/snapshot` | 200, o mesmo snapshot filtrado, `serverTime: Date.now()` |
| `GET /api/access` | 200 `{"remote":false,"local":false,"permissions":false,"messages":false,"terminal":false,"spawn":false}` (**nunca 401**; sem `world`) |
| `GET /api/agents/:id` | 200 `{"agent":<AgentInfo do snapshot>,"history":<agent.recent ou []>}`; id desconhecido: 404 `{"error":"agente não encontrado"}` (a gaveta cai em `recent` sem erro) |
| `GET /api/health` (opcional) | 200 `{"ok":true}` |
| `GET /api/dictation` | 200 `{"available":false}` (ou 404 `{error}`; ambos somem o microfone) |
| `GET /api/stats`, `/api/stats/days` | 404 `{"error":"estatísticas indisponíveis"}` |
| `GET /api/timeline/*` | 404 `{"error":"rota desconhecida"}` |
| `GET /api/updates` | 200 `{"version":"<versão do hub>","state":"off","available":false}` |
| `POST /api/updates/check` | 200 `{"version":"<versão do hub>","state":"off","available":false}` |
| `POST /api/demo` | 403 `{"error":"somente leitura"}` (o cliente lê só `res.ok`) |
| `POST /api/messages`, `/api/rooms/rename`, `/api/permissions/*`, `PUT/DELETE /api/agents/:id/character`, `POST /api/agents/:id/{stop,takeover}`, `POST /api/pty*`, `POST /api/spawn*` | 405 `{"error":"hub somente leitura"}` com `Allow: GET` (SPEC: qualquer não-GET = 405) |
| `GET /api/messages/:id`, `/api/permissions/:id`, `/api/pty/*`, `/api/agents/:id/terminal`, `/api/sessions/*`, `/api/spawn/*`, `/api/deliveries*`, `/api/world/*` | 404 `{"error":"rota desconhecida"}` (nunca abrir SSE vazio nem devolver HTML) |
| qualquer outra `/api/*` | 404 `{"error":"rota desconhecida"}` |
| `GET /saude` | 200 `{"ok":true}` sem token (alcance) |

Observação sobre o SPEC §7 ("qualquer outro método = 405"): é compatível com o cliente. Só `POST /api/demo` e
`POST /api/updates/check` são chamáveis sem gating (botões visíveis); com 405 ambos caem em mensagem amigável também
(`!res.ok`), então o 403/200 acima é uma preferência de redação, não requisito. Os POST do corpo do cliente nunca dependem
de 2xx para o carregamento.
