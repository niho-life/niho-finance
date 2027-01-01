export const YEAR_END_STEP_LABELS = {
  statements: "未処理の明細",
  documents: "未紐づけの証憑",
  balances: "残高の照合",
  depreciation: "減価償却・繰延資産",
  inventory: "棚卸",
  accruals: "前払・未払",
  consumption_tax: "消費税",
  corporate_tax: "法人税等",
  closing: "締め",
  statements_report: "決算書",
  approval: "計算書類の承認",
  export: "書き出し",
} as const;
export type YearEndStepKey = keyof typeof YEAR_END_STEP_LABELS;
