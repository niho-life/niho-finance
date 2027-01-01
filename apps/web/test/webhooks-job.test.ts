import { afterEach, expect, it, vi } from "vitest";
import { webhooksJob } from "../lib/jobs/webhooks";
import type { JobContext } from "../lib/jobs/run";

const db = vi.hoisted(() => ({
  queueWebhooks: vi.fn(),
  claimWebhook: vi.fn(),
  deliverWebhook: vi.fn(),
}));
vi.mock("@niho-finance/db", () => db);
const context = () => ({
  prisma: {} as JobContext["prisma"],
  today: "2027-01-01" as const,
  startedAt: new Date(),
});
afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
});

it("外部連携が切または送信先なしなら取得しない", async () => {
  db.queueWebhooks.mockResolvedValue(false);
  expect(await webhooksJob(context())).toEqual({ sent: 0, failed: 0 });
  expect(db.claimWebhook).not.toHaveBeenCalled();
});

it("失敗した送信先は飛ばし、別の送信先は待たせない", async () => {
  db.queueWebhooks.mockResolvedValue(true);
  const pending = ["a", "a", "b"];
  db.claimWebhook.mockImplementation((_db: unknown, _now: Date, skip: string[]) => {
    const i = pending.findIndex((id) => !skip.includes(id));
    return i < 0 ? undefined : { endpointId: pending.splice(i, 1)[0] };
  });
  let fail!: (result: string) => void;
  db.deliverWebhook
    .mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          fail = resolve;
        }),
    )
    .mockImplementationOnce(() => {
      fail("503");
      return Promise.resolve("204");
    });
  expect(await webhooksJob(context())).toEqual({ sent: 1, failed: 1 });
  expect(pending).toEqual(["a"]);
});

it("100 件で終了", async () => {
  db.queueWebhooks.mockResolvedValue(true);
  db.claimWebhook.mockReturnValue({ endpointId: "a" });
  db.deliverWebhook.mockResolvedValue("200");
  expect(await webhooksJob(context())).toEqual({ sent: 100, failed: 0 });
  expect(db.deliverWebhook).toHaveBeenCalledTimes(100);
});

it("残り時間を渡し、60 秒を過ぎたら新しく取らない", async () => {
  vi.useFakeTimers();
  db.queueWebhooks.mockResolvedValue(true);
  db.claimWebhook.mockReturnValue({ endpointId: "a" });
  const start = context();
  db.deliverWebhook.mockImplementation(() => {
    vi.advanceTimersByTime(60_000);
    return Promise.resolve("timeout");
  });
  expect(await webhooksJob(start)).toEqual({ sent: 0, failed: 1 });
  expect(db.deliverWebhook).toHaveBeenCalledWith(
    start.prisma,
    { endpointId: "a" },
    expect.any(Function),
    start.startedAt.getTime() + 60_000,
  );
});
