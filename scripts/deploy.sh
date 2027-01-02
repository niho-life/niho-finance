#!/usr/bin/env bash
# Deploys the current HEAD to Cloud Run (docs/ops/deploy.md §4):
#   1. Cloud Build builds the runtime and migrate images (cloudbuild.yaml), tagged with the git SHA
#   2. the migrate job runs `prisma migrate deploy` + grants with the new image (stops on failure)
#   3. the web service (IAP) and the jobs service (IAM) are deployed with the new image, and the API
#      when API_SERVICE is set (docs/ops/deploy.md §11)
#   4. health and Scheduler checks
# Usage: scripts/deploy.sh [--no-build] [--allow-dirty]
#   --allow-dirty  skips the checks that HEAD is committed and on origin/main
#   --no-build  redeploys the image that is serving now (picks up new secret versions; no build)
# Needs scripts/deploy.env (see deploy.env.example) and a gcloud login with access to the project.
# shellcheck source=scripts/lib.sh
source "$(dirname "$0")/lib.sh"
# shellcheck source=scripts/scheduler-jobs.sh
source "$SCRIPT_DIR/scheduler-jobs.sh"
load_deploy_env
cd "$REPO_ROOT" || exit 1

build=1
allow_dirty=0
for arg in "$@"; do
  case "$arg" in
    --no-build) build=0 ;;
    --allow-dirty) allow_dirty=1 ;;
    *) die "unknown option: $arg" ;;
  esac
done

if [[ $build -eq 1 ]]; then
  TAG="$(git rev-parse --short=12 HEAD)"
  if [[ -n "$(git status --porcelain)" ]]; then
    [[ $allow_dirty -eq 1 ]] || die "the worktree has uncommitted changes (deploy what is committed, or pass --allow-dirty)"
    TAG="$TAG-dirty"
  fi
  # main is protected: a commit on it has passed the required checks (docs/ops/ci.md).
  git fetch --quiet origin main
  git merge-base --is-ancestor HEAD origin/main || [[ $allow_dirty -eq 1 ]] \
    || die "HEAD is not on origin/main (merge it first, or pass --allow-dirty)"
else
  serving="$(gcp run services describe "$WEB_SERVICE" --region "$GCP_REGION" \
    --format='value(spec.template.spec.containers[0].image)')"
  [[ "$serving" == "$IMAGE:"* ]] || die "$WEB_SERVICE is not serving an image of $IMAGE (first deploy needs a build)"
  TAG="${serving#"$IMAGE:"}"
fi
CONNECTION="$(cloudsql_connection_name)"
SECRETS="DATABASE_URL=$SECRET_DATABASE_URL:latest,NIHO_FINANCE_SMTP_PASSWORD=$SECRET_SMTP_PASSWORD:latest"
SECRETS+="$(stripe_key_secrets)"
MIGRATE_SECRETS="DATABASE_URL=$SECRET_MIGRATE_DATABASE_URL:latest,NIHO_FINANCE_APP_DATABASE_URL=$SECRET_DATABASE_URL:latest"
if [[ -n "$PAGE_SERVICE" ]]; then
  [[ -n "${PERSONAL_DATA_KEYSET_VERSION:-}" ]] || die "PERSONAL_DATA_KEYSET_VERSION is required for invoice pages"
  gcp logging sinks describe _Default --format=json | python3 -I -c 'import json, sys
sys.exit(0 if any(e["name"] == sys.argv[1] and e.get("filter") == sys.argv[2] and not e.get("disabled")
                  for e in json.load(sys.stdin).get("exclusions", [])) else 1)' "$PAGE_EXCLUSION" "$PAGE_LOG_FILTER" \
    || die "run scripts/gcp-bootstrap.sh page before deploying"
  MIGRATE_SECRETS+=",NIHO_FINANCE_PAGE_DATABASE_URL=$SECRET_PAGE_DATABASE_URL:latest"
fi
if [[ -d apps/web/own ]]; then
  MIGRATE_SECRETS+=",OWN_DATABASE_URL=niho-finance-own-database-url:latest"
