import type { CalendarDate, Money, Side } from "@niho-finance/ledger";
export interface OpeningPreviewLine {
  side: Side;
  accountCode: string;
  accountName: string;
  subAccountName: string | null;
  amount: Money;
  taxCategoryCode: string;
  description: string | null;
}

export interface OpeningPreviewEntry {
  /** Set once posted. */
  no: number | null;
  entryDate: CalendarDate;
  description: string;
  lines: OpeningPreviewLine[];
}

export interface OpeningPreview {
  entries: OpeningPreviewEntry[];
  debitTotal: Money;
  creditTotal: Money;
}
