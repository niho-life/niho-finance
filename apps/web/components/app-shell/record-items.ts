export const RECORD_TYPES = {
  expense: { title: "経費を記録" },
  income: { title: "売上・収入を記録" },
  transfer: { title: "振替を記録" },
  voucher: { title: "伝票を記録" },
} as const;

export type RecordType = keyof typeof RECORD_TYPES;

export function recordType(value: unknown): RecordType {
  return typeof value === "string" && Object.hasOwn(RECORD_TYPES, value)
    ? (value as RecordType)
    : "expense";
}

export const RECORD_GROUPS = {
  expense: { label: "経費", href: "/record?type=expense", description: "支払いや立替を記録" },
  income: {
    label: "売上・収入",
    href: "/record?type=income",
    description: "受け取った売上や収入を記録",
  },
  transfer: {
    label: "振替・伝票",
    href: "/record?type=transfer",
    description: "口座間の移動や仕訳を記録",
  },
} as const;
