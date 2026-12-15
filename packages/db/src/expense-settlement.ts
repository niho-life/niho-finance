import type { Db } from "./audit";
import { fromDbDate } from "./dates";
import { SettingsError } from "./errors";
import type { ExpenseReportActor } from "./expense-reports";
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
    lines: payment.claims.map(({ spentOn, amount, description, transport, document }) => ({
      spentOn: fromDbDate(spentOn),
      amount,
      description,
      transport: transport === null ? null : transportSchema.parse(transport),
      document: document && document.status !== "voided" ? document : null,
    })),
  };
}

export type ExpenseSettlement = NonNullable<Awaited<ReturnType<typeof loadExpenseSettlement>>>;
