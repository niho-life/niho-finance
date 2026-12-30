import { shiftYearMonth, yearMonthParts } from "@niho-finance/payroll";
import { ButtonLink } from "@/components/ui/button";
import { shortDate } from "./time";
import type { MonthSelection } from "./month";

export function MonthHeader({
  selection,
  href,
  meta,
}: {
  selection: MonthSelection;
  href: string;
  meta?: string;
}) {
  const { month, current, period, closingDay } = selection;
  const parts = yearMonthParts(month);
  return (
    <div className="my-4 flex flex-wrap items-center justify-between gap-2">
      <div>
        <div className="flex items-center gap-2">
          {month > "0002-01" && (
            <ButtonLink
              aria-label="前の月"
              variant="ghost"
              className="size-11 text-xl"
              href={`${href}?month=${shiftYearMonth(month, -1)}`}
            >
              ‹
            </ButtonLink>
          )}
          <h2 className="font-bold">
            {parts.year}年{parts.month}月
          </h2>
          {month < current ? (
            <ButtonLink
              aria-label="次の月"
              variant="ghost"
              className="size-11 text-xl"
              href={`${href}?month=${shiftYearMonth(month, 1)}`}
            >
              ›
            </ButtonLink>
          ) : (
            <span
              className="flex size-11 items-center justify-center text-xl text-muted-2"
              aria-hidden="true"
            >
              ›
            </span>
          )}
        </div>
        {closingDay !== 31 && (
          <p className="text-center text-xs text-muted">
            {shortDate(period.start)} – {shortDate(period.end)}
          </p>
        )}
      </div>
      {meta && <p className="num text-sm text-muted">{meta}</p>}
    </div>
  );
}
