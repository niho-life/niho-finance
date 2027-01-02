# shellcheck shell=bash disable=SC2034  # the variables are read by the scripts that source this file
# Shared by scripts/gcp-bootstrap.sh and scripts/deploy.sh. Source, do not run.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
DEPLOY_ENV="${DEPLOY_ENV:-$SCRIPT_DIR/deploy.env}"

log() { printf '[%s] %s\n' "$(date +%H:%M:%S)" "$*"; }
die() { printf 'error: %s\n' "$*" >&2; exit 1; }

load_deploy_env() {
  [[ -f "$DEPLOY_ENV" ]] || die "$DEPLOY_ENV is missing: copy scripts/deploy.env.example and fill it in"
  set -a
  # shellcheck disable=SC1090
  source "$DEPLOY_ENV"
  set +a
  local name
  for name in GCP_PROJECT GCP_REGION CLOUDSQL_INSTANCE VPC_NETWORK VPC_SUBNET ARTIFACT_REPO \
    WEB_SERVICE JOBS_SERVICE MIGRATE_JOB RUNNER_SA SCHEDULER_SA DOCUMENTS_BUCKET BACKUPS_BUCKET \
    IAP_MEMBERS MAIL_FROM MAIL_TO SMTP_HOST SMTP_PORT SMTP_USER ALERT_EMAIL; do
    [[ -n "${!name:-}" ]] || die "$name is not set in $DEPLOY_ENV"
  done
  # Optional (docs/ops/deploy.md §3.1). The runtime deletes files there, so it is never one of the
  # buckets that keep them.
  EVIDENCE_STAGING_BUCKET="${EVIDENCE_STAGING_BUCKET:-}"
  if [[ "$EVIDENCE_STAGING_BUCKET" == "$DOCUMENTS_BUCKET" || "$EVIDENCE_STAGING_BUCKET" == "$BACKUPS_BUCKET" ]]; then
    die "EVIDENCE_STAGING_BUCKET must be a bucket of its own in $DEPLOY_ENV"
  fi
  # Optional (docs/ops/deploy.md §11): the API for the company's other systems. Its account reads the
  # database secret only, so it is never one of the other two.
  API_SERVICE="${API_SERVICE:-}"
  if [[ -n "$API_SERVICE" ]]; then
    if [[ "$API_SERVICE" == "$WEB_SERVICE" || "$API_SERVICE" == "$JOBS_SERVICE" ]]; then
      die "API_SERVICE must be a service of its own in $DEPLOY_ENV"
    fi
    [[ -n "${API_SA:-}" ]] || die "API_SA is not set in $DEPLOY_ENV (required with API_SERVICE)"
    if [[ "$API_SA" == "$RUNNER_SA" || "$API_SA" == "$SCHEDULER_SA" ]]; then
      die "API_SA must be a service account of its own in $DEPLOY_ENV"
    fi
    API_SA_EMAIL="$API_SA@$GCP_PROJECT.iam.gserviceaccount.com"
  fi
  PAGE_SERVICE="${PAGE_SERVICE:-}"
  if [[ -n "$PAGE_SERVICE" ]]; then
    [[ "$PAGE_SERVICE" =~ ^[a-z][a-z0-9-]*$ && "$PAGE_SERVICE" != "$WEB_SERVICE" && "$PAGE_SERVICE" != "$JOBS_SERVICE" && "$PAGE_SERVICE" != "$API_SERVICE" ]] \
      || die "PAGE_SERVICE must be a service of its own in $DEPLOY_ENV"
    [[ -n "${PAGE_SA:-}" && "$PAGE_SA" != "$RUNNER_SA" && "$PAGE_SA" != "$SCHEDULER_SA" && "$PAGE_SA" != "${API_SA:-}" ]] \
      || die "PAGE_SA must be a service account of its own in $DEPLOY_ENV"
    PAGE_SA_EMAIL="$PAGE_SA@$GCP_PROJECT.iam.gserviceaccount.com"
    SECRET_PAGE_DATABASE_URL=niho-finance-page-database-url
    PAGE_EXCLUSION=niho-finance-page-requests
    PAGE_LOG_FILTER="resource.type=\"cloud_run_revision\" AND resource.labels.service_name=\"$PAGE_SERVICE\" AND resource.labels.location=\"$GCP_REGION\" AND log_id(\"run.googleapis.com/requests\")"
  fi
  TASKS_QUEUE="${TASKS_QUEUE:-niho-finance-manual}"
  # Every resource that takes labels carries this one: Cloud Billing reports filter on it.
  COST_LABEL="app=niho-finance"
  RUNNER_SA_EMAIL="$RUNNER_SA@$GCP_PROJECT.iam.gserviceaccount.com"
  SCHEDULER_SA_EMAIL="$SCHEDULER_SA@$GCP_PROJECT.iam.gserviceaccount.com"
  IMAGE="$GCP_REGION-docker.pkg.dev/$GCP_PROJECT/$ARTIFACT_REPO/web"
  SECRET_DATABASE_URL=niho-finance-database-url
  SECRET_MIGRATE_DATABASE_URL=niho-finance-migrate-database-url
  SECRET_SMTP_PASSWORD=niho-finance-smtp-password
}

gcp() { gcloud --project "$GCP_PROJECT" --quiet "$@"; }

project_number() { gcp projects describe "$GCP_PROJECT" --format='value(projectNumber)'; }
cloudsql_connection_name() {
  gcp sql instances describe "$CLOUDSQL_INSTANCE" --format='value(connectionName)'
}
# Cloud Run's deterministic URL (no describe needed before the first deploy).
service_url() { printf 'https://%s-%s.%s.run.app' "$1" "$(project_number)" "$GCP_REGION"; }
iap_audience() { printf '/projects/%s/locations/%s/services/%s' "$(project_number)" "$GCP_REGION" "$WEB_SERVICE"; }

