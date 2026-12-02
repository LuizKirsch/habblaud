# syntax=docker/dockerfile:1
#
# Hub do Habblaud em container. O contexto de build é a RAIZ do repositório (o hub usa shared/ e o cliente do Habblaud).
# Suba a partir da pasta hub/ com o comando descrito no README.

# ---------------------------------------------------------------------------------------------
# Estágio 1: compila o cliente do Habblaud (Vite, na raiz) e o hub (esbuild, em hub/).
# ---------------------------------------------------------------------------------------------
# Mesma imagem base (e digest) do Dockerfile da raiz, para o Dependabot trocar as duas juntas.
FROM node:24-alpine@sha256:ebfe2f90462722a7a4de65e91990e97fe0d401c70e0e762c5b53302f905ec1c1 AS builder
WORKDIR /app

# Dependências da raiz primeiro: o build do cliente e o esbuild vêm daí.
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

COPY . .
RUN npm run build:client \
 && cd hub \
 && npm ci --no-audit --no-fund \
 && node build.mjs \
 && npm prune --omit=dev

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
COPY --from=builder /app/hub/package.json ./package.json
COPY --from=builder /app/hub/node_modules ./node_modules
COPY --from=builder /app/hub/dist/hub.js ./dist/hub.js
COPY --from=builder /app/dist/client ./client

# Usuário sem privilégios (já existe na imagem oficial do Node). Nada aqui é gravado em tempo de execução.
USER node

EXPOSE 4800

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.HUB_PORT || 4800) + '/saude',{signal:AbortSignal.timeout(4000)}).then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]

CMD ["node", "dist/hub.js"]
