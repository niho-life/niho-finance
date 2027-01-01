import type { Money } from "./money";
export interface LocalTaxAuthority {
  name: string;
  /** 均等割 (年額). */
  perCapitaAnnual: Money;
  /** 法人税割 (× 法人税額, basis points). */
  corporateTaxRateBp: number;
}

export interface LocalTaxSetting {
  prefecture: LocalTaxAuthority;
  municipality: LocalTaxAuthority;
}

/**
 * Values from docs/design/03-compliance.md §4.1 (均等割) and docs/research/jp-requirements.md §2-2
 * (法人税割). 県の法人税割 1.0% is 【要確認】.
 */
export const STANDARD_LOCAL_TAX: LocalTaxSetting = {
  prefecture: { name: "", perCapitaAnnual: 20_000n, corporateTaxRateBp: 100 },
  municipality: { name: "", perCapitaAnnual: 50_000n, corporateTaxRateBp: 600 },
};
