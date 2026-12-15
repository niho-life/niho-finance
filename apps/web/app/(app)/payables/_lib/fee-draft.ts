import type { FeeWithholdingKind } from "@niho-finance/ledger";

export type FeeDraft = {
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
