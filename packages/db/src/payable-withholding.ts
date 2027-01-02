import {
  feeWithholdingForPayment,
  feeWithholdingDeadline,
  FEE_WITHHOLDING_KINDS,
  type CalendarDate,
  type FeeWithholdingKind,
  type Money,
} from "@niho-finance/ledger";
import { PAYROLL_SUB_ACCOUNTS } from "@niho-finance/payroll";
import { appendAuditLog, type Db } from "./audit";
import { toDbDate } from "./dates";
import { SettingsError } from "./errors";
import { updatePartner, createSubAccount, setSubAccountActive } from "./settings";
import { getPayrollSettings } from "./payroll-settings-read";
import type { Tx } from "./transaction";

export async function confirmPartnerType(
  tx: Tx,
  partner: { id: string; isIndividual: boolean | null },
  isIndividual: boolean | undefined,
  actor: string,
) {
  if (isIndividual === undefined) return;
  if (partner.isIndividual !== null && partner.isIndividual !== isIndividual)
    throw new SettingsError("法人・個人を確認してください", { field: "isIndividual" });
  if (partner.isIndividual === null) {
    await updatePartner(tx, { id: partner.id, isIndividual }, { actor });
    partner.isIndividual = isIndividual;
  }
}

export async function recentFeeKinds(db: Db, partnerIds: string[]) {
  const entries = await db.journalLine.findMany({
    where: {
      partnerId: { in: partnerIds },
      side: "credit",
      journalEntry: {
        status: "posted",
        reversal: null,
        payableWithholding: { isNot: null },
        payables: { some: { status: { not: "voided" } } },
      },
    },
    select: {
      partnerId: true,
      journalEntry: { select: { payableWithholding: { select: { kind: true } } } },
    },
    orderBy: [{ journalEntry: { postedAt: "desc" } }, { id: "desc" }],
  });
  const kinds = new Map<string, FeeWithholdingInput["kind"]>();
  for (const entry of entries) {
    const kind = entry.journalEntry.payableWithholding?.kind;
    if (!entry.partnerId || kinds.has(entry.partnerId)) continue;
    kinds.set(entry.partnerId, kind === "none" ? kind : (feeKind(kind) ?? "unknown"));
  }
  return kinds;
}

export function feeKind(value: string | null | undefined): FeeWithholdingKind | null {
  return FEE_WITHHOLDING_KINDS.find((kind) => kind === value) ?? null;
}

export interface FeeWithholdingInput {
  kind: "none" | "unknown" | FeeWithholdingKind;
  baseAmount: Money | null;
  overrideTax: Money | null;
  reason: string | null;
  specialDue: boolean;
}

export function payableFeePlan(
  gross: Money,
  partner: { isIndividual: boolean | null; withholdingKind: string | null },
  input: FeeWithholdingInput | undefined,
  companyApproved: boolean,
  defaultBase = gross,
) {
  if (partner.isIndividual !== true) {
    if (input && input.kind !== "none")
      throw new SettingsError("源泉徴収を設定するには個人の取引先を選んでください");
    return null;
  }
  const defaultKind = feeKind(partner.withholdingKind);
  const kind = input?.kind ?? defaultKind ?? "none";
  const withholdingKind = feeKind(kind);
  if (kind === "none" && !defaultKind && !input) return null;
  if (kind === "none" && defaultKind && !input?.reason) {
    throw new SettingsError("今回は源泉徴収しない理由を入力してください", {
      field: "withholding.reason",
    });
  }
  const baseAmount = input?.baseAmount ?? defaultBase;
  if (baseAmount > gross) {
    throw new SettingsError("源泉徴収の対象額は請求額以下にしてください", {
      field: "withholding.baseAmount",
    });
  }
  const overrideTax = withholdingKind ? (input?.overrideTax ?? null) : null;
  if (overrideTax !== null && (!input?.reason || overrideTax >= gross)) {
    throw new SettingsError(
      "請求書の源泉所得税は請求額未満とし、この額を使う理由を入力してください",
      {
        field: "withholding.overrideTax",
      },
    );
  }
  return {
    kind,
    baseAmount,
    overrideTax,
    specialDue: withholdingKind !== null && kind !== "creative" && companyApproved,
  };
}

export type PayableFeePlan = NonNullable<ReturnType<typeof payableFeePlan>>;

function payeesOn(on: CalendarDate) {
  return {
    isActive: true,
    AND: [
      { OR: [{ hiredOn: null }, { hiredOn: { lte: toDbDate(on) } }] },
      { OR: [{ leftOn: null }, { leftOn: { gte: toDbDate(on) } }] },
    ],
  };
}

