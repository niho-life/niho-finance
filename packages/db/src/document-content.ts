/**
 * The columns of a document that say what is on the photo (13-documents §4.2), as Prisma fields. One
 * list for what a cancel empties and what the daily export leaves out while a photo is only staged;
 * the CHECK `document_discarded_empty` names the same columns (test/document-staging.db.test.ts).
 */
export const DOCUMENT_CONTENT_FIELDS = [
  "originalName",
  "thumbnail",
  "txnDate",
  "amount",
  "partnerId",
  "partnerName",
  "invoiceRegistrationNumber",
  "extraction",
  "evidenceDisposition",
  "evidenceIssuerKey",
  "evidenceNumber",
  "evidenceReference",
  "evidenceIssuerName",
  "splitSuggestion",
  "note",
] as const;

/**
 * Whether what is on the photo must not be written anywhere that cannot be erased (the audit log,
 * the daily export): it is staged and may still be cancelled, or it has been.
 */
export function isContentWithheld(row: {
  staging: string | null;
  discardedAt: Date | null;
}): boolean {
  return row.staging === "staged" || row.discardedAt !== null;
}
