import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  cancelServiceContract,
  createServiceContract,
  attachServiceContractDocument,
  createWallet,
  decideServiceRenewal,
  getServiceContract,
  listCalendarItems,
  loadActionCenter,
  loadFeeReports,
  newId,
  payPayable,
  recordContractNotice,
  recordServiceReceipt,
  registerDocument,
  setPartnerSpecifiedContractor,
} from "../src";
import { hasTestDatabase } from "./support/database";
import { testPrisma } from "./support/prisma";
import { createFiscalYear } from "./support/refs";

const actor = "fictional-contracts@example.com";

describe.skipIf(!hasTestDatabase)("service contracts", () => {
  it("records planned terms, evidence, receipt-date tax and fee settlement together", async () => {
    const rollback = new Error("roll back contract fixtures");
    await expect(
      testPrisma().$transaction(
        async (db) => {
          await createFiscalYear(db, {
            no: 23801,
            startDate: "2031-09-01",
            endDate: "2031-10-31",
            tax: { consumptionTax: "general", accountingMethod: "tax_exclusive" },
          });
          const partner = await db.partner.create({
            data: { id: newId(), name: "架空契約制作室", kind: "vendor", isIndividual: true },
          });
          await setPartnerSpecifiedContractor(db, partner.id, true, actor);
          async function evidence(
            originalName: string,
            kind: "other" | "invoice_in" = "invoice_in",
          ) {
            return (
              await registerDocument(
                db,
                {
                  storageKey: `documents/2031/09/${newId()}.pdf`,
                  originalName,
                  kind,
                  source: "upload",
                  mime: "application/pdf",
                  byteSize: 4096,
                  sha256: randomBytes(32).toString("hex"),
                },
                { actor },
              )
            ).document.id;
          }
          const contractDocumentId = await evidence("架空契約書.pdf", "other");
          const input = {
            partnerId: partner.id,
            contractDocumentId,
            work: "架空の誌面制作",
            startsOn: "2031-09-01",
            endsOn: "2032-02-29",
            rate: "110000",
            feeKind: "creative" as const,
            dueDay: 29,
          };
          await expect(
            createServiceContract(db, { ...input, dueMonths: 3 }, actor),
          ).rejects.toThrow("60 日以内");
          const other = await db.partner.create({
            data: { id: newId(), name: "架空の委託先", kind: "vendor" },
          });
          const later = await createServiceContract(
            db,
            { ...input, partnerId: other.id, isIndividual: true, contractDocumentId: null },
            actor,
          );
          expect(await getServiceContract(db, later)).toMatchObject({
            contractDocument: null,
            partner: { isIndividual: true },
          });
          await attachServiceContractDocument(db, later, contractDocumentId, actor);
          expect(await getServiceContract(db, later)).toMatchObject({
            contractDocument: { id: contractDocumentId },
          });
          await expect(
            attachServiceContractDocument(db, later, contractDocumentId, actor),
          ).rejects.toThrow("未登録");
          const exempt = await createServiceContract(
            db,
            { ...input, partnerId: other.id, feeKind: "none" },
            actor,
          );
          const exemptDocument = await recordServiceReceipt(
            db,
            exempt,
            {
              documentId: await evidence("架空の対象外の請求書.pdf"),
              installmentId: (await getServiceContract(db, exempt))!.installments[0]!.id,
              receivedOn: "2031-09-30",
              taxCategoryCode: "purchase_10",
            },
            { actor, today: "2031-09-30" },
          );
          expect(
            await db.document.findUniqueOrThrow({
              where: { id: exemptDocument },
              select: { payableEntry: { select: { payableWithholding: true } } },
            }),
          ).toMatchObject({ payableEntry: { payableWithholding: { kind: "none" } } });
          const id = await createServiceContract(db, input, actor);
          const row = (await getServiceContract(db, id))!;
          expect(row.installments).toHaveLength(6);
          expect(row.installments[0]).toMatchObject({
            plannedOn: "2031-09-30",
            dueOn: "2031-10-29",
            receivedOn: null,
          });
          expect(
            (await loadActionCenter(db, "2032-01-15")).items.find(
              (item) => item.key === `service-contract:${id}`,
            )?.status,
          ).toBe("条件の明示が未記録");
          await recordContractNotice(
            db,
            id,
            {
              kind: "disclosure",
              recordedOn: "2031-09-01",
              method: "書面",
              documentId: contractDocumentId,
            },
            actor,
            "2031-09-01",
          );
          const actions = await loadActionCenter(db, "2032-01-28");
          expect(
            actions.items
              .filter((item) => item.href?.startsWith(`/payables/contracts/${id}`))
              .map((item) => item.status),
          ).toEqual(["更新するか未定"]);
          await decideServiceRenewal(db, id, { renewal: "end" }, actor);
          await recordContractNotice(
            db,
            id,
            {
              kind: "notice",
              recordedOn: "2031-10-01",
              method: "電子メール",
              documentId: await evidence("架空予告.pdf", "other"),
            },
            actor,
            "2031-10-01",
          );
          expect(
            (await listCalendarItems(db))
              .flatMap((group) => group.open)
              .some((item) => item.id.endsWith(id)),
          ).toBe(false);

          const bank = await createWallet(
            db,
            { name: "架空の契約支払口座", kind: "bank" },
            { actor },
          );
          for (const [index, receivedOn, expectedCredit] of [
            [0, "2031-09-30", 3000n],
            [1, "2031-10-01", 0n],
          ] as const) {
            const receipt = {
              documentId: await evidence(`架空請求書${index + 1}.pdf`),
              installmentId: row.installments[index]!.id,
              receivedOn,
              taxCategoryCode: "purchase_10",
            };
            if (index === 0) {
              await expect(
                recordServiceReceipt(
                  db,
                  id,
                  { ...receipt, actualAmount: "100000" },
                  { actor, today: receivedOn },
                ),
              ).rejects.toThrow("理由");
            }
            const documentId = await recordServiceReceipt(
              db,
              id,
              {
                ...receipt,
                ...(index === 0 ? { actualAmount: "110000", baseAmount: "100000" } : {}),
              },
              { actor, today: receivedOn },
            );
            const doc = await db.document.findUniqueOrThrow({
              where: { id: documentId },
              include: { payableEntry: { include: { lines: { include: { account: true } } } } },
            });
            expect(
              doc.payableEntry?.lines.filter(
                (line) => line.side === "debit" && line.account.code !== "1400",
              ),
            ).toHaveLength(1);
            expect(
              doc.payableEntry?.lines.find((line) => line.account.name === "仮払消費税")?.amount ??
                0n,
            ).toBe(expectedCredit);
            if (index === 0) {
              await payPayable(
                db,
                documentId,
                {
                  paidOn: "2031-10-01",
                  walletId: bank.id,
                  amount: "99790",
                  walletTransactionId: "",
                },
                { actor },
              );
            }
          }
          const report = await loadFeeReports(db, 2031);
          expect(
            report.aggregation.payees.find((payee) => payee.partner.id === partner.id),
          ).toBeDefined();
          const audit = await db.auditLog.findMany({
            where: { entityId: id },
            select: { action: true },
          });
          expect(audit.map((item) => item.action)).toEqual(
            expect.arrayContaining([
              "service_contract.create",
              "service_contract.disclosure",
              "service_contract.notice",
              "service_contract.receipt",
            ]),
          );
          throw rollback;
        },
        { timeout: 15_000 },
      ),
    ).rejects.toBe(rollback);
  });
  it("preserves cancelled renewals and adjusts the final month after termination and partner merge", async () => {
    const rollback = new Error("roll back renewal fixtures");
    await expect(
      testPrisma().$transaction(
        async (db) => {
          const source = await db.partner.create({
            data: { id: newId(), name: "架空の契約元", kind: "vendor" },
          });
          const target = await db.partner.create({
            data: { id: newId(), name: "架空の契約先", kind: "vendor" },
          });
          const doc = (
            await registerDocument(
              db,
              {
                storageKey: `documents/2031/11/${newId()}.pdf`,
                originalName: "架空契約書.pdf",
                kind: "other",
                source: "upload",
                mime: "application/pdf",
                byteSize: 4096,
                sha256: randomBytes(32).toString("hex"),
              },
              { actor },
            )
          ).document.id;
          const input = {
            partnerId: source.id,
            contractDocumentId: doc,
            work: "架空の制作",
            startsOn: "2031-10-01",
            endsOn: "2031-12-31",
            rate: "100000",
          };
          const id = await createServiceContract(db, input, actor);
          await decideServiceRenewal(
            db,
            id,
            { renewal: "end", terminationOn: "2031-11-15" },
            actor,
          );
          const contract = (await getServiceContract(db, id))!;
          expect(contract.feeKind).toBe("unknown");
          expect(contract.installments[1]).toMatchObject({
            plannedOn: "2031-11-15",
            dueOn: "2031-12-31",
            active: true,
          });
          expect(contract.installments[2]?.active).toBe(false);
          const next = {
            ...input,
            renewedFromId: id,
            startsOn: "2031-11-16",
            endsOn: "2032-01-31",
          };
          const cancelled = await createServiceContract(db, next, actor);
          await cancelServiceContract(db, cancelled, "架空の訂正", actor);
          const replacement = await createServiceContract(db, next, actor);
          expect(replacement).not.toBe(cancelled);
          const cancelledRow = await db.serviceContract.findUniqueOrThrow({
            where: { id: cancelled },
          });
          expect(cancelledRow.renewedFromId).toBe(id);
          expect(cancelledRow.cancelledAt).toBeInstanceOf(Date);
          await setPartnerSpecifiedContractor(db, target.id, true, actor);
          await db.partner.update({
            where: { id: source.id },
            data: { mergedIntoId: target.id, isActive: false },
          });
          await setPartnerSpecifiedContractor(db, target.id, true, actor);
          expect(await db.serviceContract.findUniqueOrThrow({ where: { id } })).toMatchObject({
            subject: true,
          });
          expect(
            await db.serviceContract.findUniqueOrThrow({ where: { id: replacement } }),
          ).toMatchObject({ subject: true });
          throw rollback;
        },
        { timeout: 15_000 },
      ),
    ).rejects.toBe(rollback);
  });
});
