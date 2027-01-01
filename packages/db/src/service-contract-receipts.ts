import {
  servicePaymentDates,
  servicePeriodEnd,
  serviceWithholdingKind,
  SERVICE_FEE_KINDS,
  type CalendarDate,
  PAYABLE_FEE_ACCOUNT_CODES,
} from "@niho-finance/ledger";
import { z } from "zod";
import { appendAuditLog, type Db } from "./audit";
import { fromDbDate, toDbDate, todayInJapan } from "./dates";
import { SettingsError } from "./errors";
import { newId } from "./ids";
import { registerPayable } from "./payables";
import {
  idField,
  optionalIdField,
  optionalNonNegativeYen,
  optionalText,
  requiredDate,
  requiredText,
} from "./schemas/fields";
import { activeContract, effectiveEnd } from "./service-contracts";
import { lockSettings, runInTransaction } from "./transaction";

const receiptInput = z.object({
  installmentId: optionalIdField("支払予定"),
  documentId: idField("請求書"),
  receivedOn: requiredDate("受領日"),
  actualAmount: optionalNonNegativeYen("記録する報酬"),
  baseAmount: optionalNonNegativeYen("源泉徴収の対象額"),
  minutes: z.coerce.number().int().nonnegative().optional(),
  reductionReason: optionalText("減額の理由", 500),
  expenseAccountId: optionalIdField("科目"),
  taxCategoryCode: requiredText("税区分", 50),
});
export type ContractReceiptInput = z.input<typeof receiptInput>;

export async function recordServiceReceipt(
  db: Db,
  id: string,
  input: ContractReceiptInput,
  options: { actor: string; today?: CalendarDate },
) {
  const data = receiptInput.parse(input);
  if (data.receivedOn > (options.today ?? todayInJapan())) {
    throw new SettingsError("実際に受領した日を入力してください", { field: "receivedOn" });
  }
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "serviceContracts");
    const row = await activeContract(tx, id);
    if (
      data.receivedOn < fromDbDate(row.startsOn) ||
      (row.terminationOn && data.receivedOn > effectiveEnd(row))
    ) {
      throw new SettingsError("契約の開始日・解除日と受領日を確認してください", {
        field: "receivedOn",
      });
    }
    const installment = data.installmentId
      ? await tx.contractInstallment.findUnique({
          where: { id: data.installmentId },
        })
      : null;
    if (
      row.compensationKind === "monthly" &&
      (!installment ||
        installment.contractId !== id ||
        installment.plannedOn > (row.terminationOn ?? row.endsOn))
    ) {
      throw new SettingsError("この契約の有効な月額の支払予定を選んでください");
    }
    if (installment && (installment.receivedOn || row.compensationKind !== "monthly")) {
      throw new SettingsError("この支払予定の受領はすでに記録されています");
    }
    const partner = row.partner.mergedIntoId
      ? await tx.partner.findUniqueOrThrow({ where: { id: row.partner.mergedIntoId } })
      : row.partner;
    const subject = row.subject || partner.isSpecifiedContractor === true;
    const due = servicePaymentDates(data.receivedOn, row, subject);
    if (!due.valid)
      throw new SettingsError(
        `受領から ${due.day} 日目の支払期日は登録できません。支払条件を確認してください`,
      );
    let planned = installment?.plannedAmount ?? row.rate;
    if (row.compensationKind === "hourly") {
      if (!data.minutes)
        throw new SettingsError("受領した作業時間を分で入力してください", { field: "minutes" });
      planned = (row.rate * BigInt(data.minutes)) / 60n;
    }
    const amount = data.actualAmount ?? planned;
    if (amount <= 0n)
      throw new SettingsError("報酬は 1 円以上で入力してください", { field: "actualAmount" });
    if (
      subject &&
      effectiveEnd(row) >= servicePeriodEnd(fromDbDate(row.continuousFrom), 1) &&
      amount < planned &&
      !data.reductionReason
    ) {
      throw new SettingsError("契約の報酬より少ない額を登録する理由を入力してください", {
        field: "reductionReason",
      });
    }
    let fee = serviceWithholdingKind(
      partner.isIndividual,
      SERVICE_FEE_KINDS.find((kind) => kind === row.feeKind) ?? "unknown",
    );
    const account =
      data.expenseAccountId ??
      partner.defaultAccountId ??
      (
        await tx.account.findUniqueOrThrow({
          where: { code: partner.isIndividual ? "5110" : "5100" },
          select: { id: true },
        })
      ).id;
    if (partner.isIndividual && fee === "none" && !partner.withholdingKind) {
      const code = (
        await tx.account.findUniqueOrThrow({ where: { id: account }, select: { code: true } })
      ).code;
      if (PAYABLE_FEE_ACCOUNT_CODES.includes(code)) fee = "unknown";
    }
    const payable = await registerPayable(
      tx,
      {
        documentId: data.documentId,
        partnerId: partner.id,
        invoiceDate: data.receivedOn,
        dueDate: due.dueOn,
        amount,
        accountId: account,
        segmentId: "",
        description: row.work.slice(0, 200),
        walletId: "",
        taxCategoryCode: data.taxCategoryCode,
        withholding: {
          kind: fee,
          baseAmount: data.baseAmount,
          overrideTax: null,
          reason: "契約で定めた報酬の種類",
          specialDue: false,
        },
      },
      options,
    );
    const receipt = {
      receivedOn: toDbDate(data.receivedOn),
      dueOn: toDbDate(due.dueOn),
      actualAmount: amount,
      minutes: row.compensationKind === "hourly" ? (data.minutes ?? null) : null,
      payableDocumentId: payable.documentId,
    };
    if (installment)
      await tx.contractInstallment.update({ where: { id: installment.id }, data: receipt });
    else
      await tx.contractInstallment.create({
        data: {
          id: newId(),
          contractId: id,
          plannedOn: toDbDate(data.receivedOn),
          plannedAmount: planned,
          ...receipt,
        },
      });
    await appendAuditLog(tx, {
      actor: options.actor,
      action: "service_contract.receipt",
      entity: "service_contract",
      entityId: id,
      after: {
        ...receipt,
        planned,
        reductionReason: data.reductionReason,
        journalEntryId: payable.entry.id,
      },
    });
    return payable.documentId;
  });
}
