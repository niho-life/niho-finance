import { SOURCE_KINDS, SOURCE_KIND_LABELS } from "@niho-finance/ledger";
import type { JournalFilters, ReportSource } from "@niho-finance/reports";
import type { RawSearchParams } from "./query";

const JOURNAL_REVIEW_LABELS = { duplicates: "重複の候補", missing: "証憑未添付" } as const;

export function journalFilters(
  raw: RawSearchParams,
  source: ReportSource,
  accountId: string | null,
): JournalFilters {
  function get(key: string) {
    const value = raw[key];
    return typeof value === "string" ? value : value?.[0];
  }
  function money(key: string) {
    const value = get(key)?.normalize("NFKC").replaceAll(",", "").trim();
    return value && /^\d{1,18}$/.test(value) ? BigInt(value) : null;
  }
  const taxCode = get("tax");
  const evidence = get("evidence");
  const review = get("review");
  const sourceKind = SOURCE_KINDS.find((kind) => kind === get("origin"));
  const minimum = money("minimum");
  const maximum = money("maximum");
  return {
    accountId,
    taxCode: source.taxCategories.find(({ code }) => code === taxCode)?.code ?? null,
    sourceKind: sourceKind ?? null,
    evidence: evidence === "present" || evidence === "missing" ? evidence : null,
    review: review === "duplicates" || review === "missing" ? review : null,
    minimum,
    maximum,
  };
}

export function journalFilterParams(filters: JournalFilters) {
  return {
    account: filters.accountId ?? null,
    tax: filters.taxCode ?? null,
    origin: filters.sourceKind ?? null,
    evidence: filters.evidence ?? null,
    review: filters.review ?? null,
    minimum: filters.minimum?.toString() ?? null,
    maximum: filters.maximum?.toString() ?? null,
  };
}

export function journalFilterLabels(source: ReportSource, filters: JournalFilters): string[] {
  return [
    source.accounts.find(({ id }) => id === filters.accountId)?.name,
    source.taxCategories.find(({ code }) => code === filters.taxCode)?.name,
    filters.sourceKind ? SOURCE_KIND_LABELS[filters.sourceKind] : null,
    filters.evidence ? (filters.evidence === "present" ? "証憑あり" : "証憑なし") : null,
    filters.review ? JOURNAL_REVIEW_LABELS[filters.review] : null,
    filters.minimum !== null && filters.minimum !== undefined ? `${filters.minimum} 円以上` : null,
    filters.maximum !== null && filters.maximum !== undefined ? `${filters.maximum} 円以下` : null,
  ].filter((label): label is string => Boolean(label));
}
