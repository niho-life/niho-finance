import type { Db } from "./audit";
import type { CalendarDate } from "@niho-finance/ledger";
import type { ZenginAccount, ZenginTransferKind } from "@niho-finance/importers";
export interface TransferSource {
  /** Keep the original order of the general transfer list. */
  order: number;
  load(input: {
    db: Db;
    kind: ZenginTransferKind;
    today: CalendarDate;
    runId?: string | null;
    has: (ref: string) => boolean;
  }): Promise<(() => Promise<TransferCandidate[]> | TransferCandidate[]) | undefined>;
}

export interface TransferCandidate {
  ref: string;
  label: string;
  title?: string;
  dueOn: CalendarDate;
  amount: bigint;
  withholding?: bigint;
  recipient: ZenginAccount | null;
  claimantId?: string;
  registrationId?: string;
  gross?: bigint;
  problem: string | null;
  settingsHref: string;
}
