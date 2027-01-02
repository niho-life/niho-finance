#!/usr/bin/env bash
# Read-only check of the network boundary (docs/design/06-architecture.md §3.4, docs/ops/deploy.md §1.2).
# Changes nothing: it reads settings, opens TCP connections without sending data, and sends GET requests.
# Usage: scripts/check-network.sh   (once a year, and after a change of the network, IAM or Cloud Run)
# Prints ok / NG per item and never the values behind it. Keep the output with the private evidence.
# Needs scripts/deploy.env (see deploy.env.example) and a gcloud login with access to the project.
# shellcheck source=scripts/lib.sh
source "$(dirname "$0")/lib.sh"
load_deploy_env

work="$(mktemp -d)"
trap 'rm -rf "${work:?}"' EXIT
names=()
pids=()
# Runs in the background and keeps the output. A check never runs on a setting that could not be read.
collect() {
  local name="$1"
  shift
  "$@" > "$work/$name" 2> "$work/$name.err" &
  names+=("$name")
  pids+=("$!")
}
status_of() { curl -sS -m 15 -o /dev/null -w '%{http_code}' "$1"; }
# Opens a TCP connection and closes it: open / refused (something answered) / unreachable.
# "lan" is this machine's own address on its network. Any other failure ends with an error.
tcp_state() {
  python3 -I - "$1" "$2" "$db_ip" <<'PY'
import socket, sys

host, port, remote = sys.argv[1], int(sys.argv[2]), sys.argv[3]
if host == "lan":
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
        s.connect((remote, 9))  # UDP: sends nothing, only picks the outgoing address
        host = s.getsockname()[0]
try:
    socket.create_connection((host, port), timeout=4).close()
    print("open")
except ConnectionRefusedError:
    print("refused")
except OSError as error:
    if not isinstance(error, TimeoutError) and error.errno not in (51, 65, 101, 113):  # no route (macOS, Linux)
        raise
    print("unreachable")
PY
}

log "reading the settings"
number="$(project_number)"
db_ip="$(gcp sql instances describe "$CLOUDSQL_INSTANCE" --format='value(ipAddresses[0].ipAddress)')"
[[ -n "$number" && -n "$db_ip" ]] || die "cannot read the project or the database instance"
web_url="$(printf 'https://%s-%s.%s.run.app' "$WEB_SERVICE" "$number" "$GCP_REGION")"
jobs_url="$(printf 'https://%s-%s.%s.run.app' "$JOBS_SERVICE" "$number" "$GCP_REGION")"
collect web.json gcp run services describe "$WEB_SERVICE" --region "$GCP_REGION" --format=json
collect jobs.json gcp run services describe "$JOBS_SERVICE" --region "$GCP_REGION" --format=json
collect web-iam.json gcp run services get-iam-policy "$WEB_SERVICE" --region "$GCP_REGION" --format=json
collect jobs-iam.json gcp run services get-iam-policy "$JOBS_SERVICE" --region "$GCP_REGION" --format=json
collect project-iam.json gcp projects get-iam-policy "$GCP_PROJECT" --format=json
collect sql.json gcp sql instances describe "$CLOUDSQL_INSTANCE" --format=json
collect network.json gcp compute networks describe "$VPC_NETWORK" --format=json
collect firewall.json gcp compute firewall-rules list --format=json
collect vpn.json gcp compute vpn-tunnels list --format=json
collect interconnect.json gcp compute interconnects attachments list --format=json
collect web-status status_of "$web_url/api/health"
collect app-status status_of "${APP_URL:-$web_url}/api/health"
collect jobs-status status_of "$jobs_url/api/health"
if [[ -n "$API_SERVICE" ]]; then
  collect api.json gcp run services describe "$API_SERVICE" --region "$GCP_REGION" --format=json
fi
if [[ -n "$PAGE_SERVICE" ]]; then
  collect page.json gcp run services describe "$PAGE_SERVICE" --region "$GCP_REGION" --format=json
  collect page-status status_of "$(service_url "$PAGE_SERVICE")/api/health"
  collect page-logs.json gcp logging sinks describe _Default --format=json
  collect page-secret.json gcp secrets get-iam-policy "$SECRET_PAGE_DATABASE_URL" --format=json
fi
collect db-5432 tcp_state "$db_ip" 5432
collect db-3307 tcp_state "$db_ip" 3307
collect local-db tcp_state lan 5433
for i in "${!pids[@]}"; do
  wait "${pids[$i]}" || die "could not read ${names[$i]}; nothing was checked"
done

python3 -I - "$work" "$GCP_PROJECT" "$number" "$SCHEDULER_SA_EMAIL" "$VPC_NETWORK" "${API_SA_EMAIL:-}" "$SECRET_DATABASE_URL" "$DOCUMENTS_BUCKET" "${PAGE_SA_EMAIL:-}" "${SECRET_PAGE_DATABASE_URL:-}" "${PAGE_LOG_FILTER:-}" <<'PY' \
  || die "the boundary differs from docs/design/06-architecture.md §3.4 (see the NG lines)"
