import type { listActionInvoices } from "../invoices";
import type { CalendarDate } from "@niho-finance/ledger";
import type { ActionItem, ActionOptions } from "../action-center";
import type { Db } from "../audit";
import type { BackupTrialBalance } from "../backup";
import type { CompanyFeatureKey } from "../company-features";
import type { SetupProgress } from "../setup";
import type { Tx } from "../transaction";

export interface Feature {
  keys?: readonly CompanyFeatureKey[];
  /** What a restore must reproduce (`trial-balance.json`). */
  trialBalances?: (db: Db) => Promise<BackupTrialBalance[]>;
  invoices?: typeof listActionInvoices;
  setup?: (
    db: Db,
    company: {
      booksEnabled: boolean;
      setupWalletsSkippedAt: Date | null;
      setupOpeningSkippedAt: Date | null;
    } | null,
  ) => Promise<SetupProgress>;
  actions?(
    db: Db,
    today: CalendarDate,
    options: ActionOptions,
  ): AsyncGenerator<ActionItem[] | undefined, ActionItem[] | void>;
  openWork?(db: Db): Promise<Partial<Record<CompanyFeatureKey, number>>>;
  beforeEmployeeSave?(
    tx: Tx,
    change: { before: EmployeeDates | null; after: EmployeeDates; actor: string },
  ): Promise<void>;
  onSwitch?(
    tx: Tx,
    change: { companyId: string; key: CompanyFeatureKey; enabled: boolean; actor: string },
  ): Promise<void>;
}

type EmployeeDates = {
  id: string;
  name: string;
  kind: "employee" | "officer";
  hiredOn: CalendarDate | null;
  leftOn: CalendarDate | null;
};
