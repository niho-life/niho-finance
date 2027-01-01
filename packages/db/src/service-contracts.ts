import {
  addDays,
  continuesServiceContract,
  invalidServicePaymentRule,
  serviceMonthlySchedule,
  serviceNoticeDates,
  servicePaymentDates,
  servicePeriodEnd,
  serviceWithholdingKind,
  SERVICE_COMPENSATION_KINDS,
  SERVICE_FEE_KINDS,
  type CalendarDate,
  type PaymentTerms,
} from "@niho-finance/ledger";
import { z } from "zod";
import { appendAuditLog, type Db } from "./audit";
import { fromDbDate, fromDbDateOrNull, toDbDate, todayInJapan } from "./dates";
import { SettingsError } from "./errors";
import { newId } from "./ids";
import { registerPayable } from "./payables";
import type { ServiceContract } from "./prisma";
import {
  idField,
  optionalDate,
  optionalIdField,
  optionalNonNegativeYen,
  optionalText,
  positiveYen,
  requiredDate,
  requiredText,
} from "./schemas";
import { lockSettings, runInTransaction, type Tx } from "./transaction";

const conditionFields = {
  work: requiredText("業務の内容", 2000),
  rate: positiveYen("報酬"),
  receiptDay: z.coerce.number().int().min(1).max(31).default(31),
  receiptPlace: optionalText("受領の場所", 300),
  inspectionRequired: z.boolean().default(false),
  inspectionCondition: optionalText("検査を終える日の決め方", 500),
  closingDay: z.coerce.number().int().min(1).max(31).default(31),
  dueMonths: z.coerce.number().int().min(0).max(3).default(1),
  dueDay: z.coerce.number().int().min(1).max(31).default(31),
  feeKind: z.enum(SERVICE_FEE_KINDS).default("none"),
};

const contractInput = z.object({
  ...conditionFields,
  partnerId: idField("取引先"),
  contractDocumentId: idField("契約書"),
  renewedFromId: optionalIdField("更新元"),
  agreedOn: optionalDate("契約日"),
  startsOn: requiredDate("開始日"),
  endsOn: requiredDate("終了日"),
  compensationKind: z.enum(SERVICE_COMPENSATION_KINDS).default("monthly"),
});
export type ServiceContractInput = z.input<typeof contractInput>;

const conditionsInput = z.object(conditionFields);
export type ServiceConditionsInput = z.input<typeof conditionsInput>;

const renewalInput = z.object({
  renewal: z.enum(["undecided", "renew", "end"]),
  terminationOn: optionalDate("解除日"),
});
export type ServiceRenewalInput = z.input<typeof renewalInput>;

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

export const SERVICE_NOTICE_METHODS = ["書面", "電子メール", "FAX", "その他の電子的方法"] as const;
export const SERVICE_EXEMPTIONS = [
  "災害等で予告が困難",
  "契約期間が30日以下の個別契約",
  "相手の責めに帰すべき事由",
] as const;

const noticeInput = z.object({
  kind: z.enum(["disclosure", "notice", "exempt"]),
  recordedOn: requiredDate("記録した日"),
  method: optionalText("方法・事由", 60),
  reason: optionalText("理由", 500),
  documentId: optionalIdField("証憑"),
});
export type ContractNoticeInput = z.input<typeof noticeInput>;

const NOTICE_CALENDAR_PREFIX = "service_contract.notice.";
const calendarId = (id: string) => `${NOTICE_CALENDAR_PREFIX}${id}`;
export const serviceContractCalendarHref = (ruleKey?: string | null) =>
  ruleKey?.startsWith(NOTICE_CALENDAR_PREFIX)
    ? `/payables/contracts/${ruleKey.slice(NOTICE_CALENDAR_PREFIX.length)}#renewal`
    : null;
const effectiveEnd = (row: { endsOn: Date; terminationOn: Date | null }) =>
  fromDbDate(row.terminationOn ?? row.endsOn);

async function documentAvailable(tx: Tx, id: string) {
  const doc = await tx.document.findUnique({ where: { id }, select: { id: true, status: true } });
  if (!doc || doc.status === "voided") throw new SettingsError("有効な証憑を選んでください");
}