fi
if [[ -n "${READER_API_SECRET:-}" ]]; then
  SECRETS+=",ANTHROPIC_API_KEY=$READER_API_SECRET:latest"
elif [[ "${NIHO_FINANCE_AUTO_READ_BUDGET_CENTS:-0}" != 0 ]]; then
  die "READER_API_SECRET is required when automatic reading is enabled"
fi
WEB_URL="$(service_url "$WEB_SERVICE")"
JOBS_URL="$(service_url "$JOBS_SERVICE")"

if [[ $build -eq 1 ]]; then
  log "build $IMAGE:$TAG (Cloud Build)"
  gcp builds submit --config cloudbuild.yaml --substitutions="_IMAGE=$IMAGE,_TAG=$TAG" .
else
  log "no build: redeploying the serving image $IMAGE:$TAG"
fi

log "migrate: run job $MIGRATE_JOB with $IMAGE-migrate:$TAG"
gcp run jobs deploy "$MIGRATE_JOB" \
  --region "$GCP_REGION" \
  --image "$IMAGE-migrate:$TAG" \
  --service-account "$RUNNER_SA_EMAIL" \
  --set-cloudsql-instances "$CONNECTION" \
  --network "$VPC_NETWORK" --subnet "$VPC_SUBNET" --vpc-egress private-ranges-only \
  --set-secrets "$MIGRATE_SECRETS" \
  --max-retries 0 --task-timeout 20m --memory 1Gi --labels "$COST_LABEL" \
  --execute-now --wait

deploy_service() {
  local service="$1" role="$2"
  shift 2
  local secrets="$SECRETS"
  if [[ "$role" == web && -d apps/web/own ]]; then
    secrets+=",OWN_DATABASE_URL=niho-finance-own-database-url:latest"
  fi
  if [[ -n "${PERSONAL_DATA_KEYSET_VERSION:-}" ]]; then
    [[ "$PERSONAL_DATA_KEYSET_VERSION" =~ ^[1-9][0-9]*$ ]] || die "PERSONAL_DATA_KEYSET_VERSION must be a Secret Manager version number"
    secrets+=",NIHO_FINANCE_PERSONAL_DATA_KEYS=niho-finance-personal-data-keyset:$PERSONAL_DATA_KEYSET_VERSION"
  fi
  if [[ "$role" == jobs && -n "${EVIDENCE_MAIL_URL:-}" ]]; then
    [[ -n "${EVIDENCE_MAIL_TOKEN_SECRET:-}" ]] || die "EVIDENCE_MAIL_TOKEN_SECRET is required"
    secrets+=",NIHO_FINANCE_EVIDENCE_MAIL_TOKEN=$EVIDENCE_MAIL_TOKEN_SECRET:latest"
  fi
  log "deploy $service ($role) with $IMAGE:$TAG"
  gcp run deploy "$service" \
    --region "$GCP_REGION" \
    --image "$IMAGE:$TAG" \
    --service-account "$RUNNER_SA_EMAIL" \
    --no-allow-unauthenticated \
    --min-instances 0 --max-instances 1 \
    --cpu 1 --memory 1Gi --cpu-boost \
    --add-cloudsql-instances "$CONNECTION" \
    --network "$VPC_NETWORK" --subnet "$VPC_SUBNET" --vpc-egress private-ranges-only \
    --set-secrets "$secrets" \
    --set-env-vars "$(service_env_vars "$role" "$TAG")" \
    --labels "$COST_LABEL" \
    "$@"
}

# Web: people through IAP. The IAP flag is kept on by `gcp-bootstrap.sh access` (beta in gcloud 550),
# a plain deploy does not turn it off.
if [[ -n "$API_SERVICE" ]]; then
  exclusion="niho-calendar-$API_SERVICE"
  filter="resource.type=\"cloud_run_revision\" AND resource.labels.service_name=\"$API_SERVICE\" AND log_id(\"run.googleapis.com/requests\") AND httpRequest.requestUrl:\"/calendar/\""
  exclusions="$(gcp logging sinks describe _Default --format=json)"
  if python3 -I -c 'import json, sys
