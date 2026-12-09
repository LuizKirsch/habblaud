# Habblaud Hub: especificação do MVP (documento de coordenação)

Fonte da verdade para quem implementa. Plano completo, com o raciocínio e as hipóteses, em
`o plano do MVP (fora do repositório)` (somente leitura para os agentes).

## 1. O que se constrói

Cada pessoa do time roda o **Habblaud do fork normalmente** (interface local em `127.0.0.1:4747`, tudo como hoje). Um
módulo novo **também envia** o escritório dela a um **hub** (só no PC do dono, em Docker). Para ver os outros, a pessoa
abre o endereço do hub no navegador. **Somente leitura**: o hub nunca manda comando a ninguém.

```
Habblaud pessoal ──(WebSocket de saída, filtrado por nível)──▶ HUB ◀── navegador (SSE, o cliente atual do Habblaud)
```

Fora do MVP: contas por pessoa, TLS, bloqueio, cidade, executável, automações, "/", pausa em tempo de execução,
transcript/terminal/entregas no hub.

## 2. Regras para TODOS os agentes

1. Trabalhe só em `a raiz deste repositório`, branch `time`. **Não toque em nenhum outro diretório** (em especial,
   nada de `outros projetos`, `outras cópias do Habblaud` nem `/mnt/c/...` (fora do repo), exceto ler o plano).
2. **Edite só os arquivos que são seus** (seção 3). Precisa de mudança em arquivo de outro dono? Não faça: descreva no
   relatório final.
3. **Nunca** `git commit`, `git push`, `git checkout`, `git stash`, `git reset`, nem qualquer comando git que mude estado.
   Só leitura (`git status`, `git diff`, `git log`).
4. **Não rode `npm ci`/`npm install` na raiz** (já instalado). No diretório `apps/hub/` só rode `npm install` se a tarefa for
   sua (dona de `apps/hub/package.json`).
5. **Memória do PC é limitada.** Rode **só os testes do que você escreveu**, um arquivo por vez:
   `npx vitest run caminho/do/arquivo.test.ts`. Nunca `npm test`, nunca pasta inteira, nunca `--parallel`/`--watch`.
   Evite `vite build` (pesado); `npm run typecheck` pode rodar (é rápido).
6. **Estilo do repositório** (leia `CONTRIBUTING.md` e `AGENTS.md` da raiz antes): comentários em português explicando o
   **motivo**, nunca o óbvio; identificadores e textos como no código existente; o servidor do Habblaud **não tem
   dependências de runtime** e continua assim; todo texto visível ao usuário no servidor passa por `tr('texto em PT')`
   com as traduções em `packages/protocol/locales/` (conferir com `npm run i18n:check`).
7. **Segurança**: nada de segredo em log; nada de `eval`; entrada externa sempre validada; sem rede além do que a tarefa
   pede. O hub **não envia comando** ao Habblaud pessoal (canal só de avisos).
8. **Relatório final** (curto): arquivos criados/alterados, testes executados e resultado real (cole a linha de resumo do
   vitest), decisões tomadas, pontos em aberto. Se algo falhou, diga que falhou.

## 3. Donos dos arquivos

| Agente | Arquivos |
|---|---|
| P (protocolo) | `packages/protocol/hub/protocol.ts`, `packages/protocol/hub/protocol.test.ts` |
| F (filtro) | `packages/protocol/hub/filter.ts`, `packages/protocol/hub/filter.test.ts` |
| R (análise do cliente) | `apps/hub/NOTAS-CLIENTE.md` (só relatório; não altera código) |
| G (gateway do hub) | `apps/hub/src/gateway.ts`, `apps/hub/src/store.ts`, `apps/hub/src/gateway.test.ts` |
| H (HTTP do hub) | `apps/hub/src/http.ts`, `apps/hub/src/index.ts`, `apps/hub/public/*`, `apps/hub/src/http.test.ts` |
| U (módulo de envio) | `apps/server/hub/config.ts`, `apps/server/hub/uplink.ts`, `apps/server/hub/uplink.test.ts`, **e** um bloco mínimo em `apps/server/index.ts` |
| D (Docker) | `apps/hub/package.json`, `apps/hub/tsconfig.json`, `apps/hub/vitest.config.ts`, `apps/hub/build.mjs`, `apps/hub/Dockerfile`, `apps/hub/docker-compose.yml`, `apps/hub/.env.example`, `apps/hub/README.md` |
| T (integração) | `apps/hub/src/integracao.test.ts` |
| Doc | entrada em `CHANGELOG.md` ("Não lançado"), `apps/hub/LEIA-ME-TIME.md` |

