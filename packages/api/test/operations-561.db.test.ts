// Requires features: books expenses payroll
import type { CalendarDate } from "@niho-finance/ledger";
import { afterAll, assert, describe, expect, it, vi } from "vitest";
import {
  cancelPayable,
  cancelPayablePayment,
  voidJournalEntryInTransaction,
  closeAttendance,
  payExpenseClaims,
  transitionExpenseReport,
  createEmployee,
  confirmBonusRun,
  confirmPayrollRun,
  createIntegration,
  issueIntegrationKey,
  loadPayrollDraft,
  loadBonusDraft,
  previewBonusRun,
  previewPayrollRun,
  previewAttendanceClosing,
  getWorkSettings,
  saveWorkSettings,
  newId,
  postJournalEntryInTransaction,
  createWallet,
  linkDocument,
  payPayable,
  registerDocument,
  type Tx,
} from "@niho-finance/db";
import { getEvidenceStorages } from "@niho-finance/storage";
import { hasTestDatabase } from "../../db/test/support/database";
import { testPrisma } from "../../db/test/support/prisma";
import { createFiscalYear, seededRefs } from "../../db/test/support/refs";
import { newIntegration, setExternalApi, testApi } from "./support/api";
import { OPERATION_GROUPS } from "../src/operations";

const scopes = [
  "documents:read",
  "documents:write",
  "payables:read",
  "payables:write",
  "attendance:read",
  "attendance:write",
  "expenses:read",
  "partners:write",
  "entries:read",
];
const privateValues = [
  "架空の住所",
  "架空の口座番号",
  "架空の個人番号",
  "private@example.test",
  "1990-01-01",
];
function checkPrivacy(value: unknown) {
  for (const secret of privateValues) expect(JSON.stringify(value)).not.toContain(secret);
}

async function scenario(
  test: (
    tx: Tx,
    api: ReturnType<typeof testApi>,
    keys: { id: string; limited: string; payroll: string; empty: string },
  ) => Promise<void>,
  now = new Date(),
) {
  const rollback = new Error("rollback");
  await expect(
    testPrisma().$transaction(
      async (tx) => {
        await tx.company.updateMany({
          data: {
            externalApiEnabled: true,
            attendanceEnabled: true,
            payrollEnabled: true,
            expenseRequestsEnabled: true,
            payablesEnabled: true,
          },
        });
        async function integration(name: string, scopes: string[]) {
          const id = await createIntegration(tx, { name, scopes }, { actor: "system" });
          return { id, key: await issueIntegrationKey(tx, id, { actor: "system" }) };
        }
        const { id, key: limited } = await integration("架空の機器", scopes);
        const { key: payroll } = await integration("架空の給与連携", [...scopes, "payroll:read"]);
        const { key: empty } = await integration("架空の閲覧先", ["settings:read"]);
        const api = testApi(tx, () => now);
        api.useKey(limited);
        await test(tx, api, { id, limited, payroll, empty });
        checkPrivacy(api.records);
        throw rollback;
      },
      { timeout: 60000 },
    ),
  ).rejects.toBe(rollback);
}
const file = {
  fileName: "invoice.pdf",
  mime: "application/pdf",
  kind: "invoice_in",
  content: Buffer.from("%PDF-1.4\n%%EOF\n").toString("base64"),
  externalId: "D-1",
};
const employee = {
  name: "架空の従業員",
  kind: "employee" as const,
  birthDate: new Date(privateValues[4]!),
  basePay: 300000n,
  socialInsured: false,
  employmentInsured: false,
  taxColumn: "kou" as const,
};

async function payrollEntry(tx: Tx, date: CalendarDate) {
  const refs = await seededRefs(tx);
  const actor = "system";
  return postJournalEntryInTransaction(
    tx,
    {
      kind: "normal",
      entryDate: date,
      description: "架空の給与",
      sourceKind: "payroll",
      sourceId: newId(),
      lines: [
        {
          side: "debit",
          accountId: refs.account("2100"),
          amount: 500n,
          taxCategoryCode: "na",
          taxAmount: 0n,
        },
        {
          side: "credit",
          accountId: refs.account("2110"),
          amount: 500n,
          taxCategoryCode: "na",
          taxAmount: 0n,
        },
      ],
    },
    { actor },
  );
}

