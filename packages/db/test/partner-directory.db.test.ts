import { randomBytes } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createInvoiceDraft,
  createPartner,
  decidePartnerDuplicate,
  exportPartnerCsv,
  getInvoiceDetail,
  getPartner,
  getPartnerDirectory,
  importPartnerCsv,
  issueInvoice,
  listPartnerDuplicates,
  loadReportSource,
  listPartners,
  newId,
  addPartnerPayerName,
  removePartnerPayerName,
  normalizePayerName,
  partnerMergeCounts,
  previewPartnerCsv,
  readPartnerBankAccount,
  registerDocument,
  revealPartnerBankAccount,
  savePartnerContact,
  savePartnerPaymentSettings,
  setPartnerActive,
} from "../src";
import { hasTestDatabase } from "./support/database";
import { testPrisma } from "./support/prisma";
import { createFiscalYear } from "./support/refs";

const actor = "partner-check@example.com";

describe.skipIf(!hasTestDatabase)("partner directory", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("preserves posted entries and issued addresses while all original references resolve to the merged partner", async () => {
    const db = testPrisma();
    await createFiscalYear(db, { no: 68, startDate: "2068-04-01", endDate: "2069-03-31" });
    const source = await createPartner(
      db,
      { name: "架空 合同制作", nameKana: "かくうごうどうせいさく", kind: "both" },
      { actor },
    );
    const target = await createPartner(
      db,
      { name: "架空合同制作", nameKana: "カクウゴウドウセイサク", kind: "both" },
      { actor },
    );
    await savePartnerContact(
      db,
      source.id,
      {
        legalName: "架空合同制作・旧宛名",
        contactName: "架空担当",
        address: "架空県架空町",
        email: "billing@example.com",
        recipientHonorific: "",
        isIndividual: "company",
      },
      actor,
    );
    const draft = await createInvoiceDraft(
      db,
      {
        docType: "invoice",
        partnerId: source.id,
        title: "架空の請求",
        issueDate: "2068-06-01",
        dueDate: "",
        pricesIncludeTax: true,
        note: "",
        revenueAccountId: "",
        segmentId: "",
        sourceInvoiceId: "",
        lines: [
          {
            date: "",
            name: "制作",
            quantity: "1",
            unit: "式",
            unitPrice: "10000",
            taxCategoryCode: "sales_10",
          },
        ],
      },
      { actor },
    );
    const detail = await getInvoiceDetail(db, draft.id, { today: "2068-06-01" });
    expect(detail?.recipient).toMatchObject({
      name: "架空合同制作・旧宛名",
      contactName: "架空担当",
      honorific: "individual",
      email: "billing@example.com",
      address: "架空県架空町",
    });
    await issueInvoice(db, draft.id, { actor, reviewToken: detail?.draftReviewToken ?? undefined });
    const invoiceBefore = await db.invoice.findUniqueOrThrow({ where: { id: draft.id } });
    const { document } = await registerDocument(
      db,
      {
        storageKey: `documents/2068/06/${newId()}.pdf`,
        originalName: "架空の証憑.pdf",
        kind: "invoice_in",
        partnerId: source.id,
        source: "upload",
        mime: "application/pdf",
        byteSize: 1024,
        sha256: randomBytes(32).toString("hex"),
      },
      { actor },
    );
    const line = await db.journalLine.findFirstOrThrow({
      where: { journalEntryId: invoiceBefore.journalEntryId ?? "", partnerId: source.id },
    });

    const receivables = await db.account.findUniqueOrThrow({ where: { code: "1200" } });
    const sub = await db.subAccount.create({
      data: {
        id: newId(),
        accountId: receivables.id,
        name: "架空の補助科目",
        partnerId: source.id,
      },
    });

    const duplicates = await listPartnerDuplicates(db);
    expect(
      duplicates.some(
        ({ first, second }) =>
          [first.id, second.id].includes(source.id) && [first.id, second.id].includes(target.id),
      ),
    ).toBe(true);
    await addPartnerPayerName(db, source.id, "架空振込", actor);
    await addPartnerPayerName(db, target.id, "架空・振込", actor);
    await addPartnerPayerName(db, source.id, "架空決済", actor);
    expect(await partnerMergeCounts(db, source.id)).toEqual({
      payerNames: 2,
      entries: 1,
      invoices: 1,
      documents: 1,
    });
    await decidePartnerDuplicate(db, source.id, target.id, "merge", actor);
    await decidePartnerDuplicate(db, source.id, target.id, "merge", actor);

    expect(await db.partnerPayerName.count({ where: { partnerId: source.id } })).toBe(0);
    expect(await db.partnerPayerName.count({ where: { partnerId: target.id } })).toBe(2);
    await removePartnerPayerName(db, target.id, normalizePayerName("架空振込"), actor);
    expect(
      await db.auditLog.count({
        where: { entityId: target.id, action: "partner.payer_name_remove" },
      }),
    ).toBe(1);
    expect(await db.journalLine.findUnique({ where: { id: line.id } })).toEqual(line);
    const reportSource = await loadReportSource(db);
    expect(reportSource.subAccounts.find((row) => row.id === sub.id)?.partnerId).toBe(target.id);
    expect(
      reportSource.entries.find((row) => row.id === invoiceBefore.journalEntryId)?.lines,
    ).toContainEqual(expect.objectContaining({ partnerId: target.id }));
    expect(await db.invoice.findUnique({ where: { id: draft.id } })).toEqual(invoiceBefore);
    const linkedDocument = await db.document.findUniqueOrThrow({ where: { id: document.id } });
    for (const id of [line.partnerId, invoiceBefore.partnerId, linkedDocument.partnerId]) {
      expect(id).toBe(source.id);
      expect(await getPartner(db, id!)).toMatchObject({ id: target.id });
    }
    expect(await listPartners(db, { query: source.name })).toEqual([
      expect.objectContaining({ id: target.id }),
    ]);
    await expect(
      setPartnerActive(db, { id: source.id, isActive: true }, { actor }),
    ).rejects.toThrow();
    const audit = await db.auditLog.findMany({
      where: { entityId: source.id, action: "partner.merge" },
    });
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actor, after: { targetId: target.id } });
  });

  it("masks encrypted bank details and excludes them from settings audits and the partner CSV", async () => {
    const db = testPrisma();
    vi.stubEnv(
      "NIHO_FINANCE_PERSONAL_DATA_KEYS",
      JSON.stringify({
        active: "test",
        keys: { test: randomBytes(32).toString("base64url") },
      }),
    );
    const vendor = await createPartner(db, { name: "架空カナ支払先", kind: "vendor" }, { actor });
    const bank = {
      bankCode: "9999",
      bankName: "架空銀行",
      branchCode: "999",
      branchName: "架空支店",
      accountType: "ordinary" as const,
      accountNumber: "0123456",
      holderKana: "ガッコウ ハナコ",
    };
    await savePartnerPaymentSettings(
      db,
      {
        partnerId: vendor.id,
        bankChange: "replace",
        bank,
        closingDay: "31",
        dueMonths: "1",
        dueDay: "31",
        withholdingKind: "",
      },
      actor,
    );
    const stored = await db.partnerBankAccount.findUniqueOrThrow({
      where: { partnerId: vendor.id },
    });
    expect(stored.encrypted).not.toContain(bank.accountNumber);
    expect((await getPartnerDirectory(db, vendor.id))?.maskedBankAccount).toBe(
      "架空銀行 架空支店 普通 ••••3456",
    );
    expect(await readPartnerBankAccount(db, vendor.id)).toMatchObject({ holderKana: "ｶﾞﾂｺｳ ﾊﾅｺ" });
    expect(await revealPartnerBankAccount(db, vendor.id, actor)).toContain(bank.accountNumber);
    const audit = await db.auditLog.findMany({ where: { entityId: vendor.id } });
    const values = JSON.stringify(audit);
    expect(values).not.toContain(bank.accountNumber);
    expect(values).not.toContain(stored.encrypted);
    expect(audit.some((entry) => entry.action === "personal_data.view")).toBe(true);
    const csv = new TextDecoder().decode(await exportPartnerCsv(db, vendor.name));
    expect(csv).toContain(vendor.name);
    expect(csv).not.toContain(bank.accountNumber);
  });

  it("round trips the Japanese tax category while accepting legacy CSV codes", async () => {
    const db = testPrisma();
    const tax = await db.taxCategory.findUniqueOrThrow({ where: { code: "purchase_10" } });
    const vendor = await createPartner(
      db,
      {
        name: "架空CSV税区分",
        kind: "vendor",
        defaultTaxCategoryCode: tax.code,
      },
      { actor },
    );
    const csv = new TextDecoder().decode(await exportPartnerCsv(db, vendor.name));
    expect(csv).toContain("既定の税区分,");
    expect(csv).toContain(tax.name);
    expect(csv).not.toContain(tax.code);
    const preview = await previewPartnerCsv(db, csv);
    expect(preview.errors).toEqual([]);
    const legacy = csv.replace("既定の税区分,", "既定の税区分コード,").replace(tax.name, tax.code);
    const previous = await previewPartnerCsv(db, legacy);
    expect(previous.errors).toEqual([]);
  });

  it("previews new and changed rows and imports only accepted rows", async () => {
    const db = testPrisma();
    const existing = await createPartner(db, { name: "架空CSV既存", kind: "vendor" }, { actor });
    const csv =
      "名前,区分,住所,メール\n架空CSV新規,顧客,架空市,valid@example.com\n架空CSV既存,仕入先,更新した住所,\n架空CSV誤り,顧客,,email-is-invalid";
    const preview = await previewPartnerCsv(db, csv);
    expect(preview).toMatchObject({ creates: 1, updates: 1, errors: [{ line: 4 }] });
    expect(await db.partner.findMany({ where: { name: "架空CSV新規" } })).toHaveLength(0);
    expect(await importPartnerCsv(db, csv, preview.token, actor)).toEqual({ imported: 2 });
    expect(await db.partner.findUnique({ where: { id: existing.id } })).toMatchObject({
      address: "更新した住所",
    });
    expect(await db.partner.findMany({ where: { name: "架空CSV誤り" } })).toHaveLength(0);
    await expect(importPartnerCsv(db, csv, preview.token, actor)).rejects.toThrow("もう一度");
  });
});