rows = json.load(sys.stdin).get("exclusions", [])
for row in rows:
    if row["name"] == sys.argv[1]:
        if row.get("disabled") or row["filter"] != sys.argv[2]:
            sys.exit("Check the calendar exclusion on _Default")
        break
else:
    sys.exit(3)' "$exclusion" "$filter" <<< "$exclusions"; then
    log "calendar request logs excluded"
  else
    [[ $? == 3 ]] || die "Cannot verify the calendar log exclusion"
    gcp logging sinks update _Default --add-exclusion="name=$exclusion,filter=$filter"
  fi
fi

deploy_service "$WEB_SERVICE" web --ingress all --concurrency 20 --timeout 60

# Jobs: Cloud Scheduler only (internal ingress + run.invoker for the scheduler service account).
deploy_service "$JOBS_SERVICE" jobs --ingress internal --concurrency 1 --timeout 900
gcp run services add-iam-policy-binding "$JOBS_SERVICE" --region "$GCP_REGION" \
  --member "serviceAccount:$SCHEDULER_SA_EMAIL" --role roles/run.invoker > /dev/null

# API: the company's other systems, which it refuses by key (27-platform §5.2). Nothing is given to
# it but the database: no key for personal data, mail, Stripe or reading.
if [[ -n "$API_SERVICE" ]]; then
  log "deploy $API_SERVICE (api) with $IMAGE:$TAG"
  gcp run deploy "$API_SERVICE" \
    --region "$GCP_REGION" \
    --image "$IMAGE:$TAG" \
    --command node --args apps/api/server.mjs \
    --service-account "$API_SA_EMAIL" \
    --allow-unauthenticated --ingress all \
    --min-instances 0 --max-instances 1 \
    --concurrency 20 --timeout 60 \
    --cpu 1 --memory 512Mi --cpu-boost \
    --add-cloudsql-instances "$CONNECTION" \
    --network "$VPC_NETWORK" --subnet "$VPC_SUBNET" --vpc-egress private-ranges-only \
    --set-env-vars "NIHO_FINANCE_DOCUMENTS_BUCKET=$DOCUMENTS_BUCKET,NIHO_FINANCE_APP_URL=${APP_URL:-$WEB_URL}" \
    --set-secrets "DATABASE_URL=$SECRET_DATABASE_URL:latest" \
    --labels "$COST_LABEL"
  log "api: $(service_url "$API_SERVICE")/api/v1"
fi

if [[ -n "$PAGE_SERVICE" ]]; then
  log "deploy $PAGE_SERVICE (page) with $IMAGE:$TAG"
  gcp run deploy "$PAGE_SERVICE" \
    --region "$GCP_REGION" --image "$IMAGE:$TAG" \
    --command node --args apps/page/server.mjs --service-account "$PAGE_SA_EMAIL" \
    --allow-unauthenticated --ingress all --min-instances 0 --max-instances 1 \
    --concurrency 20 --timeout 60 --cpu 1 --memory 512Mi --cpu-boost \
    --add-cloudsql-instances "$CONNECTION" \
    --network "$VPC_NETWORK" --subnet "$VPC_SUBNET" --vpc-egress private-ranges-only \
    --clear-env-vars --set-secrets "DATABASE_URL=$SECRET_PAGE_DATABASE_URL:latest" \
    --labels "$COST_LABEL"
fi

log "ready: web $WEB_URL (IAP), jobs $JOBS_URL (internal)"
for service in "$WEB_SERVICE" "$JOBS_SERVICE" ${API_SERVICE:+"$API_SERVICE"} ${PAGE_SERVICE:+"$PAGE_SERVICE"}; do
  gcp run services describe "$service" --region "$GCP_REGION" --format=json \
    | python3 -I -c 'import json, sys
conditions = json.load(sys.stdin).get("status", {}).get("conditions", [])
ready = [c for c in conditions if c.get("type") == "Ready"]
sys.exit(0 if ready and ready[0].get("status") == "True" else 1)' \
    || die "$service is not ready"
done
check_scheduler_jobs
log "done: $TAG"