async function activeContract(tx: Tx, id: string) {
  const row = await tx.serviceContract.findUnique({ where: { id }, include: { partner: true } });
  if (!row || row.cancelledAt) throw new SettingsError("有効な契約を選んでください");
  return row;
}

function assertConditions(data: z.output<typeof conditionsInput>) {
  if (data.inspectionRequired && !data.inspectionCondition) {
    throw new SettingsError("検査を終える日の決め方を入力してください", {
      field: "inspectionCondition",
    });
  }
  if (data.dueMonths === 0 && data.dueDay < data.closingDay) {
    throw new SettingsError("当月払いの支払日は締め日以後にしてください", { field: "dueDay" });
  }
}

function assertPaymentRule(
  startsOn: CalendarDate,
  endsOn: CalendarDate,
  terms: PaymentTerms,
  subject: boolean,
  monthly: boolean,
  receiptDay: number,
) {
  const invalid = monthly
    ? serviceMonthlySchedule(startsOn, endsOn, terms, subject, receiptDay).find(
        (item) => !item.valid,
      )
    : invalidServicePaymentRule(startsOn, endsOn, terms, subject);
  if (invalid) {
    throw new SettingsError(
      `${invalid.receivedOn} 受領分の支払期日が受領から ${invalid.day} 日目になります。60 日以内の支払条件を選んでください`,
      {
        field: "dueDay",
      },
    );
  }
}

async function updateContractCalendar(tx: Tx, contract: ServiceContract, actor: string) {
  const id = calendarId(contract.id);
  const previous = await tx.calendarItem.findUnique({ where: { id } });
  const end = effectiveEnd(contract);
  const dates =
    contract.subject && !contract.cancelledAt && contract.renewal !== "renew"
      ? serviceNoticeDates(fromDbDate(contract.continuousFrom), end)
      : null;
  const notice = dates
    ? await tx.contractNotice.findFirst({
        where: {
          contractId: contract.id,
          endOn: toDbDate(end),
          kind: { in: ["notice", "exempt"] },
        },
        orderBy: { createdAt: "desc" },
      })
    : null;
  if (!dates || notice) {
    if (previous && !previous.completedAt) {
      await tx.calendarItem.update({
        where: { id },
        data: { completedAt: new Date(), completedBy: actor },
      });
      await appendAuditLog(tx, {
        actor,
        action: "calendar_item.service_contract_resolve",
        entity: "calendar_item",
        entityId: id,
        after: { contractId: contract.id, noticeId: notice?.id ?? null },
      });
    }
    return;
  }
  const partner = await tx.partner.findUniqueOrThrow({
    where: { id: contract.partnerId },
    select: { name: true },
  });
  const dueDate = toDbDate(dates.noticeBy);
  const title = `業務委託の更新・予告（${partner.name}）`;
  const note = `更新しない場合はこの日までに予告 · 満了・解除 ${end}`;
  if (
    previous &&
    !previous.completedAt &&
    previous.title === title &&
    previous.note === note &&
    fromDbDate(previous.dueDate) === dates.noticeBy
  )
    return;
  const data = { title, dueDate, note };
  await tx.calendarItem.upsert({
    where: { id },
    create: { id, ruleKey: id, kind: "notification", ...data },
    update: { ...data, completedAt: null, completedBy: null, lastNotifiedOn: null },
  });
  await appendAuditLog(tx, {
    actor,
    action: "calendar_item.service_contract",
    entity: "calendar_item",
    entityId: id,
    after: { contractId: contract.id, dueOn: dates.noticeBy },
  });
}

