# syntax=docker/dockerfile:1.19
FROM node:22-bookworm-slim AS build
ARG READY
RUN case "$READY" in \
      local:1111111::|company:1111111:handoff:1|company:1111111:google:1|company:1111111:microsoft:1|company:1111111:oidc:1|company:1111111:*+handoff:11) ;; \
      *) echo '先に setup を動かす: docker compose run --rm setup' >&2; exit 1 ;; \
    esac
ENV NEXT_TELEMETRY_DISABLED=1 npm_config_update_notifier=false CHECKPOINT_DISABLE=1
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY apps/ ./apps/
COPY --exclude=db/prisma/migrations packages/ ./packages/
COPY scripts/ ./scripts/
COPY ops/ ./ops/
RUN npm ci --no-audit --no-fund
RUN npm -C apps/web run build && npm -C apps/api run build
RUN mkdir -p /own-data && if [ -d apps/web/own ]; then cp -R apps/web/own/. /own-data/; fi
COPY jobs.mjs backup.sh apps/web/.next/standalone/
RUN cp -R apps/web/.next/static apps/web/.next/standalone/apps/web/.next/ \
  && cp -R apps/web/public apps/web/.next/standalone/apps/web/ \
  && mkdir -p apps/web/.next/standalone/apps/api apps/web/.next/standalone/ops \
  && cp apps/api/dist/server.mjs apps/web/.next/standalone/apps/api/ \
  && cp ops/job-schedules.tsv apps/web/.next/standalone/ops/ \
  && tar -C apps/web/.next/standalone -cf /runtime.tar .

FROM postgres:16-bookworm
ENV CHECKPOINT_DISABLE=1
COPY --from=build /usr/local/bin/node /usr/local/bin/node
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/packages ./packages
COPY packages/db/prisma/migrations/ ./packages/db/prisma/migrations/
COPY --from=build /app/scripts/db ./scripts/db
COPY --from=build /app/apps/web/lib/own/contract.ts ./apps/web/lib/own/contract.ts
COPY --from=build /own-data/ ./apps/web/own/
COPY --from=build /runtime.tar /runtime.tar
COPY backup.sh /backup.sh
ARG FINANCE_UID=1000
ARG FINANCE_GID=1000
RUN install -d -o "$FINANCE_UID" -g "$FINANCE_GID" /releases /storage
USER 1000:1000
ENTRYPOINT ["bash", "/backup.sh", "migrate"]
