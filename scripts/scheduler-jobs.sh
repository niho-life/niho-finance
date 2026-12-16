# shellcheck shell=bash
# Shared by bootstrap and deploy. Source after scripts/lib.sh.

required_scheduler_jobs() {
  local route trigger name schedule
  while IFS=$'\t' read -r route trigger name schedule; do
    case "$trigger" in
      scheduler) ;;
      *) continue ;;
    esac
    printf '%s\t%s\t%s\n' "$name" "$schedule" "/api/jobs/$route"
  done < "$REPO_ROOT/ops/job-schedules.tsv"
}

legacy_scheduler_job_names() {
  local route trigger name schedule
  while IFS=$'\t' read -r route trigger name schedule; do
    case "$trigger" in
      tick|evidence-mail|activation-pending)
        [[ "$name" != "-" ]] || continue
        printf '%s\n' "$name"
        ;;
    esac
  done < "$REPO_ROOT/ops/job-schedules.tsv"
}

ensure_scheduler_jobs() {
  local jobs_url specs old_names name schedule path state verb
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

  old_names="$(legacy_scheduler_job_names)" || die "cannot read the legacy scheduler inventory"
  while IFS= read -r name; do
    [[ -n "$name" ]] || continue
    if state="$(gcp scheduler jobs describe "$name" --location "$GCP_REGION" --format='value(state)' 2>/dev/null)"; then
      if [[ "$state" != PAUSED ]]; then
        gcp scheduler jobs pause "$name" --location "$GCP_REGION" > /dev/null
      fi
      gcp scheduler jobs delete "$name" --location "$GCP_REGION" > /dev/null
      log "scheduler: removed legacy $name"
    fi
  done <<< "$old_names"
}

check_scheduler_jobs() {
  local specs old_names listed enabled name schedule path
  local unavailable=() leftovers=()
  specs="$(required_scheduler_jobs)" || die "cannot read the job inventory"
  old_names="$(legacy_scheduler_job_names)" || die "cannot read the legacy scheduler inventory"
  listed="$(gcp scheduler jobs list --location "$GCP_REGION" --format='value(name.basename(),state)')" \
    || die "cannot list Cloud Scheduler jobs"
  enabled="$(awk '$2 == "ENABLED" { print $1 }' <<< "$listed")"
  while IFS=$'\t' read -r name schedule path; do
    if ! grep -Fxq -- "$name" <<< "$enabled"; then
      unavailable+=("$name")
    fi
  done <<< "$specs"
  while IFS= read -r name; do
    [[ -n "$name" ]] || continue
    if awk -F'\t' -v wanted="$name" '$1 == wanted { found = 1 } END { exit !found }' <<< "$listed"; then
      leftovers+=("$name")
    fi
  done <<< "$old_names"
  if (( ${#unavailable[@]} > 0 || ${#leftovers[@]} > 0 )); then
    local reason=()
    (( ${#unavailable[@]} == 0 )) || reason+=("missing or disabled: ${unavailable[*]}")
    (( ${#leftovers[@]} == 0 )) || reason+=("legacy jobs still exist: ${leftovers[*]}")
    die "Cloud Scheduler check failed (${reason[*]}). Run scripts/gcp-bootstrap.sh scheduler and verify the deployment again."
  fi
}
