import type { Db } from "./audit";
import { SettingsError } from "./errors";
import type { ExpenseReportActor } from "./expense-reports";
import type { PreapprovalMethod } from "./prisma";

export const PREAPPROVAL_SUMMARY = { id: true, title: true, estimatedAmount: true } as const;

export function preapprovalForHandoff(
  db: Db,
  id: string,
  claimantId: string,
  method: PreapprovalMethod,
) {
  return db.preapprovalRequest.findFirst({
    where: { id, claimantId, method, status: "approved" },
    select: PREAPPROVAL_SUMMARY,
  });
}

export async function requirePreapprovalHandoff(
  db: Db,
  id: string,
  actor: ExpenseReportActor,
  claimantId: string,
  method: PreapprovalMethod,
) {
  const source =
    actor.id === claimantId && actor.role !== "viewer"
      ? await preapprovalForHandoff(db, id, claimantId, method)
      : null;
  if (!source) throw new SettingsError("本人の承認済みの事前申請を選び直してください");
  return source;
}
