import type { BackupTrialBalance } from "../backup";
import type { InvoiceListRow } from "../invoice-types";
import type { SeedResult } from "../seed";
import type { CalendarDate } from "@niho-finance/ledger";
import type { ActionItem, ActionOptions } from "../action-center";
import type { Db } from "../audit";
import type { CompanyFeatureKey } from "../company-features";
import type { SetupProgress } from "../setup";
import type { Tx } from "../transaction";

export interface Feature {
  keys?: readonly CompanyFeatureKey[];
  connectedWalletLabel?: string;
  /** What a restore must reproduce (`trial-balance.json`). */
  trialBalances?: (db: Db) => Promise<BackupTrialBalance[]>;
  seed?: (
    tx: Tx,
    companyId: string,
    existing: boolean,
    withoutEntries: boolean,
  ) => Promise<SeedResult>;
  invoices?: (db: Db, today: CalendarDate) => Promise<InvoiceListRow[]>;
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
