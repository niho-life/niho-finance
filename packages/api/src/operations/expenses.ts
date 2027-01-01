import { expensesResource } from "../resources";
import { expenseReportLines, expensePostingTaxes, fromDbDate, type Prisma } from "@niho-finance/db";
import { z } from "zod";
import { dateRange, dates, pageInput, pageOf, pageOutput, safeYen, updated, yen } from "../fields";
import { defineOperation, type OperationGroup } from "../operation";
import { missing } from "./books";

const read = {
  method: "GET",
  scope: "expenses:read",
  access: "accountant",
  feature: "expenseRequests",
} as const;
const id = z.string();
const status = z.enum(["pending", "returned", "payable", "paid", "rejected", "void"]);
const summary = z.object({
  id,
  claimantName: z.string().nullable(),
  title: z.string(),
  status,
  total: yen,
  updatedAt: z.iso.datetime(),
});
const detail = summary.extend({
  lines: z.array(
    z.object({
      spentOn: z.iso.date(),
      itemName: z.string().nullable(),
      amount: yen,
      taxCategoryCode: z.string().nullable(),
      entryId: id.nullable(),
      paidOn: z.iso.date().nullable(),
    }),
  ),
});
const submitted = {
  status: { not: "draft" as const },
  NOT: { history: { array_contains: [{ action: "下書きを削除" }] } },
};
const select = {
  id: true,
  title: true,
  status: true,
  updatedAt: true,
  lines: true,
  claimant: { select: { name: true } },
} as const;
type Row = Prisma.ExpenseReportGetPayload<{ select: typeof select }>;
function describe(row: Row) {
  return {
    id: row.id,
    claimantName: row.claimant.name,
    title: row.title,
    status: status.parse(row.status),
    total: safeYen(
      expenseReportLines(row.lines).reduce((sum, line) => sum + BigInt(line.amount), 0n),
    ),
    updatedAt: row.updatedAt.toISOString(),
  };
}
const list = defineOperation({
  ...read,
  name: "expenses.list",
  summary: "経費申請の一覧",
  path: "/expenses",
  input: z.strictObject({ ...pageInput, ...dates, ...updated, status: status.optional() }),
  output: pageOutput(summary),
  async run(db, input) {
    dateRange(input);
    const rows = await db.expenseReport.findMany({
      where: {
        ...submitted,
        status: input.status ?? submitted.status,

        updatedAt: input.updatedFrom ? { gte: new Date(input.updatedFrom) } : undefined,
      },
      select,
      orderBy: { id: "asc" },
    });
    const matching =
      input.from || input.to
        ? rows.filter((row) =>
            expenseReportLines(row.lines).some(
              (line) =>
                (!input.from || line.spentOn >= input.from) &&
                (!input.to || line.spentOn <= input.to),
            ),
          )
        : rows;
    const page = pageOf(matching, input, (row) => row.id);
    return { ...page, items: page.items.map(describe) };
  },
});
const get = defineOperation({
  ...read,
  name: "expenses.get",
  summary: "経費申請の詳細",
  path: "/expenses/{id}",
  input: z.strictObject({ id }),
  output: detail,
  async run(db, { id }) {
    const row = await db.expenseReport.findFirst({
      where: { id, ...submitted },
      select: {
        ...select,
        claims: {
          select: {
            id: true,
            spentOn: true,
            amount: true,
            description: true,
            taxCategoryCode: true,
            journalEntryId: true,
            payment: { select: { paidOn: true } },
          },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        },
      },
    });
    if (!row) return missing();
    const lines = expenseReportLines(row.lines);
    const taxes = row.claims.length ? [] : await expensePostingTaxes(db, lines);
    const used = new Set<string>();
    return {
      ...describe(row),
      lines: lines.map((line, i) => {
        const claim = row.claims.find(
          (c) =>
            !used.has(c.id) &&
            (line.claimId
              ? c.id === line.claimId
              : fromDbDate(c.spentOn) === line.spentOn &&
                c.amount === BigInt(line.amount) &&
                c.description === line.description),
        );
        if (claim) used.add(claim.id);
        return {
          spentOn: line.spentOn,
          itemName: line.itemName ?? null,
          amount: safeYen(BigInt(line.amount)),
          taxCategoryCode: claim?.taxCategoryCode ?? taxes[i]?.selected?.code ?? null,
          entryId: claim?.journalEntryId ?? null,
          paidOn: claim?.payment ? fromDbDate(claim.payment.paidOn) : null,
        };
      }),
    };
  },
});
export const expensesOperations = {
  resource: expensesResource.resource,
  label: expensesResource.label,
  operations: [list, get],
} as const satisfies OperationGroup;
