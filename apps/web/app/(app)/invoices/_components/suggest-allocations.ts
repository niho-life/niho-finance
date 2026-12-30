export interface SuggestedAllocation {
  id: string;
  partnerId: string;
  balance: string;
  matchesPartner: boolean;
}

export function suggestAllocations<T extends SuggestedAllocation>(
  candidates: readonly T[],
  remaining: bigint,
  targetId?: string,
): string[] {
  // Opened from this receivable's own page: the person chose it, whatever name the bank shows.
  const chosen = candidates.find(({ id }) => id === targetId);
  if (chosen && !chosen.matchesPartner) {
    return BigInt(chosen.balance) === remaining ? [chosen.id] : [];
  }
  const samePartner = candidates.filter(({ matchesPartner }) => matchesPartner);
  const exact = samePartner.filter(({ balance }) => BigInt(balance) === remaining);
  if (new Set(samePartner.map((row) => row.partnerId)).size > 1) return [];
  if (targetId) {
    return exact.some(({ id }) => id === targetId) ? [targetId] : [];
  }
  if (exact.length === 1) return [exact[0]!.id];
  if (exact.length > 1) return [];
  const pairs: string[][] = [];
  for (const [index, candidate] of samePartner.entries()) {
    for (const other of samePartner.slice(index + 1)) {
      if (
        candidate.partnerId === other.partnerId &&
        BigInt(candidate.balance) + BigInt(other.balance) === remaining
      ) {
        pairs.push([candidate.id, other.id]);
      }
      if (pairs.length > 1) return [];
    }
  }
  return pairs[0] ?? [];
}
