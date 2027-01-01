export const DEPRECIATION_METHODS = [
  "straight_line",
  "declining_balance",
  "immediate",
  "lump_sum_3y",
] as const;
/**
 * `straight_line` 定額法, `declining_balance` 200% 定率法, `immediate` 即時償却 (少額 under 100,000 or
 * the 中小企業者の特例 from 100,000), `lump_sum_3y` 一括償却資産 (3 年).
 */
export const ALL_DEPRECIATION_METHODS = [...DEPRECIATION_METHODS, "manual_annual"] as const;
export type DepreciationMethod = (typeof ALL_DEPRECIATION_METHODS)[number];
