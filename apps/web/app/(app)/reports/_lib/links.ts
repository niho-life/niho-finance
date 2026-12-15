/**
 * The entry detail `/entries/[id]` (S3 #4): numbers in the journal and the general ledger lead to
 * it, the last step of 試算表 → 総勘定元帳 → 仕訳 (14-reports §3, §8).
 */
export function entryHref(entryId: string, reportReturn?: string): string {
  const href = `/entries/${entryId}`;
  return reportReturn ? `${href}?${new URLSearchParams({ reportReturn })}` : href;
}

export function reportReturnHref(value: string | string[] | undefined): string | undefined {
  return typeof value === "string" &&
    ["/reports/journal", "/reports/ledger"].includes(value.split("?")[0] ?? "")
    ? value
    : undefined;
}

export function entryCorrectionHref(entryId: string, reportReturn?: string): string {
  const href = `/entries/${entryId}/correct`;
  return reportReturn ? `${href}?${new URLSearchParams({ reportReturn })}` : href;
}
