import { formatYen, parseYenInput, type FeeWithholdingKind } from "@niho-finance/ledger";

export type FeeDraft = {
  edited?: boolean;
  kind: FeeWithholdingKind | "unknown" | "none";
  baseAmount: string;
  invoiceTax: string;
  useInvoice: boolean;
  reason: string;
  specialDue: boolean;
};

export function defaultFeeDraft(kind?: FeeWithholdingKind | null): FeeDraft {
  return {
    kind: kind ?? "none",
    baseAmount: "",
    invoiceTax: "",
    useInvoice: false,
    reason: "",
    specialDue: false,
  };
}

export function feeDraftInput(value: FeeDraft) {
  return {
    kind: value.kind,
    baseAmount: value.baseAmount,
    overrideTax: value.useInvoice ? value.invoiceTax : "",
    reason: value.reason,
    specialDue: value.specialDue,
  };
}

export type PayableLineDraft = {
  amount: string;
  accountId: string;
  taxCategoryCode: string;
  segmentId: string;
  description: string;
  withholding: boolean;
  /** 税区分 picked by hand or read from the evidence: another 請求日 keeps it (02 §3). */
  taxChosen?: boolean;
  /** The added line keeps taking the rest until its own amount is typed. */
  rest?: boolean;
};

export function payableLineTotals(amount: string, lines: PayableLineDraft[]) {
  const total = parseYenInput(amount);
  let remaining = total;
  let base = 0n;
  let valid = true;
  for (const line of lines) {
    const value = parseYenInput(line.amount);
    if (value === null || value <= 0n) valid = false;
    if (remaining !== null) remaining -= value ?? 0n;
    if (line.withholding) base += value ?? 0n;
  }
  return { remaining, base, valid };
}

export function addPayableLine(lines: PayableLineDraft[], remaining: bigint | null) {
  const first = lines[0]!;
  return [
    ...lines.map((line) => ({ ...line, rest: false })),
    {
      ...first,
      rest: true,
      amount: remaining && remaining > 0n ? formatYen(remaining) : "",
      description: "",
      withholding: false,
    },
  ];
}

/** Puts what the other lines leave of the invoice into the line that takes the rest. */
export function fillPayableRest(amount: string, lines: PayableLineDraft[]) {
  const { remaining } = payableLineTotals(
    amount,
    lines.filter((line) => !line.rest),
  );
  const rest = remaining !== null && remaining > 0n ? formatYen(remaining) : "";
  return lines.map((line) => (line.rest ? { ...line, amount: rest } : line));
}

export function removePayableLine(lines: PayableLineDraft[], index: number) {
  const next = lines.filter((_, i) => i !== index);
  return next.length === 1 ? { lines: [], single: next[0] } : { lines: next, single: undefined };
}
