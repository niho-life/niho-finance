import { daysBetween, isCalendarDate } from "@niho-finance/ledger";
import { z } from "zod";
import type { Db } from "./audit";
import { fromDbDate } from "./dates";
import { loadCardReceiptDefaults } from "./card-receipts";
import { updateDocument } from "./documents";
import { linkEvidenceGroup } from "./evidence-correspondence";
import { SettingsError } from "./errors";
import { applyDocumentReading, buildReadingProposal } from "./reading";
import { registerWalletTransaction } from "./statements";
import { runInTransaction } from "./transaction";
import { unpostedEvidence, expenseEvidenceDetails, needsEntryForm } from "./document-expenses";

const confirmSchema = z.object({
  documentId: z.string().min(1).max(64),
  statementId: z.string().min(1).max(64),
  date: z.string().refine(isCalendarDate),
  amount: z.string().regex(/^\d{1,15}$/),
  partner: z.string().min(1).max(200),
  partnerId: z.string().min(1).max(64).nullable(),
  readAt: z.string().max(40),
  segmentId: z.string().min(1).max(64),
  accountId: z.string().min(1).max(64),
  taxCategoryCode: z.string().min(1).max(64),
});

/** Confirm a single, explicit expenditure. Statement and evidence changes commit together. */
export async function postStatementWithDocument(
  db: Db,
  input: unknown,
  options: { actor: string },
) {
  const form = confirmSchema.parse(input);
  return runInTransaction(db, async (tx) => {
    const detail = await unpostedEvidence(tx, form.documentId);
    const proposal = await buildReadingProposal(tx, form.documentId);
    const card = (await loadCardReceiptDefaults(tx, [form.documentId])).get(form.documentId);
    const draft = expenseEvidenceDetails(detail, proposal, card);
    const partnerName = draft.partner.kind === "none" ? null : draft.partner.name;
    const partnerId = draft.partner.kind === "registered" ? draft.partner.id : null;
    if (
      detail.links.some(
        (link) => link.kind === "wallet_transaction" && link.id !== form.statementId,
      )
    ) {
      throw new SettingsError("別の明細に紐づいています。先に紐づけを確認してください");
    }
    if (
      draft.date !== form.date ||
      draft.amount !== BigInt(form.amount) ||
      partnerName !== form.partner ||
      partnerId !== form.partnerId ||
      (proposal?.readAt.toISOString() ?? "") !== form.readAt
    ) {
      throw new SettingsError("証憑の項目が変わりました。読み込み直して内容を確認してください");
    }
    if (needsEntryForm(proposal, card)) {
      throw new SettingsError("重複候補または税の内訳を確認し、取引画面で登録してください");
    }
    await tx.$queryRaw`SELECT "id" FROM "wallet_transaction" WHERE "id" = ${form.statementId} FOR UPDATE`;
    const line = await tx.walletTransaction.findUnique({
      where: { cancelledAt: null, id: form.statementId },
      select: { amount: true, txnDate: true, status: true },
    });
    if (
      !line ||
      line.status !== "pending" ||
      line.amount !== -draft.amount ||
      Math.abs(daysBetween(draft.date, fromDbDate(line.txnDate))) > 7
    ) {
      throw new SettingsError("証憑と明細の金額・日付・登録状況を確認してください");
    }
    const fields = proposal?.rows.filter((row) => row.defaultChecked).map((row) => row.field) ?? [];
    if (card) {
      await updateDocument(
        tx,
        {
          id: form.documentId,
          txnDate: draft.date,
          amount: draft.amount.toString(),
          ...(partnerId ? { partnerId } : { partnerName: form.partner }),
          note: draft.note,
        },
        options,
      );
    } else if (fields.length)
      await applyDocumentReading(tx, { documentId: form.documentId, fields }, options);
    const posted = await registerWalletTransaction(
      tx,
      form.statementId,
      {
        partnerId,
        lines: [
          {
            accountId: form.accountId,
            taxCategoryCode: form.taxCategoryCode,
            segmentId: form.segmentId,
          },
        ],
      },
      options,
      draft.date,
    );
    await linkEvidenceGroup(
      tx,
      { documentId: form.documentId, kind: "journal_entry", id: posted.entry.id },
      options,
    );
    const alreadyLinked = detail.links.some(
      (link) => link.kind === "wallet_transaction" && link.id === form.statementId,
    );
    if (!alreadyLinked) {
      await linkEvidenceGroup(
        tx,
        { documentId: form.documentId, kind: "wallet_transaction", id: form.statementId },
        options,
      );
    }
    return posted;
  });
}
