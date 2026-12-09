#!/usr/bin/env bash
# Inicia/para o Habblaud do time em segundo plano. Uso: iniciar-habblaud-time.sh [iniciar|parar|status]
# Configuração fora do repositório: ~/.habblaud-time/config.env (permissão 600). Nunca imprime o token.
set -u

DIR_CONF="${HABBLAUD_TIME_DIR:-$HOME/.habblaud-time}"
CONF="$DIR_CONF/config.env"
PID_ARQ="$DIR_CONF/habblaud.pid"
LOG="$DIR_CONF/habblaud.log"
# O repositório é a pasta três níveis acima de apps/hub/scripts, salvo HABBLAUD_DIR no config.
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"

erro() { echo "ERRO: $*" >&2; exit 1; }

[ -f "$CONF" ] || erro "falta $CONF (modelo em apps/hub/INICIO-AUTOMATICO.md)"
modo="$(stat -c %a "$CONF" 2>/dev/null || stat -f %Lp "$CONF" 2>/dev/null)"
[ "$modo" = "600" ] || erro "permissão de $CONF é $modo; rode: chmod 600 $CONF"

# Lê CHAVE=valor sem executar o arquivo (source rodaria qualquer comando que estivesse nele).
while IFS= read -r linha || [ -n "$linha" ]; do
  case "$linha" in ''|\#*) continue ;; esac
  chave="${linha%%=*}"; valor="${linha#*=}"
  valor="${valor%\"}"; valor="${valor#\"}"; valor="${valor%\'}"; valor="${valor#\'}"
  case "$chave" in
    HABBLAUD_HUB_URL|HABBLAUD_HUB_TOKEN|HABBLAUD_HUB_NOME|HABBLAUD_HUB_NIVEL|HABBLAUD_PORT|HABBLAUD_DATA_DIR|HABBLAUD_DIR)
      printf -v "$chave" '%s' "$valor" ;;
  esac
done < "$CONF"

PORTA="${HABBLAUD_PORT:-4747}"
DADOS="${HABBLAUD_DATA_DIR:-$DIR_CONF/dados}"
REPO="${HABBLAUD_DIR:-$REPO}"

# Só confia no PID gravado se a linha de comando do processo é o node deste repositório (PID pode ter sido
# reaproveitado). Sem casar, descarta o PID velho. Linux: /proc; macOS (sem /proc): ps.
pid_vivo() {
  [ -f "$PID_ARQ" ] || return 1
  local pid linha; pid="$(cat "$PID_ARQ")"
  [[ "$pid" =~ ^[0-9]+$ ]] || { rm -f "$PID_ARQ"; return 1; }
  kill -0 "$pid" 2>/dev/null || { rm -f "$PID_ARQ"; return 1; }
  if [ -r "/proc/$pid/cmdline" ]; then linha="$(tr '\0' ' ' < "/proc/$pid/cmdline")"; else linha="$(ps -p "$pid" -o command= 2>/dev/null)"; fi
  case "$linha" in *"$REPO/dist/server/index.js"*) return 0 ;; esac
  rm -f "$PID_ARQ"; return 1
}

porta_ocupada() { (exec 3<>"/dev/tcp/127.0.0.1/$PORTA") 2>/dev/null; }

iniciar() {
  for v in HABBLAUD_HUB_URL HABBLAUD_HUB_TOKEN HABBLAUD_HUB_NOME; do
    [ -n "${!v:-}" ] || erro "$v vazio em $CONF"
  done
  pid_vivo && { echo "Já está rodando (PID $(cat "$PID_ARQ"))."; exit 0; }
  [[ "$PORTA" =~ ^[0-9]+$ ]] || erro "HABBLAUD_PORT inválida"
  porta_ocupada && erro "a porta $PORTA já está em uso; escolha outra em HABBLAUD_PORT (ex.: 4749)"
  [ -f "$REPO/dist/server/index.js" ] || erro "sem $REPO/dist/server/index.js; rode 'npm run build' no repositório"
  command -v node >/dev/null || erro "node não encontrado no PATH"
  mkdir -p "$DADOS" && chmod 700 "$DIR_CONF"
  cd "$REPO" || erro "não entrei em $REPO"

  HABBLAUD_PORT="$PORTA" HABBLAUD_HOST=127.0.0.1 HABBLAUD_DATA_DIR="$DADOS" HABBLAUD_UPDATE_CHECK=0 \
  HABBLAUD_HUB_URL="$HABBLAUD_HUB_URL" HABBLAUD_HUB_TOKEN="$HABBLAUD_HUB_TOKEN" \
  HABBLAUD_HUB_NOME="$HABBLAUD_HUB_NOME" HABBLAUD_HUB_NIVEL="${HABBLAUD_HUB_NIVEL:-discreto}" \
    nohup node "$REPO/dist/server/index.js" >> "$LOG" 2>&1 < /dev/null &
  echo $! > "$PID_ARQ"
  sleep 3
  pid_vivo || erro "o processo caiu ao iniciar; veja o log: $LOG"
  echo "Habblaud do time no ar: http://127.0.0.1:$PORTA (PID $(cat "$PID_ARQ")). Log: $LOG"
}

parar() {
  pid_vivo || { echo "Não está rodando (ou o PID gravado não é do Habblaud)."; rm -f "$PID_ARQ"; exit 0; }
  kill "$(cat "$PID_ARQ")" && rm -f "$PID_ARQ" && echo "Parado."
}

case "${1:-iniciar}" in
  iniciar) iniciar ;;
  parar) parar ;;
  status) if pid_vivo; then echo "Rodando (PID $(cat "$PID_ARQ")), porta $PORTA."; else echo "Parado."; exit 1; fi ;;
  *) erro "uso: $0 [iniciar|parar|status]" ;;
esac
