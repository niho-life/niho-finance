import { describe, expect, it } from "vitest";
import { serializeCalendar } from "../src/ics";
import type { CalendarEntry } from "../src/calendar-rules";

const entry: CalendarEntry = {
  uid: "task-1",
  source: "tasks",
  title: "次の予定",
  name: "相手\\名;A,B\r\n次\n行\r末",
  startsOn: "2026-12-31",
  endsOn: "2027-01-01",
  path: "/customers/1?task=2",
};

const input = {
  name: "NIHO Office 架空の会社",
  appUrl: "https://office.example.invalid",
  withNames: true,
  modifiedAt: new Date("2026-10-01T01:02:03.456Z"),
  entries: [entry],
};

describe("iCalendar", () => {
  it("UTF-8 の文字を保って継続行の空白を含む 75 オクテット以内に収める", () => {
    const name = "予定😀".repeat(30);
    const { body } = serializeCalendar({ ...input, name });
    expect(body.endsWith("\r\n")).toBe(true);
    expect(body.replaceAll("\r\n", "")).not.toMatch(/[\r\n]/);
    for (const line of body.split("\r\n")) expect(Buffer.byteLength(line)).toBeLessThanOrEqual(75);
    expect(body).toContain("\r\n ");
    expect(body.replaceAll("\r\n ", "")).toContain("X-WR-CALNAME:" + name);
  });

  it("特殊文字を逃がし、終日予定の終了日を翌日にする", () => {
    const { body } = serializeCalendar(input);
    expect(body).toContain("SUMMARY:次の予定 相手\\\\名\\;A\\,B\\n次\\n行\\n末\r\n");
    expect(body).toContain("DTSTART;VALUE=DATE:20261231\r\nDTEND;VALUE=DATE:20270102");
    expect(body).toContain("DTSTAMP:20261001T010203Z\r\nLAST-MODIFIED:20261001T010203Z");
    expect(body).toContain("UID:task-1");
    expect(body).toContain("REFRESH-INTERVAL;VALUE=DURATION:PT1H\r\nX-PUBLISHED-TTL:PT1H");
    expect(body).toContain("DESCRIPTION:https://office.example.invalid/customers/1?task=2");
  });

  it("同じ中身と異なる並びで ETag が一致し、題が変わると変わる", () => {
    const second = { ...entry, uid: "task-2" };
    const first = serializeCalendar({ ...input, entries: [entry, second] });
    expect(serializeCalendar({ ...input, entries: [second, entry] })).toEqual(first);
    expect(first.etag).toMatch(/^"[a-f0-9]{64}"$/);
    expect(
      serializeCalendar({ ...input, withNames: false, entries: [entry, second] }).etag,
    ).not.toBe(first.etag);
  });

  it("休暇の名前は全員表示だけに付ける", () => {
    const entries: CalendarEntry[] = [
      { ...entry, source: "team_leave", title: "休暇", name: "架空の人" },
      { ...entry, uid: "own", source: "leave", title: "休暇", name: "本人" },
    ];
    for (const withNames of [false, true]) {
      const { body } = serializeCalendar({ ...input, entries, withNames });
      expect(body).toContain("SUMMARY:休暇 架空の人");
      expect(body).not.toContain("本人");
    }
  });
});
