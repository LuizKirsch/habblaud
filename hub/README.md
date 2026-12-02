# Habblaud Hub

Hub do Habblaud: recebe o escritório de quem compartilha (módulo de envio do Habblaud pessoal) e mostra a lista de
pessoas online para o time. É **somente leitura**: o hub não manda comando para ninguém.

## Como subir

Dentro da pasta `hub/`:

```sh
cp .env.example .env
# edite o .env e preencha HUB_TOKEN (gere com: openssl rand -hex 24)
docker compose up --build -d
```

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
| `HUB_PUBLICAR` | `4800` | Porta publicada no PC do dono. |

Dentro do contêiner o hub escuta em `HUB_PORT=4800` e `HUB_BIND=0.0.0.0`.

## Atenção

- **Sem TLS.** O tráfego, inclusive o token, vai em texto puro.
- **Só para rede local fechada.** Não exponha a porta na internet.
- O hub guarda só o último snapshot de cada pessoa, em memória. Reiniciar o contêiner limpa a lista.
