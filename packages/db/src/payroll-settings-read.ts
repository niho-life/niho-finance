import type { InsuranceSettings, ProrationMode } from "@niho-finance/payroll";
import type { Db } from "./audit";
export interface PayrollSettingsValues {
  averageWorkMinutes: number | null;
  kenpoPrefecture: string | null;
  employmentInsuranceBusiness: InsuranceSettings["employmentInsuranceBusiness"] | null;
  proration: ProrationMode;
  weekdays: number[];
  retiredPaperOnly: boolean;
  residentTaxSpecialDue: boolean | null;
  withholdingSpecialDue: boolean | null;
}

const INITIAL_SETTINGS: PayrollSettingsValues = {
  averageWorkMinutes: null,
  kenpoPrefecture: null,
  employmentInsuranceBusiness: null,
  proration: "calendar",
  weekdays: [1, 2, 3, 4, 5],
  retiredPaperOnly: false,
  residentTaxSpecialDue: null,
  withholdingSpecialDue: null,
};

export async function getPayrollSettings(db: Db): Promise<PayrollSettingsValues> {
  const row = await db.payrollSettings.findUnique({ where: { id: 1 } });
  return row
    ? {
        averageWorkMinutes: row.averageWorkMinutes,
        kenpoPrefecture: row.kenpoPrefecture,
        employmentInsuranceBusiness: row.employmentInsuranceBusiness,
        proration: row.proration,
        weekdays: row.weekdays,
        retiredPaperOnly: row.retiredPaperOnly,
        residentTaxSpecialDue: row.residentTaxSpecialDue,
        withholdingSpecialDue: row.withholdingSpecialDue,
      }
    : INITIAL_SETTINGS;
}
