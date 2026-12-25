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
 * 税区分 of an expense form: the person's choice, then the document's proposal, then the value the
 * form was opened with, then the defaults (partner, account). While the document has no
 * registration number, 課税仕入 becomes 「インボイスなし」, chosen by hand or not. It is worked out from
 * these every time, so nothing of a document stays after another one is chosen. In an exempt year
 * the defaults come first (11 §4).
 */
export function expenseTaxCategory({
  exempt,
  source,
  defaults,
  fallback,
}: {
  exempt: boolean;
  source: TaxSource;
  defaults: string | null | undefined;
  fallback: string;
}): string {
  const chosen = source.byHand || source.evidence?.proposal || source.own;
  const code = (exempt ? defaults || chosen : chosen || defaults) || fallback;
  return source.evidence?.registrationNumberPresent === false
    ? payableTaxCategoryCode(code, false)
    : code;
}
