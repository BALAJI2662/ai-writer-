# AI News Desk on Railway (or any Docker host). Logins are kept on the /data disk, never in this image.
FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
# Public values that Next.js puts into the browser code. Set them as service variables.
ARG NEXT_PUBLIC_SUPABASE_URL
ARG NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
RUN test -n "$NEXT_PUBLIC_SUPABASE_URL" && test -n "$NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY"
RUN npm run build && npm prune --omit=dev --no-audit --no-fund

FROM node:24-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && rm -rf /var/lib/apt/lists/*
# Same Codex version the desk is tested with.
RUN npm install -g @openai/codex@0.179.0 --no-audit --no-fund
WORKDIR /app
ENV NODE_ENV=production DESK_DATA_DIR=/data/desk CODEX_HOME=/data/codex HOME=/home/node
COPY --from=build --chown=node:node /app ./
COPY docker-start.sh /usr/local/bin/docker-start.sh
RUN chmod 755 /usr/local/bin/docker-start.sh
CMD ["/usr/local/bin/docker-start.sh"]
