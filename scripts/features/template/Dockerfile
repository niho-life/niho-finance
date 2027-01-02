# syntax=docker/dockerfile:1.19
FROM node:22-bookworm-slim AS build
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
RUN NIHO_FINANCE_READ_ONLY=1 npm -C apps/web run build && npm -C apps/api run build && npm -C packages/offsite run build
RUN mkdir -p /own-data && if [ -d apps/web/own ]; then cp -R apps/web/own/. /own-data/; fi
COPY jobs.mjs backup.sh apps/web/.next/standalone/
RUN cp -R apps/web/.next/static apps/web/.next/standalone/apps/web/.next/ \
  && cp -R apps/web/public apps/web/.next/standalone/apps/web/ \
  && ln -sT /tmp/next-cache apps/web/.next/standalone/apps/web/.next/cache \
  && ln -sT /tmp/next-preferences apps/web/.next/standalone/apps/web/cache \
  && mkdir -p apps/web/.next/standalone/apps/api apps/web/.next/standalone/ops \
  && cp packages/offsite/dist/offsite.mjs apps/web/.next/standalone/ \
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
COPY --from=build /app/apps/web/lib/own/items.ts ./apps/web/lib/own/items.ts
COPY --from=build /app/apps/web/lib/own/approval.ts ./apps/web/lib/own/approval.ts
COPY --from=build /app/apps/web/.own/ ./apps/web/.own/
# The build creates dist with mkdtemp's private mode. The migration user must read it.
RUN if [ -d /app/apps/web/.own/dist ]; then chmod a+rx /app/apps/web/.own/dist; fi
COPY --from=build /own-data/ ./apps/web/own/
COPY --from=build /runtime.tar /runtime.tar
COPY --from=build /app/packages/offsite/dist/offsite.mjs /offsite.mjs
COPY backup.sh /backup.sh
# The files left out of the image are not a difference from the company's own part.
COPY .dockerignore /own-ignore
RUN mkdir /empty-own && sed -i -n 's#^\*\*/##p' /own-ignore
USER 1000:1000
ENTRYPOINT ["bash", "/backup.sh", "migrate"]
