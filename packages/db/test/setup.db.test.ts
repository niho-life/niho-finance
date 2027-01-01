import {
  assertSequence,
  assertTrialBalanceIdentity,
  INITIAL_CHART_TEMPLATE,
  CORPORATE_SEGMENT_CODE,
  STANDARD_SEGMENTS,
  STANDARD_TAX_RATE_RULES,
  TAX_CATEGORIES,
} from "@niho-finance/ledger";
import { buildTrialBalance } from "@niho-finance/reports";
import type { PrismaClient } from "../src/prisma";
import { beforeAll, describe, expect, it } from "vitest";
import { ZodError } from "zod";
import {
  savePreBookTax,
  saveLocalTax,
  loadCorporateTaxEstimate,
  loadEntryFormOptions,
  loadConsumptionTaxAssessments,
  bootstrapStandardData,
  registerFixedAsset,
  voidFixedAsset,
  listAcquisitionCandidates,
  loadFixedAssetLedger,
  loadAssetReconciliation,
  importFixedAssets,
  previewFixedAssetImport,
  fixedAssetImportHeader,
  disposeFixedAsset,
  updateFixedAsset,
  registerCarriedDeferredAsset,
  loadYearEndChecklist,
  postDeferredAmortization,
  postDepreciation,
  postSimpleEntry,
  loadInvoiceFormOptions,
  createWallet,
  postJournalEntryInTransaction,
  postOpeningBalance,
  voidJournalEntryInTransaction,
  correctOpeningBalance,
  loadOpeningBalance,
  loadFirstMonthGuide,
  loadReportSource,
  closeFiscalYearThrough,
  startYearEnd,
  closeYear,
  correctJournalEntry,
  correctJournalEntries,
  voidJournalEntryWithOpenDate,
  postVoucherEntry,
  loadStoredEntry,
  type OpeningBalanceLine,
  createCompany,
  createEmployee,
  createFirstFiscalYear,
  createNextFiscalYear,
  createWallets,
  ensureDefaultWallets,
  fromDbDate,
  toDbDate,
  getCompany,
  loadHandoverFacts,
  getSettingsSummary,
  getSetupProgress,
  listFiscalYears,
  listWallets,
  loadCashPosition,
  loadOpeningEntries,
  loadTrialBalance,
  postOpeningEntries,
  previewFiscalYearPeriod,
  previewOpeningEntries,
  proposeFirstFiscalYear,
  saveOfficerTerms,
  SettingsError,
  skipSetupStep,
  setWalletActive,
  syncCalendarItems,
  updateCompany,
  updateFiscalYear,
  updateFiscalYearPeriod,
  type CompanyInput,
  type OpeningInput,
} from "../src";
import { hasTestDatabase } from "./support/database";
import { fictionalCorporateNumber, rejectionOf } from "./support/fictional";
import { emptyTestPrisma } from "./support/prisma";

const actor = "owner@example.com";

/** What the owner types in Step 1 (form values are strings). Everything is fictional. */
const COMPANY: CompanyInput = {
  name: "架空商会株式会社",
  nameKana: "カクウショウカイ",
  representative: "代表取締役 架空 太郎",
  address: "東京都架空区見本町 1-2-3",
  foundedOn: "2026-11-02",
  fiscalYearEndMonth: "3",
  corporateNumber: "",
  invoiceRegistrationNumber: "",
  invoiceRegisteredOn: "",
};

function issues(error: unknown): Record<string, string> {
  expect(error).toBeInstanceOf(ZodError);
  return Object.fromEntries(
    (error as ZodError).issues.map((issue) => [issue.path.join("."), issue.message]),
  );
}

/**
 * The whole setup on an empty book, in order (one test depends on the previous ones):
 * 1 会社情報 → 2 会計期間 → 3 勘定科目 → 4 口座 → 5 開始仕訳 → 完了.
 */
