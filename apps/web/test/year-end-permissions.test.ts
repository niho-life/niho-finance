import { expect, it } from "vitest";
import { yearEndPermissions } from "../app/(app)/payroll/_lib/year-end-permissions";

it("locks an accepted declaration but keeps its confirmation available", () => {
  expect(
    yearEndPermissions({
      confirmed: false,
      submissionStatus: "accepted",
      returnRequested: false,
    }),
  ).toEqual({ declarationReadOnly: true, canConfirmYearEnd: true });
});

it.each([
  { confirmed: false, submissionStatus: "submitted" as const, returnRequested: false },
  { confirmed: false, submissionStatus: "accepted" as const, returnRequested: true },
  { confirmed: true, submissionStatus: "accepted" as const, returnRequested: false },
])("keeps confirmation unavailable while review or an existing confirmation blocks it", (input) => {
  expect(yearEndPermissions(input).canConfirmYearEnd).toBe(false);
});

it("keeps the existing manual and returned flows editable and confirmable", () => {
  expect(yearEndPermissions({ confirmed: false, returnRequested: false })).toEqual({
    declarationReadOnly: false,
    canConfirmYearEnd: true,
  });
  expect(
    yearEndPermissions({
      confirmed: false,
      submissionStatus: "returned",
      returnRequested: false,
    }),
  ).toEqual({ declarationReadOnly: false, canConfirmYearEnd: true });
});
