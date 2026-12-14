FROM node:22-slim AS api
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund
COPY backend/src/ backend/src/
COPY shared/ shared/
USER node
CMD ["node", "--experimental-strip-types", "backend/src/main.ts"]

FROM caddy:2 AS web
COPY Caddyfile /etc/caddy/Caddyfile
COPY frontend/dist/ /srv/
