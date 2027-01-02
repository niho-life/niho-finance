import { describe, expect, it, vi } from "vitest";
import { readCalendarFeed, type Db } from "@niho-finance/db";
import { createRequestHandler, type RequestRecord } from "../src";

vi.mock("@niho-finance/db", async (original) => ({
  ...(await original<object>()),
  readCalendarFeed: vi.fn(),
}));

const token = "A".repeat(43);

const feed = { body: "BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n", etag: '"example"' };

function setup() {
  vi.mocked(readCalendarFeed).mockClear();
  const records: RequestRecord[] = [];
  let now = new Date("2027-01-01T00:00:00Z");
  const handle = createRequestHandler({
    db: {} as Db,
    onAnswer: (record) => records.push(record),
    now: () => now,
  });
  vi.mocked(readCalendarFeed).mockImplementation((_db, key) =>
    Promise.resolve(key === token ? feed : null),
  );
  return {
    records,
    advance: (ms: number) => {
      now = new Date(now.getTime() + ms);
    },
    send: (key = token, method = "GET", headers: Record<string, string> = {}, source = "one") => {
      return handle(
        new Request("https://api.example.invalid/calendar/" + key + ".ics", { method, headers }),
        source,
      );
    },
  };
}

describe("カレンダー購読", () => {
  it("GET・HEAD と条件付きの読み込みを扱う", async () => {
    const { send, records } = setup();
    const response = await send();
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/calendar; charset=utf-8");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("etag")).toBe(feed.etag);
    expect(await response.text()).toBe(feed.body);
    expect(await (await send(token, "HEAD")).text()).toBe("");
    const cached = await send(token, "GET", { "If-None-Match": 'W/"example"' });
    expect(cached.status).toBe(304);
    expect(await cached.text()).toBe("");
    expect((await send(token, "POST")).status).toBe(404);
    expect(records.slice(0, 3).map((record) => record.operation)).toEqual(
      Array(3).fill("calendar.read"),
    );
    expect(JSON.stringify(records)).not.toContain(token);
  });

  it("不正な形・未知・失効・機能が切の応答をそろえ、送信元ごとに制限する", async () => {
    const { send, records, advance } = setup();
    for (const key of ["bad", ...["B", "C", "D"].map((letter) => letter.repeat(43))]) {
      const response = await send(key);
      expect(response.status).toBe(404);
      expect(await response.text()).toBe("");
      expect(Object.fromEntries(response.headers)).toEqual({ "cache-control": "no-store" });
    }
    for (let i = 0; i < 16; i++) expect((await send("bad")).status).toBe(404);
    expect((await send("bad")).status).toBe(429);
    expect((await send("bad", "GET", {}, "two")).status).toBe(404);
    const lookups = vi.mocked(readCalendarFeed).mock.calls.length;
    expect((await send()).status).toBe(429);
    expect(vi.mocked(readCalendarFeed).mock.calls).toHaveLength(lookups);
    expect((await send(token, "GET", {}, "two")).status).toBe(200);
    advance(60_000);
    expect((await send("bad")).status).toBe(404);
    expect(JSON.stringify(records)).not.toContain("B".repeat(43));
  });

  it("鍵ごとの上限に HEAD・304 も数える", async () => {
    const { send, advance } = setup();
    for (let i = 0; i < 59; i++) expect((await send(token, "HEAD")).status).toBe(200);
    expect((await send(token, "GET", { "If-None-Match": feed.etag })).status).toBe(304);
    const limited = await send(token, "GET", {}, "two");
    expect(limited.status).toBe(429);
    expect(vi.mocked(readCalendarFeed)).toHaveBeenCalledTimes(60);
    expect(limited.headers.get("retry-after")).toBe("3600");
    advance(3_600_000);
    expect((await send()).status).toBe(200);
  });

  it("照合中の未知の鍵も送信元の上限に数える", async () => {
    const { send } = setup();
    const release: (() => void)[] = [];
    vi.mocked(readCalendarFeed).mockImplementation(
      () => new Promise((resolve) => release.push(() => resolve(null))),
    );
    const pending = Array.from({ length: 20 }, (_, i) => send(String(i).padStart(43, "B")));
    expect((await send("C".repeat(43))).status).toBe(429);
    expect(vi.mocked(readCalendarFeed)).toHaveBeenCalledTimes(20);
    release.forEach((resolve) => resolve());
    expect((await Promise.all(pending)).every((response) => response.status === 404)).toBe(true);
  });

  it("失敗時もエラーの文や鍵を記録しない", async () => {
    const { send, records } = setup();
    vi.mocked(readCalendarFeed).mockRejectedValueOnce(new Error(token));
    const response = await send();
    expect(response.status).toBe(500);
    expect(await response.text()).toBe("");
    expect(JSON.stringify(records)).not.toContain(token);
  });
});
