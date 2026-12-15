import type { CalendarDate } from "@niho-finance/ledger";
import { describe, expect, it } from "vitest";
import { monthlyExportBounds } from "../app/(app)/reports/_lib/monthly-view";

const date = (value: string) => value as CalendarDate;

describe("monthly export bounds", () => {
  it("uses the actual first and last balance-sheet snapshot dates", () => {
    const columns = [
      { from: date("2027-11-01"), to: date("2027-11-30") },
      { from: date("2027-12-01"), to: date("2027-12-31") },
    ];
    expect(monthlyExportBounds("balance-sheet", columns)).toEqual({
      from: "2027-11-01",
      to: "2027-12-31",
    });
    expect(monthlyExportBounds("income-statement", columns)).toBeNull();
    expect(monthlyExportBounds("balance-sheet", [])).toBeNull();
  });
});