export async function createServiceContract(db: Db, input: ServiceContractInput, actor: string) {
  const data = contractInput.parse(input);
  assertConditions(data);
  const agreedOn = data.agreedOn ?? data.startsOn;
  if (data.endsOn < data.startsOn || agreedOn > data.endsOn) {
    throw new SettingsError("契約期間と契約日を確認してください", { field: "endsOn" });
  }
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "serviceContracts");
    const partner = await tx.partner.findUnique({ where: { id: data.partnerId } });
    if (!partner?.isActive || partner.mergedIntoId)
      throw new SettingsError("有効な取引先を選んでください");
    await documentAvailable(tx, data.contractDocumentId);
    const subject = partner.isSpecifiedContractor === true;
    assertPaymentRule(
      data.startsOn,
      data.endsOn,
      data,
      subject,
      data.compensationKind === "monthly",
      data.receiptDay,
    );
    let continuousFrom = agreedOn;
    if (data.renewedFromId) {
      const previous = await activeContract(tx, data.renewedFromId);
      if (
        previous.partnerId !== partner.id ||
        !continuesServiceContract(effectiveEnd(previous), agreedOn) ||
        data.startsOn <= effectiveEnd(previous) ||
        !continuesServiceContract(effectiveEnd(previous), data.startsOn)
      ) {
        throw new SettingsError(
          "同じ取引先・同じ業務で、前の契約から 1 か月未満の空白で続く契約を選んでください",
        );
      }
      const successor = await tx.serviceContract.findFirst({
        where: { renewedFromId: previous.id, cancelledAt: null },
      });
      if (successor) throw new SettingsError("この契約には更新先が登録されています");
      const origin = fromDbDate(previous.continuousFrom);
      continuousFrom = origin < agreedOn ? origin : agreedOn;
      const updated = await tx.serviceContract.update({
        where: { id: previous.id },
        data: { renewal: "renew" },
      });
      await updateContractCalendar(tx, updated, actor);
      await appendAuditLog(tx, {
        actor,
        action: "service_contract.renewal",
        entity: "service_contract",
        entityId: previous.id,
        before: { renewal: previous.renewal },
        after: { renewal: "renew" },
      });
    }
    const row = await tx.serviceContract.create({
      data: {
        ...data,
        id: newId(),
        subject,
        agreedOn: toDbDate(agreedOn),
        startsOn: toDbDate(data.startsOn),
        endsOn: toDbDate(data.endsOn),
        continuousFrom: toDbDate(continuousFrom),
      },
    });
    if (data.compensationKind === "monthly") {
      const payments = serviceMonthlySchedule(
        data.startsOn,
        data.endsOn,
        data,
        subject,
        data.receiptDay,
      );
      await tx.contractInstallment.createMany({
        data: payments.map((payment) => ({
          id: newId(),
          contractId: row.id,
          monthlyKey: payment.receivedOn.slice(0, 7),
          plannedOn: toDbDate(payment.receivedOn),
          dueOn: toDbDate(payment.dueOn),
          plannedAmount: data.rate,
        })),
      });
    }
    await updateContractCalendar(tx, row, actor);
    await appendAuditLog(tx, {
      actor,
      action: "service_contract.create",
      entity: "service_contract",
      entityId: row.id,
      after: row,
    });
    return row.id;
  });
}

export async function updateServiceConditions(
  db: Db,
  id: string,
  input: ServiceConditionsInput,
  actor: string,
) {
  const data = conditionsInput.parse(input);
  assertConditions(data);
  await runInTransaction(db, async (tx) => {
    await lockSettings(tx, "serviceContracts");
    const current = await activeContract(tx, id);
    const start = fromDbDate(current.startsOn);
    const end = effectiveEnd(current);
    const subject = current.partner.isSpecifiedContractor === true;
    const monthly = current.compensationKind === "monthly";
    assertPaymentRule(start, end, data, subject, monthly, data.receiptDay);
    if (monthly) {
      for (const payment of serviceMonthlySchedule(start, end, data, subject, data.receiptDay)) {
        await tx.contractInstallment.updateMany({
          where: { contractId: id, monthlyKey: payment.receivedOn.slice(0, 7), receivedOn: null },
          data: {
            plannedOn: toDbDate(payment.receivedOn),
            dueOn: toDbDate(payment.dueOn),
            plannedAmount: data.rate,
          },
        });
      }
    }
    const row = await tx.serviceContract.update({ where: { id }, data: { ...data, subject } });
    await updateContractCalendar(tx, row, actor);
    const { partner: _partner, ...before } = current;
    await appendAuditLog(tx, {
      actor,
      action: "service_contract.update",
      entity: "service_contract",
      entityId: id,
      before,
      after: row,
    });
  });
}

