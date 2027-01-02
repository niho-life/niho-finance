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

it("朝のメールは件数を件名にだけ入れる", () => {
  const message = notificationMessage(
    "customer_tasks_due",
    [null],
    "https://fictional.example",
    false,
    ["3 件（期限超過 1 件）"],
  );
  expect(message.subject).toBe("今日の予定 3 件（期限超過 1 件）");
  expect(message.text).toBe(
    "https://fictional.example" +
      (features.some((f) => f.routes?.includes("customers")) ? "/customers" : "/me"),
  );
});
it("資料のコメント通知は1件ならコメント、同じ資料の複数件なら資料を開く", () => {
  const base = "https://fictional.example";
  const library = features.some((feature) => feature.noticeKind?.("library_comment"));
  const message = (ids: string[]) =>
    notificationMessage(
      "library_comment",
      ids,
      base,
      false,
      ids.map(() => "架空の資料"),
      {
        commentId: "first",
      },
    );
  expect(message(["one"])).toEqual({
    subject: "資料へのコメントが 1 件あります",
    text: "1 件\n架空の資料\n\n" + base + (library ? "/library/one?comment=first" : "/me") + "\n",
  });
  expect(message(["one", "one"]).text).toContain(library ? "/library/one\n" : "/me\n");
  expect(message(["one", "two"]).text).toContain(library ? "/library\n" : "/me\n");
});

it("稟議・届出の通知は1件なら詳細、複数なら一覧を開く", () => {
  const base = "https://fictional.example";
  const library = features.some((feature) => feature.noticeKind?.("library_confirmation"));
  const detail = "架空の資料　期限 2027-01-20";
  expect(notificationMessage("library_confirmation", ["one"], base, false, [detail])).toEqual({
    subject: "確認を求められた資料が 1 件あります",
    text: "1 件\n" + detail + "\n\n" + base + (library ? "/library/one" : "/me") + "\n",
  });
  expect(
    notificationMessage("library_confirmation", ["one", "two"], base, false, [detail, "規程"]).text,
  ).toBe("2 件\n" + detail + "\n規程\n\n" + base + (library ? "/library" : "/me") + "\n");
  const contracts = features.some((feature) => feature.noticeKind?.("contract_deadline"));
  expect(notificationMessage("contract_deadline", ["one"], base).text).toContain(
    contracts ? "/contracts/one" : "/me",
  );
  expect(notificationMessage("contract_deadline", ["one", "two"], base).text).toContain(
    contracts ? "/contracts" : "/me",
  );
  const workflow = features.some((feature) => feature.applications);
  for (const kind of [
    "workflow_requested",
    "workflow_returned",
    "workflow_approved",
    "workflow_rejected",
  ] as const) {
    expect(notificationMessage(kind, ["one"], base).text).toContain(
      workflow ? "/me/requests/one" : "/me",
    );
    expect(notificationMessage(kind, ["one", "two"], base).text).toContain(
      workflow ? "/me/requests" : "/me",
    );
  }
});
