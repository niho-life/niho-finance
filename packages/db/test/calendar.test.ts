import type { CalendarDate } from "@niho-finance/ledger";
import { describe, expect, it } from "vitest";
import {
  buildCalendarItems,
  CALENDAR_RULES,
  calendarItemStatus,
  laborNoticeCalendarHref,
  selectCalendarNotices,
  type BuiltCalendarItem,
  type CalendarNoticeItem,
} from "../src/calendar";

function dueDates(items: BuiltCalendarItem[]): Record<string, CalendarDate> {
  return Object.fromEntries(items.map((item) => [item.ruleKey, item.dueDate]));
}

function build(
  foundedOn: CalendarDate,
  fiscalYear: { no: number; startDate: CalendarDate; endDate: CalendarDate },
): Record<string, CalendarDate> {
  return dueDates(
    buildCalendarItems({ company: { foundedOn }, fiscalYear: { id: "fy", ...fiscalYear } }),
  );
}

describe("calendar rules", () => {
  it("have unique keys", () => {
    const keys = CALENDAR_RULES.map((rule) => rule.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("give the founding filings and the annual deadlines of 第 1 期 (founded 2026-11-10)", () => {
    const due = build("2026-11-10", { no: 1, startDate: "2026-11-10", endDate: "2027-03-31" });
    expect(due).toEqual({
      "founding.establishment-notice-tax-office": "2027-01-09",
      "founding.blue-return-application": "2027-02-09",
      "founding.salary-office-notice": "2026-12-10",
      "founding.withholding-special-application": "2026-12-10",
      "founding.social-insurance-application": "2026-11-15",
      "founding.local-notice-city": "2026-12-10",
      "founding.local-notice-prefecture": "2027-01-10",
      "founding.prescheduled-salary-notice": "2027-01-09",
      "founding.invoice-registration": "2027-03-31",
      "founding.simplified-tax-election": "2027-03-31",
      "founding.depreciation-method-notice": "2027-05-31",
      "annual.electronic-books-notice": "2027-05-31",
      "founding.etax-registration": "2027-05-31",
      "founding.eltax-registration": "2027-05-31",
      "founding.filing-certificate": "2027-05-31",
      "annual.tax-filing": "2027-05-31",
      "annual.tax-return": "2027-05-31",
      "annual.shareholders-meeting": "2027-05-31",
      "annual.legal-records": "2027-01-31",
    });
    // No 7/10 inside 2026-11-10..2027-03-31, and no interim return in the first year.
    expect(due["annual.withholding-special-jul"]).toBeUndefined();
    expect(due["annual.interim-return"]).toBeUndefined();
  });

  it("sets the new social insurance application deadline from the first insured date", () => {
    const firstYear = dueDates(
      buildCalendarItems({
        company: { foundedOn: "2026-11-02", firstSocialInsuredOn: "2026-12-01" },
        fiscalYear: { id: "fy-1", no: 1, startDate: "2026-11-02", endDate: "2027-10-31" },
      }),
    );
    expect(firstYear["founding.social-insurance-application"]).toBe("2026-12-06");

    const secondYear = dueDates(
      buildCalendarItems({
        company: { foundedOn: "2026-11-02", firstSocialInsuredOn: "2027-12-01" },
        fiscalYear: { id: "fy-2", no: 2, startDate: "2027-11-01", endDate: "2028-10-31" },
      }),
    );
    expect(secondYear["founding.social-insurance-application"]).toBe("2027-12-06");
  });

  it("give only the annual deadlines from 第 2 期", () => {
    const due = build("2026-11-10", { no: 2, startDate: "2027-04-01", endDate: "2028-03-31" });
    expect(Object.keys(due).filter((key) => key.startsWith("founding."))).toEqual([]);
    expect(due).toEqual({
      "annual.electronic-books-notice": "2028-05-31",
      "annual.tax-filing": "2028-05-31",
      "annual.tax-return": "2028-05-31",
      "annual.shareholders-meeting": "2028-05-31",
      "annual.legal-records": "2028-01-31",
      "annual.withholding-special-jul": "2027-07-10",
      "annual.interim-return": "2027-11-30",
    });
  });

  it("follow a September year-end (founded 2026-11-10, 第 1 期 to 2027-09-30)", () => {
    const first = build("2026-11-10", { no: 1, startDate: "2026-11-10", endDate: "2027-09-30" });
    expect(first).toMatchObject({
      // Counted from the founding date: the year-end does not move them.
      "founding.establishment-notice-tax-office": "2027-01-09",
      "founding.blue-return-application": "2027-02-09",
      "founding.salary-office-notice": "2026-12-10",
      // Counted from the year-end.
      "founding.invoice-registration": "2027-09-30",
      "founding.simplified-tax-election": "2027-09-30",
      "founding.depreciation-method-notice": "2027-11-30",
      "annual.tax-return": "2027-11-30",
      "annual.shareholders-meeting": "2027-11-30",
      "annual.withholding-special-jul": "2027-07-10",
    });
    expect(first["annual.interim-return"]).toBeUndefined();

    const second = build("2026-11-10", { no: 2, startDate: "2027-10-01", endDate: "2028-09-30" });
    expect(second).toMatchObject({
      "annual.tax-return": "2028-11-30",
      "annual.interim-return": "2028-05-31",
    });
  });

  it("uses the corporate return deadline and skips the notice once the company has decided", () => {
    const company = { foundedOn: "2026-11-10" as const };
    const fiscalYear = { id: "fy", no: 1, startDate: "2026-11-10", endDate: "2027-02-28" } as const;
    const due = "annual.electronic-books-notice";
    expect(dueDates(buildCalendarItems({ company, fiscalYear }))[due]).toBe("2027-04-30");
    for (const resolution of [
      { electronicBooksNoticeFiledOn: "2027-04-20" as const },
      { electronicBooksNoticeOptedOut: true },
    ]) {
      expect(
        dueDates(buildCalendarItems({ company: { ...company, ...resolution }, fiscalYear }))[due],
      ).toBeUndefined();
    }
  });

  it("leave the withholding tax payments to the payroll (22-payroll §7.1)", () => {
    // Only the filing for the special rule mentions 源泉所得税; the payments come from pay runs.
    expect(
      CALENDAR_RULES.filter((rule) => rule.title.includes("源泉所得税")).map((rule) => rule.key),
    ).toEqual(["founding.withholding-special-application"]);
  });

  it("round month additions down to the end of a shorter month", () => {
    const due = build("2026-11-30", { no: 1, startDate: "2026-11-30", endDate: "2027-03-31" });
    // 2026-11-30 + 3 months = 2027-02-28 (no 02-30); the day before is 02-27.
    expect(due["founding.blue-return-application"]).toBe("2027-02-27");
    expect(due["founding.establishment-notice-tax-office"]).toBe("2027-01-29");
    expect(due["founding.salary-office-notice"]).toBe("2026-12-30");
  });

  it.each([
    ["2026-04-01", "2026-05-31"],
    ["2026-04-15", "2026-06-14"],
    ["2026-01-31", "2026-03-30"],
    ["2024-02-29", "2024-04-28"],
    ["2023-12-31", "2024-02-29"],
    ["2025-12-31", "2026-02-28"],
  ] as const)(
    "includes the founding day in the two national filings (%s)",
    (foundedOn, dueDate) => {
      const due = build(foundedOn, { no: 1, startDate: foundedOn, endDate: "2027-03-31" });
      expect(due["founding.establishment-notice-tax-office"]).toBe(dueDate);
      expect(due["founding.prescheduled-salary-notice"]).toBe(dueDate);
    },
  );

  it("take the day before the end of 第 1 期 when it comes before founding + 3 months", () => {
    const due = build("2027-01-15", { no: 1, startDate: "2027-01-15", endDate: "2027-03-31" });
    expect(due["founding.blue-return-application"]).toBe("2027-03-30");
    // 1/31 falls inside the short first year.
    expect(due["annual.legal-records"]).toBe("2027-01-31");
  });

  it("carry the kind, title and note of the rule", () => {
    const items = buildCalendarItems({
      company: { foundedOn: "2026-11-10" },
      fiscalYear: { id: "fy", no: 2, startDate: "2027-04-01", endDate: "2028-03-31" },
    });
    expect(items.find((item) => item.ruleKey === "annual.shareholders-meeting")).toEqual({
      ruleKey: "annual.shareholders-meeting",
      kind: "meeting",
      title: "計算書類の承認（株主総会・書面決議）",
      dueDate: "2028-05-31",
      note: "申告の前に承認日を記録",
    });
    expect(items.find((item) => item.ruleKey === "annual.withholding-special-jul")).toMatchObject({
      kind: "filing",
      title: "算定基礎届（年金事務所）",
      dueDate: "2027-07-10",
    });
    expect(items.find((item) => item.ruleKey === "annual.interim-return")?.note).toBe(
      "前期の税額が一定額を超えた場合",
    );
  });
});

function item(
  id: string,
  dueDate: CalendarDate,
  options: { lastNotifiedOn?: CalendarDate; completed?: boolean } = {},
): CalendarNoticeItem {
  return {
    id,
    dueDate,
    completedAt: options.completed ? new Date("2026-11-01T00:00:00Z") : null,
    lastNotifiedOn: options.lastNotifiedOn ?? null,
    title: `title ${id}`,
    note: null,
    kind: "filing",
  };
}

function stages(items: CalendarNoticeItem[], today: CalendarDate): Record<string, string> {
  return Object.fromEntries(
    selectCalendarNotices(items, today).map((notice) => [notice.item.id, notice.stage]),
  );
}

describe("selectCalendarNotices", () => {
  const due: CalendarDate = "2026-12-10";

  it("says nothing until 7 days before the due date", () => {
    expect(stages([item("a", due)], "2026-12-02")).toEqual({});
  });

  it("mails once within 7 days, then again on the due date", () => {
    expect(stages([item("a", due)], "2026-12-03")).toEqual({ a: "week" });
    expect(stages([item("a", due)], "2026-12-09")).toEqual({ a: "week" });
    // Already mailed inside the 7-day window: quiet until the due date.
    expect(stages([item("a", due, { lastNotifiedOn: "2026-12-03" })], "2026-12-05")).toEqual({});
    expect(stages([item("a", due, { lastNotifiedOn: "2026-12-03" })], due)).toEqual({
      a: "today",
    });
    // A mail sent before the window (an earlier due date) does not count.
    expect(stages([item("a", due, { lastNotifiedOn: "2026-12-02" })], "2026-12-04")).toEqual({
      a: "week",
    });
  });

  it("mails an overdue item once when the due-date mail never went out", () => {
    expect(stages([item("a", due)], "2026-12-11")).toEqual({ a: "overdue" });
    expect(stages([item("a", due, { lastNotifiedOn: "2026-12-05" })], "2026-12-20")).toEqual({
      a: "overdue",
    });
    expect(stages([item("a", due, { lastNotifiedOn: due })], "2026-12-11")).toEqual({});
    expect(stages([item("a", due, { lastNotifiedOn: "2026-12-11" })], "2026-12-12")).toEqual({});
    expect(stages([item("a", due, { lastNotifiedOn: due })], due)).toEqual({});
  });

  it("skips completed items and sorts by due date", () => {
    const notices = selectCalendarNotices(
      [
        item("late", "2026-12-15"),
        item("done", "2026-12-10", { completed: true }),
        item("early", "2026-12-01"),
        item("today", "2026-12-10"),
      ],
      "2026-12-10",
    );
    expect(notices.map((notice) => [notice.item.id, notice.stage])).toEqual([
      ["early", "overdue"],
      ["today", "today"],
      ["late", "week"],
    ]);
  });
});

describe("labor notice calendar links", () => {
  it("links only a contract renewal to the matching employee's notice", () => {
    expect(laborNoticeCalendarHref("payroll.contract.employee-1.2028-03-31")).toBe(
      "/payroll/employees/employee-1/terms",
    );
    expect(laborNoticeCalendarHref("payroll.contract.../other")).toBeNull();
    expect(laborNoticeCalendarHref(null)).toBeNull();
  });
});

describe("calendarItemStatus", () => {
  const today: CalendarDate = "2026-11-07";
  const open = (dueDate: CalendarDate) => calendarItemStatus({ dueDate, completedAt: null }, today);

  it("tells overdue, today and the home's 7 days apart from later items", () => {
    expect(open("2026-11-06")).toEqual({ kind: "overdue" });
    expect(open("2026-11-07")).toEqual({ kind: "today" });
    expect(open("2026-11-08")).toEqual({ kind: "soon", days: 1 });
    expect(open("2026-11-14")).toEqual({ kind: "soon", days: 7 });
    expect(open("2026-11-15")).toEqual({ kind: "open" });
  });

  it("dates a completed item on the JST day it was recorded, whatever its due date", () => {
    // 2026-11-07T15:30Z is 2026-11-08 00:30 in Japan.
    const completedAt = new Date("2026-11-07T15:30:00Z");
    expect(calendarItemStatus({ dueDate: "2026-11-01", completedAt }, today)).toEqual({
      kind: "completed",
      on: "2026-11-08",
    });
  });
});

it("includes interim filings but skips founding deadlines for a book starting in year 8", () => {
  const due = build("2019-11-10", { no: 8, startDate: "2027-04-01", endDate: "2028-03-31" });
  expect(Object.keys(due).some((key) => key.startsWith("founding."))).toBe(false);
  expect(due["annual.interim-return"]).toBeDefined();
});
