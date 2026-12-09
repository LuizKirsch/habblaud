# Comandos ("/compact"...) pelas mensagens do escritório

Opt-in, desligado por padrão. Notas de desenho da Fase 7b.

## Por que hoje não funciona

O plugin entrega cada mensagem com `$.prompt.submit({ text, asUser: true })`. No Claude Code 2.1.334 (o instalado
nesta máquina) a checagem do host recusa ali qualquer texto cujo `trimStart()` comece com `/`:

> `$.prompt.submit submits a prompt to the model; a text beginning with / would run a command as the user; run one
> with $.command.run({ command })`

O servidor do Habblaud não bloqueava nada: a recusa nasce no Claude Code e volta à página pelo ack como falha.

## A API usada: `$.command.run`

Lido no próprio binário 2.1.334 (o repositório não guarda os tipos do mod; `.claude-plugin/types/` é gerado e
ignorado pelo git):

- assinatura: `$.command.run({ command, args? })`, `command` sem a barra (`"compact"`), `args` em texto;
- monta `/<command> <args>` e põe na fila da sessão como prompt com origem `plugin` (o mesmo caminho do
  `$.prompt.submit`); a promessa resolve quando o comando roda ou rejeita com o motivo;
- recusa (rejeita) se não há comando com o nome na sessão, se um mod de organização tenta rodar comando de um mod
  pessoal, e em algumas situações ligadas ao `session.start` (`startCommandRefusal`, ver riscos);
- o log do próprio Claude Code registra só o tamanho (`$.command.run (plugin): N chars queued`).

`claude plugin validate --strict mod/habblaud-mensagens` agora lista `$.command.run (via runOne)` nas chamadas e
`HABBLAUD_MENSAGENS_COMANDOS` nas variáveis lidas. O `mod/README.md` ("O que ele acessa") precisa ser atualizado
com essa saída por quem é dono dele.

## Caminho da mensagem

```
página (127.0.0.1:4747) ──POST /api/messages──▶ apps/server/messages/http.ts ──▶ registry.parseSend ──▶ fila
                                                   │ 403 se "/..." pela porta remota      │ 400 se "/..." fora das regras
plugin (cada sessão) ──POST /api/mod/inbox──▶ recebe o texto ──▶ "/..." e opt-in ligado? ── sim ─▶ comandoDe ─▶ $.command.run
                                                                              └── não ─▶ $.prompt.submit (como antes)
                     ──POST /api/mod/inbox/ack──▶ resultado de cada uma
```

## Regras (iguais no servidor e no plugin)

| Regra | Onde |
|---|---|
| Opt-in `HABBLAUD_MENSAGENS_COMANDOS`: vazio, `0`, `off`, `false`, `no` = desligado; `1`/`on`/`true` = lista padrão; `compact,model` = só essa lista; lista com nome inválido = desligado | `apps/server/messages/comandos.ts` (`comandosPermitidos`) e `hooks/register.ts` (cópia) |
| Lista padrão: `/compact`, `/clear`, `/context`, `/cost`, `/model`, `/help`, `/status`: só mexem na conversa ou mostram informação. Nada de `/install-github-app`, `/permissions`, `/hooks`, `/mcp`, `/plugin`, `/config`, `/init`, `/login`, nem comandos de plugin/skill (que podem fazer qualquer coisa) | idem |
| Uma linha só: qualquer caractere de controle (`\r`, `\n`, tab) ou U+2028/2029 depois do trim recusa | `recusaComando` / `comandoDe` |
| No máximo 500 caracteres (comando + argumentos) | idem |
| Nome `^[a-z][a-z0-9_:-]{0,63}$`, comparado em minúsculas | idem |

Desligado, nada muda: a mensagem segue pelo `$.prompt.submit` e a recusa do Claude Code chega à página como hoje.
O servidor só confere as regras quando o opt-in está ligado nele. O plugin confere de novo com o opt-in do ambiente
da sessão. **Os dois precisam estar ligados** para um comando rodar. Com só o servidor ligado, o plugin recusa como
hoje. Com só o plugin ligado, o servidor deixa passar e o plugin aplica a lista dele.

## Segurança

- **Só o Habblaud local.** `POST /api/messages` só existe com as mensagens ligadas (trava do terminal: porta presa
  ao loopback) e exige Host local (`http/app.ts`, `trusted`) e Origin local (`http/guard.ts`, contra CSRF). A porta
  remota (celular com login e `HABBLAUD_REMOTE_ALLOW=messages`) pode mandar mensagens comuns. Para comandos,
  `apps/server/messages/http.ts` responde **403 sempre**, com o opt-in ligado ou não, porque o plugin não sabe de onde a
  mensagem veio.
- **O hub não chega a essa rota.** O uplink (`apps/server/hub/uplink.ts`) abre um WebSocket de saída, só envia
  `hello/snapshot/nivel/ping` e só aceita `welcome/ack/erro/pong` (`parseMensagemHub`). Nenhuma mensagem do hub vira
  chamada HTTP local ou entrada na fila. O hub em si não tem rota de escrita para o Habblaud pessoal (SPEC §1).
  Visitante do hub = só leitura.
- **Nada do conteúdo em log.** O servidor não loga o texto (nunca logou). A atividade do feed ("Mensagem pelo
  Habblaud"), que vai à página e, conforme o nível, ao hub, mostra de um comando só `/nome`, sem os argumentos
  (`activityText` em `registry.ts`). O plugin não loga nada. As recusas citam só o nome.
- `!` (modo shell do terminal) não muda: pelo `$.prompt.submit` o texto vai ao modelo como prompt, não ao shell.

## Testes

- `apps/server/messages/comandos.test.ts` (vitest): leitura da variável, permitido, não permitido, quebra de linha,
  comprimento, `parseSend` ligado e desligado, 403 pela porta remota.
- `tests/habblaud-mensagens.test.ts` (`claude plugin test`): desligado (a recusa do host continua), ligado
  (permitido vai pelo `command.run`, texto comum pelo `prompt.submit`), recusas sem tocar na sessão, funções puras.

## Riscos e lacunas

- **Não testado numa sessão real.** O kit de testes simula o `command.run`. Não sei se um comando rodado de dentro
  de um `$.clock.every` agendado no `session.start` cai no `startCommandRefusal`. Se cair, a página mostra a falha
  com o motivo do Claude Code. Conferir com `claude --plugin-dir mod/habblaud-mensagens` antes de confiar.
- O que a promessa do `$.command.run` resolve não está nos tipos (não instalados). O plugin trata `{ drop }` como
  recusa e qualquer outra coisa como sucesso. Passados 2 s sem resposta, conta como entregue, como já acontece com
  as mensagens.
- `/clear` troca a conversa: as mensagens seguintes daquele agente falham com "a conversa do agente mudou", porque
  cada mensagem vale só para a sessão em que foi mandada. Para manter o comportamento antigo, tire `clear` da lista.
- `/model <nome>` muda o modelo (e o custo) da sessão. `/compact <instruções>` passa texto livre ao modelo, numa linha.
- No Docker, o servidor só vê `HABBLAUD_MENSAGENS_COMANDOS` se o `docker-compose.yml` repassar a variável (hoje não
  repassa, e o arquivo não é meu). Sem ela, o servidor fica desligado: não confere as regras antes da fila, mas o
  403 da porta remota continua e o plugin ainda aplica a lista dele.
- A lista é configurável. Quem listar comandos de plugin ou skill assume o que eles fazem.
