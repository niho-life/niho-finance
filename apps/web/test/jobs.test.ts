import type * as Db from "@niho-finance/db";
import type { CalendarNotice } from "@niho-finance/db";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { backupFolder } from "../lib/jobs/backup-export";
import { calendarNoticeText } from "../lib/jobs/calendar-notify";
import { mailCheckText } from "../lib/jobs/mail-check";
import { canRunTick, runJob } from "../lib/jobs/run";

vi.mock("@niho-finance/db", async (importOriginal) => ({
  ...(await importOriginal<typeof Db>()),
  // The handlers below never query: no database is needed.
  getPrismaClient: () => ({}),
  getBranding: () => ({ name: "NIHO finance" }),
}));

/** The local bearer `verifyJobRequest` accepts outside production (12-imports §5). */
const JOB_TOKEN = "local-job-token-for-tests";
const request = new Request("http://localhost/api/jobs/test", {
  method: "POST",
  headers: { authorization: `Bearer ${JOB_TOKEN}` },
});
const service = process.env.NIHO_FINANCE_SERVICE;

beforeAll(async () => {
  // Read the repository .env first, so the values set below win over it.
  const { loadRootEnv } = await import("@niho-finance/db");
  loadRootEnv();
  process.env.NIHO_FINANCE_ENV = "local";
  process.env.NIHO_FINANCE_JOB_TOKEN = JOB_TOKEN;
  delete process.env.NIHO_FINANCE_JOB_AUDIENCE;
  delete process.env.NIHO_FINANCE_JOB_SERVICE_ACCOUNT;
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  process.env.NIHO_FINANCE_SERVICE = service;
});

describe("tick service", () => {
  it("allows only the jobs service or an explicitly self-hosted web service", () => {
    vi.stubEnv("NIHO_FINANCE_SERVICE", "web");
    vi.stubEnv("K_SERVICE", undefined);
    vi.stubEnv("NIHO_FINANCE_SELF_HOSTED_TICK", undefined);
    expect(canRunTick()).toBe(false);
    vi.stubEnv("NIHO_FINANCE_SELF_HOSTED_TICK", "1");
    expect(canRunTick()).toBe(true);
    vi.stubEnv("K_SERVICE", "web");
    expect(canRunTick()).toBe(false);
    vi.stubEnv("K_SERVICE", undefined);
    for (const key of ["NIHO_FINANCE_JOB_AUDIENCE", "NIHO_FINANCE_JOB_SERVICE_ACCOUNT"]) {
      vi.stubEnv(key, "configured");
      expect(canRunTick()).toBe(false);
      vi.stubEnv(key, undefined);
    }
    vi.stubEnv("NIHO_FINANCE_SERVICE", "jobs");
    expect(canRunTick()).toBe(true);
  });
});

describe("runJob", () => {
  it("answers 404 on the web service without running the job", async () => {
    process.env.NIHO_FINANCE_SERVICE = "web";
    const handler = vi.fn();
    const response = await runJob(request, "test", handler);
    expect(response.status).toBe(404);
    expect(handler).not.toHaveBeenCalled();
  });

  it("returns the summary and logs job.finished", async () => {
    process.env.NIHO_FINANCE_SERVICE = "jobs";
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const response = await runJob(request, "test", ({ today }) =>
      Promise.resolve({ today, files: 3 }),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, job: "test", files: 3 });
    expect(JSON.parse(String(log.mock.calls[0]?.[0]))).toMatchObject({
      severity: "INFO",
      event: "job.finished",
      job: "test",
      ok: true,
      files: 3,
    });
  });

  it("refuses a request without the job's token before running the job", async () => {
    process.env.NIHO_FINANCE_SERVICE = "jobs";
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const handler = vi.fn();
    const anonymous = new Request("http://localhost/api/jobs/test", { method: "POST" });
    const response = await runJob(anonymous, "test", handler);
    // Locally the OIDC check is not configured: without the local bearer the job is refused.
    expect(response.status).toBe(503);
    expect(handler).not.toHaveBeenCalled();
    expect(JSON.parse(String(log.mock.calls[0]?.[0]))).toMatchObject({
      severity: "ERROR",
      event: "job.finished",
      job: "test",
      ok: false,
      status: 503,
    });
  });

  it("turns a failure into a 500 and an ERROR line, never a throw", async () => {
    process.env.NIHO_FINANCE_SERVICE = "jobs";
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const response = await runJob(request, "test", () => Promise.reject(new Error("boom")));
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ ok: false, job: "test", error: "boom" });
    expect(JSON.parse(String(log.mock.calls[0]?.[0]))).toMatchObject({
      severity: "ERROR",
      event: "job.finished",
      ok: false,
      error: "boom",
    });
  });
});

describe("backupFolder", () => {
  it("names the folder by the UTC date and time", () => {
    expect(backupFolder(new Date("2026-11-20T18:00:05.123Z"))).toBe("exports/2026-11-20/180005Z");
  });
});

describe("calendarNoticeText", () => {
  function notice(
    stage: CalendarNotice["stage"],
    dueDate: CalendarNotice["item"]["dueDate"],
    title: string,
    note: string | null = null,
  ): CalendarNotice {
    return {
      stage,
      item: {
        id: title,
        dueDate,
        completedAt: null,
        lastNotifiedOn: null,
        title,
        note,
        kind: "filing",
      },
    };
  }

  it("lists the items under the headings that have any, then the URL", () => {
    const text = calendarNoticeText(
      [
        notice(
          "overdue",
          "2026-11-15",
          "健康保険・厚生年金 新規適用届（年金事務所）",
          "役員報酬を払う場合",
        ),
        notice("week", "2026-12-10", "給与支払事務所等の開設届出書（税務署）"),
      ],
      "https://finance.example.com",
    );
    expect(text).toBe(
      [
        "7 日以内",
        "- 2026/12/10 給与支払事務所等の開設届出書（税務署）",
        "",
        "期限超過",
        "- 2026/11/15 健康保険・厚生年金 新規適用届（年金事務所）（役員報酬を払う場合）",
        "",
        "https://finance.example.com/closing?tab=deadlines",
        "",
      ].join("\n"),
    );
  });

  it("帳簿が切なら要対応を通知先にする", () => {
    expect(
      calendarNoticeText(
        [notice("today", "2027-01-01", "架空の届出")],
        "https://example.invalid",
        false,
      ),
    ).toContain("https://example.invalid/actions");
  });

  it("leaves out the URL when there is none", () => {
    expect(calendarNoticeText([notice("today", "2026-12-10", "届出")])).toBe(
      "本日\n- 2026/12/10 届出\n",
    );
  });
});

describe("mailCheckText", () => {
  it("says what the mail confirms, when it was sent (JST), the version and the URL", () => {
    expect(
      mailCheckText({
        sentAt: new Date("2026-10-28T11:45:00Z"),
        gitSha: "abc123def456",
        appUrl: "https://finance.example.com",
      }),
    ).toBe(
      [
        "NIHO finance からの送信の確認です。",
        "このメールが届いていれば、期限のお知らせも同じ経路で届きます。",
        "",
        "送信: 2026-10-28 20:45（日本時間）",
        "版: abc123def456",
        "",
        "https://finance.example.com",
        "",
      ].join("\n"),
    );
  });
});
