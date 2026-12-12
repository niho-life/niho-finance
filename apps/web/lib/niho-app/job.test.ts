import { beforeEach, expect, it, vi } from "vitest";
import { POST } from "@/app/api/jobs/niho-app-sync/route";
import { verifyJobRequest } from "@/lib/jobs/auth";
import { logJobFinished } from "@/lib/jobs/run";
import { runAllNihoAppSync } from "./sync";

vi.mock("@niho-finance/db", () => ({ getPrismaClient: vi.fn() }));
vi.mock("@/lib/jobs/run", () => ({ isJobsService: () => true, logJobFinished: vi.fn() }));
vi.mock("@/lib/jobs/auth", () => ({ verifyJobRequest: vi.fn() }));
vi.mock("./sync", () => ({ runAllNihoAppSync: vi.fn() }));

const request = new Request("https://jobs-fixture.invalid/api/jobs/niho-app-sync", {
  method: "POST",
});

beforeEach(() => {
  vi.clearAllMocks();
});

it("rejects an unauthorized job before reading the feed", async () => {
  vi.mocked(verifyJobRequest).mockResolvedValue({ ok: false, status: 401, reason: "Unauthorized" });
  expect((await POST(request)).status).toBe(401);
  expect(runAllNihoAppSync).not.toHaveBeenCalled();
});

it("responds with 200 for an authenticated job that recorded a feed failure", async () => {
  vi.mocked(verifyJobRequest).mockResolvedValue({ ok: true, principal: "fixture-job" });
  vi.mocked(runAllNihoAppSync).mockResolvedValue([
    {
      walletId: "fixture_wallet",
      batchId: "fixture_batch",
      source: "api",
      rowCount: 1,
      importedCount: 0,
      duplicateCount: 0,
      failedCount: 1,
      warnings: [],
      error: "NIHO アプリに接続できません",
    },
  ]);
  const response = await POST(request);
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    ok: false,
    outcomes: [{ batchId: "fixture_batch" }],
  });
  expect(logJobFinished).toHaveBeenCalledWith("niho-app-sync", false, expect.any(Date), {
    wallets: 1,
    failed: 1,
  });
});
