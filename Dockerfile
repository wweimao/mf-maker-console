ARG NODE_IMAGE=node:22-bookworm-slim
FROM ${NODE_IMAGE} AS dependencies
WORKDIR /app
ENV CI=true \
    WRANGLER_SEND_METRICS=false \
    WRANGLER_WRITE_LOGS=false
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

FROM dependencies AS build
# Host download regression tests import the Agent ZIP implementation. Keep its
# dependencies build-only; the frontend runtime still ships only its own deps.
COPY agent/package.json agent/package-lock.json ./agent/
RUN npm ci --prefix agent --omit=dev --no-audit --no-fund
COPY . .
RUN node --test test/*.test.mjs && npx tsc --noEmit && npm run build

FROM ${NODE_IMAGE} AS runtime
WORKDIR /app
ENV NODE_ENV=production \
    CI=true \
    WRANGLER_SEND_METRICS=false \
    WRANGLER_WRITE_LOGS=false \
    NO_UPDATE_NOTIFIER=1
# The compiled app targets the Workers runtime. Wrangler/Miniflare serves the
# production bundle locally; it never deploys to Cloudflare or needs an account.
COPY --from=dependencies --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
COPY --from=build --chown=node:node /app/package.json ./package.json
RUN mkdir -p /app/.wrangler /app/.config /data && chown -R node:node /app/.wrangler /app/.config /data
USER node
EXPOSE 3000
VOLUME ["/data"]
HEALTHCHECK --interval=15s --timeout=5s --start-period=40s --retries=5 \
  CMD node -e "fetch('http://127.0.0.1:3000/').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "node_modules/wrangler/bin/wrangler.js", "dev", "--local", "--config", "dist/server/wrangler.json", "--ip", "0.0.0.0", "--port", "3000", "--inspector-port", "0", "--persist-to", "/data", "--log-level", "warn"]
