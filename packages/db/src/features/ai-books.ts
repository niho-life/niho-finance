import { z } from "zod";
import { buildCashReport, buildTrialBalance, resolveReportPeriod } from "@niho-finance/reports";
import { loadReportSource } from "../reports-query";
import { aiBooks, aiTool, aiUrl, aiYen } from "../ai-tools";
import { features } from "./index";
import { canHandlePayroll } from "../users";

export const aiOverview = aiTool({
  name: "get_overview",
  title: "帳簿の集計",
  description: "今月と今期の売上・費用（給与を含む）・利益、現預金、未入金、支払予定です。",
  area: "books",
  allowed: (u, e) => e.books && aiBooks(u),
  input: z.strictObject({}),
  async run(db, ctx) {
    const source = await loadReportSource(db, { payrollDetail: canHandlePayroll(ctx.user) });
    const month = resolveReportPeriod({ period: "month" }, source.fiscalYears, ctx.today);
    const year = resolveReportPeriod({ period: "year" }, source.fiscalYears, ctx.today);
    const summary = (period: NonNullable<typeof year>) => {
      const { rows, netIncome } = buildTrialBalance(source, period).incomeStatement;
      const sales = rows.find((r) => r.kind === "group" && r.group === "sales")?.value.period ?? 0n;
      const expenses = rows
        .filter(
          (r) =>
            r.kind === "group" &&
            r.group &&
            [
              "cost_of_sales",
              "sga",
              "non_operating_expenses",
              "extraordinary_losses",
              "income_taxes",
            ].includes(r.group),
        )
        .reduce((sum, r) => sum + r.value.period, 0n);
      return { sales: aiYen(sales), expenses: aiYen(expenses), profit: aiYen(netIncome) };
    };
    const sums = await Promise.all(
      features.flatMap((f) => (f.aiOverview ? [f.aiOverview(db, ctx)] : [])),
    );
    const item = {
      month: month && summary(month),
      year: year && summary(year),
      cash:
        year &&
        aiYen(
          buildCashReport(source, {
            ...year,
            to: ctx.today < year.from ? year.from : ctx.today > year.to ? year.to : ctx.today,
          }).total,
        ),
      ...sums.reduce((all, sum) => ({ ...all, ...sum }), {}),
    };
    return { item, count: 1, more: false, url: aiUrl(ctx, "/books?tab=reports") };
  },
});
