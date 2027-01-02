import type { UserRole } from "@niho-finance/db";
import { describe, expect, it } from "vitest";
import { proxyDecision, viewerMayOpen, type CurrentUser } from "../lib/authz";

/* The screens' rules of the proxy (23-users-and-expenses §3.3), as a pure decision. */

const page = (pathname: string) => ({ pathname, serverAction: false });
const action = (pathname: string) => ({ pathname, serverAction: true });

function user(
  role: UserRole,
  state: "registered" | "first_owner" = "registered",
): Extract<CurrentUser, { role: UserRole }> {
  return { email: "someone@example.com", role, name: null, state };
}
const unregistered: CurrentUser = { email: "someone@example.com", state: "unregistered" };

describe("資料", () => {
  it("閲覧と従業員は資料の個別権限の判定へ進み、給与明細だけの人は拒否する", () => {
    for (const role of ["viewer", "employee"] as const) {
      expect(proxyDecision(page("/library/one/file"), user(role))).toEqual({ kind: "next" });
      expect(proxyDecision(action("/library"), user(role))).toEqual({ kind: "next" });
    }
    expect(
      proxyDecision(page("/library"), { ...user("employee"), payrollOnly: true }),
    ).toMatchObject({ kind: "forbidden_page" });
    expect(proxyDecision(action("/library"), unregistered)).toMatchObject({ kind: "refuse" });
  });
});

describe("顧客・案件", () => {
  it.each([
    ["owner", false, false, true],
    ["accountant", true, false, true],
    ["accountant", false, false, false],
    ["employee", true, false, true],
    ["employee", false, false, false],
    ["employee", true, true, false],
    ["viewer", true, false, false],
  ] as const)("%s の権限 %s・給与明細のみ %s", (role, customerAccess, payrollOnly, allowed) => {
    const current = { ...user(role), customerAccess, payrollOnly };
    const review = allowed && role !== "employee";
    expect(proxyDecision(page("/customers/hours/settings"), current)).toEqual(
      review ? { kind: "next" } : { kind: "forbidden_page", reason: "hours", status: 403 },
    );
    expect(proxyDecision(action("/customers/hours"), current)).toEqual(
      review
        ? { kind: "next" }
        : {
            kind: "refuse",
            status: 403,
            message: "全員の工数を見る権限がありません。管理者に確認してください",
          },
    );
    expect(proxyDecision(page("/customers/hours/export"), current).kind === "next").toBe(review);
    expect(proxyDecision(action("/me/hours"), current).kind === "next").toBe(
      role !== "viewer" && !payrollOnly,
    );
    expect(proxyDecision(page("/me/hours"), current).kind === "next").toBe(
      role !== "viewer" && !payrollOnly,
    );
    for (const path of [
      "/customers/orders",
      "/customers/orders/sample/edit",
      "/customers/profit",
      "/customers/profit/unassigned",
      "/customers/profit/export",
      "/customers/deals/d",
      "/customers/deals/d/edit",
    ]) {
      expect(proxyDecision(page(path), current)).toEqual(
        allowed && role !== "employee"
          ? { kind: "next" }
          : { kind: "forbidden_page", reason: "dealProfit", status: 403 },
      );
    }
    expect(proxyDecision(page("/customers/deals"), current)).toEqual(
      proxyDecision(page("/customers"), current),
    );
    expect(proxyDecision(page("/customers"), current)).toEqual(
      allowed ? { kind: "next" } : { kind: "forbidden_page", reason: "customers", status: 403 },
    );
    expect(proxyDecision(action("/customers/list"), current)).toEqual(
      allowed
        ? { kind: "next" }
        : {
            kind: "refuse",
            status: 403,
            message: "顧客を扱う権限がありません。管理者に確認してください",
          },
    );
  });
});

