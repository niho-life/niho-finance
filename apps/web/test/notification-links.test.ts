import { expect, it } from "vitest";
import { notificationMessage } from "../lib/jobs/notify";

it("opens individual payment requests and links grouped messages to the applications page", () => {
  const base = "https://fictional.example";
  expect(notificationMessage("approval_requested", ["request"], base, true).text).toContain(
    "/me/payment-requests/request",
  );
  expect(
    notificationMessage("expense_returned", ["request", "another"], base, true).text,
  ).toContain("/me/expenses");
  expect(notificationMessage("expense_rejected", ["report"], base).text).toContain(
    "/me/expenses/report",
  );
});
