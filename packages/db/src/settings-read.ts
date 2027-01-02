import {
  STANDARD_LOCAL_TAX,
  type LocalTaxSetting,
  fiscalYearEndMonthFromStartMonth,
  type AccountingMethod,
  type CalendarDate,
  type ConsumptionTaxMethod,
  type FiscalYearStatus,
} from "@niho-finance/ledger";
import type { Company, Prisma } from "./prisma";
import { type Db } from "./audit";
import { fromDbDate, fromDbDateOrNull } from "./dates";
import { SettingsError } from "./errors";
import { preBookTaxSchema, localTaxSchema, type PreBookTax } from "./company-tax-schemas";

export function readLocalTax(value: Company["localTax"]): LocalTaxSetting {
  if (value === null) return STANDARD_LOCAL_TAX;
  const { prefecture, municipality } = localTaxSchema.parse(value);
  return {
    prefecture: { ...prefecture, perCapitaAnnual: BigInt(prefecture.perCapitaAnnual) },
    municipality: { ...municipality, perCapitaAnnual: BigInt(municipality.perCapitaAnnual) },
  };
}

export function readPreBookTax(value: Company["preBookTax"]): PreBookTax {
  return value === null ? { years: [], losses: [] } : preBookTaxSchema.parse(value);
}

export interface CompanySettings {
  localTax: LocalTaxSetting;
  preBookTax: PreBookTax;
  id: string;
  name: string;
  nameKana: string | null;
  representative: string | null;
  address: string | null;
  invoiceBuildingName: string | null;
  foundedOn: CalendarDate;
  /** 決算月 (stored as the first month of the fiscal year). */
  fiscalYearEndMonth: number;
  corporateNumber: string | null;
  invoiceRegistrationNumber: string | null;
  invoiceRegisteredOn: CalendarDate | null;
  electronicBooksNoticeFiledOn: CalendarDate | null;
  electronicBooksNoticeOptedOut: boolean;
}

export function toCompanySettings(row: Company): CompanySettings {
  return {
    id: row.id,
    localTax: readLocalTax(row.localTax),
    preBookTax: readPreBookTax(row.preBookTax),
    name: row.name,
    nameKana: row.nameKana,
    representative: row.representative,
    address: row.address,
    invoiceBuildingName: row.invoiceBuildingName,
    foundedOn: fromDbDate(row.foundedOn),
    fiscalYearEndMonth: fiscalYearEndMonthFromStartMonth(row.fiscalYearStartMonth),
    corporateNumber: row.corporateNumber,
    invoiceRegistrationNumber: row.invoiceRegistrationNumber,
    invoiceRegisteredOn: fromDbDateOrNull(row.invoiceRegisteredOn),
    electronicBooksNoticeFiledOn: fromDbDateOrNull(row.electronicBooksNoticeFiledOn),
    electronicBooksNoticeOptedOut: row.electronicBooksNoticeOptedOut,
  };
}

const NO_COMPANY = "会社情報がまだ登録されていません。初期設定から登録してください";

export async function requireCompanyRow(db: Db): Promise<Company> {
  const company = await db.company.findFirst({ orderBy: { createdAt: "asc" } });
  if (!company) throw new SettingsError(NO_COMPANY);
  return company;
}

export async function getCompany(db: Db): Promise<CompanySettings | null> {
  const company = await db.company.findFirst({ orderBy: { createdAt: "asc" } });
  return company ? toCompanySettings(company) : null;
}

export interface FiscalYearSettings {
  id: string;
  no: number;
  startDate: CalendarDate;
  endDate: CalendarDate;
  status: FiscalYearStatus;
  consumptionTax: ConsumptionTaxMethod;
  accountingMethod: AccountingMethod;
  lockedThrough: CalendarDate | null;
  invoiceRegistrationApplies?: boolean | null;
  /** Journal entries in the year (changing the tax method of a year with entries is confirmed). */
  entryCount: number;
}

export const fiscalYearInclude = { _count: { select: { journalEntries: true } } } as const;

type FiscalYearRow = Prisma.FiscalYearGetPayload<{ include: typeof fiscalYearInclude }>;

export function toFiscalYearSettings(row: FiscalYearRow): FiscalYearSettings {
  return {
    id: row.id,
    no: row.no,
    startDate: fromDbDate(row.startDate),
    endDate: fromDbDate(row.endDate),
    status: row.status,
    consumptionTax: row.consumptionTax,
    accountingMethod: row.accountingMethod,
    lockedThrough: fromDbDateOrNull(row.lockedThrough),
    invoiceRegistrationApplies: row.invoiceRegistrationApplies,
    entryCount: row._count.journalEntries,
  };
}

export async function listFiscalYears(db: Db): Promise<FiscalYearSettings[]> {
  const rows = await db.fiscalYear.findMany({
    orderBy: { no: "asc" },
    include: fiscalYearInclude,
  });
  return rows.map(toFiscalYearSettings);
}