describe("viewerMayOpen", () => {
  it("opens the reports tab in 帳簿, 書き出し and the refusal page", () => {
    for (const path of [
      "/reports",
      "/reports/journal",
      "/reports/export",
      "/settings/export",
      "/settings/export/download",
      "/forbidden",
      "/closing/assets",
      "/closing/assets/export",
      "/actions",
      "/books/transactions/entry-1",
      "/books/evidence/evidence-1",
      "/api/comments",
      "/api/documents/evidence-1/file",
    ]) {
      expect(viewerMayOpen(path), path).toBe(true);
    }
    expect(viewerMayOpen("/books", new URLSearchParams("tab=reports"))).toBe(true);
    expect(viewerMayOpen("/closing", new URLSearchParams("tab=year-end"))).toBe(true);
  });

  it("opens nothing else", () => {
    for (const path of [
      "/",
      "/books",
      "/entries",
      "/closing",
      "/closing/assets/new",
      "/closing/assets/example-id",
      "/closing/assets/return",
      "/settings",
      "/settings/users",
      "/settings/exports",
      "/reportsx",
      "/expenses",
      "/api/documents/prepare",
      "/api/comments/resolve",
      "/books/transactions/entry-1/correct",
      "/books/evidence/evidence-1/split",
    ]) {
      expect(viewerMayOpen(path), path).toBe(false);
    }
    expect(viewerMayOpen("/books", new URLSearchParams("tab=transactions"))).toBe(false);
    expect(viewerMayOpen("/closing", new URLSearchParams("tab=review"))).toBe(false);
  });
});

describe("proxyDecision", () => {
  it("lets 管理者, 経理 and the first user through", () => {
    for (const current of [user("owner"), user("accountant"), user("owner", "first_owner")]) {
      expect(proxyDecision(page("/entries"), current)).toEqual({ kind: "next" });
      expect(proxyDecision(page("/settings/company"), current)).toEqual({ kind: "next" });
      expect(proxyDecision(action("/settings/company"), current)).toEqual({ kind: "next" });
    }
  });

  it("sends 閲覧 from / to 帳簿 and refuses the other screens with the role page", () => {
    const viewer = user("viewer");
    expect(proxyDecision(page("/"), viewer)).toEqual({
      kind: "redirect",
      location: "/books?tab=reports",
    });
    expect(
      proxyDecision(
        { ...page("/books"), searchParams: new URLSearchParams("tab=reports") },
        viewer,
      ),
    ).toEqual({ kind: "next" });
    expect(proxyDecision(page("/reports/trial-balance"), viewer)).toEqual({ kind: "next" });
    expect(proxyDecision(page("/settings/export"), viewer)).toEqual({ kind: "next" });
    expect(proxyDecision(page("/entries"), viewer)).toEqual({
      kind: "forbidden_page",
      reason: "role",
      status: 403,
    });
  });

  it("answers 閲覧's Server Actions and APIs with a bare 403", () => {
    const viewer = user("viewer");
    expect(proxyDecision(action("/reports"), viewer)).toMatchObject({
      kind: "refuse",
      status: 403,
    });
    expect(proxyDecision(action("/settings/company"), viewer)).toMatchObject({
      kind: "refuse",
      status: 403,
    });
    expect(proxyDecision(page("/api/comments"), viewer)).toEqual({ kind: "next" });
    expect(proxyDecision(page("/api/comments/resolve"), viewer)).toMatchObject({
      kind: "refuse",
      status: 403,
    });
    expect(proxyDecision(action("/books/transactions/entry-1"), viewer)).toMatchObject({
      kind: "refuse",
      status: 403,
    });
    expect(proxyDecision(page("/api/documents/prepare"), viewer)).toMatchObject({
      kind: "refuse",
      status: 403,
    });
  });

  it("lets 閲覧 request a handover package, and send no other screen's Server Action", () => {
    const viewer = user("viewer");
    expect(proxyDecision(action("/settings/export/package"), viewer)).toEqual({ kind: "next" });
    for (const path of [
      "/",
      "/actions",
      "/closing/assets",
      "/settings/export",
      "/settings/export/package/download",
      "/settings/export/packages",
    ]) {
      expect(proxyDecision(action(path), viewer), path).toMatchObject({
        kind: "refuse",
        status: 403,
      });
    }
    expect(proxyDecision(action("/settings/export/package"), user("employee"))).toMatchObject({
      kind: "refuse",
      status: 403,
    });
    expect(proxyDecision(action("/settings/export/package"), unregistered)).toMatchObject({
      kind: "refuse",
      status: 403,
    });
    expect(proxyDecision(action("/settings/export/package"), null)).toMatchObject({
      kind: "refuse",
      status: 401,
    });
  });

  it("refuses an account that is not a user, and one that could not be verified", () => {
    expect(proxyDecision(page("/reports"), unregistered)).toEqual({
      kind: "forbidden_page",
      reason: "unregistered",
      status: 403,
    });
    expect(proxyDecision(action("/entries"), unregistered)).toMatchObject({
      kind: "refuse",
      status: 403,
    });
    expect(proxyDecision(page("/"), null)).toEqual({
      kind: "forbidden_page",
      reason: "unverified",
      status: 401,
    });
    expect(proxyDecision(action("/"), null)).toMatchObject({ kind: "refuse", status: 401 });
  });

  it("always shows the refusal page itself", () => {
    expect(proxyDecision(page("/forbidden"), unregistered)).toEqual({ kind: "next" });
    expect(proxyDecision(page("/forbidden"), null)).toEqual({ kind: "next" });
  });
});

