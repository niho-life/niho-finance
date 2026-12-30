import { daysBetween, isCalendarDate, type CalendarDate } from "@niho-finance/ledger";
import { z } from "zod";
import type { Db } from "./audit";
import { fromDbDate } from "./dates";
import { loadCardReceiptDefaults, type CardReceiptDefaults } from "./card-receipts";
import { getDocumentDetail, updateDocument } from "./documents";
import { ACTIVE_SPLIT_CHILD } from "./document-split-scope";
import { linkEvidenceGroup } from "./evidence-correspondence";
import {
  emailAttachmentProblem,
  expenseEvidenceProblem,
  UNCLASSIFIED_ATTACHMENT_WHERE,
} from "./evidence-review";
import { postSimpleEntry } from "./entries";
import { SettingsError } from "./errors";
import { applyDocumentReading, buildReadingProposal, type ReadingProposal } from "./reading";
import { simpleEntrySchema, type SimpleEntryFormInput } from "./schemas";
import { registerWalletTransaction } from "./statements";
import { runInTransaction, type Tx } from "./transaction";

type EvidencePartner =
  | { kind: "registered"; id: string; name: string | null }
  | { kind: "candidate"; name: string }
  | { kind: "none" };

export interface ExpenseEvidenceSource {
  txnDate: CalendarDate | null;
  amount: bigint | null;
  partnerId: string | null;
  partnerName: string | null;
  displayPartnerName: string | null;
  invoiceRegistrationNumber: string | null;
  note: string | null;
}

/** Saved values first, then safe reading proposals. Pure and never writes the document. */
export function expenseEvidenceDetails(
  detail: ExpenseEvidenceSource,
  proposal: ReadingProposal | null,
  card?: CardReceiptDefaults,
) {
  const accepted = (
    field: "txnDate" | "amount" | "partner" | "note" | "invoiceRegistrationNumber",
  ) =>
    proposal?.status === "proposed"
      ? proposal.rows.find((row) => row.field === field && row.defaultChecked)
      : undefined;
  const date = detail.txnDate ?? accepted("txnDate")?.proposed;
  const acceptedAmount = accepted("amount")?.proposed;
  const amount = detail.amount ?? (acceptedAmount ? BigInt(acceptedAmount) : null);
  const partner =
    detail.partnerId === null && detail.partnerName === null ? accepted("partner") : undefined;
  const registrationNumber =
    detail.invoiceRegistrationNumber ?? accepted("invoiceRegistrationNumber")?.proposed ?? null;
  const taxCategoryCode =
    proposal?.status !== "proposed"
      ? undefined
      : proposal.overseasUnregistered && registrationNumber === null
        ? "purchase_out"
        : proposal.rates.length === 1
          ? (proposal.rates[0]?.estimatedTaxCategory ?? undefined)
          : undefined;
  let evidencePartner: EvidencePartner;
  if (detail.partnerId) {
    evidencePartner = {
      kind: "registered",
      id: detail.partnerId,
      name: detail.displayPartnerName,
    };
  } else if (partner?.partnerMatch && partner.proposed) {
    evidencePartner = {
      kind: "registered",
      id: partner.proposed,
      name: partner.proposedLabel,
    };
  } else {
    const name = detail.displayPartnerName ?? partner?.proposedLabel ?? null;
    evidencePartner = name ? { kind: "candidate", name } : { kind: "none" };
  }
  if (card) {
    // A number saved here since the submission overrules what the submitter answered.
    const numbered = detail.invoiceRegistrationNumber !== null;
    const answered = card.registration === "registered";
    return {
      date: detail.txnDate ?? card.date,
      amount: detail.amount ?? card.amount,
      partner:
        evidencePartner.kind === "none"
          ? ({ kind: "candidate", name: card.description } as const)
          : evidencePartner,
      note: detail.note ?? card.description,
      taxCategoryCode: numbered && !answered ? undefined : card.taxCategoryCode,
      suggestedAccountId: card.accountId,
      registrationNumberPresent: numbered || (card.registration === "unknown" ? null : answered),
    };
  }
  return {
    date: date && isCalendarDate(date) ? date : undefined,
    amount: amount && amount > 0n ? amount : undefined,
    partner: evidencePartner,
    note: detail.note ?? accepted("note")?.proposed ?? undefined,
    taxCategoryCode,
    suggestedAccountId:
      proposal?.status === "proposed" ? (proposal.suggestedAccountId ?? undefined) : undefined,
    registrationNumberPresent:
      registrationNumber === null ? (proposal?.status === "proposed" ? false : null) : true,
  };
}

