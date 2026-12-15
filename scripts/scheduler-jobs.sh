# shellcheck shell=bash
# Shared by bootstrap and deploy. Source after scripts/lib.sh.

required_scheduler_jobs() {
  local route trigger name schedule
  while IFS=$'\t' read -r route trigger name schedule; do
    case "$trigger" in
      scheduler) ;;
      evidence-mail) [[ -n "${EVIDENCE_MAIL_URL:-}" ]] || continue ;;
      *) continue ;;
    esac
    printf '%s\t%s\t%s\n' "$name" "$schedule" "/api/jobs/$route"
  done < "$REPO_ROOT/ops/job-schedules.tsv"
}

ensure_scheduler_jobs() {
  local jobs_url specs name schedule path state verb
  jobs_url="$(service_url "$JOBS_SERVICE")"
  specs="$(required_scheduler_jobs)" || die "cannot read the job inventory"
  while IFS=$'\t' read -r name schedule path; do
    if state="$(gcp scheduler jobs describe "$name" --location "$GCP_REGION" --format='value(state)' 2>/dev/null)"; then
      verb=update
    else
      verb=create
    fi
    gcp scheduler jobs "$verb" http "$name" --location "$GCP_REGION" \
      --schedule "$schedule" --time-zone Asia/Tokyo \
      --uri "$jobs_url$path" --http-method POST \
      --oidc-service-account-email "$SCHEDULER_SA_EMAIL" --oidc-token-audience "$jobs_url" \
      --max-retry-attempts 0 --attempt-deadline 900s > /dev/null
    if [[ "$state" == PAUSED ]]; then
      gcp scheduler jobs resume "$name" --location "$GCP_REGION" > /dev/null
    fi
    log "scheduler: $verb $name"
  done <<< "$specs"
}

check_scheduler_jobs() {
  local specs listed enabled name schedule path
  local unavailable=()
  specs="$(required_scheduler_jobs)" || die "cannot read the job inventory"
  listed="$(gcp scheduler jobs list --location "$GCP_REGION" --format='value(name.basename(),state)')" \
    || die "cannot list Cloud Scheduler jobs"
  enabled="$(awk '$2 == "ENABLED" { print $1 }' <<< "$listed")"
  while IFS=$'\t' read -r name schedule path; do
    if ! grep -Fxq -- "$name" <<< "$enabled"; then
      unavailable+=("$name")
    fi
  done <<< "$specs"
  if (( ${#unavailable[@]} > 0 )); then
    die "missing or disabled Cloud Scheduler jobs: ${unavailable[*]}. Run scripts/gcp-bootstrap.sh scheduler and verify the deployment again."
  fi
}
