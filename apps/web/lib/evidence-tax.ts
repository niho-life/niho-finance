import {
  isFoodTaxCategory,
  isReducedTaxCategory,
  payableTaxCategoryCode,
  taxCategoryCodeOn,
  type CalendarDate,
} from "@niho-finance/ledger";

/** What sets 税区分 on an expense form besides the defaults (partner, account). */
export interface TaxSource {
  /** What the person chose, as chosen: 「インボイスなし」 for a document is never written back here. */
  byHand?: string | undefined;
  /** The value the form was opened with: a saved draft, or the entry being copied. */
  own?: string | undefined;
  /** `own` is a 定期取引's setting: the date decides between its 8% and 1% (02 §3). */
  ownByDefault?: boolean | undefined;
  /** The document chosen now. Choosing another one replaces it, and its proposal with it. */
  evidence?:
    | {
        registrationNumberPresent?: boolean | null | undefined;
        proposal?: string | null | undefined;
        /** 8 or 1 when the document itself says so: a default of the other rate gives way. */
        foodRate?: number | null | undefined;
      }
    | undefined;
}

/** The rate of food a document's 税区分 stands for; `null` for the others. */
export function evidenceFoodRate(taxCategoryCode: string | null | undefined): number | null {
  if (!taxCategoryCode) return null;
  return isReducedTaxCategory(taxCategoryCode) ? 8 : isFoodTaxCategory(taxCategoryCode) ? 1 : null;
}

/** A document proposes its 税区分 to a form only when it has no registration number. */
export function selectedEvidenceTax(evidence: {
  registrationNumberPresent: boolean | null;
  taxCategoryCode: string | null;
}): TaxSource["evidence"] {
  return {
    registrationNumberPresent: evidence.registrationNumberPresent,
    proposal: evidence.registrationNumberPresent === false ? evidence.taxCategoryCode : null,
    foodRate: evidenceFoodRate(evidence.taxCategoryCode),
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
 * an exempt year the account's default comes first, except in a waiting expense taken up again. The
 * defaults are read on the date of the transaction (02 §3).
 */
export function expenseTaxCategory({
  exempt,
  resumed = false,
  source,
  defaults,
  defaultsOrigin = "default",
  fallback,
  date,
  accountCode,
}: {
  exempt: boolean;
  resumed?: boolean;
  source: TaxSource;
  defaults: string | null | undefined;
  /** The date of the past entry `defaults` was read from, when it was. */
  defaultsOrigin?: "default" | CalendarDate | undefined;
  fallback: string;
  date: string;
  accountCode?: string | undefined;
}): string {
  const dated = (code: string | null | undefined, origin: "default" | CalendarDate) =>
    taxCategoryCodeOn(code ?? null, {
      date,
      origin,
      accountCode,
      evidenceRate: source.evidence?.foodRate,
    });
  const own = source.ownByDefault ? dated(source.own, "default") : source.own;
  const chosen = source.byHand || (exempt ? null : source.evidence?.proposal) || own;
  const usual = dated(defaults, defaultsOrigin);
  const code = (exempt && !resumed ? usual || chosen : chosen || usual) || fallback;
  return bookedTaxCategory(code, { exempt, evidence: source.evidence });
}
