import {
  buildCashflowForecast,
  buildMonthlyCashflow,
  CASHFLOW_DAYS,
  monthlyCashflowDays,
  type CashflowInputs,
  type ReportSource,
} from "@niho-finance/reports";
import type { CalendarDate } from "@niho-finance/ledger";

export async function loadCashflowReport(
  source: ReportSource,
  start: CalendarDate,
  load: (start: CalendarDate, days: number) => Promise<CashflowInputs>,
) {
  const days = Math.max(monthlyCashflowDays(start), CASHFLOW_DAYS);
  const inputs = await load(start, days);
  const chart = buildCashflowForecast(source, inputs, { start, days: CASHFLOW_DAYS });
  const forecast =
    days === CASHFLOW_DAYS ? chart : buildCashflowForecast(source, inputs, { start, days });
  return { chart, monthly: buildMonthlyCashflow(source, forecast) };
}