it("blocks employee reading jobs and retired employees at expense entry points", () => {
  const employee = user("employee");
  expect(proxyDecision(page("/me/expenses/readings"), employee)).toMatchObject({ kind: "next" });
  expect(
    proxyDecision(page("/me/expenses/readings"), { ...employee, payrollOnly: true }),
  ).toMatchObject({ status: 403 });
  expect(proxyDecision(page("/me/expenses/readings"), user("viewer"))).toMatchObject({
    status: 403,
  });
  expect(proxyDecision(page("/api/documents/readings"), employee)).toMatchObject({ status: 403 });
  expect(proxyDecision(action("/me/expenses"), { ...employee, payrollOnly: true })).toMatchObject({
    status: 403,
  });
  expect(
    proxyDecision(page("/me/expenses/fictional/receipt/fictional"), {
      ...employee,
      payrollOnly: true,
    }),
  ).toMatchObject({ status: 403 });
});

it("restricts payroll pages and actions to authorized accountants and owners", () => {
  // The file of a 総振 batch stays open to every 経理: its route checks the kind of the batch.
  expect(
    proxyDecision(page("/expenses/payables/transfers/batch/file"), user("accountant")),
  ).toEqual({ kind: "next" });
  for (const path of [
    "/payroll",
    "/payroll/employees/person",
    "/payroll/runs/new",
    "/payroll/runs/run/csv",
    "/expenses/payables/transfers",
  ]) {
    expect(proxyDecision(page(path), user("accountant"))).toEqual({
      kind: "forbidden_page",
      reason: "payroll",
      status: 403,
    });
    expect(proxyDecision(action(path), user("accountant"))).toMatchObject({
      kind: "refuse",
      status: 403,
    });
    expect(proxyDecision(page(path), { ...user("accountant"), payrollAccess: true })).toEqual({
      kind: "next",
    });
    expect(proxyDecision(page(path), user("owner", "first_owner"))).toEqual({ kind: "next" });
  }
  expect(proxyDecision(page("/payables"), user("accountant"))).toEqual({ kind: "next" });
});

it("勤怠は給与の権限がない経理も使える", () => {
  for (const path of ["/attendance", "/attendance/employee", "/attendance/settings"]) {
    expect(proxyDecision(page(path), user("accountant"))).toEqual({ kind: "next" });
    expect(proxyDecision(page(path), user("viewer"))).toMatchObject({ kind: "forbidden_page" });
  }
});
