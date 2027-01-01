import { describe, expect, it } from "vitest";
import {
  createEmployee,
  loadLaborRenewal,
  saveLaborRenewal,
  previewLaborPayment,
  postLaborPayment,
  readLaborYear,
  newId,
  toDbDate,
  createSubAccount,
  postJournalEntryInTransaction,
  completeCalendarItem,
  loadInitialLaborFilings,
  reopenCalendarItem,
  saveLaborInsuranceSettings,
} from "../src";
import {
  LABOR_INSURANCE_FILING_PREFIX,
  RENEWAL_PREFIX,
  syncInitialLaborFilings,
} from "../src/labor-insurance";
import { backupTableSpecs, exportBackupSnapshot, readSnapshotTables } from "../src/backup";
import { lockSettings } from "../src/transaction";
import { hasTestDatabase } from "./support/database";
import { testPrisma } from "./support/prisma";

describe.skipIf(!hasTestDatabase)("初めて従業員を雇った場合の届出", () => {
  it("初回だけ期限を出し、労働保険番号の登録後は取り下げる", async () => {
    const db = testPrisma();
    const rollback = new Error("rollback test data");
    const actor = "owner@example.com";
    await expect(
      db.$transaction(
        async (tx) => {
          await tx.employee.updateMany({ data: { hiredOn: null } });
          await tx.calendarItem.deleteMany({
            where: { ruleKey: { startsWith: LABOR_INSURANCE_FILING_PREFIX } },
          });
          await tx.company.updateMany({
            data: { laborInsuranceNumber: null, employmentOfficeNumber: null },
          });
          const input = {
            birthDate: "1990-01-01",
            hiredOn: "2028-11-01",
            basePay: "200000",
            commuteAllowance: "0",
            socialInsured: false,
            employmentInsured: false,
            taxColumn: "kou",
            dependents: 0,
            residentTax: "0",
          };
          const filings = () =>
            tx.calendarItem.findMany({
              where: { ruleKey: { startsWith: LABOR_INSURANCE_FILING_PREFIX } },
              orderBy: { ruleKey: "asc" },
            });
          await createEmployee(tx, { ...input, name: "役員", kind: "officer" }, { actor });
          expect(await filings()).toHaveLength(0);
          const hired = await createEmployee(
            tx,
            { ...input, name: "従業員", kind: "employee", employmentInsured: true },
            { actor },
          );
          const initial = await filings();
          expect(initial.map((row) => row.dueDate.toISOString().slice(0, 10))).toEqual([
            "2028-11-11",
            "2028-11-11",
            "2028-12-21",
          ]);
          expect(await loadInitialLaborFilings(tx)).toMatchObject({
            laborWages: 1_000_000n,
            employmentWages: 1_000_000n,
            laborCount: 1,
            employmentCount: 1,
          });
          await tx.employee.update({
            where: { id: hired.employee.id },
            data: {
              payType: "daily",
              unitPay: 9600n,
              dailyWorkMinutes: 480,
              commuteDaily: true,
              commuteAllowance: 500n,
            },
          });
          // (200000 + 500 × 20) × 5 か月
          expect(await loadInitialLaborFilings(tx)).toMatchObject({
            laborWages: 1050000n,
            employmentWages: 1050000n,
          });
          await tx.employee.update({
            where: { id: hired.employee.id },
            data: {
              payType: "monthly",
              unitPay: null,
              dailyWorkMinutes: null,
              commuteDaily: false,
              commuteAllowance: 0n,
              employmentInsured: false,
            },
          });
          await syncInitialLaborFilings(tx, actor);
          expect((await filings())[0]?.completedAt).not.toBeNull();
          await tx.employee.update({
            where: { id: hired.employee.id },
            data: { employmentInsured: true },
          });
          await syncInitialLaborFilings(tx, actor);
          const restored = (await filings()).find((row) => row.ruleKey?.endsWith("employment"));
          expect(restored?.completedAt).toBeNull();
          await completeCalendarItem(tx, restored!.id, { actor });
          expect(
            (await loadInitialLaborFilings(tx))?.filings.find((row) => row.key === "employment")
              ?.completed,
          ).toBe(true);
          await syncInitialLaborFilings(tx, actor);
          expect(
            (await filings()).find((row) => row.id === restored!.id)?.completedAt,
          ).not.toBeNull();
          await saveLaborInsuranceSettings(
            tx,
            {
              laborInsuranceNumber: "00000000000000",
              employmentOfficeNumber: "",
              workersCompensationIndustry: "98",
            },
            actor,
          );
          await createEmployee(
            tx,
            { ...input, name: "従業員 二人目", kind: "employee", employmentInsured: true },
            { actor },
          );
          const after = await filings();
          expect(after.map((row) => row.id)).toEqual(initial.map((row) => row.id));
          expect(after.every((row) => row.completedAt && row.completedBy === actor)).toBe(true);
          await expect(reopenCalendarItem(tx, after[0]!.id, { actor })).rejects.toThrow(/保険番号/);
          throw rollback;
        },
        { timeout: 30_000 },
      ),
    ).rejects.toBe(rollback);
  });

  it("会社情報の変更と同時に保存しても、互いに待ち続けない", async () => {
    const db = testPrisma();
    const rollback = new Error("rollback test data");
    const saving: Promise<unknown>[] = [];
    await expect(
      db.$transaction(
        async (tx) => {
          // As 期間を編集 does: the company row first, the labour filings afterwards.
          await lockSettings(tx, "company");
          await tx.company.updateMany({ data: { fiscalYearStartMonth: 10 } });
          const save = db.$transaction(
            async (other) => {
              await saveLaborInsuranceSettings(
                other,
                {
                  laborInsuranceNumber: "00000000000001",
                  employmentOfficeNumber: "",
                  workersCompensationIndustry: "98",
                },
                "owner@example.com",
              );
              throw rollback;
            },
            { timeout: 20_000 },
          );
          save.catch(() => undefined);
          saving.push(save);
          await expect
            .poll(
              async () => {
                const [row] = await tx.$queryRaw<{ waiting: number }[]>`
                  SELECT count(*)::int AS "waiting" FROM pg_locks WHERE NOT granted`;
                return row?.waiting;
              },
              { timeout: 10_000 },
            )
            .toBeGreaterThan(0);
          await syncInitialLaborFilings(tx, "owner@example.com");
          throw rollback;
        },
        { timeout: 20_000 },
      ),
    ).rejects.toBe(rollback);
    await expect(saving[0]).rejects.toBe(rollback);
  });
});

