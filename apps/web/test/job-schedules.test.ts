// Requires features: books invoicing expenses attendance payroll
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const repo = new URL("../../../", import.meta.url);
const routesDir = new URL("apps/web/app/api/jobs/", repo);
const rows = readFileSync(new URL("ops/job-schedules.tsv", repo), "utf8")
  .trim()
  .split(/\r?\n/u)
  .slice(1)
  .map((line) => line.split("\t"));
const docs = readFileSync(new URL("docs/ops/deploy.md", repo), "utf8");
const tickName = "niho-finance-tick";

function checkJobs(jobs: string[]) {
  return spawnSync(
    "bash",
    [
      "-c",
      'source scripts/lib.sh; source scripts/scheduler-jobs.sh; gcp() { printf "%s\\n" "$SCHEDULER_RESPONSE"; }; check_scheduler_jobs',
    ],
    {
      cwd: fileURLToPath(repo),
      encoding: "utf8",
      env: {
        ...process.env,
        GCP_REGION: "test-region",
        SCHEDULER_RESPONSE: jobs.join("\n"),
      },
    },
  );
}

describe("job deployment inventory", () => {
  it("lists every job route and documents each endpoint", () => {
    const routes = readdirSync(routesDir, { withFileTypes: true })
      .filter(
        (entry) => entry.isDirectory() && existsSync(new URL(entry.name + "/route.ts", routesDir)),
      )
      .map((entry) => entry.name)
      .sort();
    expect(rows.map(([route]) => route).sort()).toEqual(routes);

    for (const [route, trigger, name, schedule, ...extra] of rows) {
      if (!route || !trigger || !name || !schedule) throw new Error("Incomplete job inventory row");
      expect(extra).toHaveLength(0);
      if (trigger === "manual" || trigger === "task") {
        expect([name, schedule]).toEqual(["-", "-"]);
      } else {
        expect(["scheduler", "tick", "evidence-mail", "activation-pending"]).toContain(trigger);
        expect(name).toMatch(/^niho-finance-/u);
        expect(schedule.split(" ")).toHaveLength(5);
      }

      const documented = docs
        .split("\n")
        .filter((line) => line.split("|")[2]?.trim() === `\`/api/jobs/${route}\``);
      expect(documented).toHaveLength(1);
      const displayName =
        route === "tick"
          ? tickName
          : route === "backup"
            ? "backup-export"
            : route === "calendar"
              ? "calendar-notify"
              : route;
      expect(documented[0]?.split("|")[1]?.trim()).toBe(`\`${displayName}\``);
    }
  });

  it("has one five-minute Scheduler job and records every child schedule", () => {
    const schedulerRows = rows.filter((row) => row[1] === "scheduler");
    expect(schedulerRows).toEqual([["tick", "scheduler", tickName, "*/5 * * * *"]]);

    const legacyNames = rows
      .filter((row) => ["tick", "evidence-mail", "activation-pending"].includes(row[1] ?? ""))
      .map((row) => row[2]);
    expect(legacyNames).not.toContain(tickName);
    expect(new Set(legacyNames).size).toBe(legacyNames.length);
    expect(legacyNames).toContain("niho-finance-evidence-mail");

    const scriptInventory = spawnSync(
      "bash",
      ["-c", "source scripts/lib.sh; source scripts/scheduler-jobs.sh; legacy_scheduler_job_names"],
      { cwd: fileURLToPath(repo), encoding: "utf8" },
    );
    expect(scriptInventory.status).toBe(0);
    expect(scriptInventory.stdout.trim().split("\n")).toEqual(legacyNames);
  });

  it("creates the tick before pausing and deleting each legacy Scheduler job", () => {
    const traceDir = mkdtempSync(path.join(tmpdir(), "niho-finance-scheduler-"));
    const traceFile = path.join(traceDir, "gcp-calls.log");
    try {
      const result = spawnSync(
        "bash",
        [
          "-c",
          [
            "source scripts/lib.sh",
            "source scripts/scheduler-jobs.sh",
            "service_url() { printf 'https://jobs.example'; }",
            "gcp() {",
            '  if [[ "$1 $2 $3" == "scheduler jobs describe" ]]; then printf "ENABLED\\n"; return 0; fi',
            '  printf "%s\\n" "$*" >> "$TRACE_FILE"',
            "}",
            "ensure_scheduler_jobs",
          ].join("\n"),
        ],
        {
          cwd: fileURLToPath(repo),
          encoding: "utf8",
          env: {
            ...process.env,
            GCP_REGION: "test-region",
            JOBS_SERVICE: "niho-finance-jobs",
            SCHEDULER_SA_EMAIL: "scheduler@example.invalid",
            TRACE_FILE: traceFile,
          },
        },
      );
      expect(result.status).toBe(0);
      const calls = readFileSync(traceFile, "utf8").trim().split("\n");
      const updateTick = calls.findIndex((call) =>
        call.startsWith(`scheduler jobs update http ${tickName} `),
      );
      expect(updateTick).toBeGreaterThanOrEqual(0);

      const legacyNames = rows
        .filter((row) => ["tick", "evidence-mail", "activation-pending"].includes(row[1] ?? ""))
        .map((row) => row[2])
        .filter((name): name is string => Boolean(name));
      for (const name of legacyNames) {
        const pause = calls.findIndex((call) => call.startsWith(`scheduler jobs pause ${name} `));
        const remove = calls.findIndex((call) => call.startsWith(`scheduler jobs delete ${name} `));
        expect(pause).toBeGreaterThan(updateTick);
        expect(remove).toBeGreaterThan(pause);
      }
    } finally {
      rmSync(traceDir, { recursive: true, force: true });
    }
  });

  it("allows deployment only with the tick enabled and no legacy Scheduler jobs", () => {
    expect(checkJobs([`${tickName}\tENABLED`]).status).toBe(0);

    const paused = checkJobs([`${tickName}\tPAUSED`]);
    expect(paused.status).toBe(1);
    expect(paused.stderr).toContain(tickName);
    expect(paused.stderr).toContain("scripts/gcp-bootstrap.sh scheduler");

    const legacy = checkJobs([`${tickName}\tENABLED`, "niho-finance-bank-sync\tENABLED"]);
    expect(legacy.status).toBe(1);
    expect(legacy.stderr).toContain("niho-finance-bank-sync");
    expect(legacy.stderr).toContain("legacy jobs still exist");
  });
});