export async function decideServiceRenewal(
  db: Db,
  id: string,
  input: ServiceRenewalInput,
  actor: string,
) {
  const data = renewalInput.parse(input);
  await runInTransaction(db, async (tx) => {
    await lockSettings(tx, "serviceContracts");
    const row = await activeContract(tx, id);
    if (
      data.terminationOn &&
      (data.renewal !== "end" ||
        data.terminationOn < fromDbDate(row.startsOn) ||
        data.terminationOn > fromDbDate(row.endsOn))
    ) {
      throw new SettingsError("中途解除日は契約期間内の日付にしてください", {
        field: "terminationOn",
      });
    }
    const actualEnd = data.terminationOn ? toDbDate(data.terminationOn) : null;
    if (
      actualEnd &&
      (await tx.contractInstallment.count({
        where: { contractId: id, receivedOn: { gt: actualEnd } },
      }))
    ) {
      throw new SettingsError("解除日より後に記録済みの受領があります");
    }
    if (
      row.compensationKind === "monthly" &&
      row.terminationOn?.getTime() !== actualEnd?.getTime()
    ) {
      const schedule = serviceMonthlySchedule(
        fromDbDate(row.startsOn),
        fromDbDate(row.endsOn),
        row,
        row.subject,
        row.receiptDay,
      );
      const installments = await tx.contractInstallment.findMany({
        where: { contractId: id, receivedOn: null },
      });
      for (const installment of installments) {
        const original = schedule.find(
          (item) => item.receivedOn.slice(0, 7) === installment.monthlyKey,
        );
        if (!original) continue;
        const plannedOn =
          data.terminationOn &&
          original.receivedOn.slice(0, 7) === data.terminationOn.slice(0, 7) &&
          original.receivedOn > data.terminationOn
            ? data.terminationOn
            : original.receivedOn;
        const dates = servicePaymentDates(plannedOn, row, row.subject);
        if (!dates.valid) throw new SettingsError("解除日の支払期日が支払条件を満たしません");
        if (
          installment.plannedOn.getTime() === toDbDate(plannedOn).getTime() &&
          installment.dueOn.getTime() === toDbDate(dates.dueOn).getTime()
        )
          continue;
        await tx.contractInstallment.update({
          where: { id: installment.id },
          data: { plannedOn: toDbDate(plannedOn), dueOn: toDbDate(dates.dueOn) },
        });
        await appendAuditLog(tx, {
          actor,
          action: "service_contract.installment_schedule",
          entity: "service_contract",
          entityId: id,
          before: {
            installmentId: installment.id,
            plannedOn: installment.plannedOn,
            dueOn: installment.dueOn,
          },
          after: { installmentId: installment.id, plannedOn, dueOn: dates.dueOn },
        });
      }
    }
    const updated = await tx.serviceContract.update({
      where: { id },
      data: { renewal: data.renewal, terminationOn: actualEnd },
    });
    await updateContractCalendar(tx, updated, actor);
    await appendAuditLog(tx, {
      actor,
      action: "service_contract.renewal",
      entity: "service_contract",
      entityId: id,
      before: { renewal: row.renewal, terminationOn: row.terminationOn },
      after: data,
    });
  });
}

