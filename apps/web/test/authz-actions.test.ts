import type * as WebData from "../lib/shell";
import type * as Db from "@niho-finance/db";
import type { UserAccess } from "@niho-finance/db";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from "vitest";

/*
 * Acceptance 1 of #21 (23-users-and-expenses §8): real Server Actions and routes called as 閲覧,
 * 経理, an unknown account and the first user. A refusal is `{ ok: false }` with the owner-facing
 * message, and nothing is written: no repository write, no audit log, no revalidation.
 */

const db = vi.hoisted(() => ({
  company: { findFirst: vi.fn() },
  resolveUserAccess: vi.fn<(db: unknown, email: string) => Promise<UserAccess>>(),
  registerFirstOwner: vi.fn(),
  appendAuditLog: vi.fn(),
  postSimpleEntry: vi.fn(),
  updateCompany: vi.fn(),
  requestChatTest: vi.fn(),
  stopChatNotifications: vi.fn(),
  closeFiscalYearThrough: vi.fn(),
  submitExpenseClaim: vi.fn(),
  createUser: vi.fn(),
  createIntegration: vi.fn(),
  updateIntegration: vi.fn(),
  setIntegrationActive: vi.fn(),
  issueIntegrationKey: vi.fn(),
  revokeIntegrationKey: vi.fn(),
  recordExport: vi.fn(),
  featureBackupDenial: vi.fn(),
  postBookComment: vi.fn(),
  resolveBookComment: vi.fn(),
}));
const revalidatePath = vi.hoisted(() => vi.fn());

vi.mock("@niho-finance/db", async (importOriginal) => ({
  ...(await importOriginal<typeof Db>()),
  getPrismaClient: () => ({}),
  ...db,
}));
// No IAP assertion: the actor is NIHO_FINANCE_ACTOR (local).
vi.mock("next/headers", () => ({ headers: () => Promise.resolve(new Headers()) }));
vi.mock("next/cache", () => ({ revalidatePath }));
vi.mock("@/lib/shell", async (load) => ({
  ...(await load<typeof WebData>()),
  requireSetupReady: vi.fn(),
}));
vi.mock("@/components/app-shell/company-shell", () => ({ CompanyShell: () => null }));
vi.mock("next/navigation", () => ({
  redirect: (href: string) => {
    throw new Error(`Redirected to ${href}`);
  },
}));
vi.mock("next/server", () => ({ connection: vi.fn().mockResolvedValue(undefined) }));

const EMAIL = "someone@example.com";
const { OWNER_ONLY_MESSAGE, UNREGISTERED_USER_MESSAGE, VIEWER_CANNOT_WRITE_MESSAGE } =
  await vi.importActual<typeof Db>("@niho-finance/db");

function registered(role: "owner" | "accountant" | "viewer" | "employee"): UserAccess {
  return {
    state: "registered",
    user: {
      id: "user-1",
      email: EMAIL,
      name: null,
      role,
      customerAccess: false,
      payrollAccess: false,
      isActive: true,
      employeeId: null,
      defaultSegmentId: null,
      managerId: null,
      acceptedAt: new Date(),
      createdAt: new Date(),
      updatedAt: new Date(),
    },
  };
}

function as(access: UserAccess) {
  db.resolveUserAccess.mockResolvedValue(access);
}

const writes = () => [
  db.postSimpleEntry,
  db.updateCompany,
  db.requestChatTest,
  db.stopChatNotifications,
  db.closeFiscalYearThrough,
  db.submitExpenseClaim,
  db.createUser,
  db.createIntegration,
  db.updateIntegration,
  db.setIntegrationActive,
  db.issueIntegrationKey,
  db.revokeIntegrationKey,
  db.appendAuditLog,
  db.recordExport,
  revalidatePath,
];

beforeAll(async () => {
  // Read the repository .env first, so the values set below win over it.
  const { loadRootEnv } = await vi.importActual<typeof Db>("@niho-finance/db");
  loadRootEnv();
  process.env.NIHO_FINANCE_ENV = "local";
  process.env.NIHO_FINANCE_ACTOR = EMAIL;
  delete process.env.NIHO_FINANCE_IAP_AUDIENCE;
});

/** `logEvent` writes JSON lines to stdout. */
let log: MockInstance<typeof console.log>;

beforeEach(() => {
  log = vi.spyOn(console, "log").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.resetAllMocks();
  vi.restoreAllMocks();
});

