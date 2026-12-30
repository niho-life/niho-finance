import { randomBytes } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import {
  APPROVAL_SKIPPED_LABEL,
  cancelExpensePayment,
  countActionEvidence,
  createUser,
  expenseReportHistory,
  expensePostingTaxes,
  expenseReportLines,
  loadExpenseOverview,
  expenseSettlementCsv,
  exportExpenseReportCsv,
  saveExpenseItem,
  getExpenseReport,
  listExpenseItems,
  loadExpenseSettlement,
  listExpenseReports,
  payExpenseClaims,
  postSimpleEntry,
  registerPayable,
  saveExpenseReport,
  submitExpenseClaim,
  transitionExpenseReport,
  updateDocument,
  type ExpenseReportActor,
} from "../src";
import { newId } from "../src/ids";
import type { PrismaClient } from "../src/prisma";
import { hasTestDatabase } from "./support/database";
import { testPrisma } from "./support/prisma";
import { createFiscalYear } from "./support/refs";

describe.skipIf(!hasTestDatabase)("employee expense reports", () => {
  it("keeps tax, distance and the submitted price through correction, payment and export", async () => {
    const rollback = new Error("roll back expense item fixtures");
    await expect(
      testPrisma().$transaction(
        async (tx) => {
          const owner = await tx.user.findUniqueOrThrow({ where: { email: "owner@example.com" } });
          const approver = { id: owner.id, email: owner.email, role: "owner" as const };
          const employee = await tx.employee.create({
            data: {
              id: newId(),
              name: "架空 申請者",
              kind: "employee",
              birthDate: new Date("1998-01-01"),
              basePay: 0n,
              employmentInsured: false,
              socialInsured: false,
              taxColumn: "kou",
            },
          });
          const member = await createUser(
            tx,
            {
              email: "distance@example.com",
              role: "employee",
              employeeId: employee.id,
              managerId: owner.id,
            },
            { actor: owner.email },
          );
          const actor = { id: member.id, email: member.email, role: "employee" as const };
          const year = await createFiscalYear(tx, {
            no: 523,
            startDate: "2180-04-01",
            endDate: "2181-03-31",
            lockedThrough: "2180-04-30",
            tax: { consumptionTax: "general", accountingMethod: "tax_inclusive" },
          });
          const item = (await listExpenseItems(tx)).find((row) => row.transportDefault)!;
          const car = await saveExpenseItem(
            tx,
            {
              name: "架空の距離精算",
              isActive: true,
              transportDefault: false,
              accountId: item.accountId,
              taxCategoryCode: "purchase_10",
              unitPriceTenths: 105,
            },
            owner.email,
          );
          const travel = {
            itemId: car.id,
            description: "架空の移動",
            spentOn: "2180-05-01" as const,
            amount: "9999",
            taxRate: "8",
            registration: "none",
            distance: {
              departure: "架空駅",
              arrival: "架空港",
              direction: "round_trip",
              distanceTenths: "15",
              unitPriceTenths: 999,
            },
          };
          const receipt = await tx.document.create({
            data: {
              id: newId(),
              storageKey: "documents/" + newId() + ".pdf",
              sha256: randomBytes(32).toString("hex"),
              mime: "application/pdf",
              byteSize: 100,
              kind: "receipt",
              source: "upload",
              uploadedBy: actor.email,
              amount: 200n,
            },
          });
          const split = {
            spentOn: travel.spentOn,
            itemId: item.id,
            description: "架空の購入",
            amount: "100",
            documentId: receipt.id,
            registration: "registered",
          };
          const input = {
            title: "架空の精算",
            lines: [travel, { ...split, taxRate: "10" }, { ...split, taxRate: "8" }],
          };
          const report = await saveExpenseReport(tx, input, actor);
          const read = async () =>
            expenseReportLines((await getExpenseReport(tx, report, actor))!.lines);
          expect((await read())[0]).toMatchObject({
            amount: "31",
            taxRate: "10",
            distance: { unitPriceTenths: 105 },
          });
          await expect(
            saveExpenseReport(
              tx,
              { ...input, lines: [{ ...split, documentId: receipt.id }] },
              { ...actor, email: "other@example.com" },
            ),
          ).rejects.toThrow("証憑");
          await expect(
            transitionExpenseReport(tx, report, "submit", "", { ...actor, id: owner.id }),
          ).rejects.toThrow();
          await transitionExpenseReport(tx, report, "submit", "", actor);
          await transitionExpenseReport(tx, report, "return", "架空の訂正", approver);
          await saveExpenseItem(tx, { ...car, unitPriceTenths: 155 }, owner.email);
          await transitionExpenseReport(tx, report, "submit", "", actor);
          const submitted = await read();
          const bus = {
            ...submitted[1]!,
            registration: "none" as const,
            transport: {
              departure: "架空駅",
              arrival: "架空港",
              purpose: "架空の移動",
              direction: "round_trip" as const,
              oneWayFare: "14999",
            },
          };
          const taxes = await expensePostingTaxes(tx, [
            { ...bus, amount: "29998" },
            { ...bus, amount: "30000" },
            submitted[0]!,
          ]);
          expect(taxes.map((tax) => tax.selected?.code)).toEqual([
            "purchase_10_books_public_transport",
            "purchase_10_ni",
            "purchase_10_ni",
          ]);
          expect(submitted[0]).toMatchObject({ amount: "46", distance: { unitPriceTenths: 155 } });
          const vending = await saveExpenseItem(
            tx,
            {
              name: "架空の特例",
              isActive: true,
              transportDefault: false,
              accountId: item.accountId,
              taxCategoryCode: "purchase_10",
              bookOnlyReason: "vending",
            },
            owner.email,
          );
          const small = {
            ...split,
            documentId: null,
            itemId: vending.id,
            amount: "29999",
            taxRate: "10" as const,
          };
          const over = { ...small, amount: "30000" };
          const half = { ...over, documentId: receipt.id, amount: "15000", registration: "none" };
          expect(
            (
              await expensePostingTaxes(
                tx,
                expenseReportLines([
                  { ...small, registration: "none" },
                  { ...over, registration: "none" },
                  { ...over, registration: "registered" },
                  // The parts of one receipt are one purchase of 30,000; another day is another.
                  half,
                  { ...half, taxRate: "8" },
                  { ...half, spentOn: "2180-05-02" },
                ]),
              )
            ).map((tax) => tax.selected?.code),
          ).toEqual([
            "purchase_10_books_vending",
            "purchase_10_ni",
            "purchase_10",
            "purchase_10_ni",
            "purchase_8r_ni",
            "purchase_10_books_vending",
          ]);
          // Neither the price nor the calculation of a requested line follows a later setting.
          await saveExpenseItem(tx, { ...car, unitPriceTenths: null }, owner.email);
          await saveExpenseReport(
            tx,
            {
              id: report,
              title: input.title,
              lines: submitted.map((row) =>
                row.taxRate === "8" ? { ...row, registration: "none" } : row,
              ),
            },
            approver,
          );
          expect((await read())[0]).toMatchObject({
            amount: "46",
            distance: { unitPriceTenths: 155 },
          });
          expect(
            expenseReportHistory((await getExpenseReport(tx, report, actor))!.history).at(-1)
              ?.reason,
          ).toContain("登録番号 なし");
          await transitionExpenseReport(tx, report, "approve", "", approver);
          const claims = await tx.expenseClaim.findMany({ where: { reportId: report } });
          expect(claims.map((row) => row.taxCategoryCode).sort()).toEqual([
            "purchase_10",
            "purchase_10_ni",
            "purchase_8r_ni",
          ]);
          const card = await tx.wallet.findFirstOrThrow({
            where: { kind: "card", isActive: true },
          });
          const segment = await tx.segment.findFirstOrThrow({ where: { code: "corporate" } });
          await postSimpleEntry(
            tx,
            {
              type: "expense",
              entryDate: travel.spentOn,
              amount: "900",
              description: "架空のカード払い",
              accountId: item.accountId,
              taxCategoryCode: "purchase_10",
              segmentId: segment.id,
              partnerId: "",
              counterpart: "wallet:" + card.id,
              memoTagIds: [],
            },
            { actor: owner.email },
          );
          expect(await tx.expenseClaim.count({ where: { claimantId: actor.id } })).toBe(3);
          expect(
            (await loadExpenseOverview(tx)).unpaid.groups.find(
              (group) => group.claimant.id === actor.id,
            )?.total,
          ).toBe(246n);
          const wallet = await tx.wallet.findFirstOrThrow({
            where: { kind: "bank", isActive: true },
          });
          const paid = await payExpenseClaims(
            tx,
            {
              claimantId: actor.id,
              claimIds: claims.map((row) => row.id),
              walletId: wallet.id,
              paidOn: "2180-05-02",
            },
            { actor: owner.email },
          );
          expect(paid.payment.amount).toBe(246n);
          const settlement = await loadExpenseSettlement(tx, paid.payment.id, actor);
          expect(settlement?.lines.map((row) => row.detail?.taxRate).sort()).toEqual([
            "10",
            "10",
            "8",
          ]);
          expect(new TextDecoder().decode(expenseSettlementCsv(settlement!).content)).toContain(
            "1.5,15.5",
          );
          expect((await exportExpenseReportCsv(tx, year.id)).rows).toBe(3);
          await saveExpenseItem(tx, { ...car, unitPriceTenths: 500 }, owner.email);
          const closed = await saveExpenseReport(
            tx,
            { title: "架空の締め", lines: [{ ...travel, spentOn: "2180-04-02" }] },
            actor,
          );
          await transitionExpenseReport(tx, closed, "submit", "", actor);
          await expect(
            transitionExpenseReport(tx, closed, "approve", "", approver),
          ).rejects.toThrow("締め");
          const draft = await saveExpenseReport(
            tx,
            { title: "架空の申請", lines: [travel] },
            actor,
          );
          await tx.employee.update({
            where: { id: employee.id },
            data: { leftOn: new Date("2026-01-01") },
          });
          await expect(transitionExpenseReport(tx, draft, "submit", "", actor)).rejects.toThrow(
            "立替えた人",
          );
          await expect(
            saveExpenseReport(
              tx,
              {
                title: "架空の退職後の精算",
                claimantId: actor.id,
                lines: [{ ...split, documentId: null, taxRate: "10" }],
              },
              approver,
            ),
          ).resolves.toBeTruthy();
          throw rollback;
        },
        { timeout: 30000 },
      ),
    ).rejects.toBe(rollback);
  });

  it("rejects saving or submitting a report after its claimant is linked to an officer", async () => {
    const db = testPrisma();
    const rollback = new Error("roll back officer report fixtures");
    await expect(
      db.$transaction(async (tx) => {
        const owner = await tx.user.findUniqueOrThrow({ where: { email: "owner@example.com" } });
        const actor: ExpenseReportActor = { id: owner.id, email: owner.email, role: "owner" };
        const report = await saveExpenseReport(
          tx,
          { claimantId: owner.id, title: "架空の役員立替", lines: [] },
          actor,
        );
        const officer = await tx.employee.create({
          data: {
            id: newId(),
            name: "架空 役員",
            kind: "officer",
            birthDate: new Date("1980-04-01"),
            basePay: 0n,
            employmentInsured: false,
            socialInsured: false,
            taxColumn: "kou",
          },
        });
        await tx.user.update({ where: { id: owner.id }, data: { employeeId: officer.id } });

        await expect(
          saveExpenseReport(
            tx,
            { id: report, claimantId: owner.id, title: "架空の役員立替", lines: [] },
            actor,
          ),
        ).rejects.toThrow("役員の立替は立替精算に申請できません");
        await expect(transitionExpenseReport(tx, report, "submit", "", actor)).rejects.toThrow(
          "役員の立替は立替精算に申請できません",
        );
        expect(await tx.expenseReport.findUnique({ where: { id: report } })).toMatchObject({
          status: "draft",
        });
        throw rollback;
      }),
    ).rejects.toBe(rollback);
  });

  it("posts once for a sole owner and snapshots the reviewer once another owner joins", async () => {
    const db = testPrisma();
    const rollback = new Error("roll back approval fixtures");
    await expect(
      db.$transaction(async (tx) => {
        const owner = await tx.user.findUniqueOrThrow({ where: { email: "owner@example.com" } });
        await tx.user.updateMany({ where: { id: { not: owner.id } }, data: { isActive: false } });
        const actor = { id: owner.id, email: owner.email, role: "owner" as const };
        const item = (await listExpenseItems(tx)).find((row) => row.transportDefault);
        if (!item) throw new Error("missing expense item");
        const input = {
          title: "架空の立替",
          lines: [
            { itemId: item.id, amount: "1200", description: "架空の利用料", spentOn: "2026-12-01" },
          ],
        };
        const document = await tx.document.create({
          data: {
            id: newId(),
            storageKey: `documents/${newId()}.pdf`,
            sha256: randomBytes(32).toString("hex"),
            mime: "application/pdf",
            byteSize: 100,
            kind: "receipt",
            source: "upload",
            uploadedBy: actor.email,
          },
        });
        const withReceipt = { ...input, lines: [{ ...input.lines[0], documentId: document.id }] };
        const first = await saveExpenseReport(tx, withReceipt, actor);
        const staleDraft = await saveExpenseReport(tx, withReceipt, actor);
        expect(await transitionExpenseReport(tx, first, "submit", "", actor)).toMatchObject({
          status: "payable",
        });
        const saved = await getExpenseReport(tx, first, actor);
        expect(saved).toMatchObject({
          status: "payable",
          approverId: null,
          claims: [{ amount: 1200n }],
        });
        expect(saved?.claims[0]?.journalEntry?.no).toBeTypeOf("number");
        expect(
          await tx.auditLog.findFirst({
            where: { entityId: first, action: "expense_report.submit" },
          }),
        ).toMatchObject({ reason: APPROVAL_SKIPPED_LABEL });
        expect(await tx.notification.count({ where: { resourceId: first } })).toBe(0);
        await expect(transitionExpenseReport(tx, staleDraft, "submit", "", actor)).rejects.toThrow(
          "この証憑から取引は登録済みです",
        );
        await expect(transitionExpenseReport(tx, first, "submit", "", actor)).rejects.toThrow(
          "操作できません",
        );
        const another = await createUser(
          tx,
          { email: "second-approval@example.com", role: "owner" },
          { actor: owner.email },
        );
        const second = await saveExpenseReport(tx, input, actor);
        expect(await transitionExpenseReport(tx, second, "submit", "", actor)).toMatchObject({
          status: "pending",
        });
        expect(await getExpenseReport(tx, second, actor)).toMatchObject({
          status: "pending",
          approverId: another.id,
          claims: [],
        });
        expect(await getExpenseReport(tx, first, actor)).toMatchObject({
          status: "payable",
          approverId: null,
        });

        const evidenceBefore = await countActionEvidence(tx);
        const unlinked = await tx.document.create({
          data: {
            id: newId(),
            storageKey: `documents/${newId()}.pdf`,
            sha256: randomBytes(32).toString("hex"),
            mime: "application/pdf",
            byteSize: 100,
            kind: "receipt",
            source: "upload",
            uploadedBy: actor.email,
          },
        });
        expect(await countActionEvidence(tx)).toBe(evidenceBefore + 1);
        const disposable = await saveExpenseReport(
          tx,
          { ...input, lines: [{ ...input.lines[0], documentId: unlinked.id }] },
          actor,
        );
        expect(await countActionEvidence(tx)).toBe(evidenceBefore);
        await transitionExpenseReport(tx, disposable, "void", "", actor);
        expect(await countActionEvidence(tx)).toBe(evidenceBefore + 1);
        expect(await tx.document.findUnique({ where: { id: unlinked.id } })).not.toBeNull();
        throw rollback;
      }),
    ).rejects.toBe(rollback);
  });

  it("scopes reports, checks the close, approves all lines, pays and reverses", async () => {
    const db = testPrisma();
    const owner = await db.user.findUniqueOrThrow({ where: { email: "owner@example.com" } });
    const approver: ExpenseReportActor = { id: owner.id, email: owner.email, role: "owner" };
    const employee = await db.employee.create({
      data: {
        id: newId(),
        name: "架空 従業員",
        kind: "employee",
        birthDate: new Date("1998-01-01"),
        basePay: 0n,
        employmentInsured: false,
        socialInsured: false,
        taxColumn: "kou",
      },
    });
    const member = await createUser(
      db,
      {
        email: "expense-reporter@example.com",
        role: "employee",
        employeeId: employee.id,
        managerId: owner.id,
      },
      { actor: owner.email },
    );
    const actor: ExpenseReportActor = { id: member.id, email: member.email, role: "employee" };
    const item = (await listExpenseItems(db)).find((row) => row.transportDefault);
    if (!item) throw new Error("missing fixture");
    const year = await createFiscalYear(db, {
      no: 280,
      startDate: "2140-04-01",
      endDate: "2141-03-31",
      lockedThrough: "2140-04-30",
      tax: { consumptionTax: "general", accountingMethod: "tax_inclusive" },
    });
    const line = {
      itemId: item.id,
      amount: "1100",
      description: "架空の交通費",
      spentOn: "2140-05-01",
    };
    const report = await saveExpenseReport(
      db,
      {
        claimantId: owner.id,
        title: "架空の精算",
        lines: [line, { ...line, spentOn: "2140-04-30" }],
      },
      actor,
    );
    expect(await getExpenseReport(db, report, { ...actor, id: "other-user" })).toBeNull();
    expect((await getExpenseReport(db, report, actor))?.claimantId).toBe(actor.id);
    const discarded = await saveExpenseReport(db, { title: "架空の下書き", lines: [line] }, actor);
    await transitionExpenseReport(db, discarded, "void", "", actor);
    expect((await listExpenseReports(db, actor)).own.map((row) => row.id)).not.toContain(discarded);
    const submitted = await transitionExpenseReport(db, report, "submit", "", actor);
    await expect(transitionExpenseReport(db, report, "void", "", actor)).rejects.toThrow("理由");
    await expect(
      transitionExpenseReport(db, report, "withdraw", "", actor, submitted.revision - 1),
    ).rejects.toThrow("操作できません");
    await expect(
      transitionExpenseReport(db, report, "withdraw", "", approver, submitted.revision),
    ).rejects.toThrow("操作できません");
    await transitionExpenseReport(db, report, "withdraw", "", actor, submitted.revision);
    expect(await getExpenseReport(db, report, actor)).toMatchObject({
      status: "draft",
      approverId: null,
      segmentId: null,
    });
    expect(
      await db.notification.findFirst({
        where: {
          kind: "approval_requested",
          resourceId: report,
          eventKey: `${report}:${submitted.revision}`,
        },
        select: { status: true },
      }),
    ).toEqual({ status: "skipped" });
    const resubmitted = await transitionExpenseReport(db, report, "submit", "", actor);
    expect(resubmitted.revision).toBe(submitted.revision + 1);
    await expect(
      transitionExpenseReport(db, report, "withdraw", "", actor, submitted.revision),
    ).rejects.toThrow("操作できません");
    expect(await db.expenseClaim.count({ where: { reportId: report } })).toBe(0);
    await expect(transitionExpenseReport(db, report, "approve", "", actor)).rejects.toThrow(
      "操作できません",
    );
    await expect(transitionExpenseReport(db, report, "approve", "", approver)).rejects.toThrow(
      "締め",
    );
    expect(await db.expenseClaim.count({ where: { reportId: report } })).toBe(0);
    await expect(transitionExpenseReport(db, report, "return", "", approver)).rejects.toThrow(
      "理由",
    );
    await transitionExpenseReport(db, report, "return", "利用日を確かめてください", approver);
    const transport = {
      departure: "架空駅",
      arrival: "例示駅",
      oneWayFare: "550",
      direction: "round_trip",
      purpose: "架空の訪問",
    };
    const largeFare = await saveExpenseReport(
      db,
      {
        title: "架空の長距離移動",
        lines: [{ ...line, transport: { ...transport, oneWayFare: "15000" } }],
      },
      actor,
    );
    await expect(transitionExpenseReport(db, largeFare, "submit", "", actor)).rejects.toThrow(
      "3 万円以上",
    );
    expect((await getExpenseReport(db, largeFare, actor))?.status).toBe("draft");
    await saveExpenseReport(
      db,
      {
        id: report,
        title: "架空の精算",
        lines: [line, { ...line, amount: "1", transport }],
      },
      actor,
    );
    const finalSubmission = await transitionExpenseReport(db, report, "submit", "", actor);
    await transitionExpenseReport(db, report, "approve", "", approver);
    await expect(
      transitionExpenseReport(db, report, "withdraw", "", actor, finalSubmission.revision),
    ).rejects.toThrow("操作できません");
    const claims = await db.expenseClaim.findMany({ where: { reportId: report } });
    expect(claims).toHaveLength(2);
    const wallet = await db.wallet.findFirstOrThrow({ where: { kind: "bank", isActive: true } });
    const input = {
      claimantId: actor.id,
      claimIds: claims.map(({ id }) => id),
      walletId: wallet.id,
      paidOn: "2140-05-02",
    };
    await expect(
      payExpenseClaims(
        db,
        { ...input, claimIds: input.claimIds.slice(0, 1) },
        { actor: owner.email },
      ),
    ).rejects.toThrow("まとめて");
    const paid = await payExpenseClaims(db, input, { actor: owner.email });
    expect(paid.payment.amount).toBe(2200n);
    expect(
      await loadExpenseSettlement(db, paid.payment.id, { ...actor, id: "other-user" }),
    ).toBeNull();
    const settlement = await loadExpenseSettlement(db, paid.payment.id, actor);
    expect(settlement?.total).toBe(2200n);
    const trip = settlement?.lines.find((row) => row.transport !== null);
    expect(trip).toMatchObject({
      amount: 1100n,
      transport: { departure: "架空駅", direction: "round_trip" },
    });
    expect((await getExpenseReport(db, report, actor))?.status).toBe("paid");
    const paidHistory = expenseReportHistory(
      (
        await db.expenseReport.findUniqueOrThrow({
          where: { id: report },
          select: { history: true },
        })
      ).history,
    );
    expect(paidHistory.at(-1)).toMatchObject({
      action: "支払 2140/05/02 · 2,200 円",
      by: owner.email,
    });
    expect(
      await db.notification.count({ where: { kind: "expense_paid", resourceId: report } }),
    ).toBe(1);
    await cancelExpensePayment(
      db,
      paid.payment.id,
      { reason: "支払の確認" },
      { actor: owner.email },
    );
    expect((await getExpenseReport(db, report, actor))?.status).toBe("payable");
    const cancelledHistory = expenseReportHistory(
      (
        await db.expenseReport.findUniqueOrThrow({
          where: { id: report },
          select: { history: true },
        })
      ).history,
    );
    expect(cancelledHistory.at(-1)).toMatchObject({
      action: "支払の取消",
      by: owner.email,
      reason: "支払の確認",
    });
    await transitionExpenseReport(db, report, "void", "申請の取消を確認", approver);
    expect(
      await db.notification.findFirst({
        where: { resourceId: report, kind: "expense_cancelled" },
        select: { recipientId: true, detail: true },
      }),
    ).toMatchObject({ recipientId: actor.id, detail: "申請の取消を確認" });
    expect((await getExpenseReport(db, report, actor))?.status).toBe("void");
    expect(
      await db.expenseClaim.count({
        where: { reportId: report, status: "void", reversalEntryId: { not: null } },
      }),
    ).toBe(2);
    expect(await db.journalEntry.count({ where: { fiscalYearId: year.id } })).toBe(6);

    const rejected = await saveExpenseReport(
      db,
      { claimantId: actor.id, title: "架空の代理申請", lines: [line] },
      approver,
    );
    await transitionExpenseReport(db, rejected, "submit", "", approver);
    await transitionExpenseReport(db, rejected, "reject", "申請の対象外です", approver);
    expect((await getExpenseReport(db, rejected, actor))?.status).toBe("rejected");
    expect(await db.expenseClaim.count({ where: { reportId: rejected } })).toBe(0);

    const document = await db.document.create({
      data: {
        id: newId(),
        storageKey: `documents/${newId()}.pdf`,
        sha256: "a".repeat(64),
        mime: "application/pdf",
        byteSize: 100,
        kind: "receipt",
        source: "upload",
        uploadedBy: owner.email,
      },
    });
    const delegated = await saveExpenseReport(
      db,
      {
        claimantId: actor.id,
        title: "架空の代理下書き",
        lines: [{ ...line, documentId: document.id }],
      },
      approver,
    );
    expect((await listExpenseReports(db, approver)).own.some((row) => row.id === delegated)).toBe(
      true,
    );
    await saveExpenseReport(
      db,
      {
        id: delegated,
        title: "架空の修正",
        lines: [{ ...line, description: "修正", documentId: document.id }],
      },
      actor,
    );
    const other = await db.document.create({
      data: {
        id: newId(),
        storageKey: `documents/${newId()}.pdf`,
        sha256: "b".repeat(64),
        mime: "application/pdf",
        byteSize: 100,
        kind: "receipt",
        source: "upload",
        uploadedBy: owner.email,
      },
    });
    await expect(
      saveExpenseReport(
        db,
        { id: delegated, title: "架空の修正", lines: [{ ...line, documentId: other.id }] },
        actor,
      ),
    ).rejects.toThrow("証憑");
    const approvalTransport = {
      departure: "架空駅A",
      arrival: "架空駅B",
      direction: "one_way" as const,
      oneWayFare: "29000",
      purpose: "架空の訪問",
    };
    const travel = await saveExpenseReport(
      db,
      { title: "架空の交通費", lines: [{ ...line, transport: approvalTransport }] },
      actor,
    );
    await transitionExpenseReport(db, travel, "submit", "", actor);
    await saveExpenseReport(
      db,
      {
        id: travel,
        title: "架空の交通費",
        lines: [{ ...line, transport: { ...approvalTransport, oneWayFare: "30000" } }],
      },
      approver,
    );
    await expect(transitionExpenseReport(db, travel, "approve", "", approver)).rejects.toThrow(
      "証憑",
    );
    expect(await db.expenseClaim.count({ where: { reportId: travel } })).toBe(0);
  });
});

