import { cashflowEventText, cashflowMonthLabel, type MonthlyCashflow } from "@niho-finance/reports";
import { Td } from "@/components/ui/table";
import { formatAmountDisplay, formatDate } from "@/lib/format";
import { CashflowMonthDetail } from "./cashflow-month-detail";
import { stickyCell, WideHead, WideRow, WideTable } from "./wide-table";

export function MonthlyCashflowTable({ report }: { report: MonthlyCashflow }) {
  const columns = `minmax(7rem,1.4fr) repeat(${report.columns.length}, minmax(6.5rem,1fr))`;
  const firstPlanned = report.columns.findIndex((month) => month.kind === "planned");
  return (
    <WideTable label="月ごとの資金繰り" minWidth={132 + report.columns.length * 116}>
      <WideHead columns={columns}>
        <span role="columnheader" className={stickyCell({ background: "surface-2" })}>
          項目（円）
        </span>
        {report.columns.map((month, index) => (
          <span
            key={`${month.key}:${month.kind}`}
            role="columnheader"
            className={`text-right ${index === firstPlanned ? "border-l border-border-2 pl-2" : ""}`}
            title={`${formatDate(month.from)} – ${formatDate(month.to)}`}
          >
            {month.label}
            <span className="ml-1 font-normal">{month.kind === "actual" ? "実績" : "予定"}</span>
          </span>
        ))}
      </WideHead>
      {report.rows.map((row) => (
        <WideRow
          key={row.key}
          columns={columns}
          className={row.category ? "" : "border-t border-border font-bold"}
        >
          <span
            role="rowheader"
            className={`min-w-0 ${stickyCell({ indent: row.category ? 1 : 0 })}`}
          >
            {row.label}
          </span>
          {report.columns.map((month, index) => {
            const value = row.values[index] ?? 0n;
            const plannedSummary =
              month.kind === "planned" && ["in", "out", "closing"].includes(row.key);
            const danger = row.key === "closing" && value < 0n;
            const display = formatAmountDisplay(value);
            return (
              <Td
                key={`${month.key}:${month.kind}`}
                align="right"
                className={`${index === firstPlanned ? "border-l border-border-2 pl-2" : ""} ${danger ? "text-danger" : ""}`}
              >
                {plannedSummary ? (
                  <CashflowMonthDetail
                    label={`${cashflowMonthLabel(month)} ${row.label}`}
                    value={display}
                    danger={danger}
                    events={month.events
                      .filter(
                        (event) =>
                          row.key === "closing" ||
                          (row.key === "in"
                            ? (event.amount ?? 0n) > 0n
                            : (event.amount ?? 0n) < 0n),
                      )
                      .map((event) => ({
                        key: event.key,
                        date: formatDate(event.date),
                        label: cashflowEventText(event),
                        amount:
                          event.amount === null ? "金額未定" : formatAmountDisplay(event.amount),
                      }))}
                  />
                ) : (
                  display
                )}
              </Td>
            );
          })}
        </WideRow>
      ))}
    </WideTable>
  );
}