import json, re, sys

work, project, number, scheduler, network, api_account, database_secret, documents_bucket, page_account, page_secret, page_filter = sys.argv[1:]
text = lambda name: open(f"{work}/{name}").read().strip()
data = lambda name: json.loads(text(name))
failed = False


def check(label, ok):
    global failed
    failed |= not ok
    print("ok " if ok else "NG ", label)


def annotation(name, key):
    return data(name)["metadata"].get("annotations", {}).get(f"run.googleapis.com/{key}")


def bindings(name):
    return [(b["role"], m) for b in data(name).get("bindings", []) for m in b["members"]]


def only_invoker(name, member):
    # A role other than viewer might also allow a call, so it counts as a difference.
    return {b for b in bindings(name) if b[0] != "roles/run.viewer"} == {("roles/run.invoker", member)}


iap = f"serviceAccount:service-{number}@gcp-sa-iap.iam.gserviceaccount.com"
check("web: IAP is on", annotation("web.json", "iap-enabled") == "true")
check("web: the service lets only IAP invoke it", only_invoker("web-iam.json", iap))
check("web: without a login only the login page answers (denied by authentication)",
      text("web-status") == text("app-status") == "302")
check("jobs: ingress is internal", annotation("jobs.json", "ingress") == "internal")
check("jobs: the service lets only the scheduler account invoke it",
      only_invoker("jobs-iam.json", f"serviceAccount:{scheduler}"))
check("jobs: not reachable from the internet (rejected at the ingress)", text("jobs-status") == "404")

if api_account:
    # Open to the internet by design (it refuses by key): what it can reach is what counts.
    spec = data("api.json")["spec"]["template"]["spec"]
    env = spec["containers"][0].get("env", [])
    check("api: runs as its own service account", spec.get("serviceAccountName") == api_account)
    check("api: documents bucket",
          len(env) == 2 and {"name": "NIHO_FINANCE_DOCUMENTS_BUCKET", "value": documents_bucket} in env)
    env = [item for item in env if item.get("name") != "NIHO_FINANCE_DOCUMENTS_BUCKET"]
    check("api: only DATABASE_URL from the database secret",
          len(env) == 1 and env[0].get("name") == "DATABASE_URL" and "value" not in env[0]
          and env[0].get("valueFrom", {}).get("secretKeyRef", {}).get("name") == database_secret)

if page_account:
    template = data("page.json")["spec"]["template"]
    spec = template["spec"]
    env = spec["containers"][0].get("env", [])
    check("page: health", text("page-status") == "200")
    check("page: service account", spec.get("serviceAccountName") == page_account)
    check("page: one instance", template["metadata"]["annotations"].get("autoscaling.knative.dev/maxScale") == "1")
    check("page: only its database secret",
          len(env) == 1 and env[0].get("name") == "DATABASE_URL" and "value" not in env[0]
          and env[0].get("valueFrom", {}).get("secretKeyRef", {}).get("name") == page_secret)
    check("page: secret access", ("roles/secretmanager.secretAccessor", f"serviceAccount:{page_account}") in bindings("page-secret.json"))
    check("page: request logs excluded",
          any(e.get("filter") == page_filter and not e.get("disabled") for e in data("page-logs.json").get("exclusions", [])))

settings = data("sql.json")["settings"]
ip = settings["ipConfiguration"]
check("db: no public IP", ip["ipv4Enabled"] is False)
check("db: encrypted connections only", ip.get("sslMode") == "ENCRYPTED_ONLY")
check("db: connectors (IAM) only", settings.get("connectorEnforcement") == "REQUIRED")
check("db: no route from this machine", text("db-5432") == text("db-3307") == "unreachable")

peers = {p["name"] for p in data("network.json").get("peerings", [])}
check("vpc: peered with Google managed services only", peers <= {"servicenetworking-googleapis-com"})
check("vpc: no VPN tunnel and no interconnect", data("vpn.json") == data("interconnect.json") == [])
open_rules = [r for r in data("firewall.json")
              if r["network"].endswith(f"/{network}") and r["direction"] == "INGRESS"
              and not r.get("disabled") and r.get("allowed") and "0.0.0.0/0" in r.get("sourceRanges", [])]
check("vpc: no firewall rule accepts traffic from every source", not open_rules)
own = f"@{project}.iam.gserviceaccount.com"
# Google-managed agents are named after the number of the project they serve.
agent = re.compile(rf"serviceAccount:(service-)?{number}[@-]")
foreign = [m for _, m in bindings("project-iam.json")
           if m.startswith("serviceAccount:") and not m.endswith(own) and not agent.match(m)]
check("iam: no service account of another project has a role in the production project", not foreign)

check("dev: the local database is not open to the network", text("local-db") != "open")
sys.exit(1 if failed else 0)
PY
log "done: the boundary matches the design"
