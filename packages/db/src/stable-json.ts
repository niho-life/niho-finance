export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** JSON with sorted keys: jsonb does not keep the key order, so compare through this. */
export function stableJson(value: unknown): string {
  const sort = (item: unknown): unknown => {
    if (Array.isArray(item)) return item.map(sort);
    if (item instanceof Date) return item.toISOString();
    if (typeof item === "bigint") return item.toString();
    if (!isRecord(item)) return item;
    return Object.fromEntries(
      Object.keys(item)
        .sort()
        .map((key) => [key, sort(item[key])]),
    );
  };
  return JSON.stringify(sort(value) ?? null);
}
