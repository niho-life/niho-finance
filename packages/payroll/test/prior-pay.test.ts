import { expect, it } from "vitest";
import {
  ambiguousSocialTotal,
  calculateYearEnd,
  emptyYearEndDeclaration,
  findYearEndTable,
  priorColumns,
  priorLabel,
  sumYearEndSalary,
  cappedStandardBonus,
  standardBonusAmount,
} from "../src";

it("6 月までの導入前給与と 7 月以降の支給を同じ計算に通す", () => {
  const line = { kind: "monthly" as const, pay: 300000n, socialInsurance: 45000n, withheld: 6500n };
  const bonus = { kind: "bonus" as const, pay: 400000n, socialInsurance: 60000n, withheld: 20000n };
  const salary = Array.from({ length: 12 }, () => line);
  const declaration = {
    ...emptyYearEndDeclaration(),
    previousEmployer: { paid: 100000n, socialInsurance: 10000n, withheld: 1000n },
  };
  const calculate = (lines: Parameters<typeof sumYearEndSalary>[0]) =>
    calculateYearEnd({
      year: 2026,
      taxColumn: "kou",
      table: findYearEndTable(2026),
      declaration,
      salary: sumYearEndSalary(lines),
    });
  const whole = calculate([...salary, bonus]);
  expect(
    calculate([
      ...salary.slice(0, 6).map((p) => ({ ...p, prior: true })),
      ...salary.slice(6),
      bonus,
    ]),
  ).toEqual(whole);
  expect(
    calculate([
      { ...line, pay: 1800000n, socialInsurance: 270000n, withheld: 39000n },
      ...salary.slice(6),
      bonus,
    ]),
  ).toEqual(whole);
  expect(whole.totalPay).toBe(4100000n);
  expect(whole.withheld).toBe(99000n);
  expect(priorLabel({ kind: "monthly", fromMonth: "2026-01", payMonth: "2026-06" })).toBe(
    "導入前 1〜6 月の合計",
  );
});

it("給与の見出しを勤怠と同じ方法で対応付ける", () => {
  const { index, mapping } = priorColumns([
    ["給与明細"],
    ["社員名", "支給年月", "課税支給合計", "所得税", "扶養人数"],
  ]);
  expect(index).toBe(1);
  expect(mapping.fields).toMatchObject({
    employee: ["社員名"],
    taxablePay: ["課税支給合計"],
    withheld: ["所得税"],
    payMonth: ["支給年月"],
    dependents: ["扶養人数"],
  });
});

it("社会保険料は内訳があれば足し、合計の列と二重に対応付けない", () => {
  const social = (...columns: string[]) =>
    priorColumns([["氏名", "課税支給額", "所得税", ...columns]]).mapping.fields.socialInsurance;
  expect(
    social("健康保険料", "介護保険料", "厚生年金保険料", "雇用保険料", "社会保険料合計"),
  ).toEqual(["健康保険料", "介護保険料", "厚生年金保険料"]);
  expect(social("雇用保険料", "社会保険料合計")).toEqual(["社会保険料合計"]);
  expect(social("健康保険料", "厚生年金")).toEqual(["健康保険料", "厚生年金"]);
});

it("雇用保険料を含むか分からない合計の列だけを尋ねる", () => {
  const asked = (...columns: string[]) =>
    ambiguousSocialTotal(priorColumns([["氏名", "課税支給額", "所得税", ...columns]]).mapping);
  expect(asked("社会保険料合計", "雇用保険料")).toBe("社会保険料合計");
  expect(asked("社会保険料", "雇用保険料")).toBe("社会保険料");
  expect(asked("社会保険料合計")).toBeNull();
  expect(asked("健保・介護・厚年", "雇用保険料")).toBeNull();
  expect(asked("健康保険料", "厚生年金保険料", "社会保険料合計", "雇用保険料")).toBeNull();
});

it("導入前賞与の標準額を年度の上限に含める", () => {
  expect(
    cappedStandardBonus(400000n, standardBonusAmount(5600900n), { health: true, pension: true })
      .health,
  ).toBe(130000n);
});