describe.skipIf(!hasTestDatabase)("労働保険の年度更新", () => {
  it("導入前の給与、改版、控え、納付の確認と訂正を同じ取引で検証する", async () => {
    const db = testPrisma();
    const actor = "renewal@example.com";
    const rollback = new Error("rollback test data");
    await expect(
      db.$transaction(
        async (tx) => {
          await tx.company.updateMany({
            data: {
              payrollEnabled: true,
              laborInsuranceNumber: "0".repeat(14),
              workersCompensationIndustry: "98",
            },
          });
          await tx.payrollSettings.upsert({
            where: { id: 1 },
            create: { id: 1, employmentInsuranceBusiness: "general" },
            update: { employmentInsuranceBusiness: "general" },
          });
          const { employee } = await createEmployee(
            tx,
            {
              name: "架空 更新",
              kind: "employee",
              birthDate: "1990-01-01",
              hiredOn: "2025-04-01",
              basePay: "300000",
              commuteAllowance: "0",
              socialInsured: false,
              employmentInsured: true,
              taxColumn: "kou",
              dependents: 0,
              residentTax: "0",
            },
            { actor },
          );
          const add = (paymentDate: "2025-06-25" | "2025-07-25", taxablePay: bigint) =>
            tx.priorPay.create({
              data: {
                id: newId(),
                employeeId: employee.id,
                kind: "monthly",
                paymentDate: toDbDate(paymentDate),
                taxablePay,
                nonTaxablePay: 0n,
                socialInsurance: 0n,
                employmentInsurance: 1500n,
                withheld: 0n,
                residentTax: 0n,
                taxColumn: "kou",
              },
            });
          await add("2025-06-25", 300000n);
          const first = await loadLaborRenewal(tx, 2026);
          expect(first.result?.persons.find((row) => row.employeeId === employee.id)).toMatchObject(
            { labor: 300000n, employment: 300000n },
          );
          const choices = {
            declared: 0n,
            refund: false,
            installments: false,
            adjustments: [],
            forecast: null,
          };
          expect(await saveLaborRenewal(tx, 2026, first.token, choices, actor)).toBe(1);
          await add("2025-07-25", 200000n);
          const changed = await loadLaborRenewal(tx, 2026);
          expect(changed.delta).toEqual({ labor: 200000n, employment: 200000n });
          await expect(saveLaborRenewal(tx, 2026, first.token, choices, actor)).rejects.toThrow(
            "再読み込み",
          );
          expect(await saveLaborRenewal(tx, 2026, changed.token, choices, actor)).toBe(2);
          const versions = await tx.laborInsuranceYear.findMany({
            where: { year: 2026 },
            orderBy: { version: "asc" },
          });
          expect(versions).toHaveLength(2);
          expect(readLaborYear(versions[0]!).result.laborWages).toBe(first.result!.laborWages);
          expect((await loadLaborRenewal(tx, 2027)).previous).toBe(versions[1]!.estimated);
          const audit = await tx.auditLog.findMany({
            where: { actor, entity: "labor_insurance_year" },
          });
          // Both rows have the time of this one transaction: their order says nothing.
          expect(audit).toHaveLength(2);
          expect(audit.map((row) => row.after)).toEqual(
            expect.arrayContaining([
              { year: 2026, version: 1 },
              { year: 2026, version: 2 },
            ]),
          );
          const restored = readSnapshotTables(
            await exportBackupSnapshot(tx),
            backupTableSpecs(),
          ).get("labor_insurance_year");
          expect(
            restored
              ?.filter((row) => row.year === 2026)
              .sort((a, b) => Number(a.version) - Number(b.version)),
          ).toEqual(versions);
          const fiscal = await tx.fiscalYear.findFirstOrThrow({
            where: {
              startDate: { lte: toDbDate("2026-12-10") },
              endDate: { gte: toDbDate("2026-12-10") },
            },
          });
          const wallet = await tx.wallet.findFirstOrThrow({
            where: { isActive: true, name: "役員立替" },
          });
          const account = await tx.account.findFirstOrThrow({ where: { code: "2300" } });
          const sub =
            (await tx.subAccount.findFirst({
              where: { accountId: account.id, name: "雇用保険料" },
            })) ??
            (await createSubAccount(tx, { accountId: account.id, name: "雇用保険料" }, { actor }));
          const amount = changed.result!.withheld;
          const payment = {
            year: 2026,
            version: 2,
            period: 1,
            date: "2026-12-10" as const,
            walletId: wallet.id,
          };
          const before = await previewLaborPayment(tx, payment);
          if (before.shortage > 0n) {
            expect(before.preview).toBeNull();
            await expect(postLaborPayment(tx, payment, before.token, actor)).rejects.toThrow(
              "もう一度",
            );
            const covered = await previewLaborPayment(tx, { ...payment, coverShortage: true });
            expect(covered.preview?.debitTotal).toBe(covered.preview?.creditTotal);
          }
          await postJournalEntryInTransaction(
            tx,
            {
              fiscalYearId: fiscal.id,
              entryDate: "2026-12-01",
              kind: "normal",
              sourceKind: "payroll",
              sourceId: newId(),
              description: "架空の給与控除",
              lines: [
                {
                  side: "debit",
                  amount,
                  accountId: wallet.accountId,
                  subAccountId: wallet.subAccountId,
                  taxCategoryCode: "na",
                  taxAmount: 0n,
                },
                {
                  side: "credit",
                  amount,
                  accountId: account.id,
                  subAccountId: sub.id,
                  taxCategoryCode: "na",
                  taxAmount: 0n,
                },
              ],
            },
            { actor },
          );
          const preview = await previewLaborPayment(tx, payment);
          expect(preview.preview?.debitTotal).toBe(preview.preview?.creditTotal);
          await postLaborPayment(tx, payment, preview.token, actor);
          await expect(postLaborPayment(tx, payment, preview.token, actor)).rejects.toThrow(
            "登録済み",
          );
          const posted = (await loadLaborRenewal(tx, 2026)).posted[0]!;
          const correction = {
            ...payment,
            replaceId: posted.id,
            reason: "登録日の訂正",
            date: "2026-12-13" as const,
          };
          const next = await previewLaborPayment(tx, correction);
          await postLaborPayment(tx, correction, next.token, actor);
          expect(
            await tx.journalEntry.findUniqueOrThrow({
              where: { id: posted.id },
              include: { reversal: true },
            }),
          ).toMatchObject({ status: "voided", reversal: { kind: "reversal" } });
          expect((await loadLaborRenewal(tx, 2026)).posted).toHaveLength(1);
          expect(
            (
              await tx.calendarItem.findFirstOrThrow({
                where: { ruleKey: `${RENEWAL_PREFIX}2026.1` },
              })
            ).completedAt,
          ).toBeInstanceOf(Date);
          // The next year takes over the estimate only when all of it is in the ledger as declared.
          expect(await loadLaborRenewal(tx, 2027)).toMatchObject({
            carried: "all",
            priorEmployee: changed.result!.estimate.employee,
          });
          const resave = async (installments: boolean, declared: bigint) => {
            const state = await loadLaborRenewal(tx, 2026);
            return saveLaborRenewal(
              tx,
              2026,
              state.token,
              { ...choices, declared, installments },
              actor,
            );
          };
          // The same amounts book the same entry: nothing to correct.
          expect(await resave(false, 0n)).toBe(3);
          expect((await loadLaborRenewal(tx, 2026)).posted[0]).toMatchObject({ outdated: false });
          expect(await resave(false, 1000n)).toBe(4);
          expect((await loadLaborRenewal(tx, 2026)).posted[0]).toMatchObject({ outdated: true });
          expect(await loadLaborRenewal(tx, 2027)).toMatchObject({
            carried: "partial",
            priorEmployee: 0n,
          });
          const second = { ...payment, version: 4, period: 1, replaceId: undefined };
          const latest = (await loadLaborRenewal(tx, 2026)).posted[0]!;
          const again = {
            ...second,
            replaceId: latest.id,
            reason: "申告済額の訂正",
            date: "2026-12-14" as const,
          };
          await expect(previewLaborPayment(tx, again)).rejects.toThrow("計上科目");
          const chosen = { ...again, expensed: true };
          await postLaborPayment(tx, chosen, (await previewLaborPayment(tx, chosen)).token, actor);
          expect((await loadLaborRenewal(tx, 2027)).carried).toBe("all");
          // This year's months, those before the app included, are kept for the next renewal.
          await tx.priorPay.create({
            data: {
              id: newId(),
              employeeId: employee.id,
              kind: "monthly",
              paymentDate: toDbDate("2026-04-25"),
              taxablePay: 300000n,
              nonTaxablePay: 0n,
              socialInsurance: 0n,
              employmentInsurance: 1500n,
              withheld: 0n,
              residentTax: 0n,
              taxColumn: "kou",
            },
          });
          expect((await loadLaborRenewal(tx, 2026)).reserved).toContainEqual({
            paymentDate: "2026-04-25",
            withheld: 1500n,
          });
          // Last year's estimate, saved after this one, replaces the declared amount, 0 included.
          await tx.laborInsuranceYear.create({
            data: {
              id: newId(),
              year: 2025,
              version: 1,
              snapshot: {},
              estimated: 0n,
              installments: false,
            },
          });
          expect(await loadLaborRenewal(tx, 2026)).toMatchObject({
            changed: true,
            input: { declared: 0n },
          });
          // The year the insurance began has no renewal: not on the calendar, not saved, not paid.
          await tx.employee.updateMany({
            where: { kind: "employee" },
            data: { hiredOn: toDbDate("2026-04-01") },
          });
          const began = await loadLaborRenewal(tx, 2026);
          expect(began.applies).toBe(false);
          await expect(saveLaborRenewal(tx, 2026, began.token, choices, actor)).rejects.toThrow(
            "成立した年度",
          );
          await expect(previewLaborPayment(tx, chosen)).rejects.toThrow("成立した年度");
          await tx.calendarItem.updateMany({
            where: { ruleKey: { startsWith: "payroll.labor_renewal.2026." } },
            data: { completedAt: null, completedBy: null },
          });
          await syncInitialLaborFilings(tx, actor);
          expect(
            await tx.calendarItem.count({
              where: {
                ruleKey: { startsWith: "payroll.labor_renewal.2026." },
                completedAt: null,
              },
            }),
          ).toBe(0);
          await tx.company.updateMany({ data: { payrollEnabled: false } });
          await expect(loadLaborRenewal(tx, 2026)).rejects.toThrow("給与の機能");
          throw rollback;
        },
        { timeout: 120000 },
      ),
    ).rejects.toBe(rollback);
  });
});
