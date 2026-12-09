# syntax=docker/dockerfile:1
#
# Hub do Habblaud em container. O contexto de build é a RAIZ do repositório (o hub usa packages/protocol e o cliente do Habblaud).
# Suba a partir da pasta apps/hub/ com o comando descrito no README.

# ---------------------------------------------------------------------------------------------
# Estágio 1: compila o cliente do Habblaud (Vite, na raiz) e o hub (esbuild, em apps/hub/).
# ---------------------------------------------------------------------------------------------
# Mesma imagem base (e digest) do Dockerfile da raiz, para o Dependabot trocar as duas juntas.
FROM node:24-alpine@sha256:ebfe2f90462722a7a4de65e91990e97fe0d401c70e0e762c5b53302f905ec1c1 AS builder
WORKDIR /app

# Dependências da raiz primeiro: o build do cliente e o esbuild vêm daí.
COPY package.json package-lock.json ./
# Os package.json dos workspaces entram antes do npm ci: sem eles o npm não monta os links de @habblaud/*.
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY apps/hub/package.json apps/hub/
COPY packages/protocol/package.json packages/protocol/
RUN npm ci --no-audit --no-fund

COPY . .
RUN npm run build:client \
 && node apps/hub/build.mjs

# ---------------------------------------------------------------------------------------------
# Estágio 2: runtime enxuto. Só dist/hub.js, o package.json do hub ("type": "module"), o ws e o cliente pronto.
# ---------------------------------------------------------------------------------------------
FROM node:24-alpine@sha256:ebfe2f90462722a7a4de65e91990e97fe0d401c70e0e762c5b53302f905ec1c1 AS runtime

ENV NODE_ENV=production \
    HUB_PORT=4800 \
    HUB_BIND=0.0.0.0 \
    HUB_CLIENT_DIR=/app/client

WORKDIR /app

# O package.json fica junto do dist: sem "type": "module" o Node trataria dist/hub.js como CommonJS.
COPY --from=builder /app/apps/hub/package.json ./package.json
# ponytail: o ws é a única dependência de runtime e não tem dependências próprias; se o hub ganhar outra, troque por
# `npm ci --omit=dev -w @habblaud/hub`.
COPY --from=builder /app/node_modules/ws ./node_modules/ws
COPY --from=builder /app/apps/hub/dist/hub.js ./dist/hub.js
COPY --from=builder /app/dist/client ./client

# Usuário sem privilégios (já existe na imagem oficial do Node). Nada aqui é gravado em tempo de execução.
USER node

EXPOSE 4800

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.HUB_PORT || 4800) + '/saude',{signal:AbortSignal.timeout(4000)}).then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]

CMD ["node", "dist/hub.js"]
