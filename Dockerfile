# syntax=docker/dockerfile:1
# NIHO Office on Cloud Run. Built by Cloud Build (cloudbuild.yaml) into two images from this file:
#   runtime  — the web app and the jobs service (`node apps/web/server.js`, Next.js standalone), and
#              the optional API and invoice page services (one file each)
#   migrate  — `prisma migrate deploy` + scripts/db/grants.sql (Cloud Run job, run before each deploy)
# Local check (arm64 Mac): docker build --target runtime -t niho-finance:dev .

FROM node:22-bookworm-slim AS base
ENV NEXT_TELEMETRY_DISABLED=1 npm_config_update_notifier=false
# The Prisma CLI schema engine in the migrate image needs OpenSSL.
RUN apt-get update \
  && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app

# ---------------------------------------------------------------------------
# deps: the full workspace install (dev dependencies included: next build and prisma need them).
# ---------------------------------------------------------------------------
FROM base AS deps
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/page/package.json apps/page/
COPY apps/web/package.json apps/web/
COPY packages/api/package.json packages/api/
COPY packages/storage/package.json packages/storage/
COPY packages/db/package.json packages/db/
COPY packages/ledger/package.json packages/ledger/
COPY packages/importers/package.json packages/importers/
COPY packages/reports/package.json packages/reports/
COPY packages/payroll/package.json packages/payroll/
COPY packages/parts/package.json packages/parts/
COPY packages/reader/package.json packages/reader/
# postinstall generates the client and backup model metadata using the schema and config.
COPY packages/db/prisma ./packages/db/prisma
COPY packages/db/prisma.config.ts ./packages/db/prisma.config.ts
COPY packages/db/src/env.ts ./packages/db/src/env.ts
COPY apps/web/scripts/own ./apps/web/scripts/own
COPY scripts/features/graph.ts ./scripts/features/graph.ts
RUN npm ci

# ---------------------------------------------------------------------------
# build: next build (standalone output, see apps/web/next.config.ts) and the API in one file
# ---------------------------------------------------------------------------
FROM deps AS build
COPY . .
ARG OWN_DIR
RUN mkdir -p /app/own-data && dir="${OWN_DIR:-apps/web/own}" \
  && if [ -d "$dir" ]; then cp "$dir/finance.json" /app/own-data/ && \
    if [ -d "$dir/migrations" ]; then cp -R "$dir/migrations" /app/own-data/; fi; fi
# Cloud Build has 8 GB, for which Node allows itself 2 GB. The type check of the screens needs more.
RUN export NODE_OPTIONS=--max-old-space-size=4096 \
  && npm -C apps/web run build && npm -C apps/api run build && npm -C apps/page run build

# ---------------------------------------------------------------------------
# runtime: web + jobs, and the API
# ---------------------------------------------------------------------------
FROM base AS runtime
ENV NODE_ENV=production PORT=8080 HOSTNAME=0.0.0.0
# The server runs with `node` alone: leave the package managers of the base image out.
RUN rm -rf /usr/local/lib/node_modules /opt/yarn-* \
  /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
  /usr/local/bin/yarn /usr/local/bin/yarnpkg
COPY --from=build --chown=node:node /app/apps/web/.next/standalone ./
COPY --from=build --chown=node:node /app/apps/web/.next/static ./apps/web/.next/static
# The standalone output leaves out public/: the home-screen app's manifest, icons, service worker
# and offline page (10 §1.1).
COPY --from=build --chown=node:node /app/apps/web/public ./apps/web/public
COPY --from=build --chown=node:node /app/apps/api/dist/server.mjs ./apps/api/server.mjs
COPY --from=build --chown=node:node /app/apps/page/dist/server.mjs ./apps/page/server.mjs
USER node
EXPOSE 8080
CMD ["node", "apps/web/server.js"]

# ---------------------------------------------------------------------------
# migrate: prisma migrate deploy + grants (Cloud Run job)
# ---------------------------------------------------------------------------
FROM deps AS migrate
ENV NODE_ENV=production
# Keep only the runtime dependencies used by Prisma migrate and the seed script.
RUN npm prune --omit=dev
# migrate.sh calls the Prisma CLI directly: leave the package managers out, as in runtime.
RUN rm -rf /usr/local/lib/node_modules /opt/yarn-* /root/.npm \
  /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
  /usr/local/bin/yarn /usr/local/bin/yarnpkg
COPY packages/db ./packages/db
COPY scripts/db ./scripts/db
COPY apps/web/lib/own/contract.ts ./apps/web/lib/own/contract.ts
COPY --from=build --chown=node:node /app/own-data/ ./apps/web/own/
# Cloud Build can preserve restrictive modes from its source archive. The job runs as `node`.
RUN chmod -R a+rX /app/scripts/db
USER node
RUN test -r /app/scripts/db/migrate.sh && test -r /app/scripts/db/grants.sql \
  && /app/node_modules/.bin/prisma --version > /dev/null
CMD ["bash", "/app/scripts/db/migrate.sh"]
