import type { TrialBalanceLine } from "./trial-balance-view";

/** Show the unassigned amount when only the other period has a sub-account breakdown. */
export function alignComparisonLines(
  lines: readonly TrialBalanceLine[],
  other: readonly TrialBalanceLine[],
): TrialBalanceLine[] {
  const detailed = new Set(
    other.filter((line) => line.kind === "subAccount").map((line) => line.accountId),
  );
  return lines.flatMap((line, index) => {
    if (
      line.kind !== "account" ||
      !detailed.has(line.accountId) ||
      lines[index + 1]?.kind === "subAccount"
    ) {
      return [line];
    }
    return [
      line,
      {
        ...line,
        kind: "subAccount" as const,
        key: `${line.key}:none`,
        label: "（補助科目なし）",
        level: 3,
        subAccountId: null,
      },
    ];
  });
}