export async function recordContractNotice(
  db: Db,
  id: string,
  input: ContractNoticeInput,
  actor: string,
  today: CalendarDate = todayInJapan(),
) {
  const data = noticeInput.parse(input);
  if (data.recordedOn > today)
    throw new SettingsError("実際に通知した日を入力してください", { field: "recordedOn" });
  if (
    data.kind === "exempt"
      ? !SERVICE_EXEMPTIONS.some((reason) => reason === data.method) || !data.reason
      : !SERVICE_NOTICE_METHODS.some((method) => method === data.method) || !data.documentId
  ) {
    throw new SettingsError("通知方法と証憑、または例外の事由と理由を確認してください");
  }
  await runInTransaction(db, async (tx) => {
    await lockSettings(tx, "serviceContracts");
    const row = await activeContract(tx, id);
    if (data.kind !== "disclosure" && row.renewal !== "end") {
      throw new SettingsError("更新しないと決めてから予告を記録してください");
    }
    if (
      data.method === SERVICE_EXEMPTIONS[1] &&
      effectiveEnd(row) > addDays(fromDbDate(row.agreedOn), 29)
    ) {
      throw new SettingsError("30 日を超える契約にはこの事由を選べません");
    }
    if (data.documentId) await documentAvailable(tx, data.documentId);
    const notice = await tx.contractNotice.create({
      data: {
        ...data,
        id: newId(),
        contractId: id,
        recordedOn: toDbDate(data.recordedOn),
        endOn: data.kind === "disclosure" ? null : toDbDate(effectiveEnd(row)),
      },
    });
    await updateContractCalendar(tx, row, actor);
    await appendAuditLog(tx, {
      actor,
      action: `service_contract.${data.kind}`,
      entity: "service_contract",
      entityId: id,
      after: notice,
    });
  });
}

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
    const fee = serviceWithholdingKind(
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

export async function cancelServiceContract(
  db: Db,
  id: string,
  reasonInput: string,
  actor: string,
) {
  const reason = requiredText("取消理由", 500).parse(reasonInput);
  await runInTransaction(db, async (tx) => {
    await lockSettings(tx, "serviceContracts");
    await activeContract(tx, id);
    const booked = await tx.contractInstallment.count({
      where: { contractId: id, payableDocument: { payableEntry: { status: "posted" } } },
    });
    if (booked)
      throw new SettingsError("契約を取り消す前に、記帳済みの支払予定を取り消してください");
    const row = await tx.serviceContract.update({
      where: { id },
      data: { cancelledAt: new Date() },
    });
    if (row.renewedFromId) {
      const previous = await tx.serviceContract.findUniqueOrThrow({
        where: { id: row.renewedFromId },
      });
      if (!previous.cancelledAt) {
        const updated = await tx.serviceContract.update({
          where: { id: previous.id },
          data: { renewal: "undecided" },
        });
        await updateContractCalendar(tx, updated, actor);
        await appendAuditLog(tx, {
          actor,
          action: "service_contract.renewal",
          entity: "service_contract",
          entityId: previous.id,
          before: { renewal: previous.renewal },
          after: { renewal: "undecided", cancelledSuccessorId: id },
        });
      }
    }
    await updateContractCalendar(tx, row, actor);
    await appendAuditLog(tx, {
      actor,
      action: "service_contract.cancel",
      entity: "service_contract",
      entityId: id,
      after: { cancelledAt: row.cancelledAt, reason },
    });
  });
}

export async function listServiceContracts(db: Db, partnerId?: string) {
  const rows = await db.serviceContract.findMany({
    where: {
      cancelledAt: null,
      ...(partnerId ? { OR: [{ partnerId }, { partner: { mergedIntoId: partnerId } }] } : {}),
    },
    include: { partner: { select: { name: true } }, _count: { select: { installments: true } } },
    orderBy: [{ endsOn: "asc" }, { id: "asc" }],
  });
  return rows.map((row) => ({
    id: row.id,
    partnerName: row.partner.name,
    work: row.work,
    startsOn: fromDbDate(row.startsOn),
    endsOn: effectiveEnd(row),
    renewal: row.renewal,
    count: row._count.installments,
  }));
}

export async function getServiceContract(db: Db, id: string) {
  const row = await db.serviceContract.findUnique({
    where: { id },
    include: {
      partner: {
        select: {
          name: true,
          isIndividual: true,
          invoiceRegistrationNumber: true,
          isSpecifiedContractor: true,
          defaultTaxCategoryCode: true,
          defaultAccount: { select: { code: true } },
          mergedIntoId: true,
        },
      },
      contractDocument: { select: { originalName: true, id: true } },
      notices: {
        include: { document: { select: { id: true, originalName: true } } },
        orderBy: { createdAt: "desc" },
      },
      installments: {
        orderBy: [{ plannedOn: "asc" }, { id: "asc" }],
        include: {
          payableDocument: {
            select: { payableEntry: { select: { status: true, payableWithholding: true } } },
          },
        },
      },
    },
  });
  if (!row) return null;
  const end = effectiveEnd(row);
  return {
    ...row,
    startsOn: fromDbDate(row.startsOn),
    endsOn: fromDbDate(row.endsOn),
    effectiveEnd: end,
    agreedOn: fromDbDate(row.agreedOn),
    terminationOn: fromDbDateOrNull(row.terminationOn),
    noticeDates: row.subject ? serviceNoticeDates(fromDbDate(row.continuousFrom), end) : null,
    missingDisclosure: row.subject && !row.notices.some((notice) => notice.kind === "disclosure"),
    missingConditions: [
      ...(!row.receiptPlace ? ["受領の場所"] : []),
      ...(row.compensationKind !== "monthly" ? ["個別の給付の受領期日"] : []),
      ...(row.inspectionRequired && !row.inspectionCondition ? ["検査の完了日"] : []),
    ],
    installments: row.installments.map((payment) => ({
      ...payment,
      plannedOn: fromDbDate(payment.plannedOn),
      dueOn: fromDbDate(payment.dueOn),
      receivedOn: fromDbDateOrNull(payment.receivedOn),
      active: !row.cancelledAt && (fromDbDate(payment.plannedOn) <= end || !!payment.receivedOn),
    })),
    notices: row.notices.map((notice) => ({
      ...notice,
      recordedOn: fromDbDate(notice.recordedOn),
    })),
  };
}

export async function listServiceContractActions(db: Db, today: CalendarDate) {
  const contracts = await db.serviceContract.findMany({
    where: { cancelledAt: null },
    select: {
      id: true,
      work: true,
      subject: true,
      renewal: true,
      continuousFrom: true,
      endsOn: true,
      terminationOn: true,
      partner: { select: { name: true, isSpecifiedContractor: true } },
      notices: { select: { kind: true, endOn: true } },
    },
  });
  return contracts.flatMap((row) => {
    const dates = row.subject
      ? serviceNoticeDates(fromDbDate(row.continuousFrom), effectiveEnd(row))
      : null;
    const action =
      row.partner.isSpecifiedContractor === null
        ? {
            status: "フリーランス法の対象か未確認",
            label: "対象を確かめる",
            dueDate: dates?.noticeBy ?? null,
          }
        : row.subject && !row.notices.some((notice) => notice.kind === "disclosure")
          ? { status: "条件の明示が未記録", label: "明示を記録", dueDate: dates?.noticeBy ?? null }
          : row.renewal === "undecided" && dates && dates.decideOn <= today
            ? { status: "更新するか未定", label: "更新を決める", dueDate: dates.noticeBy }
            : row.renewal === "end" &&
                dates &&
                dates.decideOn <= today &&
                !row.notices.some(
                  (notice) =>
                    notice.kind !== "disclosure" &&
                    notice.endOn &&
                    fromDbDate(notice.endOn) === effectiveEnd(row),
                )
              ? { status: "予告が未記録", label: "予告を記録", dueDate: dates.noticeBy }
              : null;
    return action
      ? [
          {
            key: `service-contract:${row.id}`,
            kind: "payment" as const,
            category: "payment" as const,
            date: null,
            title: row.work,
            partner: row.partner.name,
            href: `/payables/contracts/${row.id}`,
            ...action,
          },
        ]
      : [];
  });
}

export async function setPartnerSpecifiedContractor(
  db: Db,
  partnerId: string,
  value: boolean | null,
  actor: string,
) {
  await runInTransaction(db, async (tx) => {
    await lockSettings(tx, "serviceContracts");
    const partner = await tx.partner.findUnique({ where: { id: partnerId } });
    if (!partner?.isActive || partner.mergedIntoId)
      throw new SettingsError("有効な取引先を選んでください");
    if (partner.isSpecifiedContractor !== value) {
      await tx.partner.update({ where: { id: partnerId }, data: { isSpecifiedContractor: value } });
      await appendAuditLog(tx, {
        actor,
        action: "partner.specified_contractor",
        entity: "partner",
        entityId: partnerId,
        before: { isSpecifiedContractor: partner.isSpecifiedContractor },
        after: { isSpecifiedContractor: value },
      });
    }
    const rows = await tx.serviceContract.findMany({
      where: { cancelledAt: null, OR: [{ partnerId }, { partner: { mergedIntoId: partnerId } }] },
    });
    for (const row of rows) {
      const subject = value === true;
      if (row.subject === subject) continue;
      const updated = await tx.serviceContract.update({ where: { id: row.id }, data: { subject } });
      await updateContractCalendar(tx, updated, actor);
      await appendAuditLog(tx, {
        actor,
        action: "service_contract.subject",
        entity: "service_contract",
        entityId: row.id,
        before: { subject: row.subject },
        after: { subject },
      });
    }
  });
}
