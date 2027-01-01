#!/usr/bin/env bash
set -euo pipefail
tmp="$(mktemp -d)"
trap 'docker rm -f own-web own-db >/dev/null 2>&1 || true; docker network rm own-ci >/dev/null 2>&1 || true; rm -rf "$tmp"' EXIT
printf '{"contract":2,"version":"private"}' > "$tmp/finance.json"
if docker run --rm --network none -v "$tmp/finance.json:/app/apps/web/own/finance.json:ro" own-migrate:ci > "$tmp/log" 2>&1; then
  exit 1
fi
grep -q 'own contract 2 .*1' "$tmp/log"
if grep -q 'prisma migrate deploy' "$tmp/log"; then exit 1; fi
docker network create own-ci
docker run -d --name own-db --network own-ci -e POSTGRES_DB=niho_finance -e POSTGRES_USER=niho_finance_migrate -e POSTGRES_PASSWORD=fixturePassword postgres:16
for _ in {1..30}; do
  if docker exec own-db pg_isready -h 127.0.0.1 -U niho_finance_migrate -d niho_finance; then break; fi
  sleep 1
done
export DATABASE_URL=postgresql://niho_finance_migrate:fixturePassword@own-db/niho_finance
export NIHO_FINANCE_APP_DATABASE_URL=postgresql://niho_finance_app:fixturePassword@own-db/niho_finance
export OWN_DATABASE_URL=postgresql://niho_finance_own:fixturePassword@own-db/niho_finance
docker run --rm --network own-ci -e DATABASE_URL -e NIHO_FINANCE_APP_DATABASE_URL -e OWN_DATABASE_URL own-migrate:ci
docker exec own-db psql -U niho_finance_migrate -d niho_finance -v ON_ERROR_STOP=1 -c "INSERT INTO app_user(id,email,updated_at,accepted_at) VALUES ('user-1','owner@example.com',now(),now())"
export DATABASE_URL="$NIHO_FINANCE_APP_DATABASE_URL"
docker run -d --name own-web --network own-ci -p 127.0.0.1:8080:8080 -e DATABASE_URL -e OWN_DATABASE_URL own-web:ci
# Docker opens the port before the app listens, so an empty reply is retried too.
if ! curl --retry 30 --retry-all-errors --retry-delay 1 -fsS http://localhost:8080/api/health | grep -q '"db":true'; then
  docker logs own-web
  exit 1
fi
curl -fsS 'http://localhost:8080/api/own/visits?partnerId=partner-1' | grep -q '"items":\[\]'
