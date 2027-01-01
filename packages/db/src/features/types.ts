import type { CalendarDate } from "@niho-finance/ledger";
import type { ActionItem, ActionOptions } from "../action-center";
import type { Db } from "../audit";
import type { CompanyFeatureKey } from "../company-features";
import type { Tx } from "../transaction";

export interface Feature {
  actions(
    db: Db,
    today: CalendarDate,
    options: ActionOptions,
  ): AsyncGenerator<ActionItem[] | undefined, ActionItem[] | void>;
  openWork(db: Db): Promise<Partial<Record<CompanyFeatureKey, number>>>;
  onSwitch?(
    tx: Tx,
    change: { companyId: string; key: CompanyFeatureKey; enabled: boolean; actor: string },
  ): Promise<void>;
}