## 4. Contrato: `packages/protocol/hub/protocol.ts` (agente P implementa; os outros codam contra estes nomes)

```ts
export const PROTOCOLO_VERSAO = 1;
export const NIVEIS = ['fechado', 'discreto', 'status', 'aberto'] as const;
export type Nivel = (typeof NIVEIS)[number];
export const LIMITES = { bytesMaximos: 256 * 1024, intervaloMinimoMs: 1000, nomeMin: 3, nomeMax: 20 } as const;
export const CODIGOS_ERRO = ['formato','token','nome','nome_em_uso','tamanho','frequencia','versao','nivel'] as const;
export type CodigoErro = (typeof CODIGOS_ERRO)[number];

// Coletor (Habblaud pessoal) -> Hub
export type MensagemColetor =
  | { t: 'hello'; v: number; token: string; nome: string; nivel: Nivel; versao: string }
  | { t: 'snapshot'; rev: number; snapshot: OfficeSnapshot }   // já filtrado pelo nível
  | { t: 'nivel'; nivel: Nivel }                                // 'fechado' = parar de compartilhar
  | { t: 'ping' };

// Hub -> Coletor (só avisos; NENHUM comando que aja no Habblaud pessoal)
export type MensagemHub =
  | { t: 'welcome'; v: number; limites: { bytesMaximos: number; intervaloMinimoMs: number } }
  | { t: 'ack'; rev: number }
  | { t: 'erro'; codigo: CodigoErro; detalhe?: string }
  | { t: 'pong' };

export function parseNomePessoa(bruto: unknown): string | undefined;   // 3..20, letras/dígitos/espaço/_/-; trim; sem < > & " ' / \
export function parseMensagemColetor(texto: string): { ok: true; msg: MensagemColetor } | { ok: false; erro: CodigoErro };
export function parseMensagemHub(texto: string): { ok: true; msg: MensagemHub } | { ok: false; erro: CodigoErro };
export function serializar(msg: MensagemColetor | MensagemHub): string;

export interface ResumoPessoa { nome: string; nivel: Nivel; agentes: number; trabalhando: number; esperando: number; atualizadoEm: number }
export function resumir(nome: string, nivel: Nivel, snapshot: OfficeSnapshot, agora: number): ResumoPessoa;
```

`OfficeSnapshot` vem de `packages/protocol/types.ts` (import de tipo apenas). `parseMensagemColetor` valida a **forma** (tipos dos campos, `rev`
inteiro, `snapshot.rooms`/`snapshot.agents` arrays); o conteúdo é responsabilidade do filtro. Rejeita tamanho acima de
`LIMITES.bytesMaximos` com `tamanho`.

## 5. Contrato: `packages/protocol/hub/filter.ts` (agente F implementa; U usa)

```ts
export function filtrarSnapshot(snapshot: OfficeSnapshot, opcoes: { nivel: Nivel; pessoa: string }): OfficeSnapshot;
export function mascararSegredos(texto: string): string;
```

**Regras (lista de PERMITIDOS, nunca de bloqueados):** o resultado é construído campo a campo a partir de um conjunto
explícito. Campo que ninguém liberou não sai, nem em versões futuras do tipo. O resultado precisa continuar com a forma de
`OfficeSnapshot`, para o **cliente atual desenhar sem mudança**.

