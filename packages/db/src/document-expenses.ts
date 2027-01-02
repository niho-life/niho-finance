import { isCalendarDate, type CalendarDate } from "@niho-finance/ledger";
import type { Db } from "./audit";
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
import { buildReadingProposal, type ReadingProposal } from "./reading";
import { simpleEntrySchema, type SimpleEntryFormInput } from "./schemas/entries";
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

export async function unpostedEvidence(tx: Tx, id: string) {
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