const { postSimpleEntryAction } = await import("@/app/(app)/entries/actions");
const { saveCompanyAction, closeFiscalYearAction } = await import("@/app/(app)/settings/actions");
const { submitExpenseClaimAction } = await import("@/app/(app)/expenses/actions");
const { requestChatTestAction, stopChatAction } = await import("@/app/(app)/settings/chat/actions");
const { createUserAction } = await import("@/app/(app)/settings/users/actions");
const { GET: downloadExport } = await import("@/app/(app)/settings/export/download/route");

const expense = {
  type: "expense",
  entryDate: "2026-11-10",
  description: "タクシー代",
  counterpart: "wallet:wallet-1",
  accountId: "account-1",
  amount: "1,100",
  taxCategoryCode: "purchase_10",
  segmentId: "segment-1",
  partnerId: "",
  memoTagIds: [],
};

describe("閲覧 (viewer)", () => {
  beforeEach(() => as(registered("viewer")));

  it("is refused by the write Server Actions, and nothing is written", async () => {
    const results = [
      await postSimpleEntryAction(expense),
      await saveCompanyAction(null, new FormData()),
      await submitExpenseClaimAction({ claimantId: "user-1", amount: "1100" }),
      await createUserAction({ email: "new@example.com", role: "viewer" }),
    ];
    for (const result of results) {
      expect(result).toMatchObject({ ok: false });
      if (result.ok) continue;
      expect(result.error).toBe(VIEWER_CANNOT_WRITE_MESSAGE);
    }
    for (const spy of writes()) expect(spy).not.toHaveBeenCalled();
    expect(db.registerFirstOwner).not.toHaveBeenCalled();
  });

  it("logs authz.denied with the role, never the email", async () => {
    await postSimpleEntryAction(expense);
    const lines = log.mock.calls.map((call) => String(call[0]));
    const denied = lines
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .find((entry) => entry.event === "authz.denied");
    expect(denied).toMatchObject({ severity: "WARNING", minimum: "accountant", role: "viewer" });
    expect(lines.join("\n")).not.toContain(EMAIL);
  });

  it("gets 403 for the backup and the documents' archive, before anything is read", async () => {
    for (const kind of ["backup", "documents"]) {
      const response = await downloadExport(
        new Request(`http://localhost/settings/export/download?kind=${kind}`),
      );
      expect(response.status, kind).toBe(403);
      expect(await response.text()).toContain("閲覧の役割ではこのファイルを開けません");
    }
    expect(db.recordExport).not.toHaveBeenCalled();
  });
});