describe.skipIf(!hasTestDatabase)("expense report receipts", () => {
  let db: PrismaClient;
  let approver: ExpenseReportActor;
  let requester: ExpenseReportActor;
  let item: Awaited<ReturnType<typeof listExpenseItems>>[number];
  let fiscalYearId: string;
  const spentOn = "2144-05-10";
  const alreadyPosted = "この証憑から取引は登録済みです";

  beforeAll(async () => {
    db = testPrisma();
    const owner = await db.user.findUniqueOrThrow({ where: { email: "owner@example.com" } });
    approver = { id: owner.id, email: owner.email, role: "owner" };
    const user = await createUser(
      db,
      { email: "expense-receipt-reviewer@example.com", role: "accountant", managerId: owner.id },
      { actor: owner.email },
    );
    requester = { id: user.id, email: user.email, role: "accountant" };
    const expenseItem = (await listExpenseItems(db)).find((row) => row.transportDefault);
    if (!expenseItem) throw new Error("missing expense item");
    item = expenseItem;
    const year = await createFiscalYear(db, {
      no: 281,
      startDate: "2144-04-01",
      endDate: "2145-03-31",
      tax: { consumptionTax: "general", accountingMethod: "tax_inclusive" },
    });
    fiscalYearId = year.id;
  });

  function receipt(amount: bigint | null = null) {
    return db.document.create({
      data: {
        id: newId(),
        storageKey: `documents/${newId()}.pdf`,
        sha256: randomBytes(32).toString("hex"),
        mime: "application/pdf",
        byteSize: 100,
        kind: "receipt",
        source: "upload",
        amount,
        uploadedBy: requester.email,
      },
    });
  }

  function reportFor(documentId: string, amounts = ["1200"]) {
    return {
      title: "架空の交通費の精算",
      lines: amounts.map((amount) => ({
        itemId: item.id,
        amount,
        description: "架空の利用料",
        spentOn,
        documentId,
      })),
    };
  }

  it.each(["sequential", "concurrent"])(
    "posts one entry for legacy duplicate pending reports (%s approvals)",
    async (order) => {
      const document = await receipt();
      const input = reportFor(document.id);
      const first = await saveExpenseReport(db, input, requester);
      const second = await saveExpenseReport(db, input, requester);
      expect(await transitionExpenseReport(db, first, "submit", "", requester)).toMatchObject({
        status: "pending",
      });
      const reserved = "この証憑は別の立替精算の申請で使われています";
      await expect(saveExpenseReport(db, { ...input, id: second }, requester)).rejects.toThrow(
        reserved,
      );
      await expect(transitionExpenseReport(db, second, "submit", "", requester)).rejects.toThrow(
        reserved,
      );

      // A report submitted before receipt checks existed can already be awaiting approval.
      const pending = await db.expenseReport.findUniqueOrThrow({ where: { id: first } });
      expect(pending.approverId).toBe(approver.id);
      await db.expenseReport.update({
        where: { id: second },
        data: {
          status: "pending",
          revision: pending.revision,
          approverId: pending.approverId,
          segmentId: pending.segmentId,
        },
      });
      const approve = (id: string) => transitionExpenseReport(db, id, "approve", "", approver);

      if (order === "sequential") {
        await expect(approve(first)).resolves.toMatchObject({ status: "payable" });
        await expect(approve(second)).rejects.toThrow(alreadyPosted);
      } else {
        const results = await Promise.allSettled([approve(first), approve(second)]);
        expect(results.map((row) => row.status).sort()).toEqual(["fulfilled", "rejected"]);
        const reason: unknown = results.find((row) => row.status === "rejected")?.reason;
        expect(reason instanceof Error ? reason.message : reason).toContain(alreadyPosted);
      }
      expect(await db.expenseClaim.count({ where: { documentId: document.id } })).toBe(1);
      expect(
        await db.documentLink.count({
          where: { documentId: document.id, journalEntry: { status: "posted" } },
        }),
      ).toBe(1);
      await expect(saveExpenseReport(db, input, requester)).rejects.toThrow(alreadyPosted);
    },
  );

  it("prevents direct claims and transaction registration from reusing each other's receipts", async () => {
    const wallet = await db.wallet.findFirstOrThrow({ where: { name: "現金" } });
    const segment = await db.segment.findFirstOrThrow({ where: { code: "corporate" } });
    const accounting = {
      amount: "1200",
      description: "架空の利用料",
      accountId: item.accountId,
      taxCategoryCode: item.taxCategoryCode,
      segmentId: segment.id,
      partnerId: "",
    };
    const options = { actor: approver.email };
    const post = (documentId: string) =>
      postSimpleEntry(
        db,
        {
          ...accounting,
          documentId,
          type: "expense",
          entryDate: spentOn,
          counterpart: `wallet:${wallet.id}`,
          memoTagIds: [],
        },
        options,
      );
    const claim = (documentId: string) =>
      submitExpenseClaim(
        db,
        { ...accounting, documentId, spentOn, claimantId: requester.id },
        options,
      );

    const forEntry = await receipt();
    const forClaim = await receipt();
    const report = await saveExpenseReport(db, reportFor(forEntry.id), requester);
    await post(forEntry.id);
    await expect(claim(forEntry.id)).rejects.toThrow(alreadyPosted);
    await expect(transitionExpenseReport(db, report, "submit", "", requester)).rejects.toThrow(
      alreadyPosted,
    );

    await claim(forClaim.id);
    await expect(claim(forClaim.id)).rejects.toThrow(alreadyPosted);
    await expect(post(forClaim.id)).rejects.toThrow(alreadyPosted);
    await expect(
      registerPayable(
        db,
        { ...accounting, documentId: forClaim.id, invoiceDate: spentOn, partnerId: newId() },
        options,
      ),
    ).rejects.toThrow(alreadyPosted);
  });

  it("accepts a split only within the amount recorded on the same receipt", async () => {
    const document = await receipt(1200n);
    const evidenceNumber = `RECEIPT-${newId().toUpperCase()}`;
    const numbering = { evidenceNumber, evidenceIssuerKey: "name:架空商店" };
    await db.document.update({ where: { id: document.id }, data: numbering });
    const unknown = await receipt();
    const recorded = async () =>
      (await db.document.findUniqueOrThrow({ where: { id: unknown.id } })).amount;
    const first = await saveExpenseReport(db, reportFor(unknown.id, ["700", "500"]), requester);
    expect(await recorded()).toBe(1200n);
    await saveExpenseReport(db, { ...reportFor(unknown.id, ["700", "600"]), id: first }, requester);
    expect(await recorded()).toBe(1300n);
    // Once 経理 has changed the receipt, its amount no longer follows the claimant.
    await updateDocument(db, { id: unknown.id, note: "架空の確認" }, { actor: approver.email });
    await expect(
      saveExpenseReport(db, { ...reportFor(unknown.id, ["700", "601"]), id: first }, requester),
    ).rejects.toThrow("明細の合計が証憑の金額を超えています");
    expect(await recorded()).toBe(1300n);
    await expect(
      saveExpenseReport(db, reportFor(document.id, ["700", "501"]), requester),
    ).rejects.toThrow("明細の合計が証憑の金額を超えています");
    const report = await saveExpenseReport(db, reportFor(document.id, ["700", "500"]), requester);
    await transitionExpenseReport(db, report, "submit", "", requester);
    await db.document.update({ where: { id: document.id }, data: { amount: null } });
    await expect(transitionExpenseReport(db, report, "approve", "", approver)).rejects.toThrow(
      "証憑の金額を記録してから",
    );
    expect(await db.expenseClaim.count({ where: { reportId: report } })).toBe(0);

    await db.document.update({ where: { id: document.id }, data: { amount: 1200n } });
    await expect(
      transitionExpenseReport(db, report, "approve", "", approver),
    ).resolves.toMatchObject({
      status: "payable",
    });
    const claims = await db.expenseClaim.findMany({
      where: {
        reportId: report,
        documentId: document.id,
        journalEntry: { fiscalYearId, status: "posted" },
      },
      orderBy: { amount: "asc" },
    });
    expect(claims.map(({ amount }) => amount)).toEqual([500n, 700n]);

    const copy = await receipt(1200n);
    await db.document.update({ where: { id: copy.id }, data: numbering });
    const duplicate = await saveExpenseReport(db, reportFor(copy.id), requester);
    await transitionExpenseReport(db, duplicate, "submit", "", requester);
    await expect(transitionExpenseReport(db, duplicate, "approve", "", approver)).rejects.toThrow(
      "同じ先方番号",
    );

    await transitionExpenseReport(db, report, "void", "架空の取消", approver);
    await expect(saveExpenseReport(db, reportFor(document.id), requester)).resolves.toBeTypeOf(
      "string",
    );
  });
});