async function payableFixture(tx: Tx, api: ReturnType<typeof testApi>, year: 2367 | 2368) {
  await createFiscalYear(tx, {
    no: year + 3245,
    startDate: `${year}-04-01`,
    endDate: `${year + 1}-03-31`,
  });
  const wallet = await createWallet(
    tx,
    { name: "架空の銀行" + year, kind: "bank" },
    { actor: "system" },
  );
  const partner = await api.call("POST", "/partners", {
    body: { kind: "vendor", name: "架空商店" + year },
  });
  const { document } = await registerDocument(
    tx,
    {
      kind: "invoice_in",
      storageKey: "documents/" + year + "/06/" + newId() + ".pdf",
      sha256: year.toString().repeat(16),
      mime: "application/pdf",
      byteSize: 12,
      source: "upload",
    },
    { actor: "system" },
  );
  const bill = await api.call("POST", "/payables", {
    body: {
      documentId: document.id,
      partnerId: partner.body.id,
      invoiceDate: `${year}-06-01`,
      accountCode: "5100",
      taxCategoryCode: "purchase_10",
      amount: 11000,
    },
  });
  expect(bill.status).toBe(201);
  return {
    id: document.id,
    payment: { paidOn: `${year}-06-02`, walletId: wallet.id, amount: 11000 },
  };
}

