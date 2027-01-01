/** The sub-accounts the first confirmation makes (22-payroll §5.2). */
export const PAYROLL_SUB_ACCOUNTS = {
  withholdingTax: { accountCode: "2300", name: "源泉所得税" },
  residentTax: { accountCode: "2300", name: "住民税" },
  socialInsurance: { accountCode: "2300", name: "社会保険料" },
  employmentInsurance: { accountCode: "2300", name: "雇用保険料" },
  otherDeductions: { accountCode: "2300", name: "その他給与控除" },
  pay: { accountCode: "2100", name: "給与" },
  employerSocialInsurance: { accountCode: "2110", name: "社会保険料" },
} as const;
export type PayrollSubAccountKey = keyof typeof PAYROLL_SUB_ACCOUNTS;
