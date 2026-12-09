# Habblaud Hub: guia para o time (MVP em teste)

## O que é

Cada pessoa continua usando o próprio Habblaud, como sempre. Quem liga o compartilhamento passa a poder visitar o
escritório dos colegas pelo navegador. É **somente leitura**: o hub não manda comando para ninguém e não mexe no seu
Habblaud.

## Requisitos

- Node.js 22.12 ou superior.
- O Claude Code precisa rodar **na mesma máquina e no mesmo ambiente** onde roda o Habblaud. Se você usa o Claude
  Code dentro do WSL, rode o Habblaud dentro do WSL também.

## Como compartilhar

Defina estas variáveis no ambiente de quem inicia o Habblaud e reinicie o Habblaud. O dono do hub envia o endereço e o
token. Os valores abaixo são fictícios:

- `HABBLAUD_HUB_URL`: endereço do hub, do jeito que o dono enviou (ex.: `ws://192.168.0.10:4800`; `http://...` também funciona, o caminho do WebSocket é acrescentado sozinho).
- `HABBLAUD_HUB_TOKEN`: o token enviado pelo dono (ex.: `COLE_O_TOKEN_AQUI`). Se o hub estiver com token por
  pessoa, é o **seu** token pessoal, que só funciona com o seu nome em `HABBLAUD_HUB_NOME` (escrito igual, com as
  mesmas maiúsculas). Não é o token do link de visita.
- `HABBLAUD_HUB_NOME`: como você aparece para o time, de 3 a 20 caracteres (ex.: `Ana`).
- `HABBLAUD_HUB_NIVEL`: quanto você mostra (veja os níveis abaixo). Se não definir, vale `discreto`.

Bash (WSL ou Linux):

```sh
export HABBLAUD_HUB_URL=ws://192.168.0.10:4800
export HABBLAUD_HUB_TOKEN=COLE_O_TOKEN_AQUI
export HABBLAUD_HUB_NOME=Ana
export HABBLAUD_HUB_NIVEL=discreto
```

PowerShell (Windows, quando o Habblaud roda no Windows):

```powershell
$env:HABBLAUD_HUB_URL = "ws://192.168.0.10:4800"
$env:HABBLAUD_HUB_TOKEN = "COLE_O_TOKEN_AQUI"
$env:HABBLAUD_HUB_NOME = "Ana"
$env:HABBLAUD_HUB_NIVEL = "discreto"
```

Se a variável `HABBLAUD_HUB_URL` estiver faltando ou inválida, o compartilhamento fica desligado e o log do Habblaud
mostra o aviso. Seu Habblaud segue normal.

Ao iniciar com o compartilhamento ligado, o log mostra uma linha como "Compartilhando com ... como Ana (nível discreto)".

## Níveis

| Nível | O que o colega vê |
|---|---|
| `fechado` | Nada. Você não aparece na lista. |
| `discreto` (padrão) | Você aparece na lista com contagens (agentes, trabalhando, esperando). As salas são "Sala 1", "Sala 2"... sem nome de projeto. Os agentes aparecem sem nome e só com o estado. Sem atividade. |
| `status` | Igual ao discreto, mas com o nome do projeto nas salas, o que os agentes estão esperando (com máscara de segredos) e o estado de cada um. |
| `aberto` | Igual ao status, mais a atividade atual de cada agente (comandos e nomes de arquivo), o título e as tarefas, a branch git, o modelo, as estatísticas e o uso do plano da conta, sem e-mail. |

Hoje o nível só muda pela variável `HABBLAUD_HUB_NIVEL` e precisa de reinício. Não há botão de pausa no MVP.

## O que NUNCA é compartilhado

- O caminho completo da pasta. No nível `aberto`, o início do caminho da sua pasta pessoal aparece como `~`.
- A conversa (transcript) de nenhum agente.
- O terminal.
- As entregas.
- O seu e-mail e os dados da sua conta.
- O identificador de sessão (sessionId).

## Aviso sobre o nível aberto

No `aberto`, a atividade atual aparece: comandos e nomes de arquivo que os agentes estão usando. O Habblaud tem uma
máscara de segredos (troca valores de chaves como `token=` ou `senha=` e formatos conhecidos de chave), mas ela **não é
perfeita**. Por isso, **não cole senha, token ou chave em comando nem em prompt** enquanto o compartilhamento estiver
ligado em `aberto` ou em `status`.

## Como parar de compartilhar

- Encerre o Habblaud, ou
- Tire `HABBLAUD_HUB_URL` do ambiente e reinicie o Habblaud.

Depois que você se desconecta, o hub tira você da lista em cerca de 30 segundos.

## Como visitar o escritório de um colega

1. Peça ao dono do hub o link de acesso.
2. Abra o link no navegador. A página lista quem está online. Clique no nome para ver o escritório dele.
3. A faixa no topo mostra que você está em modo visita, somente leitura.

## O que NÃO fazer

- **Nunca** defina `HABBLAUD_HOST=0.0.0.0`. Isso expõe o seu Habblaud na rede. O padrão, `127.0.0.1`, deve ficar como está.
- Não repasse o token fora do time. Token pessoal não se empresta: com ele, outra pessoa publica como você. Se vazar,
  peça ao dono para trocar.
- Não coloque token, senha ou dado de cliente em prints, prompts ou comandos.

## Avisos

- **Sem criptografia.** O tráfego, inclusive o token, vai em texto puro. Use só na rede local, da equipe.
- Só use em rede local fechada. Não exponha a porta do hub na internet.
- Se o hub cair ou não responder, o seu Habblaud continua normal. O aviso fica no log e a conexão é refeita sozinha,
  com espera de 1 a 30 segundos.
- Este é um MVP em teste. O que aparece aqui pode mudar.
