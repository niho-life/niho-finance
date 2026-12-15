import type { CalendarDate } from "@niho-finance/ledger";

export const FILING_ADJUSTMENTS = [
  { key: "officerPay", name: "役員給与の損金不算入", field: "7", retained: false },
  { key: "deferredAdd", name: "繰延資産の償却超過", field: "加算（空欄）", retained: true },
  { key: "deferredSubtract", name: "繰延資産の認容", field: "減算（空欄）", retained: true },
  { key: "otherAdd", name: "その他の加算・留保", field: "加算（空欄）", retained: true },
  { key: "otherOutflow", name: "その他の加算・社外流出", field: "加算（空欄）", retained: false },
  { key: "otherSubtract", name: "その他の減算・留保", field: "減算（空欄）", retained: true },
] as const;

export const TAX_PAYMENT_ROWS = [
  { code: "1", label: "法人税等・前々期以前" },
  { code: "2", label: "法人税等・前期" },
  { code: "3", label: "法人税等・当期中間" },
  { code: "4", label: "法人税等・当期確定" },
  { code: "6", label: "道府県民税・前々期以前" },
  { code: "7", label: "道府県民税・前期" },
  { code: "8", label: "道府県民税・当期中間" },
  { code: "9", label: "道府県民税・当期確定" },
  { code: "11", label: "市町村民税・前々期以前" },
  { code: "12", label: "市町村民税・前期" },
  { code: "13", label: "市町村民税・当期中間" },
  { code: "14", label: "市町村民税・当期確定" },
  { code: "16", label: "事業税等・前々期以前" },
  { code: "17", label: "事業税等・前期" },
  { code: "18", label: "事業税等・当期中間" },
  { code: "20", label: "利子税" },
  { code: "21", label: "延滞金（延納分）" },
  { code: "22", label: "その他の損金算入分" },
  { code: "24", label: "加算税及び加算金" },
  { code: "25", label: "延滞税" },
] as const;

export const FILING_TAXES = [
  { key: "corporate", label: "法人税" },
  { key: "localCorporate", label: "地方法人税" },
  { key: "defense", label: "防衛特別法人税" },
  { key: "prefecture", label: "道府県民税（法人税割）" },
  { key: "prefectureFlat", label: "道府県民税（均等割）" },
  { key: "municipality", label: "市町村民税（法人税割）" },
  { key: "municipalityFlat", label: "市町村民税（均等割）" },
  { key: "enterprise", label: "法人事業税" },
  { key: "specialEnterprise", label: "特別法人事業税" },
] as const;

type Amounts<K extends string> = Partial<Record<K, string>>;
export type FilingTaxKey = (typeof FILING_TAXES)[number]["key"];
export type FilingAdjustmentKey = (typeof FILING_ADJUSTMENTS)[number]["key"];
export type CorporateTaxPaymentCode = (typeof TAX_PAYMENT_ROWS)[number]["code"];

export interface FilingShareholder {
  name: string;
  group: string;
  shares: string;
  since: CalendarDate;
  until?: CalendarDate;
}

export interface FilingLoss {
  startDate: CalendarDate;
  endDate: CalendarDate;
  remaining: string;
}

export interface FilingMeal {
  entryNo: number;
  people: number;
  internal: boolean;
}

export interface FilingTaxPayment {
  code: CorporateTaxPaymentCode;
  opening: string;
  assessed: string;
  reserve: string;
  advance: string;
  expensed: string;
}

export interface CorporateFilingInputs {
  adjustments?: Amounts<FilingAdjustmentKey>;
  confirmedAdjustments?: boolean;
  openingReserve?: string;
  priorLosses?: FilingLoss[];
  /** The prior return's next-year balances when they have been confirmed. */
  carriedLosses?: FilingLoss[];
  interestTax?: string;
  meals?: FilingMeal[];
  confirmedMeals?: boolean;
  taxPayments?: FilingTaxPayment[];
  interimAssessed?: Amounts<FilingTaxKey>;
  finalTaxes?: Amounts<FilingTaxKey>;
}
