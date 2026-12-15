import { expect, it } from "vitest";
import { lastDayOfMonth, parseCalendarDate } from "@niho-finance/ledger";
import { wageCertificatePeriods } from "../src";

it("counts 12 complete 11-day months and retains short months for the wage certificate", () => {
  const wages = Array.from({ length: 14 }, (_, index) => {
    const month = (index % 12) + 1;
    const year = 2027 + Math.floor(index / 12);
    return {
      startsOn: parseCalendarDate(`${year}-${String(month).padStart(2, "0")}-01`),
      endsOn: lastDayOfMonth(year, month),
      basisDays: index === 4 || index === 12 ? 10 : 11,
      basisMinutes: 4800,
    };
  });
  const result = wageCertificatePeriods(wages, "2028-02-29");
  expect(result.qualifying).toBe(12);
  expect(result.rows).toHaveLength(14);
  expect(result.rows[0]?.endsOn).toBe("2028-02-29");
  expect(wageCertificatePeriods(wages.slice(10), "2028-02-29").qualifyingWithHours).toBe(4);
});
