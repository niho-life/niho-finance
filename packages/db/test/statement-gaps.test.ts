import { addDays, type CalendarDate } from "@niho-finance/ledger";
import { describe, expect, it } from "vitest";
import { todayInJapan } from "../src/dates";
import { statementSourceInputSchema } from "../src/schemas";
import { formatStatementGap, statementGap, statementThrough } from "../src/statement-gaps";

describe("CSV の取込範囲", () => {
  it.each([
    ["2026-12-28", "2027-01-03", "2026-12-31"],
    ["2026-12-28", "2026-12-29", "2026-12-28"],
    ["2026-12-28", "2026-12-28", "2026-12-28"],
    ["2026-12-10", "2026-12-20", "2026-12-19"],
    ["2024-02-15", "2024-03-01", "2024-02-29"],
    ["2025-02-15", "2025-03-01", "2025-02-28"],
    ["2026-12-31", "2026-12-28", "2026-12-28"],
    ["2027-01-02", "2026-12-28", "2026-12-28"],
  ] as const)("銀行とその他の期間末 %s、取込日 %s → %s", (period, executed, expected) => {
    expect(statementThrough("bank", period, executed)).toBe(expected);
    expect(statementThrough("other", period, executed)).toBe(expected);
  });

  it("日本時間の翌日を使い、カードは利用日までとする", () => {
    const executed = todayInJapan(new Date("2026-12-31T15:00:00Z"));
    expect(statementThrough("bank", "2026-12-28", executed)).toBe("2026-12-31");
    expect(statementThrough("card", "2026-12-28", executed)).toBe("2026-12-28");
    expect(statementThrough("card", "2027-01-02", executed)).toBe("2027-01-01");
  });

  it("前月末と指定日の早い方までを数える", () => {
    const today = "2027-02-01";
    expect(statementGap("bank", "2026-12-31", today)).toEqual({
      from: "2027-01-01",
      to: "2027-01-31",
    });
    expect(statementGap("bank", "2026-12-31", today, "2026-12-31")).toBeNull();
    expect(statementGap("bank", "2027-01-31", today, "2027-02-28")).toBeNull();
    expect(statementGap("other", "2024-02-28", "2024-03-01")).toEqual({
      from: "2024-02-29",
      to: "2024-02-29",
    });
    expect(statementGap("bank", "2026-11-30", "2027-01-01")).toEqual({
      from: "2026-12-01",
      to: "2026-12-31",
    });
  });

  it.each([44, 45, 46])("カードの利用から %i 日", (days) => {
    const through: CalendarDate = "2026-12-14";
    const today = addDays(through, days);
    expect(statementGap("card", through, today)).toEqual(
      days > 45 ? { from: through, to: null } : null,
    );
    expect(statementGap("card", through, today, "2026-11-30")).toBeNull();
  });

  it("年をまたいでも直近 12 か月は月日で示す", () => {
    expect(formatStatementGap({ from: "2026-12-15", to: "2027-01-31" }, "2027-02-01")).toBe(
      "12/15〜1/31",
    );
    expect(formatStatementGap({ from: "2026-12-14", to: null }, "2027-02-01")).toBe("12/14 より後");
    expect(formatStatementGap({ from: "2025-12-14", to: null }, "2026-12-14")).toBe("12/14 より後");
    expect(formatStatementGap({ from: "2025-12-14", to: null }, "2026-12-15")).toBe(
      "2025/12/14 より後",
    );
  });
});

describe("明細のページ", () => {
  const parse = (statementUrl: string) =>
    statementSourceInputSchema.safeParse({
      walletId: "test",
      statementReminder: true,
      statementUrl,
    });
  it("空欄は null、HTTPS は 500 字まで", () => {
    expect(parse("  ").data?.statementUrl).toBeNull();
    const url = "https://bank.example/".padEnd(500, "a");
    expect(parse(url).data?.statementUrl).toBe(url);
  });
  it.each([
    "http://bank.example/",
    "javascript:alert(1)",
    "https://",
    "https://user@bank.example/",
    "https://:pass@bank.example/",
    "https://user:pass@bank.example/",
    "https://bank.example/".padEnd(501, "a"),
  ])("無効な URL を拒む", (url) => {
    expect(parse(url).error?.issues[0]).toMatchObject({
      path: ["statementUrl"],
      message: "https で始まる URL を入力してください",
    });
  });
});
