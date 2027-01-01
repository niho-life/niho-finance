import { appendAuditLog, type Db } from "./audit";
import { SettingsError } from "./errors";
import { optionalSignedYen } from "./schema-fields";
import { lockSettings, runInTransaction } from "./transaction";

/** 事前申請 (23 §10): the switch is in 使う機能, the amount in 設定 › 申請. */
export async function getPreapprovalSettings(db: Db) {
  const company = await db.company.findFirst({
    orderBy: { createdAt: "asc" },
    select: { expenseRequestsEnabled: true, preapprovalEnabled: true, preapprovalThreshold: true },
  });
  return {
    enabled: Boolean(company?.expenseRequestsEnabled && company.preapprovalEnabled),
    threshold: company?.preapprovalThreshold ?? null,
  };
}

export function savePreapprovalThreshold(db: Db, input: unknown, options: { actor: string }) {
  const threshold = optionalSignedYen("事前申請を求める金額")
    .refine((amount) => amount === null || amount > 0n, "金額は 1 円以上にしてください")
    .parse(input);
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "company");
    const before = await tx.company.findFirst({
      orderBy: { createdAt: "asc" },
      select: { id: true, preapprovalThreshold: true },
    });
    if (!before) throw new SettingsError("会社の情報を登録してください");
    if (before.preapprovalThreshold === threshold) return;
    await tx.company.update({
      where: { id: before.id },
      data: { preapprovalThreshold: threshold },
    });
    await appendAuditLog(tx, {
      actor: options.actor,
      action: "company.preapproval",
      entity: "company",
      entityId: before.id,
      before: { preapprovalThreshold: before.preapprovalThreshold },
      after: { preapprovalThreshold: threshold },
    });
  });
}
