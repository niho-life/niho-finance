import { payableTaxCategoryCode } from "@niho-finance/ledger";

/** What sets 税区分 on an expense form besides the defaults (partner, account). */
export interface TaxSource {
  /** What the person chose, as chosen: 「インボイスなし」 for a document is never written back here. */
  byHand?: string | undefined;
  /** The value the form was opened with: a saved draft, or the entry being copied. */
  own?: string | undefined;
  /** The document chosen now. Choosing another one replaces it, and its proposal with it. */
  evidence?:
    | {
        registrationNumberPresent?: boolean | null | undefined;
        proposal?: string | null | undefined;
      }
    | undefined;
}

/** A document proposes its 税区分 to a form only when it has no registration number. */
export function selectedEvidenceTax(evidence: {
  registrationNumberPresent: boolean | null;
  taxCategoryCode: string | null;
}): TaxSource["evidence"] {
  return {
    registrationNumberPresent: evidence.registrationNumberPresent,
    proposal: evidence.registrationNumberPresent === false ? evidence.taxCategoryCode : null,
  };
}

/**
 * The 税区分 to book for a chosen one: while the document has no registration number, 課税仕入 becomes
 * 「インボイスなし」. In an exempt year the document changes nothing (11 §4).
 */
export function bookedTaxCategory(
  code: string,
  { exempt, evidence }: { exempt: boolean; evidence: TaxSource["evidence"] },
): string {
  return !exempt && evidence?.registrationNumberPresent === false
    ? payableTaxCategoryCode(code, false)
    : code;
}

/**
 * 税区分 of an expense form: the person's choice, then the document's proposal, then the value the
 * form was opened with, then the defaults (partner, account), as `bookedTaxCategory` books it. It is
 * worked out from these every time, so nothing of a document stays after another one is chosen. In
 * an exempt year the account's default comes first, except in a waiting expense taken up again.
 */
export function expenseTaxCategory({
  exempt,
  resumed = false,
  source,
  defaults,
  fallback,
}: {
  exempt: boolean;
  resumed?: boolean;
  source: TaxSource;
  defaults: string | null | undefined;
  fallback: string;
}): string {
  const chosen = source.byHand || (exempt ? null : source.evidence?.proposal) || source.own;
  const code = (exempt && !resumed ? defaults || chosen : chosen || defaults) || fallback;
  return bookedTaxCategory(code, { exempt, evidence: source.evidence });
}
