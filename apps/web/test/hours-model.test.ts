// Requires features: hours
import { expect, it } from "vitest";
import type { HoursCalendar } from "@niho-finance/db";
import {
  allocate,
  bulk,
  colorNumber,
  previous,
  transfer,
  payload,
  type Day,
} from "@/app/me/hours/model";

const row = { key: "d:a", minutes: 60, note: "メモ" };
const source: Day = {
  date: "2026-01-05",
  revision: 3,
  inPeriod: true,
  off: false,
  rows: [row],
  work: null,
};
const target: Day = {
  ...source,
  date: "2026-01-06",
  revision: 5,
  work: { date: "2026-01-06", employeeId: "a", minutes: 481, state: "finished" },
};
const data: HoursCalendar = {
  date: source.date,
  start: source.date,
  end: target.date,
  today: target.date,
  view: "week",
  days: [source, target],
  closed: null,
  proxy: null,
  attendance: true,
  unfilled: [],
  prior: [row],
  items: [{ key: row.key, title: "架空", customerName: "", open: true, visible: true }],
};
it("割合を分で切り捨て、100％の最後に端数を入れる", () => {
  const entries = [
    { ...row, percent: 33 },
    { ...row, key: "c:b" },
    { ...row, key: "d:c", percent: 67 },
  ];
  expect(allocate(entries, 481).map((r) => r.minutes)).toEqual([158, 60, 323]);
  expect(allocate(entries.slice(0, 2), 481).map((r) => r.minutes)).toEqual([158, 60]);
  expect(allocate([{ ...row, percent: 100 }], 481)[0]!.minutes).toBe(481);
  expect(bulk(data, [target], [{ ...row, percent: 1.5 }]).error).toContain("整数");
  expect(bulk(data, [source], [{ ...row, percent: 100 }]).error).toContain("勤務");
});
it("登録は記録済みの時間に足し、追加する分を確認する", () => {
  const result = bulk(
    data,
    [target],
    [
      { ...row, percent: 100 },
      { ...row, key: "c:b" },
    ],
  );
  expect(result.minutes).toBe(541);
  expect(result.days[0]!.rows.map((r) => r.minutes)).toEqual([541, 60]);
  expect(payload(result.days)[0]!.expectedRevision).toBe(5);
  expect(bulk(data, [source, target], [{ ...row, minutes: 1381 }]).error).toContain("24時間");
});
it("移動と複写は同じ案件をまとめ、両日の版を送る", () => {
  for (const copy of [false, true]) {
    const result = transfer(data, source, target, row, copy);
    expect(result.days![0]!.rows).toEqual(copy ? [row] : []);
    expect(result.days![1]!.rows[0]!.minutes).toBe(120);
    expect(payload(result.days!).map((d) => d.expectedRevision)).toEqual([3, 5]);
  }
  expect(
    transfer(data, source, { ...target, rows: [{ ...row, minutes: 1381 }] }, row, false).error,
  ).toContain("24時間");
  expect(transfer(data, source, { ...target, date: "2026-01-07" }, row, false).error).toContain(
    "今日",
  );
  expect(transfer({ ...data, closed: target.date }, source, target, row, false).error).toContain(
    "確定",
  );
});
it("直近の時間だけを写し、同じ案件の色を保つ", () => {
  expect(previous(data, target)).toEqual([{ ...row, note: "" }]);
  expect(previous(data, source)).toEqual([{ ...row, note: "" }]);
  const closed = { ...data.items[0]!, key: "d:closed", open: false };
  const mixed = { ...source, rows: [row, { ...row, key: closed.key }] };
  expect(
    previous({ ...data, items: [...data.items, closed], days: [mixed, target] }, target),
  ).toEqual([{ ...row, note: "" }]);
  expect(previous({ ...data, items: [closed], days: [mixed, target] }, target)).toEqual([]);
  expect(colorNumber("abc")).toBe(colorNumber("abc"));
  expect(colorNumber("abc")).toBeLessThan(8);
});
