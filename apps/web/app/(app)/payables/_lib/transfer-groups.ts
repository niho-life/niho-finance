export function transferGroups<T extends { ref: string; destination: string; claimantId?: string }>(
  rows: T[],
  combine: boolean,
) {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const key = combine ? row.destination : row.claimantId ? `claim:${row.claimantId}` : row.ref;
    const group = groups.get(key) ?? [];
    group.push(row);
    groups.set(key, group);
  }
  return [...groups.values()];
}
