import { randomBytes, randomUUID } from "node:crypto";
import {
  createTransferBatch,
  createWallet,
  loadOutgoingMatches,
  newId,
  postSimpleEntry,
  registerDocument,
  registerPayable,
  savePartnerPaymentSettings,
  toDbDate,
  type Db,
} from "../../src";
import { seededRefs } from "./refs";

export async function withdrawalFixture(
  db: Db,
  actor: string,
  date: "2440-12-20" | "2026-10-15",
  first: "manual" | "payable",
  total: bigint,
  withheld = true,
) {
  const refs = await seededRefs(db);
  const wallet = await createWallet(
    db,
    { name: "架空振込 " + newId().slice(-8), kind: "bank" },
    { actor },
  );
  const partner = await db.partner.create({
    data: { id: newId(), name: "架空の振込先 " + newId(), kind: "vendor", isIndividual: true },
  });
  const bank = {
    bankCode: "9997",
    bankName: "架空銀行",
    branchCode: "997",
    branchName: "架空支店",
    accountType: "ordinary" as const,
    accountNumber: "0000009",
    holderKana: "ｶｸｳｳｹﾄﾘﾆﾝ",
  };
  await savePartnerPaymentSettings(
    db,
    {
      partnerId: partner.id,
      closingDay: "",
      dueDay: "",
      dueMonths: "",
      withholdingKind: "",
      bankChange: "replace",
      bank,
    },
    actor,
  );
  const payable = async (amount: bigint, withholding: boolean) => {
    const { document } = await registerDocument(
      db,
      {
        kind: "invoice_in",
        storageKey: `documents/${date.slice(0, 7).replace("-", "/")}/${newId()}.pdf`,
        mime: "application/pdf",
        byteSize: 2000,
        originalName: "架空振込.pdf",
        sha256: randomBytes(32).toString("hex"),
        source: "upload",
      },
      { actor },
    );
    await registerPayable(
      db,
      {
        documentId: document.id,
        partnerId: partner.id,
        amount: String(amount),
        invoiceDate: date,
        dueDate: date,
        accountId: refs.account("5100"),
        taxCategoryCode: "purchase_10",
        description: "",
        segmentId: "",
        walletId: "",
        withholding: { kind: withholding ? "creative" : "none" },
      },
      { actor },
    );
    return document.id;
  };
  const firstAmount = total - (withheld ? 8979n : 10000n);
  let firstRef: string;
  if (first === "manual") {
    const entry = await postSimpleEntry(
      db,
      {
        type: "expense",
        timing: "later",
        entryDate: date,
        dueDate: date,
        description: "架空の外注費",
        amount: String(firstAmount),
        taxCategoryCode: "purchase_10",
        accountId: refs.account("5320"),
        segmentId: refs.segment("corporate"),
        partnerId: partner.id,
      },
      { actor },
    );
    const trade = await db.manualOpenTrade.findUniqueOrThrow({
      where: { journalEntryId: entry.id },
    });
    firstRef = "manual:" + trade.id;
  } else {
    firstRef = "payable:" + (await payable(firstAmount, false));
  }
  const documentId = await payable(10000n, withheld);
  await createTransferBatch(
    db,
    {
      kind: "general",
      walletId: wallet.id,
      expectedTotal: String(total),
      refs: [firstRef, "payable:" + documentId],
      requestKey: randomUUID(),
      transferDate: date,
      sender: {
        clientCode: "0000012345",
        bankCode: "9998",
        branchCode: "998",
        accountNumber: "1230000",
        accountType: "ordinary",
        holderKana: "ﾃｽﾄｲﾗｲﾆﾝ",
      },
    },
    actor,
  );
  const line = await db.walletTransaction.create({
    data: {
      id: newId(),
      walletId: wallet.id,
      txnDate: toDbDate(date),
      amount: -total,
      descriptionRaw: "振込",
      externalId: newId(),
    },
  });
  const choice = (await loadOutgoingMatches(db, date, { statementIds: [line.id] }))
    .get(line.id)
    ?.find((row) => row.kind === "group");
  if (!choice) throw new Error("Missing transfer group");
  return { line, choice, documentId, firstId: firstRef.split(":")[1]! };
}