describe.skipIf(!hasTestDatabase)("API 第 2 段", () => {
  it("各操作で権限と機能を本文より先に検査する", () =>
    scenario(async (tx, api, { empty, payroll }) => {
      const groups = OPERATION_GROUPS.filter((group) =>
        ["documents", "payables", "attendance", "expenses", "payroll"].includes(group.resource),
      );
      for (const op of groups.flatMap((group) => group.operations)) {
        const path = op.path.replace("{id}", "missing");
        const request = { body: op.method === "GET" ? undefined : "{" };
        expect(
          (await api.call(op.method, path, { ...request, key: empty })).body.code,
          op.name,
        ).toBe("insufficient_scope");
        if (op.feature) {
          const column = op.feature + "Enabled";
          await tx.company.updateMany({ data: { [column]: false } });
          expect(
            (await api.call(op.method, path, { ...request, key: payroll })).body.code,
            op.name,
          ).toBe("feature_disabled");
          await tx.company.updateMany({ data: { [column]: true } });
        }
      }
    }));
  afterAll(() => setExternalApi(testPrisma(), false));
  it("同じキーの同時送信は先方の番号が確定しても同じ成功応答になる", async () => {
    const db = testPrisma();
    await setExternalApi(db, true);
    const { key } = await newIntegration(db, "架空の同時送信", ["documents:write"]);
    const api = testApi(db);
    const once = newId();
    const body = {
      ...file,
      content: Buffer.from("%PDF-1.4\n%" + once + "\n%%EOF\n").toString("base64"),
    };
    const write = vi.spyOn(getEvidenceStorages().kept, "write").mockResolvedValue(undefined);
    try {
      const send = () => api.call("POST", "/documents", { key, once, body });
      const answers = await Promise.all([send(), send()]);
      expect(answers.map((answer) => answer.status)).toEqual([201, 201]);
      expect(answers[0].body).toEqual(answers[1].body);
      expect(answers[0].body).toMatchObject({ duplicate: false });
      expect(
        answers.filter((answer) => answer.headers.get("Idempotency-Replayed") === "true"),
      ).toHaveLength(1);
    } finally {
      write.mockRestore();
    }
  });
  it("同じファイルには同じ番号か番号なしで再送でき、別の番号は断る", () =>
    scenario(async (tx, api) => {
      const write = vi.spyOn(getEvidenceStorages().kept, "write").mockResolvedValue(undefined);
      try {
        const first = await api.call("POST", "/documents", { body: file });
        expect(first.status).toBe(201);
        const id = first.body.id;
        for (const externalId of [file.externalId, undefined]) {
          const again = await api.call("POST", "/documents", { body: { ...file, externalId } });
          expect(again.body).toEqual({ id, duplicate: true });
        }
        const other = await api.call("POST", "/documents", {
          body: { ...file, externalId: "D-2" },
        });
        expect(other.status).toBe(409);
        expect(other.body).toMatchObject({ code: "duplicate_external_id", existingId: id });
        expect((await api.call("GET", "/documents/" + id)).body.externalId).toBe("D-1");
        expect(write).toHaveBeenCalledTimes(1);
        const differentFile = {
          ...file,
          content: Buffer.from("%PDF-1.4\n%2\n%%EOF\n").toString("base64"),
        };
        const taken = await api.call("POST", "/documents", { body: differentFile });
        expect(taken.status).toBe(409);
        expect(taken.body).toMatchObject({ code: "duplicate_external_id", existingId: id });
      } finally {
        write.mockRestore();
      }
    }));
  it("給与の仕訳が紐づいた支払予定は内訳を伏せ、支払を断る", () =>
    scenario(async (tx, api, { payroll }) => {
      const { id, payment } = await payableFixture(tx, api, 2367);
      const entry = await payrollEntry(tx, "2367-06-01");
      await linkDocument(
        tx,
        { documentId: id, kind: "journal_entry", id: entry.id },
        { actor: "system" },
      );
      const path = "/payables/" + id;
      const hidden = (await api.call("GET", path)).body;
      expect(hidden).toEqual({
        invoiceDate: "2367-06-01",
        no: expect.any(Number) as number,
        status: "partial",
        restricted: true,
      });
      expect((await api.call("GET", "/payables?from=2367-06-01&to=2367-06-01")).body.items).toEqual(
        [hidden],
      );
      expect((await api.call("GET", path, { key: payroll })).body).toMatchObject({
        restricted: false,
        paid: 500,
        remaining: 10500,
      });
      expect(
        (await api.call("POST", path + "/payments", { body: { ...payment, amount: 10500 } }))
          .status,
      ).toBe(422);
      const start = (await api.call("GET", "/changes/latest")).body.next;
      await payPayable(
        tx,
        id,
        { paidOn: payment.paidOn, walletId: payment.walletId, amount: 10500n },
        { actor: "system" },
      );
      const paid = (key?: string) =>
        api
          .call("GET", "/changes?after=" + start, key ? { key } : {})
          .then(({ body }) => (body as unknown as { data: { name: string }[] }).data)
          .then((data) => data.filter(({ name }) => name === "payable.paid"));
      expect(await paid()).toEqual([]);
      expect(await paid(payroll)).toMatchObject([{ entityId: id }]);
    }));
  it("支払予定の更新時刻に支払の紐づけ・登録・支払取消・計上取消を含める", () =>
    scenario(async (tx, api) => {
      const { id, payment } = await payableFixture(tx, api, 2368);
      const path = "/payables?from=2368-06-01&to=2368-06-01&updatedFrom=";
      const since = async (at: Date) => (await api.call("GET", path + at.toISOString())).body.items;
      const old = new Date("2000-01-01");
      const resetDocument = () => tx.document.update({ where: { id }, data: { updatedAt: old } });
      const doc = await resetDocument();
      const journal = (id: string) => tx.journalEntry.findUniqueOrThrow({ where: { id } });
      const registered = await journal(doc.payableEntryId!);
      expect(await since(registered.postedAt)).toMatchObject([{ id, status: "unpaid" }]);
      const paid = await api.call("POST", "/payables/" + id + "/payments", { body: payment });
      expect(paid.status).toBe(201);
      const entryId = paid.body.id;
      const link = await tx.documentLink.findFirstOrThrow({
        where: { documentId: id, journalEntryId: entryId },
      });
      const posted = await journal(entryId);
      await resetDocument();
      const linkedAt = new Date("2100-01-01");
      await tx.documentLink.update({ where: { id: link.id }, data: { createdAt: linkedAt } });
      expect(await since(linkedAt)).toMatchObject([{ id, remaining: 0 }]);
      await tx.documentLink.update({ where: { id: link.id }, data: { createdAt: link.createdAt } });
      expect(await since(linkedAt)).toEqual([]);
      expect(await since(posted.postedAt)).toMatchObject([{ id, remaining: 0 }]);
      const options = { actor: "system" };
      await cancelPayablePayment(tx, id, { entryId, reason: "訂正" }, options);
      await resetDocument();
      expect(await since((await journal(entryId)).voidedAt!)).toMatchObject([
        { id, remaining: 11000 },
      ]);
      await cancelPayable(tx, id, { reason: "訂正" }, options);
      await resetDocument();
      expect(await since((await journal(registered.id)).voidedAt!)).toMatchObject([
        { id, status: "cancelled" },
      ]);
    }));
  it("証憑から支払までの再送・先方の番号・変化", () =>
    scenario(async (tx, api) => {
      await createFiscalYear(tx, { no: 5610, startDate: "2365-04-01", endDate: "2366-03-31" });
      const wallet = await createWallet(
        tx,
        { name: "架空の銀行", kind: "bank" },
        { actor: "system" },
      );
      const partner = await api.call("POST", "/partners", {
        body: { kind: "vendor", name: "架空商店", externalId: "P-1" },
      });
      expect(partner.status).toBe(201);
      const storage = getEvidenceStorages().kept;
      const files = new Map<string, Uint8Array<ArrayBuffer>>();
      const write = vi.spyOn(storage, "write").mockImplementation((key, bytes) => {
        files.set(key, Uint8Array.from(bytes));
        return Promise.resolve();
      });
      const read = vi
        .spyOn(storage, "read")
        .mockImplementation((key) => Promise.resolve(files.get(key)!));
      try {
        const send = async (path: string, body: unknown, once: string) => {
          const first = await api.call("POST", path, { body, once });
          expect(first.status).toBe(201);
          const replay = await api.call("POST", path, { body, once });
          expect(replay.body).toEqual(first.body);
          expect(replay.headers.get("Idempotency-Replayed")).toBe("true");
          return first.body.id;
        };
        const documentId = await send("/documents", file, "document");
        expect(
          (await api.call("POST", "/documents", { body: { ...file, externalId: undefined } })).body,
        ).toEqual({ id: documentId, duplicate: true });
        expect(write).toHaveBeenCalledTimes(1);
        expect((await api.call("GET", "/documents/" + documentId + "/file")).body).toEqual({
          fileName: file.fileName,
          mime: file.mime,
          content: file.content,
        });
        expect((await api.call("GET", "/documents?externalId=D-1")).body.items).toMatchObject([
          { id: documentId },
        ]);
        expect((await api.call("GET", "/documents/" + documentId)).body).toMatchObject({
          id: documentId,
          externalId: "D-1",
        });
        const bill = {
          documentId,
          partnerExternalId: "P-1",
          externalId: "B-1",
          invoiceDate: "2365-06-01",
          accountCode: "5100",
          taxCategoryCode: "purchase_10",
          amount: 11000,
        };
        const before = (await api.call("GET", "/changes/latest")).body.next;
        const id = await send("/payables", bill, "bill");
        const registered = await api.call("GET", "/changes?after=" + before);
        expect(registered.body).toMatchObject({
          data: [
            { name: "entry.posted" },
            { name: "payable.registered", entityId: id, externalId: "B-1" },
          ],
        });
        const start = (await api.call("GET", "/changes/latest")).body.next;
        expect((await api.call("POST", "/payables", { body: bill })).body).toMatchObject({
          code: "duplicate_external_id",
          existingId: id,
        });
        const path = "/payables/" + id + "/payments";
        const payment = { paidOn: "2365-06-02", walletId: wallet.id, amount: 11000 };
        expect(
          (await api.call("POST", path, { body: { ...payment, walletTransactionId: "x" } })).status,
        ).toBe(400);
        await send(path, payment, "payment");
        expect(
          (await api.call("GET", "/payables?externalId=B-1&status=paid")).body.items,
        ).toMatchObject([{ id, remaining: 0 }]);
        expect((await api.call("GET", "/payables/" + id)).body).toMatchObject({
          id,
          status: "paid",
          payments: [{ amount: 11000 }],
        });
        const page = await api.call("GET", "/changes?after=" + before + "&limit=3");
        expect(page.body).toMatchObject({
          data: [
            { name: "entry.posted" },
            { name: "payable.registered" },
            { name: "entry.posted" },
          ],
          hasMore: true,
        });
        const changes = await api.call("GET", "/changes?after=" + start);
        expect(changes.body).toMatchObject({
          data: [{ name: "entry.posted" }, { name: "payable.paid", entityId: id }],
        });
      } finally {
        write.mockRestore();
        read.mockRestore();
      }
    }));
  it("機器の打刻と締めの検査", () =>
    scenario(async (tx, api, { id }) => {
      const owner = await tx.user.findUniqueOrThrow({ where: { email: "owner@example.com" } });
      await saveWorkSettings(
        tx,
        {
          ...(await getWorkSettings(tx, owner)),
          wageClosingDay: 31,
          weekdays: [1, 2, 3, 4, 5],
          legalHoliday: 0,
          publicHolidaysOff: false,
        },
        owner,
      );
      const employeeId = newId();
      await tx.employee.create({
        data: { ...employee, id: employeeId, hiredOn: new Date("2026-11-30") },
      });
      const retired = await tx.employee.create({
        data: { ...employee, id: newId(), leftOn: new Date("2026-11-29") },
      });
      const inactive = await tx.employee.create({
        data: { ...employee, id: newId(), kind: "officer" },
      });
      const post = (
        kind: string,
        punchedAt: string,
        externalId: string,
        employeeIdOverride = employeeId,
        once?: string,
      ) =>
        api.call("POST", "/attendance/punches", {
          body: { employeeId: employeeIdOverride, kind, punchedAt, externalId },
          once,
        });
      for (const [at, person] of [
        ["2026-12-01T00:02:00Z", employeeId],
        ["2026-11-27T00:00:00Z", employeeId],
        ["2026-11-30T00:00:00Z", retired.id],
        ["2026-11-30T00:00:00Z", inactive.id],
      ] as const)
        expect((await post("clock_in", at, newId(), person)).status).toBe(422);
      expect((await post("clock_out", "2026-11-30T00:00:00Z", "bad")).status).toBe(422);
      const clock = () => post("clock_in", "2026-11-30T00:00:00Z", "C-1", employeeId, "once");
      const first = await clock();
      expect(first.status).toBe(201);
      expect((await clock()).body).toEqual(first.body);
      expect((await post("clock_in", "2026-11-30T00:00:00Z", "C-1")).body).toMatchObject({
        existingId: first.body.id,
        code: "duplicate_external_id",
      });
      for (const [kind, hour] of [
        ["break_start", "03"],
        ["break_end", "04"],
        ["clock_out", "09"],
      ])
        expect((await post(kind!, "2026-11-30T" + hour + ":00:00Z", kind!)).status).toBe(201);
      expect(
        await tx.attendancePunch.findUniqueOrThrow({ where: { id: first.body.id } }),
      ).toMatchObject({
        createdBy: null,
        integrationId: id,
        receivedAt: new Date("2026-12-01T00:00:00Z"),
      });
      expect(await tx.attendanceDay.findFirstOrThrow({ where: { employeeId } })).toMatchObject({
        updatedBy: null,
        integrationId: id,
      });
      const start = (await api.call("GET", "/changes/latest")).body.next;
      const month = "2026-11";
      const rows = (await previewAttendanceClosing(tx, { month, actor: owner, employeeId }))
        .employees;
      await closeAttendance(tx, { month, employees: rows }, owner);
      expect((await api.call("GET", "/changes?after=" + start)).body).toMatchObject({
        data: [{ name: "attendance.closed", entityId: month, relatedId: null }],
      });
      const monthly = await api.call("GET", "/attendance/monthly?month=" + month);
      expect(monthly.body.items).toContainEqual(
        expect.objectContaining({ employeeId, closed: true, attendedDays: 1, workedMinutes: 480 }),
      );
      const employees = await api.call("GET", "/employees");
      expect(employees.body.items).toContainEqual(
        expect.objectContaining({ id: employeeId, recordsAttendance: true }),
      );
      checkPrivacy([employees.body, monthly.body]);
      expect((await post("clock_out", "2026-11-30T09:00:00Z", "closed")).status).toBe(422);
      expect((await post("clock_in", "2026-12-01T00:00:00Z", "new")).status).toBe(201);
      expect((await post("clock_in", "2026-11-30T23:00:00Z", "late")).status).toBe(422);
    }, new Date("2026-12-01T00:00:00Z")));
  it("下書きと個人情報を除き、給与の権限を検査する", () =>
    scenario(async (tx, api, { payroll }) => {
      const person = await tx.employee.create({ data: { ...employee, id: newId() } });
      const claimant = await tx.user.create({
        data: {
          id: newId(),
          email: privateValues[3]!,
          name: person.name,
          role: "employee",
          employeeId: person.id,
        },
      });
      await tx.employeeProfile.create({
        data: {
          employeeId: person.id,
          employmentType: "regular",
          checklist: [],
          addressEncrypted: privateValues[0],
          bankEncrypted: privateValues[1],
          detailsEncrypted: privateValues[2],
        },
      });
      const owner = await tx.user.findUniqueOrThrow({ where: { email: "owner@example.com" } });
      const item = await tx.expenseItem.findFirstOrThrow({
        where: { isActive: true, transportDefault: true },
      });
      const request = {
        claimantId: claimant.id,
        createdBy: claimant.email,
        title: "架空の申請",
        history: [],
        lines: [
          {
            itemId: item.id,
            itemName: item.name,
            spentOn: "2026-12-01",
            description: "備品",
            amount: "500",
          },
        ],
      };
      const draft = await tx.expenseReport.create({ data: { ...request, id: newId() } });
      const removed = await tx.expenseReport.create({
        data: { ...request, id: newId(), status: "void", history: [{ action: "下書きを削除" }] },
      });
      expect((await api.call("GET", "/expenses/" + removed.id)).status).toBe(404);
      const report = await tx.expenseReport.create({
        data: {
          ...request,
          id: newId(),
          status: "pending",
          approverId: owner.id,
          segmentId: (await seededRefs(tx)).segment("corporate"),
        },
      });
      expect((await api.call("GET", "/expenses/" + draft.id)).status).toBe(404);
      const list = await api.call("GET", "/expenses");
      expect(list.body.items).not.toContainEqual(expect.objectContaining({ id: draft.id }));
      expect(list.body.items).not.toContainEqual(expect.objectContaining({ id: removed.id }));
      const detail = await api.call("GET", "/expenses/" + report.id);
      expect(detail.body).toMatchObject({
        claimantName: person.name,
        total: 500,
        lines: [{ amount: 500, itemName: item.name }],
      });
      checkPrivacy([list.body, detail.body, (await api.call("GET", "/employees")).body]);
      await transitionExpenseReport(tx, report.id, "approve", "", owner);
      const claim = await tx.expenseClaim.findFirstOrThrow({ where: { reportId: report.id } });
      const wallet = await createWallet(
        tx,
        { kind: "bank", name: "架空の精算銀行" },
        { actor: owner.email },
      );
      const beforePayment = new Date();
      await payExpenseClaims(
        tx,
        {
          claimantId: claimant.id,
          claimIds: [claim.id],
          paidOn: "2026-12-02",
          walletId: wallet.id,
        },
        { actor: owner.email },
      );
      const changed = await api.call(
        "GET",
        "/expenses?status=paid&updatedFrom=" + beforePayment.toISOString(),
      );
      expect(changed.body.items).toContainEqual(expect.objectContaining({ id: report.id }));
      const paid = await api.call("GET", "/expenses/" + report.id);
      expect(paid.body).toMatchObject({
        status: "paid",
        lines: [
          {
            entryId: claim.journalEntryId,
            taxCategoryCode: claim.taxCategoryCode,
            paidOn: "2026-12-02",
          },
        ],
      });
      checkPrivacy(paid.body);
      expect((await api.call("GET", "/payroll")).status).toBe(403);
      expect((await api.call("GET", "/payroll", { key: payroll })).status).toBe(200);
    }));
  it("月給と賞与の確定額だけを返す", () =>
    scenario(async (tx, api, { payroll }) => {
      await tx.employee.updateMany({ data: { isActive: false } });
      const actor = "system";
      const { employee: person } = await createEmployee(
        tx,
        {
          name: "架空の受給者",
          kind: "employee",
          birthDate: "1990-01-01",
          basePay: 280000n,
          commuteAllowance: 10000n,
          socialInsured: true,
          insuredFrom: "2026-12-01",
          healthSmr: 260000n,
          pensionSmr: 260000n,
          employmentInsured: true,
          taxColumn: "kou",
          dependents: 1,
          residentTax: 10000n,
        },
        { actor, today: "2026-12-01" },
      );
      const start = (await api.call("GET", "/changes/latest")).body.next;
      const month = "2026-12";
      const draft = await loadBonusDraft(tx, month);
      const bonus = {
        ...draft.input,
        paymentDate: "2026-12-10",
        title: "冬季賞与",
        payFromWalletId: null,
        withholdingSpecialDue: false,
        items: draft.input.items.map((item) => ({ ...item, bonus: 500000n })),
      };
      const shown = await previewBonusRun(tx, bonus);
      const b = await confirmBonusRun(
        tx,
        { ...bonus, tableIds: shown.tableIds, expected: shown.expected },
        { actor },
      );
      const salary = {
        ...(await loadPayrollDraft(tx, month)).input,
        paymentDate: "2026-12-25",
        payFromWalletId: null,
        withholdingSpecialDue: false,
        residentTaxSpecialDue: false,
      };
      const preview = await previewPayrollRun(tx, salary);
      assert(preview.kind === "complete");
      const s = await confirmPayrollRun(
        tx,
        { ...salary, tableIds: preview.tableIds, expected: preview.expected },
        { actor },
      );
      const integrationId = await createIntegration(
        tx,
        { name: "架空の名簿", scopes: ["employees:write"] },
        { actor },
      );
      const key = await issueIntegrationKey(tx, integrationId, { actor });
      const retirement = await api.call("PATCH", "/employees/" + person.id, {
        key,
        body: { hiredOn: "2026-01-01", leftOn: "2026-11-30" },
      });
      expect(retirement.status).toBe(422);
      expect(retirement.body.errors).toContainEqual(expect.objectContaining({ field: "leftOn" }));
      const protectedChanges = await api.call("GET", "/changes?after=" + start, { key: payroll });
      const notices = (protectedChanges.body as unknown as { data: unknown[] }).data;
      for (const run of [b, s])
        expect(notices).toContainEqual(
          expect.objectContaining({ name: "payroll.confirmed", entityId: run.id }),
        );
      expect(JSON.stringify((await api.call("GET", "/changes?after=" + start)).body)).not.toContain(
        "payroll.confirmed",
      );
      const list = await api.call("GET", "/payroll", { key: payroll });
      for (const run of [s, b]) {
        const path = "/payroll/" + run.id;
        expect((await api.call("GET", path)).status).toBe(403);
        const detail = await api.call("GET", path, { key: payroll });
        expect(detail.body).toMatchObject({
          id: run.id,
          employees: [
            {
              employeeId: person.id,
              name: person.name,
              netPay: Number(run.items[0]!.result.netPay),
            },
          ],
        });
        expect(list.body.items).toContainEqual(detail.body);
        checkPrivacy(detail.body);
        expect(JSON.stringify(detail.body)).not.toMatch(
          /standardRemuneration|dependents|previousMonth|yearEnd|coverage/,
        );
      }
    }));
  it("給与の取引に結びついた証憑を伏せ、仮置き中の原本を断る", () =>
    scenario(async (tx, api, { payroll }) => {
      await createFiscalYear(tx, { no: 5611, startDate: "2366-04-01", endDate: "2367-03-31" });
      const actor = "system";
      const entry = await payrollEntry(tx, "2366-06-01");
      const { document } = await registerDocument(
        tx,
        {
          kind: "receipt",
          storageKey: "documents/2366/06/" + newId() + ".pdf",
          sha256: "561a".repeat(16),
          mime: "application/pdf",
          byteSize: 12,
          source: "upload",
        },
        { actor },
      );
      await linkDocument(
        tx,
        { documentId: document.id, kind: "journal_entry", id: entry.id },
        { actor },
      );
      const path = "/documents/" + document.id;
      expect((await api.call("GET", path)).status).toBe(404);
      expect((await api.call("GET", path + "/file")).status).toBe(404);
      expect((await api.call("GET", "/documents")).body.items).not.toContainEqual(
        expect.objectContaining({ id: document.id }),
      );
      expect((await api.call("GET", path, { key: payroll })).status).toBe(200);
      const { reversal } = await voidJournalEntryInTransaction(tx, entry.id, {
        actor,
        reason: "訂正",
      });
      const wallet = await createWallet(tx, { name: "架空の振込口座", kind: "bank" }, { actor });
      const line = await tx.walletTransaction.create({
        data: {
          id: newId(),
          walletId: wallet.id,
          txnDate: new Date("2366-06-01"),
          amount: -500n,
          descriptionRaw: "架空の振込",
          externalId: newId(),
          status: "registered",
          journalEntryId: reversal.id,
        },
      });
      const write = vi.spyOn(getEvidenceStorages().kept, "write").mockResolvedValue(undefined);
      try {
        const upload = await api.call("POST", "/documents", { body: file });
        expect(upload.status).toBe(201);
        const id = upload.body.id;
        await linkDocument(
          tx,
          { documentId: id, kind: "wallet_transaction", id: line.id },
          { actor },
        );
        const url = "/documents/" + id;
        expect((await api.call("GET", url, { key: payroll })).status).toBe(200);
        expect((await api.call("GET", url)).status).toBe(404);
        expect((await api.call("GET", url + "/file")).status).toBe(404);
        expect((await api.call("GET", "/documents?externalId=D-1")).body.items).toEqual([]);
        expect((await api.call("POST", "/documents", { body: file })).status).toBe(404);
        expect(
          (
            await api.call("POST", "/payables", {
              body: {
                documentId: id,
                invoiceDate: "2366-06-01",
                partnerId: newId(),
                amount: 500,
                accountCode: "5100",
                taxCategoryCode: "purchase_10",
              },
            })
          ).status,
        ).toBe(404);
      } finally {
        write.mockRestore();
      }
      const staged = await registerDocument(
        tx,
        {
          kind: "receipt",
          storageKey: "documents/2366/06/" + newId() + ".jpg",
          sha256: "561b".repeat(16),
          mime: "image/jpeg",
          byteSize: 12,
          source: "camera",
        },
        { actor, staging: "staged" },
      );
      expect((await api.call("GET", "/documents/" + staged.document.id + "/file")).body.code).toBe(
        "conflict",
      );
    }));
});
