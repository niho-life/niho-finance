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
  const cancelled = notificationMessage("expense_cancelled", ["report"], base);
  expect(cancelled.subject).toContain("取消");
  expect(cancelled.text).toContain("/me/expenses/report");
  expect(notificationMessage("expense_cancelled", ["request"], base, true).text).toContain(
    "/me/payment-requests/request",
  );
  expect(notificationMessage("preapproval_requested", ["request"], base).text).toContain(
    "/me/preapprovals/request",
  );
  expect(notificationMessage("preapproval_returned", ["request", "another"], base).text).toContain(
    "/me/expenses",
  );
  expect(
    notificationMessage("onboarding_requested", ["request"], base, false, [], {
      onboardingDueDates: ["2026年12月30日"],
    }).text,
  ).toContain("入社予定日（提出期限） 2026年12月30日");
});

it("休暇の通知から申請と一覧を開く", () => {
  const base = "https://fictional.example";
  for (const kind of [
    "leave_request_requested",
    "leave_request_approved",
    "leave_request_returned",
  ] as const) {
    expect(notificationMessage(kind, ["request"], base).text).toContain("/me/leave/request");
    expect(notificationMessage(kind, ["request", "another"], base).text).toContain("/me/leave\n");
  }
});
it("勤怠修正の通知から申請と一覧を開く", () => {
  const base = "https://fictional.example";
  for (const kind of [
    "attendance_correction_requested",
    "attendance_correction_approved",
    "attendance_correction_returned",
  ] as const) {
    expect(notificationMessage(kind, ["request"], base).text).toContain(
      "/me/attendance/corrections/request",
    );
    expect(notificationMessage(kind, ["request", "another"], base).text).toContain(
      "/me/attendance\n",
    );
  }
});
