import { todayInJapan } from "@niho-finance/db";
import {
  findKenpoTable,
  INSURANCE_SETTINGS_REQUIRED,
  findPensionTable,
  PayrollTableMissingError,
  yearMonthOf,
} from "@niho-finance/payroll";
import { TABLE_MISSING_HINT } from "../_lib/labels";
import type { GradeTool } from "./employee-sheet";
/** Whether 「報酬月額から求める」 works this month (the kenpo and pension tables in force). */
export function gradeTool(prefecture: string | null): GradeTool {
  if (!prefecture) return { available: false, reason: INSURANCE_SETTINGS_REQUIRED };
  const month = yearMonthOf(todayInJapan());
  try {
    const tables = [findKenpoTable(month, prefecture), findPensionTable(month)];
    return { available: true, basis: tables.map((table) => table.title).join(" / ") };
  } catch (error) {
    if (!(error instanceof PayrollTableMissingError)) throw error;
    return {
      available: false,
      reason: `${error.message}。それまでは標準報酬月額を直接入れてください（${TABLE_MISSING_HINT}）`,
    };
  }
}