describe("経理 (accountant)", () => {
  beforeEach(() => as(registered("accountant")));

  it("給与権限がない経理は年度更新の保存・納付・個人別出力を行えない", async () => {
    const { saveRenewalAction, previewRenewalAction, registerRenewalAction } =
      await import("@/app/(app)/payroll/annual/labor-insurance/actions");
    const { GET } = await import("@/app/(app)/payroll/annual/labor-insurance/export/route");
    const payment = {
      year: 2026,
      version: 1,
      period: 1,
      date: "2026-07-10" as const,
      walletId: "fictional",
    };
    const choices = {
      declared: 0n,
      refund: false,
      installments: false,
      adjustments: [],
      forecast: null,
    };
    for (const result of [
      await saveRenewalAction(2026, "", choices),
      await previewRenewalAction(payment),
      await registerRenewalAction(payment, ""),
    ])
      expect(result).toMatchObject({
        ok: false,
        error: "給与を扱う権限がありません。管理者に確認してください",
      });
    for (const format of ["csv", "pdf"])
      expect(
        (
          await GET(
            new Request(
              `http://localhost/payroll/annual/labor-insurance/export?year=2026&version=1&format=${format}`,
            ),
          )
        ).status,
      ).toBe(403);
    for (const spy of writes()) expect(spy).not.toHaveBeenCalled();
  });
  it("refuses mail settings actions and page", async () => {
    const { default: MailPage } = await import("@/app/(app)/settings/mail/page");
    const { testMailAction, changeMailAction } = await import("@/app/(app)/settings/mail/actions");
    await expect(MailPage()).rejects.toThrow("Redirected to /forbidden?reason=owner_only");
    for (const result of [
      await testMailAction(new FormData()),
      await changeMailAction("activate", "customer", "id"),
    ])
      expect(result).toMatchObject({ ok: false, error: OWNER_ONLY_MESSAGE });
    for (const spy of writes()) expect(spy).not.toHaveBeenCalled();
  });
  it("refuses both chat settings actions and the settings page", async () => {
    const { default: ChatPage } = await import("@/app/(app)/settings/chat/page");
    await expect(ChatPage()).rejects.toThrow("Redirected to /forbidden?reason=owner_only");
    expect(await requestChatTestAction(new FormData())).toMatchObject({
      ok: false,
      error: OWNER_ONLY_MESSAGE,
    });
    expect(await stopChatAction()).toMatchObject({ ok: false, error: OWNER_ONLY_MESSAGE });
    for (const spy of writes()) expect(spy).not.toHaveBeenCalled();
  });

  it("refuses every action of 設定 › 外部連携 and its pages", async () => {
    const { default: ListPage } = await import("@/app/(app)/settings/integrations/page");
    const { default: DetailPage } = await import("@/app/(app)/settings/integrations/[id]/page");
    const actions = await import("@/app/(app)/settings/integrations/actions");
    const forbidden = "Redirected to /forbidden?reason=owner_only";
    await expect(ListPage()).rejects.toThrow(forbidden);
    await expect(
      DetailPage({ params: Promise.resolve({ id: "x" }), searchParams: Promise.resolve({}) }),
    ).rejects.toThrow(forbidden);
    for (const result of [
      await actions.createIntegrationAction(new FormData()),
      await actions.updateIntegrationAction("x", new FormData()),
      await actions.setIntegrationActiveAction("x", true),
      await actions.issueIntegrationKeyAction("x"),
      await actions.revokeIntegrationKeyAction("x", "y"),
    ]) {
      expect(result).toMatchObject({ ok: false, error: OWNER_ONLY_MESSAGE });
    }
    for (const spy of writes()) expect(spy).not.toHaveBeenCalled();
  });

  it("is refused the 管理者-only close with its message", async () => {
    const result = await closeFiscalYearAction("fiscal-year-1", {
      lockedThrough: "2026-12-31",
      reason: "",
    });
    expect(result).toEqual({ ok: false, error: OWNER_ONLY_MESSAGE, fieldErrors: {} });
    expect(db.closeFiscalYearThrough).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("posts a 支出 (the repository is called as the actor)", async () => {
    db.postSimpleEntry.mockResolvedValue({ id: "entry-1", no: 7 });
    const result = await postSimpleEntryAction(expense);
    expect(result).toEqual({ ok: true, data: { id: "entry-1", no: 7 } });
    expect(db.postSimpleEntry).toHaveBeenCalledWith({}, expense, { actor: EMAIL });
  });
});

describe("an account that is not a user", () => {
  beforeEach(() => as({ state: "unregistered" }));

  it("is refused with the 未登録 message", async () => {
    const result = await postSimpleEntryAction(expense);
    expect(result).toMatchObject({ ok: false, error: UNREGISTERED_USER_MESSAGE });
    for (const spy of writes()) expect(spy).not.toHaveBeenCalled();
  });

  it("gets 403 for the exports of the books too", async () => {
    const response = await downloadExport(
      new Request("http://localhost/settings/export/download?kind=freee"),
    );
    expect(response.status).toBe(403);
    expect(await response.text()).toBe(UNREGISTERED_USER_MESSAGE);
  });
});

describe("the first user of a book without users", () => {
  beforeEach(() => as({ state: "first_owner" }));

  it("is registered as 管理者 by the first authorized write, then the write runs", async () => {
    db.registerFirstOwner.mockResolvedValue({ created: true, user: registered("owner") });
    db.postSimpleEntry.mockResolvedValue({ id: "entry-2", no: 1 });
    const result = await postSimpleEntryAction(expense);
    expect(result).toMatchObject({ ok: true });
    expect(db.registerFirstOwner).toHaveBeenCalledWith({}, EMAIL, { actor: EMAIL });
    expect(db.registerFirstOwner.mock.invocationCallOrder[0]).toBeLessThan(
      db.postSimpleEntry.mock.invocationCallOrder[0] ?? 0,
    );
  });

  it("is refused when someone else became the first user meanwhile", async () => {
    const { SettingsError } = await vi.importActual<typeof Db>("@niho-finance/db");
    db.registerFirstOwner.mockRejectedValue(new SettingsError(UNREGISTERED_USER_MESSAGE));
    const result = await postSimpleEntryAction(expense);
    expect(result).toMatchObject({ ok: false, error: UNREGISTERED_USER_MESSAGE });
    expect(db.postSimpleEntry).not.toHaveBeenCalled();
  });
});

describe("従業員 (employee)", () => {
  beforeEach(() =>
    as({ state: "registered", user: { ...employee(), employeeId: "own-employee" } }),
  );
  function employee() {
    const access = registered("employee");
    if (access.state !== "registered") throw new Error("fixture");
    return access.user;
  }
  it("denies accounting writes and downloads", async () => {
    for (const result of [
      await postSimpleEntryAction(expense),
      await saveCompanyAction(null, new FormData()),
      await submitExpenseClaimAction({ claimantId: "other-user", amount: "100" }),
      await createUserAction({ email: "other@example.com" }),
    ])
      expect(result).toMatchObject({ ok: false });
    expect(
      (await downloadExport(new Request("http://localhost/settings/export/download?kind=backup")))
        .status,
    ).toBe(403);
    for (const spy of writes()) expect(spy).not.toHaveBeenCalled();
  });
  it("only returns the employee ID of the signed-in user", async () => {
    const { selfServiceEmployeeId, proxyDecision, toCurrentUser } = await import("@/lib/authz");
    expect(await selfServiceEmployeeId("own-employee")).toBe("own-employee");
    await expect(selfServiceEmployeeId("other-employee")).rejects.toMatchObject({
      reason: "employee",
    });
    const user = toCurrentUser(EMAIL, { state: "registered", user: employee() });
    expect(proxyDecision({ pathname: "/books", serverAction: false }, user)).toMatchObject({
      kind: "forbidden_page",
      reason: "employee",
    });
    expect(proxyDecision({ pathname: "/me/profile", serverAction: false }, user)).toEqual({
      kind: "next",
    });
  });
});

it("閲覧 can post a comment through the dedicated route but cannot resolve one", async () => {
  as(registered("viewer"));
  db.postBookComment.mockResolvedValue("thread-1");
  const { POST: post } = await import("../app/api/comments/route");
  const { POST: resolve } = await import("../app/api/comments/resolve/route");
  const values = {
    subject: { target: "entry", targetId: "entry-1" },
    threadId: "thread-1",
    body: "確認しました",
  };
  const request = (path: string) =>
    new Request(`http://localhost${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(values),
    });
  expect((await post(request("/api/comments"))).status).toBe(200);
  expect(db.postBookComment).toHaveBeenCalledWith(expect.anything(), "user-1", values);
  expect((await resolve(request("/api/comments/resolve"))).status).toBe(403);
  expect(db.resolveBookComment).not.toHaveBeenCalled();
});

it("refuses the accounting layout and the payroll loader for a staff user", async () => {
  db.resolveUserAccess.mockResolvedValue(registered("employee"));
  const { default: AppLayout } = await import("../app/(app)/layout");
  const { default: PayrollHistoryPage } = await import("../app/(app)/payroll/history/page");
  await expect(AppLayout({ children: null })).rejects.toThrow("reason=employee");
  await expect(PayrollHistoryPage()).rejects.toThrow("reason=employee");
  expect(db.registerFirstOwner).not.toHaveBeenCalled();
});

it("給与機能がオフなら導入前の給与を開けず、確認も拒む", async () => {
  as(registered("owner"));
  const client = await import("@niho-finance/db");
  const mock = vi
    .spyOn(client, "getPrismaClient")
    .mockReturnValue({ company: db.company } as unknown as Db.PrismaClient);
  db.company.findFirst.mockResolvedValue({ payrollEnabled: false });
  const features = vi
    .spyOn(client, "getCompanyFeatures")
    .mockResolvedValue({ payroll: false } as Awaited<ReturnType<typeof Db.getCompanyFeatures>>);
  const { default: prior } = await import("../app/(app)/payroll/settings/prior-pay/page");
  const { previewPriorAction } = await import("../app/(app)/payroll/settings/prior-pay/actions");
  await expect(prior({ searchParams: Promise.resolve({}) })).rejects.toThrow("/settings/features");
  const manual = new FormData();
  manual.set("manual", "1");
  expect(await previewPriorAction(manual, { employeeId: "person", cells: {} })).toMatchObject({
    ok: false,
    error: "給与の設定を確認してください",
  });
  db.company.findFirst.mockReset();
  features.mockRestore();
  mock.mockRestore();
});

it("顧客の操作は顧客を扱う権限で判定する", async () => {
  const { authorizeAction } = await import("@/lib/authz");
  const employee = registered("employee");
  if (employee.state !== "registered") throw new Error();
  as(employee);
  expect(await authorizeAction("customers")).toMatchObject({
    ok: false,
    error: "顧客を扱う権限がありません。管理者に確認してください",
  });
  as({ ...employee, user: { ...employee.user, customerAccess: true } });
  expect(await authorizeAction("customers")).toBeNull();
  expect(await authorizeAction("dealProfit")).toMatchObject({
    ok: false,
    error: "案件の収支を扱う権限がありません。管理者に確認してください",
  });
  as({ ...employee, user: { ...employee.user, customerAccess: true }, payrollOnly: true });
  expect(await authorizeAction("customers")).toMatchObject({ ok: false });
});

it("denies payroll and backup before reading input for an accountant without access", async () => {
  as(registered("accountant"));
  const { default: history } = await import("../app/(app)/payroll/history/page");
  const { previewAttendanceAction } =
    await import("../app/(app)/payroll/runs/new/attendance-actions");
  const { GET: csv } = await import("../app/(app)/payroll/runs/[id]/csv/route");
  const { createTransferBatchAction } = await import("../app/(app)/payables/transfers/actions");
  const error = "給与を扱う権限がありません。管理者に確認してください";
  await expect(history()).rejects.toThrow("reason=payroll");
  const { default: prior } = await import("../app/(app)/payroll/settings/prior-pay/page");
  const { previewPriorAction, savePriorAction, deletePriorAction } =
    await import("../app/(app)/payroll/settings/prior-pay/actions");
  await expect(prior({ searchParams: Promise.resolve({}) })).rejects.toThrow("reason=payroll");
  expect(await previewPriorAction(new FormData(), null)).toMatchObject({ ok: false, error });
  expect(await savePriorAction(new FormData(), null, "")).toMatchObject({ ok: false, error });
  expect(await deletePriorAction(null)).toMatchObject({ ok: false, error });
  const { default: employee } = await import("../app/(app)/payroll/employees/[id]/page");
  await expect(employee({ params: Promise.resolve({ id: "person" }) })).rejects.toThrow(
    "reason=payroll",
  );
  expect(await previewAttendanceAction("", new FormData(), null)).toMatchObject({
    ok: false,
    error,
  });
  expect(
    await createTransferBatchAction({ kind: "payroll" } as Parameters<
      typeof createTransferBatchAction
    >[0]),
  ).toMatchObject({ ok: false, error });
  const request = new Request("http://localhost/settings/export/download?kind=backup");
  expect((await downloadExport(request)).status).toBe(403);
  expect((await csv(request, { params: Promise.resolve({ id: "run" }) })).status).toBe(403);
  expect(db.recordExport).not.toHaveBeenCalled();
});

it("給与を扱えても、顧客を扱わない経理には控えを渡さない", async () => {
  const access = registered("accountant");
  if (access.state !== "registered") throw new Error("fixture");
  access.user.payrollAccess = true;
  as(access);
  db.featureBackupDenial.mockResolvedValue("全データの控えには顧客を扱う権限が必要です");
  const response = await downloadExport(
    new Request("http://localhost/settings/export/download?kind=backup"),
  );
  expect(response.status).toBe(403);
  expect(await response.text()).toBe("全データの控えには顧客を扱う権限が必要です");
  expect(db.recordExport).not.toHaveBeenCalled();
});

it("受注・粗利の操作は管理者か顧客を扱う経理に限る", async () => {
  const { authorizeAction } = await import("@/lib/authz");
  for (const role of ["owner", "accountant", "employee", "viewer"] as const) {
    const access = registered(role);
    if (access.state !== "registered") throw new Error();
    for (const customerAccess of [true, false]) {
      as({ ...access, user: { ...access.user, customerAccess } });
      expect((await authorizeAction("hours")) === null).toBe(
        role === "owner" || (role === "accountant" && customerAccess),
      );
      expect((await authorizeAction("hourRate")) === null).toBe(
        role === "owner" || (role === "accountant" && customerAccess && access.user.payrollAccess),
      );
      if (role === "accountant" && customerAccess) {
        as({ ...access, user: { ...access.user, customerAccess: true, payrollAccess: true } });
        expect(await authorizeAction("hourRate")).toBeNull();
      }
      const denied = await authorizeAction("dealProfit");
      expect(denied === null).toBe(role === "owner" || (role === "accountant" && customerAccess));
    }
  }
});
