import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const repo = new URL("../../../", import.meta.url);
const routesDir = new URL("apps/web/app/api/jobs/", repo);
const inventory = readFileSync(new URL("ops/job-schedules.tsv", repo), "utf8")
  .trim()
  .split("\n")
  .slice(1)
  .map((line) => line.split("\t"));
const docs = readFileSync(new URL("docs/ops/deploy.md", repo), "utf8");

describe("job deployment inventory", () => {
  it("lists every job route exactly once and documents its endpoint in the table", () => {
    const routes = readdirSync(routesDir, { withFileTypes: true })
      .filter(
        (entry) => entry.isDirectory() && existsSync(new URL(entry.name + "/route.ts", routesDir)),
      )
      .map((entry) => entry.name)
      .sort();
    expect(inventory.map(([route]) => route).sort()).toEqual(routes);

    const jobNames: string[] = [];
    for (const [route, trigger, name, schedule, ...extra] of inventory) {
      if (!route || !trigger || !name || !schedule) throw new Error("Incomplete job inventory row");
      expect(extra).toHaveLength(0);
      if (trigger === "manual" || trigger === "task") {
        expect([name, schedule]).toEqual(["-", "-"]);
      } else {
        expect(["scheduler", "evidence-mail", "activation-pending"]).toContain(trigger);
        expect(name).toMatch(/^niho-finance-/);
        expect(schedule.split(" ")).toHaveLength(5);
        jobNames.push(name);
      }
      const documented = docs
        .split("\n")
        .filter((line) => line.split("|")[2]?.trim() === "`/api/jobs/" + route + "`");
      expect(documented).toHaveLength(1);
      const [documentedRow] = documented;
      if (!documentedRow) throw new Error("Missing job inventory documentation");
      expect(documentedRow.split("|")[1]?.trim()).toBe("`" + (name === "-" ? route : name) + "`");
    }
    expect(jobNames).toEqual([...new Set(jobNames)]);
  });

  const mandatory = inventory
    .filter((row) => row[1] === "scheduler")
    .map((row) => row[2])
    .filter((name): name is string => name !== undefined);
  const evidence = "niho-finance-evidence-mail";

  function checkJobs(jobs: string[], evidenceMailUrl = "") {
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
          EVIDENCE_MAIL_URL: evidenceMailUrl,
          SCHEDULER_RESPONSE: jobs.join("\n"),
        },
      },
    );
  }

  it("lets deployment finish when all relevant jobs are enabled", () => {
    const jobs = mandatory.map((name) => name + "\tENABLED");
    expect(checkJobs(jobs).status).toBe(0);
    expect(checkJobs([...jobs, evidence + "\tENABLED"], "https://example.com").status).toBe(0);
  });

  it("stops deployment and lists missing and paused jobs, including configured evidence mail", () => {
    const jobs = mandatory.slice(2).map((name) => name + "\tENABLED");
    jobs.push(mandatory[0] + "\tPAUSED");
    const result = checkJobs(jobs, "https://example.com");
    expect(result.status).toBe(1);
    for (const missing of [mandatory[0], mandatory[1], evidence]) {
      expect(result.stderr).toContain(missing);
    }
    expect(result.stderr).toContain("scripts/gcp-bootstrap.sh scheduler");
  });
});
