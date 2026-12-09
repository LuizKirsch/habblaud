---
name: atualizar-client
description: Atualiza o Habblaud do time (fork, branch time) que já foi instalado com /instalacao-client, reconstrói e reinicia só a instância do time mantendo o compartilhamento. Uso: /atualizar-client [token]
disable-model-invocation: true
---

# Atualizar o Habblaud do time

Para quem já instalou com `/instalacao-client`. Responda em português, uma linha por etapa.

Regras:
- **Nunca** `git commit`, `git push`, nem comandos que descartam alterações locais. Só `fetch` e `pull --ff-only`.
- Nunca grave o token em arquivo do repositório nem em log. Não mexa no Habblaud de outra porta (ex.: o 4747 do colega, se a instância do time está na 4749).
- Se algo falhar, pare, mostre o erro em uma frase e diga o que fazer. Sem `sudo`.

## 1. Achar a instalação
- Se o diretório atual é o repositório (`git remote -v` com `LuizKirsch/habblaud`, existe `apps/server/hub/`), use-o; senão use `~/habblaud-time`. Se não existir, diga para rodar `/instalacao-client` e pare.
- `git status --short`: se houver alterações locais, pare e peça ao colega para resolver (não descarte nada).

## 2. Atualizar o código
```sh
git fetch origin time && git checkout time && git pull --ff-only origin time
npm ci --no-audit --no-fund
npm run build
```
Avise que demora alguns minutos. Se o `pull --ff-only` falhar, a branch local divergiu: pare e avise.

## 3. Reiniciar só a instância do time
1. Leia o PID em `~/.habblaud-time/habblaud.pid`, confira que existe e é `node` (`ps -p <pid> -o comm=`) e mate **só esse PID** (`kill <pid>`); nunca por nome.
2. Se existir `~/.habblaud-time/iniciar.sh`, rode-o. Senão, peça URL do hub, nome e token (o `[token]` do argumento; pode ser o pessoal) e inicie como na etapa 5 do `/instalacao-client`, com a mesma porta, `HABBLAUD_DATA_DIR=~/.habblaud-time` e `HABBLAUD_HOST=127.0.0.1`.
3. Espere uns 8 segundos e procure em `~/.habblaud-time/habblaud.log` a linha `Compartilhando com <url> como <nome>`. Se aparecer `erro token`, o dono passou a usar token pessoal: peça o novo e reinicie com ele.

## 4. Chat
Se o colega usa o chat, rode `npm run mod:install -- --sem-permissoes` de novo (é idempotente) e peça uma sessão nova do Claude Code ou `/reload-plugins`.

## 5. Fechamento
Diga a versão (`git log -1 --oneline`), que o escritório voltou ao hub e que as novidades estão no `CHANGELOG.md`.
