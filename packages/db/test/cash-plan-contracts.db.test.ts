import { randomBytes } from "node:crypto";
import { buildCashflowForecast, buildMonthlyCashflow } from "@niho-finance/reports";
import { describe, expect, it } from "vitest";
import {
  createRecurringItem,
  createServiceContract,
  decideServiceRenewal,
  getServiceContract,
  loadCashflowInputs,
  loadCashPlan,
  loadReportSource,
  newId,
  recordServiceReceipt,
  registerDocument,
} from "../src";
import { hasTestDatabase } from "./support/database";
import { testPrisma } from "./support/prisma";
import { createFiscalYear } from "./support/refs";

describe.skipIf(!hasTestDatabase)("cash plan contract integration", () => {
  it("projects the payment and expense separately and hands confirmed payments to payables", async () => {
    const actor = "fictional-cash-plan@example.com";
    const rollback = new Error("Roll back the contract");
    await expect(
      testPrisma().$transaction(
        async (db) => {
          await createFiscalYear(db, {
            no: 23901,
            startDate: "2033-12-01",
            endDate: "2034-11-30",
            tax: { consumptionTax: "exempt", accountingMethod: "tax_inclusive" },
          });
          const account = await db.account.findUniqueOrThrow({ where: { code: "5100" } });
          const wallet = await db.wallet.findFirstOrThrow({
            where: { kind: "bank", isActive: true },
          });
          const partner = await db.partner.create({
            data: {
              id: newId(),
              name: "架空メンテナンス株式会社",
              kind: "vendor",
              isIndividual: false,
              defaultAccountId: account.id,
            },
          });
          const document = async (kind: "other" | "invoice_in") =>
            (
              await registerDocument(
                db,
                {
                  storageKey: `documents/2033/12/${newId()}.pdf`,
                  originalName: kind === "other" ? "架空の契約書.pdf" : "架空の請求書.pdf",
                  kind,
                  source: "upload",
                  mime: "application/pdf",
                  byteSize: 4096,
                  sha256: randomBytes(32).toString("hex"),
                },
                { actor },
              )
            ).document.id;
          const id = await createServiceContract(
            db,
            {
              partnerId: partner.id,
              contractDocumentId: await document("other"),
              work: "架空の保守業務",
              startsOn: "2033-12-01",
              endsOn: "2034-12-31",
              rate: "178000",
              dueDay: 20,
              feeKind: "none",
            },
            actor,
          );
          const recurring = {
            accountId: account.id,
            walletId: wallet.id,
            amount: "178000",
            frequency: "monthly",
            dayOfMonth: "20",
            direction: "withdrawal",
            startDate: "2034-01-01",
            endDate: "2034-01-31",
          } as const;
          await createRecurringItem(
            db,
            { ...recurring, name: "同じ契約の定期取引", partnerId: partner.id },
            { actor },
          );
          await createRecurringItem(db, { ...recurring, name: "別の定期取引" }, { actor });

          const start = "2033-12-15";
          const source = await loadReportSource(db);
          const forecast = buildCashflowForecast(
            source,
            await loadCashflowInputs(db, { start, days: 90 }),
            { start, days: 90 },
          );
          expect(forecast.events.filter((event) => event.date === "2034-01-20")).toEqual(
            expect.arrayContaining([
              expect.objectContaining({ kind: "contract", contractId: id, amount: -178000n }),
              expect.objectContaining({ kind: "recurring", label: "別の定期取引" }),
            ]),
          );
          expect(forecast.events.some((event) => event.label === "同じ契約の定期取引")).toBe(false);
          expect(forecast.notes).toContainEqual({
            kind: "recurringCoveredByContract",
            names: ["同じ契約の定期取引"],
          });
          expect(buildMonthlyCashflow(source, forecast).rows).toEqual(
            expect.arrayContaining([expect.objectContaining({ key: "out:contracts" })]),
          );

          const rows = (plan: Awaited<ReturnType<typeof loadCashPlan>>) =>
            plan.view.movements.filter((row) => row.key === `contract:${id}`);
          const initial = rows(await loadCashPlan(db, start));
          expect(initial).toEqual(
            expect.arrayContaining([
              expect.objectContaining({ cashMonth: "2034-01", amount: -178000n, profit: 0n }),
              expect.objectContaining({ profitMonth: "2033-12", amount: 0n, profit: -178000n }),
              expect.objectContaining({ profitMonth: "2034-11", amount: 0n, profit: -178000n }),
            ]),
          );
          expect(initial.some((row) => row.cashMonth === "2034-12")).toBe(false);

          const asset = await db.account.findUniqueOrThrow({ where: { code: "1520" } });
          await db.partner.update({
            where: { id: partner.id },
            data: { defaultAccountId: asset.id },
          });
          const assetSource = await loadReportSource(db);
          const assetForecast = buildCashflowForecast(
            assetSource,
            await loadCashflowInputs(db, { start, days: 90 }),
            { start, days: 90 },
          );
          expect(assetForecast.events).toEqual(
            expect.arrayContaining([
              expect.objectContaining({ contractId: id, accountId: asset.id }),
            ]),
          );
          expect(buildMonthlyCashflow(assetSource, assetForecast).rows).toEqual(
            expect.arrayContaining([expect.objectContaining({ key: "out:investing" })]),
          );
          const assetPlan = rows(await loadCashPlan(db, start));
          expect(assetPlan.length).toBeGreaterThan(0);
          expect(assetPlan.every((row) => row.profit === 0n)).toBe(true);
          await db.partner.update({
            where: { id: partner.id },
            data: { defaultAccountId: account.id },
          });

          const contract = await getServiceContract(db, id);
          const first = contract?.installments[0];
          if (!first) throw new Error("Expected the first contract installment");
          await recordServiceReceipt(
            db,
            id,
            {
              documentId: await document("invoice_in"),
              installmentId: first.id,
              receivedOn: "2033-12-31",
              actualAmount: "181000",
              taxCategoryCode: "purchase_10",
            },
            { actor, today: "2033-12-31" },
          );
          const after = await loadCashPlan(db, "2033-12-31");
          expect(
            rows(after).some((row) => row.cashMonth === "2034-01" || row.profitMonth === "2033-12"),
          ).toBe(false);
          expect(after.view.movements).toEqual(
            expect.arrayContaining([
              expect.objectContaining({
                cashMonth: "2034-01",
                amount: -181000n,
                sourceHref: "/payables",
              }),
              expect.objectContaining({
                key: `profit:${account.id}`,
                profitMonth: "2033-12",
                profit: -181000n,
              }),
            ]),
          );
          expect(after.contractOverlap).toEqual(["同じ契約の定期取引"]);

          await decideServiceRenewal(
            db,
            id,
            { renewal: "end", terminationOn: "2034-02-15" },
            actor,
          );
          const shortened = rows(await loadCashPlan(db, "2033-12-31"));
          expect(shortened.some((row) => row.profitMonth === "2034-03")).toBe(false);
          expect(shortened.some((row) => row.profitMonth === "2034-02")).toBe(true);
          throw rollback;
        },
        { timeout: 15_000 },
      ),
    ).rejects.toBe(rollback);
  });
});