/**
 * A possible duplicate, or tax to be split into several lines, is settled in the entry form. The
 * amounts of a card receipt come from the submitter, so only those two apply to it.
 */
export function needsEntryForm(proposal: ReadingProposal | null, card?: CardReceiptDefaults) {
  return Boolean(
    proposal &&
    (proposal.rates.length > 1 ||
      proposal.issues.some(
        ({ code }) =>
          code === "duplicate" || (!card && (code === "rates_sum" || code === "currency")),
      )),
  );
}

async function unpostedEvidence(tx: Tx, id: string) {
  await tx.$queryRaw`SELECT "id" FROM "document" WHERE "id" = ${id} FOR UPDATE`;
  const detail = await getDocumentDetail(tx, id);
  if (!detail || detail.status === "voided") throw new SettingsError("有効な証憑を選んでください");
  const evidence = await tx.document.findUniqueOrThrow({
    where: { id },
    select: {
      evidenceDisposition: true,
      expenseDecision: true,
      relatedEvidenceId: true,
      emailAttachments: {
        where: UNCLASSIFIED_ATTACHMENT_WHERE,
        select: { emailId: true },
        take: 1,
      },
    },
  });
  const problem = expenseEvidenceProblem(evidence) ?? (await emailAttachmentProblem(tx, id));
  if (problem || evidence.emailAttachments.length) {
    throw new SettingsError(problem ?? "メールの代表の証憑から記録してください");
  }
  const email = await tx.documentEmail.findUnique({
    where: { documentId: id },
    select: {
      needsOriginal: true,
      readAsMessage: true,
      attachments: {
        where: { document: { status: { not: "voided" } } },
        take: 1,
        select: { documentId: true },
      },
    },
  });
  if (
    email &&
    (email.readAsMessage
      ? detail.kind !== "receipt" && detail.kind !== "invoice_in"
      : email.needsOriginal || email.attachments.length > 0)
  ) {
    throw new SettingsError("メールに対応する領収書または支払い明細書から登録してください");
  }
  if (await tx.document.count({ where: { splitParentId: id, ...ACTIVE_SPLIT_CHILD } })) {
    throw new SettingsError("元の証憑を分けたため、分けた証憑から記録してください");
  }
  const postedLink = await tx.documentLink.findFirst({
    where: {
      documentId: id,
      OR: [
        { journalEntry: { status: "posted" } },
        { walletTransaction: { cancelledAt: null, status: "registered" } },
      ],
    },
    select: { id: true },
  });
  if (postedLink) throw new SettingsError("この証憑は登録済みの取引に紐づいています");
  return detail;
}

export async function postSimpleEntryWithDocument(
  db: Db,
  input: SimpleEntryFormInput,
  documentId: string,
  options: { actor: string },
) {
  return runInTransaction(db, async (tx) => {
    const evidence = await unpostedEvidence(tx, documentId);
    const proposal = await buildReadingProposal(tx, documentId);
    const card = (await loadCardReceiptDefaults(tx, [documentId])).get(documentId);
    const draft = expenseEvidenceDetails(evidence, proposal, card);
    const parsedInput = simpleEntrySchema.parse(input);
    const entryInput = input.type === "transfer" ? input : { ...input, documentId: undefined };
    const entry = await postSimpleEntry(tx, entryInput, {
      ...options,
      numberedDocumentId: documentId,
    });
    const transactionAmount =
      parsedInput.type === "transfer"
        ? parsedInput.amount + (parsedInput.fee ?? 0n)
        : parsedInput.amount +
          parsedInput.detailLines.reduce((total, line) => total + line.amount, 0n);
    await updateDocument(
      tx,
      {
        id: documentId,
        txnDate: parsedInput.entryDate,
        amount: transactionAmount.toString(),
        ...(parsedInput.type !== "transfer" && parsedInput.partnerId
          ? { partnerId: parsedInput.partnerId }
          : {
              partnerId: null,
              partnerName: draft.partner.kind === "candidate" ? draft.partner.name : null,
            }),
        note: parsedInput.description,
        ...(card?.registrationNumber ? { invoiceRegistrationNumber: card.registrationNumber } : {}),
      },
      options,
    );
    await linkEvidenceGroup(
      tx,
      { documentId, kind: "journal_entry", id: entry.id },
      { ...options, transactionAmount },
    );
    return entry;
  });
}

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
          ...(card.registrationNumber
            ? { invoiceRegistrationNumber: card.registrationNumber }
            : {}),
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