/** 納期の特例 counts everyone who is paid, wherever the payroll is calculated. */
export async function feePayeeHeadcount(db: Db, on: CalendarDate): Promise<number> {
  return db.employee.count({ where: payeesOn(on) });
}

/** The ones a 支給 leaves out because their 給与の情報 is not registered. */
export async function unregisteredPayeeCount(db: Db, on: CalendarDate): Promise<number> {
  return db.employee.count({ where: { ...payeesOn(on), payrollReady: false } });
}

export function feeWithheldForPayment(
  plan: { kind: string; baseAmount: Money; overrideTax: Money | null },
  total: Money,
  remaining: Money,
  gross: Money,
) {
  const kind = feeKind(plan.kind);
  if (!kind) return 0n;
  return feeWithholdingForPayment({
    kind,
    total,
    base: plan.baseAmount,
    paidGross: total - remaining,
    gross,
    override: plan.overrideTax,
  });
}

export async function payableFeePreview(
  db: Db,
  registrationEntryId: string,
  total: Money,
  remaining: Money,
  plannedOn: CalendarDate,
) {
  const plan = await db.payableWithholding.findUnique({ where: { registrationEntryId } });
  if (!plan || plan.kind === "none") return null;
  const kind = feeKind(plan.kind);
  const [headcount, settings] = await Promise.all([
    feePayeeHeadcount(db, plannedOn),
    getPayrollSettings(db),
  ]);
  const specialDue =
    kind !== null && kind !== "creative" && (settings.withholdingSpecialDue ?? plan.specialDue);
  const tax = remaining > 0n ? feeWithheldForPayment(plan, total, remaining, remaining) : 0n;
  return {
    kind: plan.kind,
    baseAmount: plan.baseAmount,
    overrideTax: plan.overrideTax,
    specialDue,
    withheld: tax,
    net: remaining - tax,
    dueDate: kind ? feeWithholdingDeadline(plannedOn, kind, specialDue, headcount).dueDate : null,
  };
}

export async function feeWithholdingAccount(tx: Tx, actor: string) {
  const { accountCode, name } = PAYROLL_SUB_ACCOUNTS.withholdingTax;
  const account = await tx.account.findUnique({
    where: { code: accountCode },
    select: { id: true },
  });
  if (!account) throw new SettingsError("源泉所得税の預り金の科目が見つかりません");
  const sub = await tx.subAccount.findUnique({
    where: { accountId_name: { accountId: account.id, name } },
  });
  if (!sub) {
    const created = await createSubAccount(tx, { accountId: account.id, name }, { actor });
    return { accountId: account.id, subAccountId: created.id };
  }
  if (!sub.isActive) await setSubAccountActive(tx, { id: sub.id, isActive: true }, { actor });
  return { accountId: account.id, subAccountId: sub.id };
}

export async function recordFeeWithholding(
  tx: Tx,
  payment: { entryId: string; registrationEntryId: string; amount: Money; paidOn: CalendarDate },
  plan: PayableFeePlan,
  actor: string,
) {
  const kind = feeKind(plan.kind);
  if (!kind) return;
  const [count, settings] = await Promise.all([
    feePayeeHeadcount(tx, payment.paidOn),
    getPayrollSettings(tx),
  ]);
  const deadline = feeWithholdingDeadline(
    payment.paidOn,
    kind,
    kind !== "creative" && (settings.withholdingSpecialDue ?? plan.specialDue),
    count,
  );
  const id = deadline.ruleKey;
  const item = await tx.calendarItem.upsert({
    where: { id },
    create: {
      id,
      kind: "payment",
      ruleKey: deadline.ruleKey,
      dueDate: toDbDate(deadline.dueDate),
      title: deadline.title,
    },
    update:
      payment.amount > 0n ? { completedAt: null, completedBy: null, lastNotifiedOn: null } : {},
  });
  await tx.feeWithholdingPayment.create({
    data: {
      entryId: payment.entryId,
      registrationEntryId: payment.registrationEntryId,
      calendarItemId: item.id,
      amount: payment.amount,
    },
  });
  await appendAuditLog(tx, {
    actor,
    action: "calendar_item.fee_withholding",
    entity: "calendar_item",
    entityId: id,
    after: { entryId: payment.entryId, dueDate: deadline.dueDate, amount: payment.amount },
  });
}

export async function listUnresolvedFeePayables(db: Db) {
  return db.document.findMany({
    where: {
      status: { not: "voided" },
      payableEntry: { status: "posted", payableWithholding: { kind: "unknown" } },
    },
    select: {
      id: true,
      originalName: true,
      partnerName: true,
      payableDueDate: true,
      txnDate: true,
      partner: { select: { name: true } },
    },
  });
}