describe.skipIf(!hasTestDatabase)("setup wizard on an empty database", () => {
  let prisma: PrismaClient;

  beforeAll(() => {
    prisma = emptyTestPrisma();
  });

  async function auditCount(action: string): Promise<number> {
    return prisma.auditLog.count({ where: { action } });
  }

  it("引き継ぎの資産を登録し、開始残高と照合して売却・除却・償却する", async () => {
    const rollback = new Error("rollback carried assets");
    await expect(
      prisma.$transaction(
        async (tx) => {
          await createCompany(tx, { ...COMPANY, foundedOn: "2019-11-02" }, { actor });
          const period = { no: 8, startDate: "2026-04-01" };
          const year = await createFirstFiscalYear(
            tx,
            { carryOver: period, endDate: "2027-03-31", consumptionTax: "exempt" },
            { actor },
          );
          await bootstrapStandardData(tx, { actor });
          const wallet = await createWallet(tx, { kind: "bank", name: "架空の口座" }, { actor });
          const accounts = await tx.account.findMany();
          const id = (code: string) => accounts.find((a) => a.code === code)!.id;
          const tool = {
            source: "carried",
            name: "架空の工具",
            accountId: id("1510"),
            cost: "600000",
            acquisitionDate: "2024-04-01",
            method: "declining_balance",
            usefulLifeYears: "4",
            carriedAccumulated: "450000",
          } as const;
          const register = (input: Record<string, unknown>) =>
            registerFixedAsset(tx, { ...tool, ...input }, { actor });
          for (const input of [
            { carriedAccumulated: "" },
            { carriedAccumulated: "600001" },
            { inServiceDate: "2026-04-01" },
            { acquisitionDate: "2012-03-31" },
            { acquisitionDate: "2007-03-31", method: "straight_line" },
            { method: "manual_annual", annualAmount: "100000" },
            { method: "immediate", cost: "90000", carriedAccumulated: "1" },
          ])
            await expect(register(input)).rejects.toThrow();
          const a = await register(tool);
          expect(a.acquisitionEntry).toBeNull();
          await expect(
            updateFiscalYearPeriod(tx, { id: year.id, no: 7, endDate: year.endDate }, { actor }),
          ).rejects.toThrow("固定資産");
          const b = await register({
            name: "架空の備品",
            method: "straight_line",
            usefulLifeYears: "5",
            carriedAccumulated: "240000",
          });
          await register({
            name: "架空のソフト",
            accountId: id("1520"),
            method: "straight_line",
            cost: "500000",
            carriedAccumulated: "200000",
          });
          await postOpeningBalance(
            tx,
            [
              { accountId: id("1510"), side: "debit", amount: 1200000n },
              { accountId: id("1520"), side: "debit", amount: 300000n },
              { accountId: id("1590"), side: "credit", amount: 690000n },
              { accountId: id("1700"), side: "debit", amount: 400000n },
              { accountId: id("3000"), side: "credit", amount: 1210000n },
            ],
            { actor, ...period },
          );
          // 開始残高の仕訳からは登録できない（引き継ぎと二重になる）。
          const opening = await tx.journalEntry.findFirstOrThrow({ where: { kind: "opening" } });
          expect(await listAcquisitionCandidates(tx)).toEqual([]);
          const { carriedAccumulated: _, acquisitionDate: __, ...fromEntry } = tool;
          await expect(
            registerFixedAsset(
              tx,
              { ...fromEntry, source: "entry", entryId: opening.id },
              { actor },
            ),
          ).rejects.toThrow("引き継ぎ");
          // 締めた期の期首は変えられない。
          const setStatus = (status: "open" | "closed") =>
            tx.fiscalYear.update({ where: { id: year.id }, data: { status } });
          await setStatus("closed");
          await expect(register(tool)).rejects.toThrow("締め済み");
          await expect(
            updateFixedAsset(tx, a.id, { carriedAccumulated: "440000" }, { actor }),
          ).rejects.toThrow("締め済み");
          await expect(
            voidFixedAsset(tx, a.id, { reason: "架空の理由" }, { actor }),
          ).rejects.toThrow("締め済み");
          await setStatus("open");
          const reconciliation = await loadAssetReconciliation(tx);
          expect(reconciliation?.matched).toBe(true);
          expect(reconciliation?.rows.find((row) => row.code === "1520")?.ledger).toBe(300000n);
          await updateFixedAsset(tx, a.id, { carriedAccumulated: "440000" }, { actor });
          const mismatch = await loadAssetReconciliation(tx);
          expect(mismatch?.matched).toBe(false);
          expect((await loadHandoverFacts(tx, { payroll: false }))?.assets.difference).toBe(10000n);
          expect(mismatch?.rows.find((row) => row.code === "1590")?.difference).toBe(10000n);
          await updateFixedAsset(tx, a.id, { carriedAccumulated: "450000" }, { actor });
          const ledger = await loadFixedAssetLedger(tx, year.id);
          expect(ledger.rows.find((row) => row.assetId === a.id)).toMatchObject({
            openingBookValue: 150000n,
            accumulated: 450000n,
            plannedDepreciation: 75000n,
          });
          const scrap = await disposeFixedAsset(
            tx,
            a.id,
            { date: "2026-06-01", proceeds: "" },
            { actor },
          );
          const sale = await disposeFixedAsset(
            tx,
            b.id,
            { date: "2026-06-02", proceeds: "400000", walletId: wallet.id },
            { actor },
          );
          expect(scrap.bookValue).toBe(150000n);
          expect(sale.bookValue).toBe(360000n);
          const lines = async (entryId: string) =>
            (await loadStoredEntry(tx, entryId)).lines.map((l) => [l.side, l.accountId, l.amount]);
          expect(await lines(scrap.entry!.id)).toEqual([
            ["debit", id("1590"), 450000n],
            ["debit", id("5600"), 150000n],
            ["credit", id("1510"), 600000n],
          ]);
          expect(await lines(sale.entry!.id)).toEqual(
            expect.arrayContaining([
              ["debit", id("1590"), 240000n],
              ["credit", id("1510"), 600000n],
              ["debit", id("4510"), 360000n],
              ["credit", id("4510"), 400000n],
            ]),
          );
          const deferred = {
            accountId: id("1700"),
            paidOn: "2024-08-01",
            cost: "600000",
            amortized: "200000",
          };
          await expect(
            registerCarriedDeferredAsset(tx, { ...deferred, amortized: "100000" }, { actor }),
          ).rejects.toThrow("開始残高");
          const check = async () =>
            (await loadYearEndChecklist(tx, year.id, { today: "2027-04-01" })).deferred.find(
              (r) => r.accountCode === "1700",
            );
          expect(await check()).toMatchObject({ needsPaidOn: true });
          await registerCarriedDeferredAsset(tx, deferred, { actor });
          expect(await check()).toMatchObject({
            fiveYears: 120000n,
            full: 400000n,
            needsPaidOn: false,
          });
          // 開始残高を直して合わなくなった登録は使わず、入力し直してもらう。
          const stored = { where: { accountId: id("1700") } };
          await tx.carriedDeferredAsset.update({ ...stored, data: { amortized: 100000n } });
          expect(await check()).toMatchObject({ cost: 400000n, needsPaidOn: true });
          await tx.carriedDeferredAsset.update({ ...stored, data: { amortized: 200000n } });
          await postSimpleEntry(
            tx,
            {
              type: "expense",
              entryDate: "2026-10-01",
              description: "架空の支出",
              counterpart: "account:" + id("2100"),
              accountId: id("1700"),
              amount: "60000",
              taxCategoryCode: "na",
              segmentId: "",
              partnerId: "",
              memoTagIds: [],
            },
            { actor },
          );
          expect(await check()).toMatchObject({ fiveYears: 126000n, full: 460000n });
          await startYearEnd(tx, year.id, {}, { actor, today: "2027-04-01" });
          await postDeferredAmortization(
            tx,
            year.id,
            { accountId: id("1700"), mode: "full" },
            { actor },
          );
          expect(await check()).toMatchObject({ balance: 0n });
          expect(await postDepreciation(tx, year.id, {}, { actor })).toMatchObject([
            { amount: 125000n },
          ]);
          const table = [
            fixedAssetImportHeader.join("\t"),
            ...Array.from(
              { length: 200 },
              (_, i) => `架空の工具${i}\t1510\t2024/4/1\t\t600000\t定率法\t4\t450000\t\t\t\t対象`,
            ),
          ].join("\n");
          const invalid = table.replace("450000", "600001");
          expect(
            (await previewFixedAssetImport(tx, invalid)).rows.filter((row) => row.error),
          ).toHaveLength(1);
          await expect(importFixedAssets(tx, invalid, { actor })).rejects.toThrow("1 行");
          expect(await tx.fixedAsset.count()).toBe(3);
          expect(await importFixedAssets(tx, table, { actor })).toBe(200);
          expect(await tx.auditLog.count({ where: { action: "fixed_asset.create" } })).toBe(203);
          const again = await previewFixedAssetImport(tx, table);
          expect(again.rows.every((row) => row.duplicate)).toBe(true);
          throw rollback;
        },
        { timeout: 60000 },
      ),
    ).rejects.toBe(rollback);
  }, 90000);

  it("導入前の売上と欠損金を保存し、帳簿の損益と合わせる", async () => {
    const rollback = new Error("rollback tax settings");
    await expect(
      prisma.$transaction(async (tx) => {
        const options = { actor };
        const company = await createCompany(tx, { ...COMPANY, foundedOn: "2010-04-01" }, options);
        const first = await createFirstFiscalYear(
          tx,
          {
            carryOver: { no: 17, startDate: "2026-04-01" },
            endDate: "2027-03-31",
            consumptionTax: "general",
            accountingMethod: "tax_inclusive",
          },
          options,
        );
        const load = async () =>
          (await loadConsumptionTaxAssessments(tx, await listFiscalYears(tx), null)).years[
            first.id
          ];
        expect(await load()).toMatchObject({ taxable: null, missingBefore: 17 });
        const small = async () => (await loadEntryFormOptions(tx)).fiscalYears[0];
        expect(await small()).toMatchObject({
          bookOnlySmallEligible: false,
          bookOnlyMissingBefore: true,
        });
        expect((await loadCorporateTaxEstimate(tx, first.id)).missingBefore).toBe(17);
        const years = [
          {
            no: 16,
            startDate: "2025-04-01",
            endDate: "2026-03-31",
            sales: "12000000",
            specificSales: "11000000",
            payroll: "9000000",
          },
          {
            no: 15,
            startDate: "2024-04-01",
            endDate: "2025-03-31",
            sales: "10000000",
            specificSales: "1000000",
            payroll: null,
          },
        ];
        const losses = [
          { startDate: "2017-04-01", endDate: "2018-03-31", amount: "500000" },
          { startDate: "2025-04-01", endDate: "2026-03-31", amount: "300000" },
        ];
        // 直前期だけ: 課税の判定はできなくても、少額特例の対象とは決まる。
        await savePreBookTax(tx, { years: years.slice(0, 1), losses: [] }, options);
        expect(await load()).toMatchObject({ taxable: null, missingBefore: 17 });
        expect(await small()).toMatchObject({
          bookOnlySmallEligible: true,
          bookOnlyMissingBefore: false,
        });
        await savePreBookTax(tx, { years, losses }, options);
        await savePreBookTax(tx, { years, losses }, options);
        await expect(
          savePreBookTax(
            tx,
            { years, losses: [{ ...losses[1]!, startDate: "2025-10-01" }] },
            options,
          ),
        ).rejects.toThrow("第 16 期の期間とそろえてください");
        expect(await small()).toMatchObject({
          bookOnlySmallEligible: true,
          bookOnlyMissingBefore: false,
        });
        expect(await load()).toMatchObject({
          taxable: false,
          basis: { sales: 10000000n },
          specific: { sales: 11000000n, payroll: 9000000n },
        });
        expect(await loadCorporateTaxEstimate(tx, first.id)).toMatchObject({
          lossCarryforward: 800000n,
          missingBefore: null,
        });
        await saveLocalTax(
          tx,
          {
            prefecture: { name: "架空県", perCapitaAnnual: "30000", corporateTaxRateBp: 120 },
            municipality: { name: "架空市", perCapitaAnnual: "60000", corporateTaxRateBp: 610 },
          },
          options,
        );
        for (const [action, saves] of [
          ["company.local_tax", 1],
          ["company.pre_book_tax", 2],
        ] as const) {
          expect(await tx.auditLog.count({ where: { action, entityId: company.id } })).toBe(saves);
        }
        await bootstrapStandardData(tx, options);
        const account = async (code: string) =>
          (await tx.account.findUniqueOrThrow({ where: { code } })).id;
        const segment = await tx.segment.findUniqueOrThrow({
          where: { code: CORPORATE_SEGMENT_CODE },
        });
        await postJournalEntryInTransaction(
          tx,
          {
            fiscalYearId: first.id,
            entryDate: "2026-07-01",
            kind: "normal",
            sourceKind: "manual",
            description: "架空売上",
            lines: [
              {
                accountId: await account("1000"),
                side: "debit",
                amount: 100000n,
                taxCategoryCode: "na",
                taxAmount: 0n,
              },
              {
                accountId: await account("4000"),
                side: "credit",
                amount: 100000n,
                taxCategoryCode: "sales_10",
                taxAmount: 9090n,
                segmentId: segment.id,
              },
            ],
          },
          options,
        );
        const next = await createNextFiscalYear(tx, { consumptionTax: "general" }, options);
        expect(await loadCorporateTaxEstimate(tx, next.id)).toMatchObject({
          lossCarryforward: 300000n,
          missingBefore: null,
        });
        throw rollback;
      }),
    ).rejects.toBe(rollback);
  });

  it("開始日までの資本金だけを第 1・2 期の判定に使う", async () => {
    const rollback = new Error("rollback capital");
    await expect(
      prisma.$transaction(async (tx) => {
        const options = { actor };
        await createCompany(tx, COMPANY, options);
        const first = await createFirstFiscalYear(
          tx,
          { endDate: "2027-03-31", consumptionTax: "exempt" },
          options,
        );
        const second = await createNextFiscalYear(tx, { consumptionTax: "exempt" }, options);
        const third = await createNextFiscalYear(tx, { consumptionTax: "exempt" }, options);
        const load = async () =>
          (await loadConsumptionTaxAssessments(tx, await listFiscalYears(tx), await getCompany(tx)))
            .years;
        const before = await load();
        expect(before[first.id]).toMatchObject({ taxable: null, missingCapital: true });
        expect(before[second.id]).toMatchObject({ taxable: null, missingCapital: true });
        expect(before[third.id]?.taxable).toBe(false);
        await bootstrapStandardData(tx, options);
        const wallet = await createWallet(tx, { kind: "bank", name: "架空銀行 普通" }, options);
        await postOpeningEntries(
          tx,
          {
            capital: { date: first.startDate, amount: "9990000", walletId: wallet.id },
            formationCosts: [],
            startupCosts: [],
          },
          options,
        );
        await postJournalEntryInTransaction(
          tx,
          {
            fiscalYearId: second.id,
            entryDate: "2027-05-01",
            kind: "normal",
            sourceKind: "manual",
            description: "架空増資",
            lines: [
              {
                accountId: wallet.accountId,
                subAccountId: wallet.subAccountId,
                side: "debit",
                amount: 10000n,
                taxCategoryCode: "na",
                taxAmount: 0n,
              },
              {
                accountId: (await tx.account.findUniqueOrThrow({ where: { code: "3000" } })).id,
                side: "credit",
                amount: 10000n,
                taxCategoryCode: "na",
                taxAmount: 0n,
              },
            ],
          },
          options,
        );
        const after = await load();
        expect(after[first.id]).toMatchObject({ taxable: false, capital: 9990000n });
        expect(after[second.id]).toMatchObject({ taxable: false, capital: 9990000n });
        expect(after[third.id]?.taxable).toBe(false);
        expect(after[third.id]?.capital).toBeUndefined();
        // 反対仕訳は計上した日から効く。開始日の残高は帳簿どおりに残る。
        const opening = await tx.journalEntry.findFirstOrThrow({
          where: { fiscalYearId: first.id, kind: "opening" },
        });
        await voidJournalEntryInTransaction(tx, opening.id, {
          actor,
          reason: "摘要の訂正",
          date: "2026-12-01",
        });
        const corrected = await load();
        expect(corrected[first.id]).toMatchObject({ taxable: false, capital: 9990000n });
        expect(corrected[second.id]?.missingCapital).toBe(true);
        throw rollback;
      }),
    ).rejects.toBe(rollback);
  });

  it("starts in year 8, corrects the opening on its first day and carries the close forward", async () => {
    const rollback = new Error("rollback carried opening");
    await expect(
      prisma.$transaction(
        async (tx) => {
          const company = { ...COMPANY, foundedOn: "2019-11-02" };
          await createCompany(tx, company, { actor });
          const input = {
            carryOver: { no: 8, startDate: "2026-04-01" },
            endDate: "2027-03-31",
            consumptionTax: "exempt",
          };
          for (const startDate of ["2019-11-01", "2019-11-02", "2025-04-01"]) {
            await expect(
              createFirstFiscalYear(tx, { ...input, carryOver: { no: 8, startDate } }, { actor }),
            ).rejects.toThrow();
          }
          for (const no of [1, 201, 2.5]) {
            await expect(
              createFirstFiscalYear(
                tx,
                { ...input, carryOver: { ...input.carryOver, no } },
                { actor },
              ),
            ).rejects.toThrow();
          }
          await expect(
            createFirstFiscalYear(tx, { ...input, endDate: "2027-02-28" }, { actor }),
          ).rejects.toThrow();
          const year = await createFirstFiscalYear(tx, input, { actor });
          expect(year).toMatchObject({ no: 8, startDate: "2026-04-01" });
          expect((await getSetupProgress(tx)).done.fiscal_year).toBe(true);
          await updateFiscalYearPeriod(
            tx,
            { id: year.id, no: 7, startDate: "2026-05-01", endDate: year.endDate },
            { actor },
          );
          await updateFiscalYearPeriod(
            tx,
            { id: year.id, ...input.carryOver, endDate: year.endDate },
            { actor },
          );
          expect((await getCompany(tx))?.foundedOn).toBe(company.foundedOn);
          await updateCompany(tx, { ...company, foundedOn: "2019-10-01" }, { actor });
          await expect(
            updateCompany(tx, { ...company, foundedOn: year.startDate }, { actor }),
          ).rejects.toThrow();
          await bootstrapStandardData(tx, { actor });
          const wallet = await createWallet(
            tx,
            { kind: "bank", name: "架空銀行 普通", openingBalance: "1200000" },
            { actor },
          );
          expect(wallet.openingBalanceDate).toBe(year.startDate);
          await skipSetupStep(tx, "opening", { actor });
          const guide = await loadFirstMonthGuide(tx, year.startDate);
          expect(guide?.visible).toBe(true);
          expect(guide?.steps.map((step) => step.key)).not.toContain("filings");
          // Registered in December: what was due before then was filed elsewhere.
          await tx.company.updateMany({ data: { createdAt: new Date("2026-12-10T03:00:00Z") } });
          await syncCalendarItems(tx, { actor });
          expect(await tx.calendarItem.count({ where: { ruleKey: "annual.interim-return" } })).toBe(
            0,
          );
          expect(await tx.calendarItem.count({ where: { ruleKey: "annual.tax-return" } })).toBe(1);
          await tx.company.updateMany({ data: { createdAt: new Date("2026-04-10T03:00:00Z") } });
          await syncCalendarItems(tx, { actor });
          expect(
            await tx.calendarItem.count({ where: { ruleKey: { startsWith: "founding." } } }),
          ).toBe(0);
          expect(await tx.calendarItem.count({ where: { ruleKey: "annual.interim-return" } })).toBe(
            1,
          );
          await expect(
            postOpeningEntries(
              tx,
              {
                capital: { date: year.startDate, amount: "50000", walletId: wallet.id },
                formationCosts: [],
                startupCosts: [],
              },
              { actor },
            ),
          ).rejects.toThrow("開始残高");
          const accounts = await tx.account.findMany();
          const id = (code: string) => accounts.find((a) => a.code === code)!.id;
          const rows: OpeningBalanceLine[] = [
            {
              accountId: id("1100"),
              subAccountId: wallet.subAccountId,
              side: "debit",
              amount: 1200000n,
            },
            { accountId: id("1200"), side: "debit", amount: 340000n },
            { accountId: id("2000"), side: "credit", amount: 210000n },
            { accountId: id("2600"), side: "credit", amount: 800000n },
            { accountId: id("3000"), side: "credit", amount: 500000n },
            { accountId: id("3200"), side: "credit", amount: 30000n },
          ];
          const register = { actor, ...input.carryOver };
          await expect(
            postOpeningBalance(tx, rows, { ...register, startDate: "2026-05-01" }),
          ).rejects.toThrow("期の番号か開始日が変わりました");
          await expect(postOpeningBalance(tx, rows.slice(1), register)).rejects.toThrow(
            "合計が 1,200,000 円違います",
          );
          await expect(postOpeningBalance(tx, [...rows, rows[0]!], register)).rejects.toThrow(
            "重なっています",
          );
          await expect(
            postOpeningBalance(
              tx,
              [...rows, { accountId: id("4090"), side: "credit", amount: 1n }],
              register,
            ),
          ).rejects.toThrow("損益の科目");
          await closeFiscalYearThrough(tx, year.id, { lockedThrough: "2026-04-30" }, { actor });
          await expect(postOpeningBalance(tx, rows, register)).rejects.toThrow(
            "2026/04/30 まで締めている",
          );
          await closeFiscalYearThrough(
            tx,
            year.id,
            { lockedThrough: null, reason: "開始残高を登録" },
            { actor },
          );
          const opening = await postOpeningBalance(tx, rows, register);
          expect(opening).toMatchObject({
            entryDate: year.startDate,
            description: "開始残高",
            kind: "opening",
            sourceKind: "system",
          });
          expect(
            opening.lines.every(
              (line) =>
                line.taxAmount === 0n &&
                line.taxCategoryCode === "na" &&
                line.segmentId === opening.lines[0]?.segmentId,
            ),
          ).toBe(true);
          await expect(postOpeningBalance(tx, rows, register)).rejects.toThrow("すでに");
          await expect(
            updateFiscalYearPeriod(tx, { id: year.id, no: 9, endDate: year.endDate }, { actor }),
          ).rejects.toThrow("仕訳");
          const voucher = {
            kind: "normal",
            entryDate: year.startDate,
            description: "入金",
            lines: [
              {
                accountId: id("1100"),
                subAccountId: wallet.subAccountId,
                side: "debit",
                amount: "50000",
                taxCategoryCode: "na",
              },
              {
                accountId: id("4090"),
                side: "credit",
                amount: "50000",
                taxCategoryCode: "sales_10",
                segmentId: opening.lines[0]!.segmentId,
              },
            ],
          };
          const reason = "残高訂正";
          const blocked = "引き継いだ開始残高の仕訳です";
          await expect(
            postJournalEntryInTransaction(
              tx,
              {
                entryDate: year.startDate,
                kind: "opening",
                sourceKind: "system",
                description: "開始残高",
                lines: opening.lines,
              },
              { actor },
            ),
          ).rejects.toThrow(blocked);
          await expect(
            voidJournalEntryInTransaction(tx, opening.id, { actor, reason, date: "2026-05-01" }),
          ).rejects.toThrow(blocked);
          await expect(
            voidJournalEntryWithOpenDate(tx, opening.id, { reason }, { actor }),
          ).rejects.toThrow(blocked);
          await expect(
            correctJournalEntry(tx, opening.id, { replacement: voucher, reason }, { actor }),
          ).rejects.toThrow(blocked);
          await expect(
            correctJournalEntries(
              tx,
              {
                ids: [opening.id],
                change: { kind: "account", from: id("1200"), to: id("1250") },
                reason,
              },
              { actor },
            ),
          ).rejects.toThrow(blocked);
          await expect(
            postVoucherEntry(tx, voucher, { actor, copyFrom: opening.id }),
          ).rejects.toThrow(blocked);
          await postVoucherEntry(tx, voucher, { actor });
          const options = { actor, entryId: opening.id, reason };
          await expect(correctOpeningBalance(tx, [...rows].reverse(), options)).rejects.toThrow(
            "変更がありません",
          );
          const nextRows = rows.map((row) =>
            row.accountId === id("1100") || row.accountId === id("3200")
              ? { ...row, amount: row.amount + 50000n }
              : row,
          );
          await expect(
            correctOpeningBalance(tx, nextRows, { ...options, reason: " " }),
          ).rejects.toThrow("理由");
          const corrected = await correctOpeningBalance(tx, nextRows, options);
          expect((await loadStoredEntry(tx, opening.id)).replacedById).toBe(corrected.id);
          expect(
            await tx.journalEntry.findFirst({ where: { reversalOfId: opening.id } }),
          ).toMatchObject({ entryDate: toDbDate(year.startDate), kind: "reversal" });
          expect(
            await tx.auditLog.findFirst({
              where: { action: "journal_entry.correct", entityId: opening.id },
            }),
          ).toMatchObject({ reason });
          expect((await loadOpeningBalance(tx)).entryId).toBe(corrected.id);
          await closeFiscalYearThrough(tx, year.id, { lockedThrough: "2026-04-30" }, { actor });
          await expect(
            correctOpeningBalance(tx, rows, { ...options, entryId: corrected.id }),
          ).rejects.toThrow("2026/04/30 まで締めている");
          await startYearEnd(tx, year.id, {}, { actor, today: "2027-04-01" });
          await closeYear(tx, year.id, {}, { actor });
          const next = await createNextFiscalYear(tx, { consumptionTax: "exempt" }, { actor });
          expect(next.no).toBe(9);
          const source = await loadReportSource(tx);
          const following = source.fiscalYears.find((y) => y.id === next.id)!;
          const tb = buildTrialBalance(source, {
            fiscalYear: following,
            from: following.startDate,
            to: following.endDate,
            preset: "year",
            segmentId: null,
          });
          expect(tb.balanceSheet.rows.find((row) => row.code === "1100")?.value).toMatchObject({
            opening: 1300000n,
            debit: 0n,
            credit: 0n,
          });
          expect(tb.balanceSheet.rows.find((row) => row.code === "3200")?.value.opening).toBe(
            130000n,
          );
          throw rollback;
        },
        { timeout: 30000 },
      ),
    ).rejects.toBe(rollback);
  }, 35000);

  it("starts at the company step", async () => {
    const progress = await getSetupProgress(prisma);
    expect(progress.current).toBe("company");
    expect(progress.ready).toBe(false);
    expect(await getCompany(prisma)).toBeNull();
  });

  it("Step 1 validates the company with owner-facing messages", async () => {
    const error = await rejectionOf(
      createCompany(
        prisma,
        {
          ...COMPANY,
          name: " ",
          foundedOn: "2026-02-30",
          fiscalYearEndMonth: "13",
          corporateNumber: "1999999999999",
        },
        { actor },
      ),
    );
    expect(issues(error)).toEqual({
      name: "商号を入力してください",
      foundedOn: "設立日は 2026-11-02 の形の日付にしてください",
      fiscalYearEndMonth: "決算月は 1〜12 にしてください",
      corporateNumber: "法人番号の検査用数字（先頭の 1 桁）が合いません。番号を確かめてください",
    });

    const mismatch = await rejectionOf(
      createCompany(
        prisma,
        {
          ...COMPANY,
          corporateNumber: fictionalCorporateNumber(),
          invoiceRegistrationNumber: `T${fictionalCorporateNumber("999999999998")}`,
        },
        { actor },
      ),
    );
    expect(Object.keys(issues(mismatch))).toEqual(["invoiceRegistrationNumber"]);
    expect(await prisma.company.count()).toBe(0);
  });

  it("Step 1 registers the company once, normalizing the numbers", async () => {
    const number = fictionalCorporateNumber();
    const company = await createCompany(
      prisma,
      {
        ...COMPANY,
        corporateNumber: `${number.slice(0, 4)}-${number.slice(4, 8)}-${number.slice(8)}`,
        invoiceRegistrationNumber: `t${number}`,
        invoiceRegisteredOn: "2026-11-02",
      },
      { actor },
    );
    expect(company).toMatchObject({
      name: "架空商会株式会社",
      foundedOn: "2026-11-02",
      fiscalYearEndMonth: 3,
      corporateNumber: number,
      invoiceRegistrationNumber: `T${number}`,
      invoiceRegisteredOn: "2026-11-02",
    });
    expect(await prisma.company.findFirstOrThrow()).toMatchObject({ fiscalYearStartMonth: 4 });
    expect((await getSetupProgress(prisma)).current).toBe("fiscal_year");
    expect(await auditCount("company.create")).toBe(1);

    await expect(createCompany(prisma, COMPANY, { actor })).rejects.toThrow(SettingsError);
    expect(await prisma.company.count()).toBe(1);
  });

  it("Step 1 can still change 決算月 before a fiscal year exists", async () => {
    const changed = await updateCompany(prisma, { ...COMPANY, fiscalYearEndMonth: 12 }, { actor });
    expect(changed.fiscalYearEndMonth).toBe(12);
    const restored = await updateCompany(prisma, COMPANY, { actor });
    expect(restored).toMatchObject({ fiscalYearEndMonth: 3, corporateNumber: null });
    expect(await auditCount("company.update")).toBe(2);
    // Saving the same values again writes nothing.
    await updateCompany(prisma, COMPANY, { actor });
    expect(await auditCount("company.update")).toBe(2);
  });

  it("Step 2 proposes 第 1 期 and checks the end date", async () => {
    const company = await getCompany(prisma);
    if (!company) throw new Error("company missing");
    expect(proposeFirstFiscalYear(company)).toEqual({
      startDate: "2026-11-02",
      endDate: "2027-03-31",
    });

    const wrongMonth = await rejectionOf(
      createFirstFiscalYear(prisma, { endDate: "2027-02-28", consumptionTax: "exempt" }, { actor }),
    );
    expect(wrongMonth).toBeInstanceOf(SettingsError);
    expect((wrongMonth as SettingsError).field).toBe("endDate");
    expect((wrongMonth as SettingsError).message).toContain("決算月（3 月）");

    const tooLong = await rejectionOf(
      createFirstFiscalYear(prisma, { endDate: "2028-03-31", consumptionTax: "exempt" }, { actor }),
    );
    expect((tooLong as SettingsError).message).toContain("1 年以内");
    expect(await prisma.fiscalYear.count()).toBe(0);
  });

  it("Step 2 creates 第 1 期; an exempt year is always tax-inclusive", async () => {
    const year = await createFirstFiscalYear(
      prisma,
      { endDate: "2027-03-31", consumptionTax: "exempt", accountingMethod: "tax_exclusive" },
      { actor },
    );
    expect(year).toMatchObject({
      no: 1,
      startDate: "2026-11-02",
      endDate: "2027-03-31",
      status: "open",
      consumptionTax: "exempt",
      accountingMethod: "tax_inclusive",
      entryCount: 0,
    });
    await expect(
      postOpeningBalance(prisma, [], { actor, no: 1, startDate: year.startDate }),
    ).rejects.toThrow("設立の期");
    expect((await getSetupProgress(prisma)).current).toBe("accounts");
    await expect(
      createFirstFiscalYear(prisma, { endDate: "2027-03-31", consumptionTax: "exempt" }, { actor }),
    ).rejects.toThrow(SettingsError);
  });

  it("leaves the founding date and 決算月 to 会計期間 once a fiscal year exists", async () => {
    const endMonth = await rejectionOf(
      updateCompany(prisma, { ...COMPANY, fiscalYearEndMonth: "12" }, { actor }),
    );
    expect(endMonth).toMatchObject({
      field: "fiscalYearEndMonth",
      message: "決算月は 設定 › 会計期間 の「期間を編集」で変えます",
    });
    const foundedOn = await rejectionOf(
      updateCompany(prisma, { ...COMPANY, foundedOn: "2026-11-05" }, { actor }),
    );
    expect(foundedOn).toMatchObject({ field: "foundedOn" });
    const company = await prisma.company.findFirstOrThrow();
    const seal =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aZ1sAAAAASUVORK5CYII=";
    const representative = "代表取締役 架空 花子";
    await prisma.company.update({ where: { id: company.id }, data: { invoiceSealImage: seal } });
    try {
      const before = await prisma.auditLog.count({ where: { entityId: company.id } });
      const renamed = await updateCompany(
        prisma,
        { ...COMPANY, representative },
        { actor },
        { buildingName: "架空ビル" },
      );
      expect(renamed.invoiceBuildingName).toBe("架空ビル");
      expect(await prisma.auditLog.count({ where: { entityId: company.id } })).toBe(before + 1);
      expect(renamed.representative).toBe(representative);
      const log = await prisma.auditLog.findFirstOrThrow({
        where: {
          entityId: company.id,
          action: "company.update",
          after: { path: ["representative"], equals: representative },
        },
      });
      expect(log.before).not.toHaveProperty("invoiceSealImage");
      expect(log.after).not.toHaveProperty("invoiceSealImage");
      expect(log.after).toMatchObject({ invoiceBuildingName: "架空ビル" });
    } finally {
      await prisma.company.update({
        where: { id: company.id },
        data: { invoiceSealImage: null, invoiceBuildingName: company.invoiceBuildingName },
      });
    }
  });

  it("corrects the founding date with 第 1 期, and the open deadlines follow", async () => {
    const rollback = new Error("rollback the corrected period");
    await expect(
      prisma.$transaction(
        async (tx) => {
          const year = await tx.fiscalYear.findFirstOrThrow();
          await syncCalendarItems(tx, { actor });
          const appoint = async (name: string, hiredOn: string) => {
            const { employee } = await createEmployee(
              tx,
              {
                name,
                kind: "officer",
                hiredOn,
                birthDate: "1980-04-10",
                basePay: 300_000n,
                commuteAllowance: 0n,
                socialInsured: false,
                employmentInsured: false,
                taxColumn: "kou",
                dependents: 0,
                residentTax: 0n,
              },
              { actor, today: "2026-11-20" },
            );
            await saveOfficerTerms(
              tx,
              {
                employeeId: employee.id,
                resolutionOn: hiredOn,
                reappointedOn: "",
                extraordinaryOn: "",
                bonusPlanned: true,
              },
              { actor },
            );
            return employee.id;
          };
          // The real founding date is 2026-11-20. One 就任日 is right, the other is still the old one.
          const officer = `payroll.officer.${await appoint("架空 太郎", "2026-11-20")}`;
          const founderId = await appoint("架空 花子", "2026-11-02");
          const founder = [
            `payroll.hire.${founderId}.social_insurance`,
            `payroll.officer.${founderId}.`,
          ];
          const rows = async (...ruleKeys: string[]) =>
            (
              await tx.calendarItem.findMany({
                where: { OR: ruleKeys.map((key) => ({ ruleKey: { startsWith: key } })) },
                orderBy: { ruleKey: "asc" },
              })
            ).map((row) => [row.ruleKey, fromDbDate(row.dueDate), row.completedAt !== null]);
          const filings = [
            "founding.blue-return-application",
            "founding.invoice-registration",
            "founding.salary-office-notice",
          ];
          expect(await rows(...filings)).toEqual([
            ["founding.blue-return-application", "2027-02-01", false],
            ["founding.invoice-registration", "2027-03-31", false],
            ["founding.salary-office-notice", "2026-12-02", false],
          ]);
          expect((await rows(officer)).map(([key]) => key)).toEqual([
            `${officer}.advance_bonus.2026-11-02.2026-11-20`,
            `${officer}.appointment`,
          ]);
          const founderRows = await rows(...founder);
          expect(founderRows).toEqual([
            [founder[0], "2026-11-07", false],
            [`${founder[1]}advance_bonus.2026-11-02.2026-11-02`, "2027-01-01", false],
          ]);
          // Filed before the correction: a completed deadline keeps its date and its completion.
          await tx.calendarItem.updateMany({
            where: {
              OR: [
                { ruleKey: "founding.salary-office-notice" },
                { ruleKey: { startsWith: `${officer}.advance_bonus.` } },
              ],
            },
            data: { completedAt: new Date(), completedBy: actor },
          });
          const [notice] = await rows(`${officer}.advance_bonus.`);

          const input = { id: year.id, foundedOn: "2026-11-20", endDate: "2027-09-30" };
          expect(await previewFiscalYearPeriod(tx, input)).toEqual({
            currentStartDate: "2026-11-02",
            startDate: "2026-11-20",
            currentEndDate: "2027-03-31",
            endDate: "2027-09-30",
            currentEndMonth: 3,
            endMonth: 9,
            affectedEntries: 0,
            blockedReason: null,
          });
          await updateFiscalYearPeriod(tx, input, { actor });
          expect(await getCompany(tx)).toMatchObject({
            foundedOn: "2026-11-20",
            fiscalYearEndMonth: 9,
          });
          expect(await listFiscalYears(tx)).toMatchObject([
            { no: 1, startDate: "2026-11-20", endDate: "2027-09-30" },
          ]);
          expect(await rows(...filings)).toEqual([
            ["founding.blue-return-application", "2027-02-19", false],
            ["founding.invoice-registration", "2027-09-30", false],
            ["founding.salary-office-notice", "2026-12-02", true],
          ]);
          // Appointed at the founding: no registration of its own; the filed notice stays filed.
          expect(await rows(officer)).toEqual([
            [`${officer}.advance_bonus.2026-11-20.2026-11-20`, notice?.[1], true],
          ]);
          // Entered with an earlier 就任日: the open deadlines count from the founding date.
          expect(await rows(...founder)).toEqual([
            [founder[0], "2026-11-25", false],
            [`${founder[1]}advance_bonus.2026-11-20.2026-11-20`, "2027-01-19", false],
          ]);
          const audited = await tx.auditLog.findMany({
            where: {
              action: {
                in: [
                  "fiscal_year.period_update",
                  "company.founded_on_update",
                  "company.fiscal_year_end_month_update",
                ],
              },
            },
            orderBy: { action: "asc" },
          });
          expect(audited.map(({ action, before, after }) => [action, before, after])).toEqual([
            ["company.fiscal_year_end_month_update", { endMonth: 3 }, { endMonth: 9 }],
            ["company.founded_on_update", { foundedOn: "2026-11-02" }, { foundedOn: "2026-11-20" }],
            [
              "fiscal_year.period_update",
              { startDate: "2026-11-02", endDate: "2027-03-31", endMonth: 3 },
              { startDate: "2026-11-20", endDate: "2027-09-30", endMonth: 9 },
            ],
          ]);

          // Moved back, the same rows return to their first keys and dates.
          await updateFiscalYearPeriod(
            tx,
            { id: year.id, foundedOn: "2026-11-02", endDate: "2027-03-31" },
            { actor },
          );
          expect(await rows(...founder)).toEqual(founderRows);
          await updateFiscalYearPeriod(tx, input, { actor });

          const next = await createNextFiscalYear(tx, { consumptionTax: "exempt" }, { actor });
          expect(next).toMatchObject({ startDate: "2027-10-01", endDate: "2028-09-30" });
          await expect(
            previewFiscalYearPeriod(tx, {
              id: next.id,
              foundedOn: "2027-10-02",
              endDate: "2028-09-30",
            }),
          ).rejects.toThrow("第 1 期だけ");
          expect((await previewFiscalYearPeriod(tx, input)).blockedReason).toContain("第 2 期");
          throw rollback;
        },
        { timeout: 30_000 },
      ),
    ).rejects.toBe(rollback);
  });

  it("Step 3 creates the standard data once (idempotent)", async () => {
    const first = await bootstrapStandardData(prisma, { actor });
    expect(first).toEqual({
      taxCategories: TAX_CATEGORIES.length,
      taxRateRules: STANDARD_TAX_RATE_RULES.length,
      segments: STANDARD_SEGMENTS.length,
      accounts: INITIAL_CHART_TEMPLATE.length,
    });
    const second = await bootstrapStandardData(prisma, { actor });
    expect(second).toEqual({ taxCategories: 0, taxRateRules: 0, segments: 0, accounts: 0 });
    expect(await prisma.account.count()).toBe(INITIAL_CHART_TEMPLATE.length);
    expect(await prisma.subAccount.count()).toBe(0);
    expect(await auditCount("standard_data.bootstrap")).toBe(1);

    const { defaults } = await loadInvoiceFormOptions(prisma);
    expect(defaults.revenueAccountId).toBe(
      (await prisma.account.findUniqueOrThrow({ where: { code: "4000" } })).id,
    );
    expect(defaults.segmentId).toBe(
      (await prisma.segment.findUniqueOrThrow({ where: { code: "corporate" } })).id,
    );
    expect(await prisma.segment.findMany({ select: { name: true } })).toEqual([{ name: "共通" }]);
    expect(await prisma.account.findUnique({ where: { code: "4010" } })).toBeNull();
    expect(await prisma.account.findUnique({ where: { code: "4000" } })).toMatchObject({
      name: "売上高",
      standardChart: true,
    });
    expect((await getSetupProgress(prisma)).current).toBe("wallets");
  });

  it("Stripe 口座の作成時だけ残高科目を追加する", async () => {
    const options = { actor };
    await bootstrapStandardData(prisma, options);
    const where = { code: "1150" };
    expect(await prisma.account.count({ where })).toBe(0);
    await expect(
      createWallets(
        prisma,
        [
          { kind: "stripe", name: "決済一" },
          { kind: "other", name: "預け金" },
        ],
        options,
      ),
    ).rejects.toThrow();
    expect(await prisma.account.count({ where })).toBe(0);
    // 後の手順は口座がない状態から始めるため、作成した分は戻す。
    const rollback = new Error("rollback stripe wallets");
    await expect(
      prisma.$transaction(async (tx) => {
        const first = await createWallet(tx, { kind: "stripe", name: "決済一" }, options);
        const account = await tx.account.findUniqueOrThrow({ where });
        expect(account).toMatchObject({
          name: "Stripe 残高",
          standardChart: true,
          isCashLike: true,
        });
        expect(first.accountId).toBe(account.id);
        const second = await createWallet(tx, { kind: "stripe", name: "決済二" }, options);
        expect(second.accountId).toBe(account.id);
        expect(await tx.account.count()).toBe(INITIAL_CHART_TEMPLATE.length + 1);
        expect(await tx.auditLog.count({ where: { action: "account.create" } })).toBe(1);
        expect((await bootstrapStandardData(tx, options)).accounts).toBe(0);
        throw rollback;
      }),
    ).rejects.toBe(rollback);
  });

  it("Step 4 can be postponed and resumed", async () => {
    const skipped = await skipSetupStep(prisma, "wallets", { actor });
    expect(skipped.current).toBe("opening");
    expect(skipped.skipped.wallets).toBe(true);
    expect(await auditCount("setup.skip")).toBe(1);
  });

  it("Step 4 rejects a bad row without creating any wallet", async () => {
    const other = await rejectionOf(
      createWallets(
        prisma,
        [
          { name: "架空銀行 普通", kind: "bank" },
          { name: "預け金", kind: "other" },
        ],
        { actor },
      ),
    );
    expect(other).toMatchObject({ field: "wallets.1.accountId" });
    const duplicate = await rejectionOf(
      createWallets(
        prisma,
        [
          { name: "架空銀行 普通", kind: "bank" },
          { name: "架空銀行 普通", kind: "bank" },
        ],
        { actor },
      ),
    );
    expect(duplicate).toMatchObject({ field: "wallets.1.name" });
    expect(await prisma.wallet.count()).toBe(0);
    expect(await prisma.subAccount.count()).toBe(0);
  });

  it("Step 4 links each wallet to the account of its kind with a sub-account of its name", async () => {
    const created = await createWallets(
      prisma,
      [
        { name: "架空銀行 普通", kind: "bank", openingBalance: "" },
        { name: "役員立替", kind: "owner" },
      ],
      { actor },
    );
    expect(created.map((wallet) => [wallet.accountCode, wallet.subAccountName])).toEqual([
      ["1100", "架空銀行 普通"],
      ["2400", "役員立替"],
    ]);
    expect(created[0]).toMatchObject({ openingBalance: null, openingBalanceDate: null });
    expect(await auditCount("wallet.create")).toBe(2);
    expect(await auditCount("sub_account.create")).toBe(2);
    const progress = await getSetupProgress(prisma);
    expect(progress.skipped.wallets).toBe(false);
    expect(progress.current).toBe("opening");
  });

  it("ensures cash and owner wallets without duplicates and audits reactivation", async () => {
    const existingOwnerId = await walletId("役員立替");
    const first = await ensureDefaultWallets(prisma, { actor });
    expect(first.cash).toMatchObject({ name: "現金", kind: "cash", accountCode: "1000" });
    expect(first.owner).toMatchObject({ id: existingOwnerId, kind: "owner", accountCode: "2400" });
    expect(await auditCount("wallet.create")).toBe(3);
    expect(await auditCount("sub_account.create")).toBe(3);

    const repeated = await ensureDefaultWallets(prisma, { actor });
    expect(repeated).toMatchObject({ cash: { id: first.cash.id }, owner: { id: first.owner.id } });
    expect(await auditCount("wallet.create")).toBe(3);

    await setWalletActive(prisma, { id: first.owner.id, isActive: false }, { actor });
    const restored = await ensureDefaultWallets(prisma, { actor });
    expect(restored.owner).toMatchObject({ id: first.owner.id, isActive: true });
    expect(await auditCount("wallet.deactivate")).toBe(1);
    expect(await auditCount("wallet.activate")).toBe(1);
  });

  async function walletId(name: string): Promise<string> {
    const wallet = (await listWallets(prisma)).find((item) => item.name === name);
    if (!wallet) throw new Error(`wallet ${name} missing`);
    return wallet.id;
  }

  async function openingInput(): Promise<OpeningInput> {
    return {
      capital: { date: "2026-11-02", amount: "50,000", walletId: await walletId("架空銀行 普通") },
      formationCosts: [
        {
          description: "登録免許税",
          amount: "150,000",
          date: "2026-11-02",
          paidFromWalletId: await walletId("役員立替"),
          taxCategoryCode: "purchase_out",
        },
        {
          description: "定款認証",
          amount: "１５０００",
          date: "2026-11-02",
          paidFromWalletId: "",
          taxCategoryCode: "purchase_exempt",
        },
      ],
      startupCosts: [],
    };
  }

  it("Step 5 previews the entries and names the faulty field", async () => {
    const bank = await walletId("架空銀行 普通");
    const preview = await previewOpeningEntries(prisma, {
      ...(await openingInput()),
      startupCosts: [
        {
          description: "開業前の備品",
          amount: "3,300",
          date: "2026-12-01",
          paidFromWalletId: bank,
          taxCategoryCode: "purchase_10",
        },
      ],
    });
    expect(preview.entries.map((entry) => entry.description)).toEqual([
      "資本金の払込",
      "登録免許税",
      "定款認証",
      "開業前の備品",
    ]);
    expect(
      preview.entries.map((entry) =>
        entry.lines.map((item) => `${item.side} ${item.accountName} ${String(item.amount)}`),
      ),
    ).toEqual([
      ["debit 普通預金 50000", "credit 資本金 50000"],
      ["debit 創立費 150000", "credit 役員借入金 150000"],
      ["debit 創立費 15000", "credit 役員借入金 15000"],
      ["debit 開業費 3300", "credit 普通預金 3300"],
    ]);
    expect(preview.entries[0]?.lines[0]?.subAccountName).toBe("架空銀行 普通");
    expect(preview.entries[2]?.lines[1]?.subAccountName).toBeNull();
    expect(preview.debitTotal).toBe(218_300n);
    expect(preview.creditTotal).toBe(218_300n);
    expect(await prisma.journalEntry.count()).toBe(0);

    const base = await openingInput();
    const outside = await rejectionOf(
      previewOpeningEntries(prisma, {
        ...base,
        formationCosts: [{ ...base.formationCosts[0]!, date: "2026-10-01" }],
      }),
    );
    expect(outside).toMatchObject({ field: "formationCosts.0.date" });
    const unknownWallet = await rejectionOf(
      previewOpeningEntries(prisma, { ...base, capital: { ...base.capital, walletId: "missing" } }),
    );
    expect(unknownWallet).toMatchObject({ field: "capital.walletId" });
    const zero = await rejectionOf(
      previewOpeningEntries(prisma, {
        ...base,
        formationCosts: [{ ...base.formationCosts[0]!, amount: "0" }],
      }),
    );
    expect(issues(zero)).toEqual({ "formationCosts.0.amount": "金額は 1 円以上にしてください" });
  });

  it("Step 5 can be postponed, then registered later", async () => {
    const skipped = await skipSetupStep(prisma, "opening", { actor });
    expect(skipped.current).toBe("complete");
    expect(skipped.skipped.opening).toBe(true);
  });

  it("Step 5 registers the opening entries: 普通預金 50,000 / 資本金 50,000 and 創立費 / 役員借入金", async () => {
    const posted = await postOpeningEntries(prisma, await openingInput(), { actor });
    expect(posted.map((entry) => [entry.no, entry.kind, entry.sourceKind])).toEqual([
      [1, "opening", "system"],
      [2, "opening", "system"],
      [3, "opening", "system"],
    ]);
    const corporate = await prisma.segment.findUniqueOrThrow({ where: { code: "corporate" } });
    for (const entry of posted) {
      for (const item of entry.lines) expect(item.segmentId).toBe(corporate.id);
    }

    const fiscalYear = await prisma.fiscalYear.findFirstOrThrow({ where: { no: 1 } });
    const tb = await loadTrialBalance(prisma, fiscalYear.id);
    expect(() => assertTrialBalanceIdentity(tb)).not.toThrow();
    const balances = Object.fromEntries(tb.rows.map((row) => [row.code, row.balance]));
    expect(balances).toEqual({
      "1100": 50_000n,
      "1700": 165_000n,
      "2400": 165_000n,
      "3000": 50_000n,
    });
    expect(tb.totals).toMatchObject({
      assets: 215_000n,
      liabilities: 165_000n,
      equity: 50_000n,
      netIncome: 0n,
    });
    assertSequence(await prisma.journalEntry.findMany({ select: { no: true } }));
    expect(await auditCount("journal_entry.post")).toBe(3);

    const progress = await getSetupProgress(prisma);
    expect(progress.current).toBe("complete");
    expect(progress.skipped.opening).toBe(false);
  });

  it("does not move the founding date past an entry", async () => {
    const [year] = await listFiscalYears(prisma);
    if (!year) throw new Error("fiscal year missing");
    const preview = (foundedOn: string) =>
      previewFiscalYearPeriod(prisma, { id: year.id, foundedOn, endDate: year.endDate });
    const later = await preview("2026-11-20");
    expect(later.affectedEntries).toBeGreaterThan(0);
    expect(later.blockedReason).toContain("変更範囲に仕訳があります");
    const input = { id: year.id, foundedOn: "2026-11-20", endDate: year.endDate };
    await expect(updateFiscalYearPeriod(prisma, input, { actor })).rejects.toThrow(
      "変更範囲に仕訳があります",
    );
    expect(await getCompany(prisma)).toMatchObject({ foundedOn: "2026-11-02" });
    expect(await preview("2026-11-01")).toMatchObject({ affectedEntries: 0, blockedReason: null });
  });

  it("refuses a second registration of the opening entries", async () => {
    const error = await rejectionOf(postOpeningEntries(prisma, await openingInput(), { actor }));
    expect(error).toBeInstanceOf(SettingsError);
    expect(await prisma.journalEntry.count()).toBe(3);
    const registered = await loadOpeningEntries(prisma);
    expect(registered.entries.map((entry) => entry.no)).toEqual([1, 2, 3]);
    expect(registered.debitTotal).toBe(215_000n);
  });

  it("derives the cash position for the home", async () => {
    const cash = await loadCashPosition(prisma, "2026-11-30");
    expect(cash.total).toBe(50_000n);
    expect(cash.wallets.map((wallet) => [wallet.name, wallet.balance])).toEqual([
      ["架空銀行 普通", 50_000n],
      ["現金", 0n],
    ]);
    expect((await loadCashPosition(prisma, "2026-11-01")).total).toBe(0n);
  });

  it("creates the next fiscal year and edits the consumption tax of a year", async () => {
    const otherMonth = await rejectionOf(
      createNextFiscalYear(prisma, { endDate: "2027-09-30", consumptionTax: "general" }, { actor }),
    );
    expect(otherMonth).toMatchObject({
      field: "endDate",
      message:
        "終了日は決算月（3 月）の日付にしてください。決算月は、期を作った後に「期間を編集」で変えます",
    });
    const year2 = await createNextFiscalYear(prisma, { consumptionTax: "general" }, { actor });
    expect(year2).toMatchObject({
      no: 2,
      startDate: "2027-04-01",
      endDate: "2028-03-31",
      consumptionTax: "general",
      accountingMethod: "tax_exclusive",
    });
    const exempt = await updateFiscalYear(
      prisma,
      { id: year2.id, consumptionTax: "exempt", accountingMethod: "tax_exclusive" },
      { actor },
    );
    expect(exempt.accountingMethod).toBe("tax_inclusive");
    const simplified = await updateFiscalYear(
      prisma,
      { id: year2.id, consumptionTax: "simplified", accountingMethod: "tax_inclusive" },
      { actor },
    );
    expect(simplified).toMatchObject({
      consumptionTax: "simplified",
      accountingMethod: "tax_inclusive",
    });
    const years = await listFiscalYears(prisma);
    expect(years.map((year) => [year.no, year.entryCount])).toEqual([
      [1, 3],
      [2, 0],
    ]);
    expect(await auditCount("fiscal_year.create")).toBe(2);
    expect(await auditCount("fiscal_year.update")).toBe(2);
  });

  it("summarizes the settings for the index", async () => {
    const summary = await getSettingsSummary(prisma, { today: "2026-12-01" });
    expect(summary).toEqual({
      companyName: "架空商会株式会社",
      fiscalYear: {
        no: 1,
        startDate: "2026-11-02",
        endDate: "2027-03-31",
        consumptionTax: "exempt",
      },
      counts: {
        accounts: INITIAL_CHART_TEMPLATE.length,
        taxCategories: TAX_CATEGORIES.length,
        wallets: 3,
        partners: 0,
        segments: STANDARD_SEGMENTS.length,
        memoTags: 0,
      },
    });
    expect((await getSettingsSummary(prisma, { today: "2027-05-01" })).fiscalYear?.no).toBe(2);
    expect((await getSettingsSummary(prisma, { today: "2026-10-01" })).fiscalYear?.no).toBe(1);
  });

  it("left an audit row for every write and none for reads", async () => {
    const actions = await prisma.auditLog.groupBy({
      by: ["action"],
      _count: { _all: true },
      orderBy: { action: "asc" },
    });
    expect(Object.fromEntries(actions.map((row) => [row.action, row._count._all]))).toEqual({
      "company.create": 1,
      "company.update": 3,
      "expense_item.bootstrap": 1,
      "fiscal_year.create": 2,
      "fiscal_year.update": 2,
      "journal_entry.post": 3,
      "setup.skip": 2,
      "standard_data.bootstrap": 1,
      "sub_account.create": 3,
      "wallet.activate": 1,
      "wallet.create": 3,
      "wallet.deactivate": 1,
    });
    expect(await prisma.auditLog.count({ where: { actor: { not: actor } } })).toBe(0);
  });
});