# Stripe keys (12-imports §6.4): every secret `niho-finance-stripe-key-<name>` that has an enabled
# version is bound as `NIHO_FINANCE_STRIPE_KEY_<NAME>` (the "key name" a Stripe wallet refers to).
# Prints `,ENV=secret:latest` pairs for --set-secrets (nothing when there is no key yet).
stripe_key_secrets() {
  local secret env_name
  for secret in $(gcp secrets list --filter='name~niho-finance-stripe-key-' --format='value(name.basename())'); do
    [[ -n "$(gcp secrets versions list "$secret" --filter='state=ENABLED' --format='value(name)' --limit 1)" ]] || continue
    env_name="$(printf '%s' "$secret" | tr 'a-z-' 'A-Z_')"
    printf ',%s=%s:latest' "$env_name" "$secret"
  done
}

# Environment of the web and jobs services. `^|^` lets values contain commas (MAIL_TO).
service_env_vars() {
  local service="$1" tag="$2"
  local vars=(
    "NIHO_FINANCE_ENV=prod"
    "NIHO_FINANCE_SERVICE=$service"
    "NIHO_FINANCE_GIT_SHA=$tag"
    "NIHO_FINANCE_APP_URL=${APP_URL:-$(service_url "$WEB_SERVICE")}"
    "NIHO_FINANCE_MAIL=smtp"
    "NIHO_FINANCE_MAIL_FROM=$MAIL_FROM"
    "NIHO_FINANCE_MAIL_TO=$MAIL_TO"
    "NIHO_FINANCE_SMTP_HOST=$SMTP_HOST"
    "NIHO_FINANCE_SMTP_PORT=$SMTP_PORT"
    "NIHO_FINANCE_SMTP_USER=$SMTP_USER"
    "NIHO_FINANCE_DOCUMENTS_BUCKET=$DOCUMENTS_BUCKET"
    "NIHO_FINANCE_BACKUP_BUCKET=$BACKUPS_BUCKET"
    "NIHO_FINANCE_AUTO_READ_BUDGET_CENTS=${NIHO_FINANCE_AUTO_READ_BUDGET_CENTS:-0}"
  )
  [[ -z "$EVIDENCE_STAGING_BUCKET" ]] \
    || vars+=("NIHO_FINANCE_EVIDENCE_STAGING_BUCKET=$EVIDENCE_STAGING_BUCKET")
  # タイムスタンプ (13-documents §4.3): off unless both the address and the day are set.
  local timestamp_setting
  for timestamp_setting in TIMESTAMP_ADDRESS TIMESTAMP_FROM TIMESTAMP_MONTHLY_LIMIT; do
    [[ -z "${!timestamp_setting:-}" ]] \
      || vars+=("NIHO_FINANCE_$timestamp_setting=${!timestamp_setting}")
  done
  [[ -z "$PAGE_SERVICE" ]] || vars+=("NIHO_FINANCE_PAGE_URL=$(service_url "$PAGE_SERVICE")")
  local niho_app_setting
  for niho_app_setting in NIHO_FINANCE_NIHO_APP_API_ORIGIN NIHO_FINANCE_NIHO_APP_AUDIENCE; do
    if [[ -n "${!niho_app_setting:-}" ]]; then
      vars+=("$niho_app_setting=${!niho_app_setting}")
    fi
  done
  if [[ "$service" == web ]]; then
    vars+=("NIHO_FINANCE_IAP_AUDIENCE=$(iap_audience)")
    [[ -z "$API_SERVICE" ]] || vars+=("NIHO_FINANCE_API_ORIGIN=$(service_url "$API_SERVICE")")
    [[ -z "${EVIDENCE_MAIL_ADDRESS:-}" ]] || vars+=("NIHO_FINANCE_EVIDENCE_MAIL_ADDRESS=$EVIDENCE_MAIL_ADDRESS")
    # 受け渡しパッケージ (14-reports §16.4): a large package is a Cloud Tasks task to the jobs
    # service, with the scheduler's OIDC identity (audience = the jobs service's URL).
    vars+=(
      "NIHO_FINANCE_TASKS_QUEUE=projects/$GCP_PROJECT/locations/$GCP_REGION/queues/$TASKS_QUEUE"
      "NIHO_FINANCE_JOB_URL=$(service_url "$JOBS_SERVICE")"
      "NIHO_FINANCE_JOB_SERVICE_ACCOUNT=$SCHEDULER_SA_EMAIL"
    )
  else
    # The scheduler's OIDC token (12-imports §5): its audience is the jobs service's URL.
    vars+=(
      "NIHO_FINANCE_TASKS_QUEUE=projects/$GCP_PROJECT/locations/$GCP_REGION/queues/$TASKS_QUEUE"
      "NIHO_FINANCE_JOB_URL=$(service_url "$JOBS_SERVICE")"
      "NIHO_FINANCE_JOB_AUDIENCE=$(service_url "$JOBS_SERVICE")"
      "NIHO_FINANCE_JOB_SERVICE_ACCOUNT=$SCHEDULER_SA_EMAIL"
    )
    [[ -z "${EVIDENCE_MAIL_URL:-}" ]] || vars+=("NIHO_FINANCE_EVIDENCE_MAIL_URL=$EVIDENCE_MAIL_URL")
  fi
  local joined
  joined="$(IFS='|'; printf '%s' "${vars[*]}")"
  printf '^|^%s' "$joined"
}
