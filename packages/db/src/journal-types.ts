import type { JournalLineInput, RecordedJournalEntry } from "@niho-finance/ledger";
export interface StoredJournalLine extends JournalLineInput {
  id: string;
  lineNo: number;
  subAccountId: string | null;
  segmentId: string | null;
  partnerId: string | null;
  description: string | null;
  memoTagIds: string[];
}

export interface StoredJournalEntry extends RecordedJournalEntry {
  fiscalYearId: string;
  sourceId: string | null;
  reversalOfId: string | null;
  replacedById: string | null;
  voidReason: string | null;
  voidedAt: Date | null;
  createdBy: string;
  createdAt: Date;
  postedAt: Date;
  lines: StoredJournalLine[];
}

export type PostedSimpleEntry = StoredJournalEntry & { openTradeId?: string };
