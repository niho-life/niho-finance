import { assert, describe, expect, it, vi } from "vitest";
import {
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
  registerDocument,
  type Tx,
} from "@niho-finance/db";
import { getEvidenceStorages } from "@niho-finance/storage";
import { hasTestDatabase } from "../../db/test/support/database";
import { testPrisma } from "../../db/test/support/prisma";
import { createFiscalYear, seededRefs } from "../../db/test/support/refs";
import { testApi } from "./support/api";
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
        expect((await api.call("POST", "/documents", { body: file })).body).toMatchObject({
          code: "duplicate_external_id",
          existingId: documentId,
        });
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
        data: { ...request, id: newId(), status: "pending", approverId: owner.id },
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
      const refs = await seededRefs(tx);
      const actor = "system";
      const entry = await postJournalEntryInTransaction(
        tx,
        {
          kind: "normal",
          entryDate: "2366-06-01",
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
      const { document } = await registerDocument(
        tx,
        {
          kind: "receipt",
          storageKey: "documents/2366/06/" + newId() + ".pdf",
          sha256: "a".repeat(64),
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
      const staged = await registerDocument(
        tx,
        {
          kind: "receipt",
          storageKey: "documents/2366/06/" + newId() + ".jpg",
          sha256: "b".repeat(64),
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