| Dado | discreto | status | aberto |
|---|---|---|---|
| Sala: nome | "Sala N" | nome do projeto | nome do projeto |
| Sala: `id` e `path` | **ids opacos** (`sala-<n>`); `path` = o próprio nome | idem | idem |
| Agente: `id`, `parentId` | **ids opacos** (`<pessoa>:<n>`), reescritos de forma consistente com `roomId` e `parentId` | idem | idem |
| Agente: nome, `look`, `kind`, `provider`, `role`, `seed`, `parts`, `startedAt`, `statusSince` | sai | sai | sai |
| Agente: `status` | sai | sai | sai |
| Agente: `waitingFor` | não | sai (mascarado) | sai (mascarado) |
| Agente: `activity`, `recent`, `tasks`, `title`, `shells` | **não** | **não** | sai (todo texto passa por `mascararSegredos`) |
| Agente: `gitBranch`, `model`, `stats` | não | não | sai |
| Agente: `sessionId`, `account`, `permissionMode` | **nunca** (`sessionId` e `account` viram valores opacos) | idem | idem |
| `accounts` | `[]` | `[]` | uso do plano **sem** e-mail nem identificador real (ver `AccountInfo`); na dúvida, `[]` |
| `ptys` | omitido | omitido | omitido |
| `meta` | reconstruído (demo=false, sources=[], terminal=false) | idem | idem |
| Caminhos de arquivo e pastas em qualquer texto livre | n/a | n/a | **substituir** o prefixo do diretório pessoal (`/home/x`, `C:\Users\x`) por `~` |

`mascararSegredos`: cobre pares `chave=valor`/`chave: valor` com nomes como token, secret, password, passwd, senha,
api_key, apikey, authorization, bearer; prefixos de chave conhecidos (`sk-…`, `ghp_…`, `xox…`, `AKIA…`); sequências
longas (≥ 32) de base64/hex. Substitui o valor por `***`. É melhor mascarar demais do que de menos.

Testes obrigatórios: um snapshot "recheado" de segredos e caminhos (`/home/fulano/...`, e-mails, tokens, `sessionId`,
nome da pasta da conta) não pode vazar **nada** em nenhum nível; e cada nível não pode emitir campo de outro. Leia
`AgentInfo`, `RoomInfo`, `AccountInfo` e `OfficeSnapshot` **inteiros** em `packages/protocol/types.ts` para montar a lista.

## 6. Módulo de envio (agente U): `apps/server/hub/`

- **Config** (`config.ts`, por variáveis de ambiente, lidas aqui e não em outro lugar): `HABBLAUD_HUB_URL` (ex.:
  `ws://192.168.0.10:4800`; sem ela, **o módulo fica desligado**), `HABBLAUD_HUB_TOKEN`, `HABBLAUD_HUB_NOME`,
  `HABBLAUD_HUB_NIVEL` (padrão **`discreto`**, o mais conservador; o time aponta `aberto` explicitamente).
  Valores inválidos: módulo desligado com aviso no log (nunca quebra o Habblaud).
- **Uplink** (`uplink.ts`): usa o `WebSocket` global do Node (padrão de `apps/server/world/uplink.ts`; leia-o como modelo).
  Sobe `hello`, depois `snapshot` filtrado (`filtrarSnapshot`) a cada mudança, no máximo **1 por segundo**, só se o `rev`
  mudou. Reconexão com espera crescente (1 s até 30 s). `nivel: 'fechado'` = para de enviar e avisa o hub.
  **Nunca lança**: falha vai para o log (`log.warnOnce`). Se o hub cair, o Habblaud local segue igual.
- **Ligação em `apps/server/index.ts`**: o menor diff possível (um bloco depois da criação do `Hub`/`office`, e o `stop()` no
  `shutdown`). Fonte do snapshot: o objeto `hub` de `apps/server/http/sse.ts` (`hub.current()` e o callback de snapshot novo).
