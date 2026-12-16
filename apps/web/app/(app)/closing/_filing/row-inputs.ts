import { SettingsError } from "@niho-finance/db";

/** Each visible cell has its own form field. Missing cells report the row and the field label. */
export function filingRows(
  values: Record<string, string>,
  name: string,
  required: readonly string[],
  optional: readonly string[] = [],
) {
  const prefix = name + ".";
  const indexes = new Set<number>();
  for (const key of Object.keys(values)) {
    if (!key.startsWith(prefix)) continue;
    const [index] = key.slice(prefix.length).split(".");
    if (index && /^\d{1,4}$/u.test(index)) indexes.add(Number(index));
  }
  return [...indexes]
    .sort((a, b) => a - b)
    .map((index, row) =>
      [...required, ...optional].map((label, column) => {
        const value = values[`${prefix}${index}.${column}`]?.trim() ?? "";
        if (!value && column < required.length) {
          throw new SettingsError(`${row + 1}行目の「${label}」を入力してください`, {
            field: name,
          });
        }
        return value;
      }),
    );
}
