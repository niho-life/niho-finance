import { expect, it } from "vitest";
import { features } from "../features";
import { notificationMessage } from "../lib/jobs/notify";

const expenses = features.some((feature) => feature.PaymentsPage);
const attendance = features.some((feature) => feature.hasAttendanceApprovals);

it("opens individual payment requests and links grouped messages to the applications page", () => {
  const destination = (path: string) => (expenses ? path : "/me");
  const base = "https://fictional.example";
  expect(notificationMessage("approval_requested", ["request"], base, true).text).toContain(
    destination("/me/payment-requests/request") + "\n",
  );
  expect(
    notificationMessage("expense_returned", ["request", "another"], base, true).text,
  ).toContain(destination("/me/expenses") + "\n");
  expect(notificationMessage("expense_rejected", ["report"], base).text).toContain(
    destination("/me/expenses/report") + "\n",
  );
  const cancelled = notificationMessage("expense_cancelled", ["report"], base);
  expect(cancelled.subject).toContain("取消");
  expect(cancelled.text).toContain(destination("/me/expenses/report") + "\n");
  expect(notificationMessage("expense_cancelled", ["request"], base, true).text).toContain(
    destination("/me/payment-requests/request") + "\n",
  );
  expect(notificationMessage("preapproval_requested", ["request"], base).text).toContain(
    destination("/me/preapprovals/request") + "\n",
  );
  expect(notificationMessage("preapproval_returned", ["request", "another"], base).text).toContain(
    destination("/me/expenses") + "\n",
  );
  expect(
    notificationMessage("onboarding_requested", ["request"], base, false, [], {
      onboardingDueDates: ["2026年12月30日"],
    }).text,
  ).toContain("入社予定日（提出期限） 2026年12月30日");
});

it("休暇の通知から申請と一覧を開く", () => {
  const destination = (path: string) => (attendance ? path : "/me");
  const base = "https://fictional.example";
  for (const kind of [
    "leave_request_requested",
    "leave_request_approved",
    "leave_request_returned",
  ] as const) {
    expect(notificationMessage(kind, ["request"], base).text).toContain(
      destination("/me/leave/request") + "\n",
    );
    expect(notificationMessage(kind, ["request", "another"], base).text).toContain(
      destination("/me/leave") + "\n",
    );
  }
});
it("勤怠修正の通知から申請と一覧を開く", () => {
  const destination = (path: string) => (attendance ? path : "/me");
  const base = "https://fictional.example";
  for (const kind of [
    "attendance_correction_requested",
    "attendance_correction_approved",
    "attendance_correction_returned",
  ] as const) {
    expect(notificationMessage(kind, ["request"], base).text).toContain(
      destination("/me/attendance/corrections/request") + "\n",
    );
    expect(notificationMessage(kind, ["request", "another"], base).text).toContain(
      destination("/me/attendance") + "\n",
    );
  }
});
