import { EventEmitter } from "node:events";
import type * as Net from "node:net";
import { afterEach, expect, it, vi } from "vitest";
import { webhooksJob } from "../lib/jobs/webhooks";
import type { JobContext } from "../lib/jobs/run";

const db = vi.hoisted(() => ({
  queueWebhooks: vi.fn(),
  claimWebhook: vi.fn(),
  deliverWebhook: vi.fn(),
  stopOwnChanges: vi.fn(),
}));
vi.mock("@niho-finance/db", () => db);
const ownSend = vi.hoisted(() => vi.fn());
const own = vi.hoisted(() => ({ present: true, approved: true, up: true }));
vi.mock("@/lib/own/declaration", () => {
  const release = () =>
    own.present ? { manifest: { changes: { "entry.posted": {} } }, path: "box" } : undefined;
  return {
    release,
    approvedRelease: () => (own.approved ? release() : undefined),
    refreshApproval: () => Promise.resolve(),
    ownInvalid: () => false,
  };
});
vi.mock("node:net", async (original) => ({
  ...(await original<typeof Net>()),
  createConnection: () => {
    const socket = Object.assign(new EventEmitter(), { setTimeout: vi.fn(), destroy: vi.fn() });
    queueMicrotask(() => socket.emit(own.up ? "connect" : "error"));
    return socket;
  },
}));
vi.mock("@/lib/own/runtime", () => ({ sendOwn: () => ownSend }));
const context = () => ({
  prisma: {} as JobContext["prisma"],
  today: "2027-01-01" as const,
  startedAt: new Date(),
});
afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
  Object.assign(own, { present: true, approved: true, up: true });
});

it("外部連携が切または送信先なしなら取得しない", async () => {
  db.queueWebhooks.mockResolvedValue(false);
  expect(await webhooksJob(context())).toEqual({ sent: 0, failed: 0 });
  expect(db.claimWebhook).not.toHaveBeenCalled();
});

it("会社専用の部分が無いときだけ、残った専用の処理を止める", async () => {
  db.queueWebhooks.mockResolvedValue(false);
  own.present = false;
  await webhooksJob(context());
  own.present = true;
  expect(db.stopOwnChanges).toHaveBeenCalledBefore(db.queueWebhooks);
  await webhooksJob(context());
  expect(db.stopOwnChanges).toHaveBeenCalledTimes(1);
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

it("50 秒の直前に取った行も送信し、50 秒以降は新しく取らない", async () => {
  vi.useFakeTimers();
  db.queueWebhooks.mockResolvedValue(true);
  db.claimWebhook.mockReturnValue({ endpointId: "a" });
  const start = context();
  vi.advanceTimersByTime(49_999);
  db.deliverWebhook.mockImplementation(() => {
    vi.advanceTimersByTime(1);
    return Promise.resolve("204");
  });
  expect(await webhooksJob(start)).toEqual({ sent: 1, failed: 0 });
  expect(db.claimWebhook).toHaveBeenCalledTimes(1);
  expect(db.deliverWebhook).toHaveBeenCalledWith(
    start.prisma,
    { endpointId: "a" },
    expect.any(Function),
  );
});

it("会社専用の送り先だけに専用の処理を渡す", async () => {
  db.queueWebhooks.mockResolvedValue(true);
  db.claimWebhook.mockResolvedValueOnce({ endpointId: "own" });
  db.deliverWebhook.mockResolvedValue("done");
  const start = context();
  expect(await webhooksJob(start)).toEqual({ sent: 1, failed: 0 });
  expect(db.deliverWebhook).toHaveBeenCalledWith(
    start.prisma,
    { endpointId: "own" },
    expect.any(Function),
    ownSend,
  );
});

it("承認の前と箱が止まっている間は、送り先を止めずに専用の変化を待たせる", async () => {
  for (const state of [{ approved: false }, { up: false }]) {
    Object.assign(own, { approved: true, up: true }, state);
    db.queueWebhooks.mockResolvedValue(true);
    db.claimWebhook.mockReset().mockResolvedValue(undefined);
    expect(await webhooksJob(context())).toEqual({ sent: 0, failed: 0 });
    expect(db.claimWebhook).toHaveBeenCalledWith(expect.anything(), expect.any(Date), ["own"]);
  }
  expect(db.stopOwnChanges).not.toHaveBeenCalled();
});