- Ao iniciar (com módulo ligado), uma linha de log clara: "Compartilhando com <host> como <nome> (nível <nível>)".
- Padrão de testes do World para o transporte falso: `apps/server/test/fake-world.ts` e `apps/server/world/uplink.test.ts`.

## 7. Hub (`apps/hub/`): programa à parte, em Docker

- Node 22+, TypeScript compilado por `esbuild` (já é devDependency da raiz) para `apps/hub/dist/hub.js`. **Única dependência de
  runtime: `ws`** (em `apps/hub/package.json`). Importa `../shared/hub/*` por caminho relativo (o esbuild empacota).
- Variáveis: `HUB_PORT` (padrão 4800), `HUB_BIND` (padrão `0.0.0.0` dentro do contêiner), `HUB_TOKEN` (**obrigatório**,
  ≥ 16 caracteres; sem ele o hub **recusa subir**), `HUB_CLIENT_DIR` (onde está o build do cliente do Habblaud).
- **Gateway (G):** `WebSocketServer` em `/coletar`. `hello` com token errado/versão errada = `erro` e fecha. Nome único:
  segunda conexão com o mesmo nome substitui a primeira. Limite de tamanho (`LIMITES.bytesMaximos`) e de frequência
  (`intervaloMinimoMs`) por conexão. Guarda em memória só o **último snapshot** de cada pessoa. Pessoa sai da lista 30 s
  depois de desconectar. Expõe um emissor de eventos para o HTTP (`pessoa:atualizada`, `pessoa:saiu`).
- **HTTP (H):** somente GET (qualquer outro método = 405). Acesso: `?token=` na primeira visita vira cookie
  `hub_token` (HttpOnly, SameSite=Lax); sem token válido = 401. Rotas:
  - `GET /` lista de pessoas online (nome, nível, agentes, esperando, trabalhando) com atualização ao vivo; link
    `/v/<pessoa>`. **O nome da pessoa é texto de terceiro: escapar para HTML.**
  - `GET /v/<pessoa>` grava o cookie `hub_visita` e entrega o cliente atual (`index.html` do build) com uma **faixa fixa
    no topo**: "HUB · visita a <pessoa> · somente leitura · voltar à lista".
  - `GET /api/stream` (SSE no formato do Habblaud: `event: snapshot` com o escritório inteiro e `event: feed` com `[]`)
    e `GET /api/snapshot` da pessoa do cookie `hub_visita`.
  - `GET /api/agents/:id` montado a partir do agente do último snapshot (formato exato descrito em `NOTAS-CLIENTE.md`).
  - Respostas mínimas para as demais rotas que o cliente chama no carregamento (lista em `NOTAS-CLIENTE.md`).
  - Arquivos estáticos do cliente (`HUB_CLIENT_DIR`) **sem path traversal**.
  - `GET /baixar` página com as instruções para o time (variáveis `HABBLAUD_HUB_*` já preenchidas com o endereço e o token).
  - `GET /saude` sem token: `{ok:true}`, para o teste de alcance.
- **Docker (D):** build com o contexto na **raiz do repositório** (precisa de `packages/protocol/`, do cliente e do hub). Imagem final
  enxuta, usuário não-root, `read_only`, `cap_drop: ALL`, `no-new-privileges`, porta publicada configurável, token por
  variável (`${HUB_TOKEN:?defina o token}`), sem volume.

## 8. Critérios de pronto do MVP

1. Filtro: nenhum vazamento em nenhum nível (testes de canário verdes).
2. Hub sobe só com `HUB_TOKEN`; recusa token errado; somente leitura.
3. Habblaud local continua igual com o módulo ligado e com o hub fora do ar.
4. Integração: um "colega" fictício aparece na lista e seu escritório sai no `/api/stream` filtrado.
5. `npm run typecheck` e `npm run i18n:check` passam.
