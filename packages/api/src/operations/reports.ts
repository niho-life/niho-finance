import { reportsResource } from "../resources";
import { loadReportSource } from "@niho-finance/db";
import { buildTrialBalance } from "@niho-finance/reports";
import type { CalendarDate } from "@niho-finance/ledger";
import { z } from "zod";
import { ApiError } from "../errors";
import { dates, safeYen, yen } from "../fields";
import { defineOperation, type OperationGroup } from "../operation";

const trialBalance = defineOperation({
  name: "reports.trial_balance",
  summary: "試算表",
  method: "GET",
  path: "/reports/trial-balance",
  scope: "reports:read",
  access: "viewer",
  feature: "books",
  input: z
    .strictObject({
      fiscalYearNo: z.coerce.number<number>().int().positive().optional(),
      ...dates,
      segmentCode: z.string().optional(),
    })
    .refine(
      ({ fiscalYearNo, from, to }) =>
        fiscalYearNo !== undefined ? !from && !to : !!from && !!to && from <= to,
      { path: ["from"], message: "会計期間の番号か、開始日と終了日を指定してください" },
    ),
  output: z.object({
    fiscalYearNo: z.int(),
    from: z.iso.date(),
    to: z.iso.date(),
    segmentCode: z.string().nullable(),
    accounts: z.array(
      z.object({
        accountCode: z.string(),
        name: z.string(),
        opening: yen,
        debit: yen,
        credit: yen,
        closing: yen,
      }),
    ),
  }),
  async run(db, input, context) {
    const source = await loadReportSource(db, {
      payrollDetail: context.scopes.includes("payroll:read"),
    });
    const fiscalYear = source.fiscalYears.find((year) =>
      input.fiscalYearNo !== undefined
        ? year.no === input.fiscalYearNo
        : year.startDate <= input.from! && input.to! <= year.endDate,
    );
    if (!fiscalYear)
      throw new ApiError("invalid_request", "一つの会計期間に収まる範囲を指定してください");
    const segment = source.segments.find((item) => item.code === input.segmentCode);
    if (input.segmentCode !== undefined && !segment)
      throw new ApiError("invalid_request", "セグメントのコードが見つかりません");
    const from = (input.from ?? fiscalYear.startDate) as CalendarDate;
    const to = (input.to ?? fiscalYear.endDate) as CalendarDate;
    const report = buildTrialBalance(source, {
      fiscalYear,
      from,
      to,
      preset: input.fiscalYearNo ? "year" : "custom",
      segmentId: segment?.id ?? null,
    });
    // As on the screen, the balance sheet covers the company and the segment filters P&L.
    const accounts = [...report.balanceSheet.rows, ...report.incomeStatement.rows].flatMap(
      (row) => {
        if (row.kind !== "account" || !row.code) return [];
        const { opening, debit, credit, balance } = row.value;
        return [
          {
            accountCode: row.code,
            name: row.label,
            opening: safeYen(opening),
            debit: safeYen(debit),
            credit: safeYen(credit),
            closing: safeYen(balance),
          },
        ];
      },
    );
    return { fiscalYearNo: fiscalYear.no, from, to, segmentCode: segment?.code ?? null, accounts };
  },
});
export const reportOperations = {
  resource: reportsResource.resource,
  label: reportsResource.label,
  contents: reportsResource.contents,
  operations: [trialBalance],
} as const satisfies OperationGroup;
