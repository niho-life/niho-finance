import { payableTaxCategoryCode } from "@niho-finance/ledger";

/** What sets 税区分 on an expense form besides the person filling it in. */
export interface TaxSource {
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
 * form was opened with, then the defaults (partner, account). It is worked out from these every
 * time, so nothing of a document stays after another one is chosen. In an exempt year the
 * defaults come first (11 §4).
 */
export function expenseTaxCategory({
  exempt,
  byHand,
  source,
  defaults,
  fallback,
}: {
  exempt: boolean;
  byHand: string | null;
  source: TaxSource;
  defaults: string | null | undefined;
  fallback: string;
}): string {
  if (byHand && !(exempt && defaults)) return byHand;
  const chosen = source.evidence?.proposal || source.own;
  const code = (exempt ? defaults || chosen : chosen || defaults) || fallback;
  return source.evidence?.registrationNumberPresent === false
    ? payableTaxCategoryCode(code, false)
    : code;
}
