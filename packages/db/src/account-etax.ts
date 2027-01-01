import {
  ETAX_EDITIONS,
  editionForFiscalYear,
  normalizeEtaxCodeInput,
  validateEtaxCodeOverride,
  type EtaxEdition,
} from "@niho-finance/reports";
import type { AccountGroup, CalendarDate } from "@niho-finance/ledger";
import type { Db } from "./audit";
import { todayInJapan } from "./dates";
import { SettingsError } from "./errors";
import { loadCurrentFiscalYear } from "./fiscal-year-read";
/**
 * The e-Tax code table edition of today's fiscal year (17-financial-statements §6.1, §6.4): the year
 * containing today, the first before the books start, the latest after they end. Without any year,
 * the newest edition.
 */
export async function loadCurrentEtaxEdition(
  db: Db,
  today: CalendarDate = todayInJapan(),
): Promise<EtaxEdition> {
  const fiscalYear = await loadCurrentFiscalYear(db, today);
  if (fiscalYear) return editionForFiscalYear({ endDate: fiscalYear.endDate });
  const newest = ETAX_EDITIONS[ETAX_EDITIONS.length - 1];
  if (!newest) throw new Error("db: no e-Tax code table edition");
  return newest;
}

export async function accountEtaxCode(tx: Db, group: AccountGroup, value: string | null) {
  const code = value === null ? "" : normalizeEtaxCodeInput(value);
  if (code !== "") {
    const edition = await loadCurrentEtaxEdition(tx);
    const reason = validateEtaxCodeOverride({ group: group }, code, edition);
    if (reason) throw new SettingsError(reason, { field: "eTaxCode" });
  }
  return code === "" ? null : code;
}
