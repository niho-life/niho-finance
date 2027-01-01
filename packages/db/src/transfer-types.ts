import type { Db } from "./audit";
import type { CalendarDate } from "@niho-finance/ledger";

/** The transfer file's own types live with the importers, which most features do not carry. */
interface TransferAccount {
  bankCode: string;
  bankKana?: string;
  branchCode: string;
  branchKana?: string;
  accountType: "ordinary" | "checking" | "savings";
  accountNumber: string;
  holderKana: string;
}

export interface TransferSource {
  /** Keep the original order of the general transfer list. */
  order: number;
  load(input: {
    db: Db;
    kind: "general" | "payroll" | "bonus";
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
  recipient: TransferAccount | null;
  claimantId?: string;
  registrationId?: string;
  gross?: bigint;
  problem: string | null;
  settingsHref: string;
}
