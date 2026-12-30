import type { Db } from "./audit";
import { fromDbDate } from "./dates";
import { safe } from "./document-csv";
import { SettingsError } from "./errors";
import {
  expenseReportLines,
  type ExpenseReportActor,
  type ExpenseReportLine,
} from "./expense-reports";
import { csvText, encodeCsv } from "@niho-finance/reports";
import { tenthsText } from "@niho-finance/ledger";
import { transportSchema } from "./expense-transport";
import { userDisplayName } from "./users";

export async function loadExpenseSettlement(db: Db, id: string, actor: ExpenseReportActor) {
  const accountant = actor.role === "owner" || actor.role === "accountant";
  const payment = await db.expensePayment.findFirst({
    where: {
      id,
      cancelledAt: null,
      journalEntry: { status: "posted" },
      ...(accountant ? {} : { claimantId: actor.id }),
    },
    include: {
      claimant: { select: { email: true, name: true } },
      journalEntry: { select: { lines: { where: { side: "debit" }, select: { amount: true } } } },
      claims: {
        where: { status: "paid" },
        orderBy: [{ spentOn: "asc" }, { id: "asc" }],
        select: {
          id: true,
          report: { select: { lines: true } },
          spentOn: true,
          amount: true,
          description: true,
          transport: true,
          document: { select: { id: true, status: true, storageKey: true, mime: true } },
        },
      },
    },
  });
  if (!payment || !payment.claims.length) return null;
  const total = payment.claims.reduce((sum, claim) => sum + claim.amount, 0n);
  const debit = payment.journalEntry.lines.reduce((sum, line) => sum + line.amount, 0n);
  if (total !== payment.amount || debit !== total) {
    throw new SettingsError("支払の明細と仕訳の金額が一致しません");
  }
  return {
    name: userDisplayName(payment.claimant),
    paidOn: fromDbDate(payment.paidOn),
    total,
    lines: payment.claims.map(
      ({ id, report, spentOn, amount, description, transport, document }) => {
        const detail = report
          ? expenseReportLines(report.lines).find((line) => line.claimId === id)
          : undefined;
        return {
          ...(detail ? { detail } : {}),
          spentOn: fromDbDate(spentOn),
          amount,
          description,
          transport: transport === null ? null : transportSchema.parse(transport),
          document: document && document.status !== "voided" ? document : null,
        };
      },
    ),
  };
}

export type ExpenseSettlement = NonNullable<Awaited<ReturnType<typeof loadExpenseSettlement>>>;

function expenseCsv(
  lines: readonly {
    spentOn: string;
    amount: bigint;
    description: string;
    detail?: ExpenseReportLine | undefined;
    transport: ReturnType<typeof transportSchema.parse> | null;
    entryNo?: number;
  }[],
) {
  const records = lines.map(({ spentOn, amount, description, detail, transport, entryNo }) => {
    const route = detail?.distance ?? transport;
    return [
      spentOn,
      entryNo,
      safe(detail?.itemName),
      safe(description),
      amount,
      detail?.taxRate === "none" ? "対象外" : detail?.taxRate,
      detail?.registration === "registered"
        ? "あり"
        : detail?.registration === "none"
          ? "なし"
          : detail?.registration
            ? "不明"
            : "",
      detail?.registrationNumber,
      safe(route?.departure),
      safe(route?.arrival),
      route ? (route.direction === "round_trip" ? "往復" : "片道") : "",
      detail?.distance && tenthsText(detail.distance.distanceTenths),
      detail?.distance && tenthsText(detail.distance.unitPriceTenths),
      transport?.oneWayFare,
    ];
  });
  const header = [
    "利用日",
    "仕訳番号",
    "経費の種類",
    "内容",
    "金額（円）",
    "税率（%）",
    "登録番号の有無",
    "登録番号",
    "出発",
    "到着",
    "区分",
    "片道の距離（km）",
    "単価（円/km）",
    "片道の運賃（円）",
  ];
  return { rows: records.length, content: encodeCsv(csvText([header, ...records]), "utf8") };
}

export function expenseSettlementCsv(data: ExpenseSettlement) {
  return expenseCsv(data.lines);
}

export async function exportExpenseReportCsv(db: Db, fiscalYearId: string) {
  const claims = await db.expenseClaim.findMany({
    where: {
      reportId: { not: null },
      status: { not: "void" },
      journalEntry: { fiscalYearId, status: "posted" },
    },
    orderBy: [{ spentOn: "asc" }, { id: "asc" }],
    select: {
      id: true,
      spentOn: true,
      amount: true,
      description: true,
      transport: true,
      report: { select: { lines: true } },
      journalEntry: { select: { no: true } },
    },
  });
  return expenseCsv(
    claims.map((claim) => ({
      spentOn: fromDbDate(claim.spentOn),
      amount: claim.amount,
      description: claim.description,
      transport: claim.transport === null ? null : transportSchema.parse(claim.transport),
      detail: claim.report
        ? expenseReportLines(claim.report.lines).find((line) => line.claimId === claim.id)
        : undefined,
      entryNo: claim.journalEntry.no,
    })),
  );
}
