import { features } from "./features";
import { effectiveBooks, startingFeatures } from "./company-features";
import {
  fiscalYearStartMonthFromEndMonth,
  isFoundingYear,
  type CalendarDate,
  type FiscalYearPeriod,
} from "@niho-finance/ledger";
import { invoiceBuildingNameSchema } from "./schemas/company";
import { companyInputSchema, type CompanyInput } from "./company-schema";
import { type PreBookTax } from "./company-tax-schemas";
import {
  toCompanySettings,
  requireCompanyRow,
  readPreBookTax,
  type CompanySettings,
} from "./settings-read";
import { appendAuditLog, type Db } from "./audit";
import { toDbDate, fromDbDate } from "./dates";
import { SettingsError } from "./errors";
import { newId } from "./ids";
import { lockSettings, runInTransaction, type Tx } from "./transaction";
import type { Company } from "./prisma";
export interface WriteOptions {
  /** Recorded in the audit log (the signed-in user's email; `owner` until S8). */
  actor: string;
}

export function hasChanges(row: object, patch: object): boolean {
  const current = row as Record<string, unknown>;
  return Object.entries(patch).some(([key, value]) => {
    const before = current[key];
    if (before instanceof Date && value instanceof Date)
      return before.getTime() !== value.getTime();
    return before !== value;
  });
}

/** The periods of `preBookTax` agree with each other and with the founding date. */
export function assertPreBookPeriods({ years, losses }: PreBookTax, founded: CalendarDate): void {
  const periods: FiscalYearPeriod[] = [...years, ...losses];
  if (periods.some((period) => period.startDate < founded))
    throw new SettingsError("導入前の期の開始日を設立日以後にしてください");
  if (years.some((year) => year.no === 1 && year.startDate !== founded))
    throw new SettingsError("第 1 期の開始日は設立日にしてください");
  for (const loss of losses) {
    const year = years.find(
      (value) => value.startDate <= loss.endDate && loss.startDate <= value.endDate,
    );
    if (year && (year.startDate !== loss.startDate || year.endDate !== loss.endDate))
      throw new SettingsError(`繰越欠損金の事業年度を第 ${year.no} 期の期間とそろえてください`);
  }
}

export async function audit(
  tx: Tx,
  options: WriteOptions,
  entry: { action: string; entity: string; entityId: string; before?: unknown; after?: unknown },
): Promise<void> {
  await appendAuditLog(tx, { actor: options.actor, ...entry });
}

function companyAuditSnapshot({ invoiceSealImage, brandLogo, ...settings }: Company) {
  return settings;
}

function companyData(input: CompanyInput) {
  const data = companyInputSchema.parse(input);
  return {
    name: data.name,
    nameKana: data.nameKana,
    representative: data.representative,
    address: data.address,
    foundedOn: toDbDate(data.foundedOn),
    fiscalYearStartMonth: fiscalYearStartMonthFromEndMonth(data.fiscalYearEndMonth),
    corporateNumber: data.corporateNumber,
    invoiceRegistrationNumber: data.invoiceRegistrationNumber,
    invoiceRegisteredOn: data.invoiceRegisteredOn ? toDbDate(data.invoiceRegisteredOn) : null,
  };
}

/** Registers the company (Step 1 of the setup). There is only ever one. */
export async function createCompany(
  db: Db,
  input: CompanyInput,
  options: WriteOptions,
): Promise<CompanySettings> {
  const data = companyData(input);
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "company");
    if ((await tx.company.count()) > 0) {
      throw new SettingsError("会社情報はすでに登録しています。直すときは 設定 › 会社情報 から");
    }
    const row = await tx.company.create({ data: { id: newId(), ...data, ...startingFeatures() } });
    await audit(tx, options, {
      action: "company.create",
      entity: "company",
      entityId: row.id,
      after: companyAuditSnapshot(row),
    });
    for (const feature of features) await feature.onCompanyCreated?.(tx, options.actor);
    return toCompanySettings(row);
  });
}

/**
 * A company starting with a carried balance can correct its founding date independently.
 */
export async function updateCompany(
  db: Db,
  input: CompanyInput,
  options: WriteOptions,
  building?: { buildingName: unknown },
): Promise<CompanySettings> {
  const data = {
    ...companyData(input),
    ...(building && {
      invoiceBuildingName: invoiceBuildingNameSchema.parse(building).buildingName,
    }),
  };
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "company");
    await lockSettings(tx, "fiscalYears");
    const current = await requireCompanyRow(tx);
    const first = await tx.fiscalYear.findFirst({ orderBy: { no: "asc" } });
    const changePeriod = effectiveBooks(current)
      ? "設定 › 会計期間 の「期間を編集」で変えます"
      : "帳簿をオンにすると変更できます";
    const foundingChanged = data.foundedOn.getTime() !== current.foundedOn.getTime();
    if (first) {
      if (data.fiscalYearStartMonth !== current.fiscalYearStartMonth) {
        throw new SettingsError(`決算月は ${changePeriod}`, {
          field: "fiscalYearEndMonth",
        });
      }
      if (
        foundingChanged &&
        isFoundingYear(
          { ...first, startDate: fromDbDate(first.startDate) },
          fromDbDate(current.foundedOn),
        )
      ) {
        throw new SettingsError(`設立日は ${changePeriod}`, {
          field: "foundedOn",
        });
      }
    }
    if (first && foundingChanged && data.foundedOn >= first.startDate) {
      throw new SettingsError("設立日は最初の期の開始日より前にしてください", {
        field: "foundedOn",
      });
    }
    if (foundingChanged && current.preBookTax)
      assertPreBookPeriods(readPreBookTax(current.preBookTax), fromDbDate(data.foundedOn));
    if (!hasChanges(current, data)) return toCompanySettings(current);
    const row = await tx.company.update({ where: { id: current.id }, data });
    await audit(tx, options, {
      action: "company.update",
      entity: "company",
      entityId: row.id,
      before: companyAuditSnapshot(current),
      after: companyAuditSnapshot(row),
    });
    return toCompanySettings(row);
  });
}
