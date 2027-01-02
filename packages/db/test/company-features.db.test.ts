// Requires features: books invoicing expenses attendance payroll
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  COMPANY_FEATURES,
  countOpenFeatureWork,
  createSegment,
  correctJournalEntry,
  deliverChatNotifications,
  getCompanyFeatures,
  loadEntryFormOptions,
  loadPayrollDraft,
  newId,
  postVoucherEntry,
  runRecurringInvoiceAutomation,
  saveLaborInsuranceSettings,
  setCompanyFeature,
  setSegmentActive,
} from "../src";
import { hasTestDatabase } from "./support/database";
import { testPrisma } from "./support/prisma";
import { seededRefs } from "./support/refs";

const actor = "owner@example.com";

describe.skipIf(!hasTestDatabase)("会社で使っている機能", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("3 人と 10 人の会社で表示を切り替え、過去の仕訳を保持する", async () => {
    const db = testPrisma();
    const refs = await seededRefs(db);
    const rollback = new Error("rollback test data");
    await expect(
      db.$transaction(async (tx) => {
        await tx.employee.updateMany({ data: { isActive: false } });
        const segments = await tx.segment.findMany({
          where: { code: { not: "corporate" }, isActive: true },
          select: { id: true },
        });
        for (const segment of segments) {
          await setSegmentActive(tx, { id: segment.id, isActive: false }, { actor });
        }
        expect(await getCompanyFeatures(tx)).toEqual({
          segments: false,
          customers: false,
          dealProfit: false,
          hours: false,
          invoicing: true,
          payables: true,
          expenseRequests: true,
          workflow: false,
          contracts: false,
          library: false,
          calendar: false,
          ai: false,
          preapproval: false,
          attendance: false,
          paidLeave: false,
          payroll: true,
          books: true,
          planning: true,
          monthlyAdjustments: false,
          externalApi: false,
          chatNotifications: false,
          employeeSelfService: false,
          yearEndSelfService: false,
          laborRegisters: false,
          annualLaborRenewal: false,
        });

        const people = (size: number, start = 0) =>
          Array.from({ length: size }, (_, index) => ({
            id: `company-features-person-${start + index}`,
            name: `架空 ${start + index}`,
            kind: start + index === 0 ? ("officer" as const) : ("employee" as const),
            birthDate: new Date("1990-01-01"),
            basePay: 0n,
            employmentInsured: false,
            socialInsured: false,
            taxColumn: "kou" as const,
          }));
        await tx.employee.createMany({ data: people(1) });
        await tx.user.update({
          where: { email: actor },
          data: { employeeId: "company-features-person-0" },
        });
        expect(await getCompanyFeatures(tx)).toMatchObject({
          yearEndSelfService: true,
          laborRegisters: false,
        });
        await tx.employee.createMany({ data: people(2, 1) });
        expect(
          (await loadEntryFormOptions(tx, { includeIds: [refs.segment("platform")] })).showSegments,
        ).toBe(false);
        expect(await getCompanyFeatures(tx)).toEqual({
          segments: false,
          customers: false,
          dealProfit: false,
          hours: false,
          invoicing: true,
          payables: true,
          expenseRequests: true,
          workflow: false,
          contracts: false,
          library: false,
          calendar: false,
          ai: false,
          preapproval: false,
          attendance: false,
          paidLeave: false,
          payroll: true,
          books: true,
          planning: true,
          monthlyAdjustments: false,
          externalApi: false,
          chatNotifications: false,
          employeeSelfService: true,
          yearEndSelfService: true,
          laborRegisters: true,
          annualLaborRenewal: false,
        });

        const book = (segmentId: string) =>
          postVoucherEntry(
            tx,
            {
              entryDate: "2026-12-10",
              kind: "normal",
              description: "架空の利用料",
              lines: [
                {
                  side: "debit",
                  accountId: refs.account("5320"),
                  amount: "1000",
                  taxCategoryCode: "purchase_10",
                  segmentId,
                },
                {
                  side: "credit",
                  accountId: refs.account("2110"),
                  amount: "1000",
                  taxCategoryCode: "na",
                  segmentId,
                },
              ],
            },
            { actor },
          );
        const before = await book(refs.segment("platform"));
        expect(before.lines.map((line) => line.segmentId)).toEqual([
          refs.segment("corporate"),
          refs.segment("corporate"),
        ]);
        const corrected = await correctJournalEntry(
          tx,
          before.id,
          {
            reason: "内訳を追加",
            replacement: {
              entryDate: "2026-12-10",
              kind: "normal",
              description: "架空の利用料",
              lines: [
                {
                  side: "debit",
                  accountId: refs.account("5320"),
                  amount: "1000",
                  taxCategoryCode: "purchase_10",
                  segmentId: "",
                },
                {
                  side: "credit",
                  accountId: refs.account("2110"),
                  amount: "1000",
                  taxCategoryCode: "na",
                  segmentId: "",
                },
                {
                  side: "debit",
                  accountId: refs.account("5330"),
                  amount: "100",
                  taxCategoryCode: "purchase_10",
                  segmentId: "",
                },
                {
                  side: "credit",
                  accountId: refs.account("2110"),
                  amount: "100",
                  taxCategoryCode: "na",
                  segmentId: "",
                },
              ],
            },
          },
          { actor },
        );
        expect(
          corrected.replacement.lines.every((line) => line.segmentId === refs.segment("corporate")),
        ).toBe(true);

        const added = await createSegment(tx, { name: "店舗", code: "store" }, { actor });
        expect((await loadEntryFormOptions(tx)).showSegments).toBe(true);
        const historical = await book(added.id);
        expect(historical.lines[0]?.segmentId).toBe(added.id);
        await setSegmentActive(tx, { id: added.id, isActive: false }, { actor });
        const changed = await correctJournalEntry(
          tx,
          historical.id,
          {
            reason: "金額と科目を訂正",
            replacement: {
              entryDate: "2026-12-10",
              kind: "normal",
              description: "架空の利用料",
              lines: [
                {
                  side: "debit",
                  accountId: refs.account("5330"),
                  amount: "2000",
                  taxCategoryCode: "purchase_10",
                  segmentId: added.id,
                },
                {
                  side: "credit",
                  accountId: refs.account("2110"),
                  amount: "2000",
                  taxCategoryCode: "na",
                  segmentId: added.id,
                },
              ],
            },
          },
          { actor },
        );
        expect(changed.replacement.lines.map((line) => line.segmentId)).toEqual([
          added.id,
          added.id,
        ]);
        await setSegmentActive(tx, { id: added.id, isActive: true }, { actor });
        expect(
          await tx.journalLine.count({
            where: { journalEntryId: before.id, segmentId: refs.segment("corporate") },
          }),
        ).toBe(2);

        await tx.employee.createMany({ data: people(7, 3) });
        await setCompanyFeature(tx, "preapproval", true, { actor });
        await saveLaborInsuranceSettings(
          tx,
          {
            laborInsuranceNumber: "00000000000000",
            employmentOfficeNumber: "",
            workersCompensationIndustry: "",
          },
          actor,
        );
        expect(await getCompanyFeatures(tx)).toEqual({
          segments: true,
          customers: false,
          dealProfit: false,
          hours: false,
          invoicing: true,
          payables: true,
          expenseRequests: true,
          workflow: false,
          contracts: false,
          library: false,
          calendar: false,
          ai: false,
          preapproval: true,
          attendance: false,
          paidLeave: false,
          payroll: true,
          books: true,
          planning: true,
          monthlyAdjustments: false,
          externalApi: false,
          chatNotifications: false,
          employeeSelfService: true,
          yearEndSelfService: true,
          laborRegisters: true,
          annualLaborRenewal: true,
        });
        throw rollback;
      }),
    ).rejects.toBe(rollback);
  });

  it("機能ごとに切り替え、変えたときだけ監査ログに残す", async () => {
    const db = testPrisma();
    vi.stubEnv("NIHO_FINANCE_API_ORIGIN", "https://api.example.invalid");
    const rollback = new Error("rollback test data");
    await expect(
      db.$transaction(async (tx) => {
        const logs = () => tx.auditLog.count({ where: { action: "company.feature" } });
        expect((await getCompanyFeatures(tx)).attendance).toBe(false);
        await setCompanyFeature(tx, "attendance", true, { actor });
        const before = await logs();
        const enabled = await getCompanyFeatures(tx);
        // この会社には取込済みの明細と開始残高がある。帳簿の切替は books-off.db.test.ts で検査する。
        const switches = COMPANY_FEATURES.filter(
          (feature) => !("requires" in feature) && feature.key !== "books",
        );
        for (const { key } of switches) {
          await setCompanyFeature(tx, key, false, { actor });
          await setCompanyFeature(tx, key, false, { actor });
          expect((await getCompanyFeatures(tx))[key]).toBe(false);
        }
        expect(await logs()).toBe(before + switches.filter(({ key }) => enabled[key]).length);
        const last = await tx.auditLog.findFirst({
          where: { action: "company.feature" },
          select: { entity: true, after: true },
        });
        expect(last).toMatchObject({ entity: "company" });
        expect(Object.keys(last!.after as object)).toHaveLength(1);
        for (const { key } of switches) {
          await setCompanyFeature(tx, key, true, { actor });
        }
        expect(await getCompanyFeatures(tx)).toMatchObject({
          customers: true,
          workflow: true,
          contracts: true,
          library: true,
          calendar: true,
          ai: true,
          dealProfit: false,
          hours: false,
          invoicing: true,
          attendance: true,
          payroll: true,
        });
        throw rollback;
      }),
    ).rejects.toBe(rollback);
  });

  it("切の定期請求とチャット通知は送信しない", async () => {
    const db = testPrisma();
    const rollback = new Error("rollback test data");
    await expect(
      db.$transaction(async (tx) => {
        await setCompanyFeature(tx, "invoicing", false, { actor });
        await setCompanyFeature(tx, "chatNotifications", false, { actor });
        const send = vi.fn(() => Promise.reject(new Error("機能が切の間に送信しました")));
        expect(await runRecurringInvoiceAutomation(tx, "2026-12-07", send)).toEqual({ failed: 0 });
        await deliverChatNotifications(tx, "https://example.invalid", send);
        expect(send).not.toHaveBeenCalled();
        throw rollback;
      }),
    ).rejects.toBe(rollback);
  });

  it("勤怠を使う間だけ設定の締め日を支給の初期値に使う", async () => {
    const rollback = new Error("rollback test data");
    await expect(
      testPrisma().$transaction(async (tx) => {
        const draft = async () => (await loadPayrollDraft(tx, "2027-01")).input;
        const before = await draft();
        await tx.payrollSettings.upsert({
          where: { id: 1 },
          create: { id: 1, wageClosingDay: 1 },
          update: { wageClosingDay: 1 },
        });
        await setCompanyFeature(tx, "attendance", true, { actor });
        const input = await draft();
        expect(input.wageCutoffDate).toBe(input.paymentDate === "2027-01-01" ? null : "2027-01-01");
        await setCompanyFeature(tx, "attendance", false, { actor });
        expect((await draft()).wageCutoffDate).toBe(before.wageCutoffDate);
        throw rollback;
      }),
    ).rejects.toBe(rollback);
  });

  it("事前申請は経費の申請がオンのときだけ使え、選択は残る", async () => {
    const db = testPrisma();
    const rollback = new Error("rollback test data");
    await expect(
      db.$transaction(async (tx) => {
        await setCompanyFeature(tx, "preapproval", true, { actor });
        await setCompanyFeature(tx, "expenseRequests", false, { actor });
        expect(await getCompanyFeatures(tx)).toMatchObject({
          expenseRequests: false,
          preapproval: false,
        });
        await setCompanyFeature(tx, "preapproval", false, { actor });
        await expect(setCompanyFeature(tx, "preapproval", true, { actor })).rejects.toThrow(
          "先に経費の申請をオンにしてください",
        );
        await setCompanyFeature(tx, "expenseRequests", true, { actor });
        await setCompanyFeature(tx, "preapproval", true, { actor });
        await setCompanyFeature(tx, "expenseRequests", false, { actor });
        await setCompanyFeature(tx, "expenseRequests", true, { actor });
        expect(await getCompanyFeatures(tx)).toMatchObject({ preapproval: true });
        const before = await countOpenFeatureWork(tx);
        expect(Object.keys(before).sort()).toEqual(COMPANY_FEATURES.map(({ key }) => key).sort());
        // A returned 事前申請 is hidden with 経費の申請 too: it counts for both.
        const claimant = await tx.user.create({
          data: { id: newId(), email: "claimant-features@example.com", role: "employee" },
        });
        await tx.preapprovalRequest.create({
          data: {
            id: newId(),
            claimantId: claimant.id,
            title: "架空の備品",
            purpose: "架空の目的",
            plannedOn: new Date("2026-12-20"),
            estimatedAmount: 10_000n,
            method: "invoice",
            status: "returned",
            history: [],
          },
        });
        expect(await countOpenFeatureWork(tx)).toEqual({
          ...before,
          expenseRequests: before.expenseRequests + 1,
          preapproval: before.preapproval + 1,
        });
        // 労働保険の届出 belongs to 給与 as its own rule key, not `payroll.`.
        for (const completedAt of [null, new Date()])
          await tx.calendarItem.create({
            data: {
              id: newId(),
              title: "架空の労働保険の届出",
              dueDate: new Date("2026-12-20"),
              kind: "filing",
              ruleKey: `labor-insurance.initial.fictional-${completedAt ? "done" : "open"}`,
              completedAt,
            },
          });
        expect((await countOpenFeatureWork(tx)).payroll).toBe(before.payroll + 1);
        throw rollback;
      }),
    ).rejects.toBe(rollback);
  });
});
