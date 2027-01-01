import type * as Db from "@niho-finance/db";
import type { DocumentReadingResult } from "@niho-finance/db";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "../app/api/jobs/read-document/route";
import { readDocumentForActor } from "../lib/reader/read-document";

/* The failures of a reading (20-reader §5.3): the log line, and whether the job fails (alerts). */

const spies = vi.hoisted(() => ({
  claim: vi.fn(),
  finish: vi.fn(),
  failQueued: vi.fn(),
  perform: vi.fn(),
  reader: vi.fn(),
}));

vi.mock("@niho-finance/db", async (importOriginal) => ({
  ...(await importOriginal<typeof Db>()),
  getPrismaClient: () => ({ documentEmail: { findUnique: () => Promise.resolve(null) } }),
  claimDocumentReading: spies.claim,
  finishDocumentReading: spies.finish,
  failQueuedDocumentReading: spies.failQueued,
  performDocumentReading: spies.perform,
  getDocumentSplitContext: () => Promise.resolve(null),
}));
vi.mock("@/lib/reader/config", () => ({
  getAutoReader: spies.reader,
  getReader: spies.reader,
  getNtaLookup: () => null,
  readerStatus: () => ({ enabled: true, model: "claude-haiku-5-5", invalidReason: null }),
}));
vi.mock("@niho-finance/storage", () => ({
  getDocumentStorage: () => ({ read: vi.fn() }),
  StoredFileNotFoundError: class extends Error {},
}));

const JOB_TOKEN = "local-job-token-for-tests";
const ID = "01K00000000000000000000000";
/** Stands for anything a message could carry; no log line may repeat it. */
const DETAIL = "架空の理由の文";
const environment = { ...process.env };
let lines: Record<string, unknown>[];

function runReadJob(): Promise<Response> {
  return POST(
    new Request("http://localhost/api/jobs/read-document", {
      method: "POST",
      headers: { authorization: `Bearer ${JOB_TOKEN}`, "content-type": "application/json" },
      body: JSON.stringify({ documentId: ID }),
    }),
  );
}

function failed(failure: DocumentReadingResult["failure"]): DocumentReadingResult {
  return { status: "failed", issues: [], error: DETAIL, failure };
}

const eventsOf = (event: string) => lines.filter((line) => line.event === event);

beforeAll(async () => {
  // Read the repository .env first, so the values set below win over it.
  const { loadRootEnv } = await import("@niho-finance/db");
  loadRootEnv();
});

beforeEach(() => {
  process.env.NIHO_FINANCE_ENV = "local";
  process.env.NIHO_FINANCE_SERVICE = "jobs";
  process.env.NIHO_FINANCE_JOB_TOKEN = JOB_TOKEN;
  process.env.NIHO_FINANCE_AUTO_READ_BUDGET_CENTS = "50";
  delete process.env.NIHO_FINANCE_JOB_AUDIENCE;
  delete process.env.NIHO_FINANCE_JOB_SERVICE_ACCOUNT;
  spies.claim.mockResolvedValue("lease");
  spies.finish.mockResolvedValue(undefined);
  spies.failQueued.mockResolvedValue(undefined);
  spies.reader.mockReturnValue({ provider: "anthropic", model: "claude-haiku-5-5" });
  lines = [];
  vi.spyOn(console, "log").mockImplementation((line: unknown) => {
    lines.push(JSON.parse(String(line)) as Record<string, unknown>);
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  process.env = { ...environment };
});

describe("the read-document job", () => {
  it("fails when the API refuses the request, with its code and HTTP status in the log", async () => {
    spies.perform.mockResolvedValue(failed({ code: "api", httpStatus: 400 }));

    expect((await runReadJob()).status).toBe(500);

    const [line] = eventsOf("document.read_failed");
    expect(line).toEqual({
      severity: "ERROR",
      message: "document.read_failed",
      event: "document.read_failed",
      documentId: ID,
      trigger: "automatic",
      code: "api",
      httpStatus: 400,
      time: expect.any(String) as string,
    });
    expect(eventsOf("job.finished")).toMatchObject([
      { severity: "ERROR", ok: false, error: "読み取りに失敗しました（api・HTTP 400）" },
    ]);
    expect(JSON.stringify(lines)).not.toContain(DETAIL);
    // The reading itself is stored; the claim is released without another reason.
    expect(spies.finish).toHaveBeenCalledWith(expect.anything(), ID, "lease", null);
  });

  it("finishes when only the document could not be read, and says so", async () => {
    spies.perform.mockResolvedValue(failed({ code: "too_large", httpStatus: null }));

    expect((await runReadJob()).status).toBe(200);

    expect(eventsOf("document.read_failed")).toMatchObject([
      { severity: "WARNING", code: "too_large", httpStatus: null },
    ]);
    expect(eventsOf("job.finished")).toMatchObject([
      { severity: "INFO", ok: true, reading: "failed", code: "too_large" },
    ]);
  });

  it("fails when the jobs service has no reader", async () => {
    spies.reader.mockReturnValue(null);

    expect((await runReadJob()).status).toBe(500);

    expect(eventsOf("document.read_failed")).toMatchObject([
      { severity: "ERROR", code: "not_configured" },
    ]);
    expect(eventsOf("job.finished")).toMatchObject([{ ok: false }]);
  });

  it("fails on any other error, logging its kind but not its message", async () => {
    spies.perform.mockRejectedValue(new TypeError(DETAIL));

    expect((await runReadJob()).status).toBe(500);

    expect(eventsOf("document.auto_read_failed")).toMatchObject([
      { severity: "ERROR", documentId: ID, error: "TypeError" },
    ]);
    expect(eventsOf("job.finished")).toMatchObject([{ ok: false }]);
    expect(JSON.stringify(lines)).not.toContain(DETAIL);
    expect(spies.finish).toHaveBeenCalledWith(
      expect.anything(),
      ID,
      "lease",
      "自動読み取りに失敗しました。手動で読み取れます",
    );
  });

  it("logs no failure for a proposal", async () => {
    spies.perform.mockResolvedValue({ status: "proposed", issues: [] });

    expect((await runReadJob()).status).toBe(200);

    expect(lines).toMatchObject([{ event: "job.finished", ok: true, reading: "proposed" }]);
  });
});

describe("読み取る by a person", () => {
  it("logs the failure as manual and returns it to the screen", async () => {
    spies.perform.mockResolvedValue(failed({ code: "api", httpStatus: 529 }));

    const result = await readDocumentForActor(ID, "person@example.com");

    expect(result).toMatchObject({ status: "failed", error: DETAIL });
    expect(lines).toMatchObject([
      { event: "document.read_failed", trigger: "manual", code: "api", httpStatus: 529 },
    ]);
    expect(JSON.stringify(lines)).not.toMatch(/person@example\.com|架空の理由の文/);
  });
});
