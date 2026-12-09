# Habblaud Hub

Hub do Habblaud: recebe o escritório de quem compartilha (módulo de envio do Habblaud pessoal) e mostra a lista de
pessoas online para o time. É **somente leitura**: o hub não manda comando para ninguém.

## Como subir

Na raiz do repositório (depois de `npm ci`):

```sh
cp apps/hub/.env.example apps/hub/.env
# edite o apps/hub/.env e preencha HUB_TOKEN (gere com: openssl rand -hex 24)
npm run hub:up      # constrói e sobe o hub
npm run hub:logs    # acompanha os logs
npm run hub:down    # derruba o hub
```

O Habblaud pessoal de cada pessoa sobe com outro comando, `npm run docker:up`, também na raiz.

## Teste de alcance

Sem token, `/saude` responde `{"ok":true}`:

```sh
curl http://<ip-do-pc>:4800/saude
```

Para entrar no hub pelo navegador, abra `http://<ip-do-pc>:4800/?token=<HUB_TOKEN>` (o token vira cookie na primeira visita).

## Variáveis

| Variável | Padrão | Uso |
|---|---|---|
| `HUB_TOKEN` | (obrigatório) | Token de acesso, com pelo menos 16 caracteres. Sem ele o hub não sobe. |
| `HUB_TOKENS` | (vazio) | Token por pessoa para publicar: `nome=token,nome2=token2`. Vazio, `HUB_TOKEN` vê e publica. Preenchido, `HUB_TOKEN` só serve para visitar. Malformada, o hub não sobe. |
| `HUB_PUBLICAR` | `4800` | Porta publicada no PC do dono. |

Dentro do contêiner o hub escuta em `HUB_PORT=4800` e `HUB_BIND=0.0.0.0`.

## Token por pessoa (`HUB_TOKENS`)

Sem `HUB_TOKENS`, quem tem o link de visita também publica, e pode publicar com o nome de outra pessoa. Com
`HUB_TOKENS`, cada Habblaud só entra com o token do próprio nome, e o `HUB_TOKEN` fica só para o navegador.

- **Gerar:** um por pessoa, com `openssl rand -hex 24`. O nome é o mesmo de `HABBLAUD_HUB_NOME` (maiúsculas contam).
  O token pessoal não pode repetir o de outra pessoa nem o `HUB_TOKEN`.
- **Distribuir:** cada pessoa recebe **só o dela**, em `HABBLAUD_HUB_TOKEN`. Na skill `/instalacao-client`, o segundo
  argumento passa a ser o token **pessoal**. O link de visita continua com o `HUB_TOKEN`.
- **Revogar:** tire a pessoa (ou troque o token dela) no `HUB_TOKENS` e recrie o contêiner (`docker compose up -d`).
- **Migrar sem derrubar ninguém:** (1) preencha `HUB_TOKENS` no `.env`, sem recriar o contêiner, e o hub continua no
  modo antigo; (2) entregue a cada pessoa o token dela e peça que troque `HABBLAUD_HUB_TOKEN` (vale no próximo
  reinício do Habblaud); (3) só então recrie o contêiner (`docker compose up --build -d`: a primeira vez precisa da imagem nova, com
  suporte a `HUB_TOKENS`). Quem ainda não trocou passa a receber erro `token` e
  reconecta sozinho quando trocar. O link de visita não muda.

O log de início do hub diz qual modo está ativo, sem mostrar tokens.

## `GET /api/colegas`

Para o menu "Time" do Habblaud de cada pessoa. Header `Authorization: Bearer <token>` (aceita `HUB_TOKEN` e, com `HUB_TOKENS`, qualquer token pessoal); sem ele ou errado, 401.
Devolve só quem está online e não `fechado`: `[{ "nome": "Ana", "agentes": 2 }]`. Sem snapshot, projeto ou nível; `Cache-Control: no-store`, sem CORS.

## Atenção

- **Sem TLS.** O tráfego, inclusive o token, vai em texto puro.
- **Só para rede local fechada.** Não exponha a porta na internet.
- O hub guarda só o último snapshot de cada pessoa, em memória. Reiniciar o contêiner limpa a lista.
