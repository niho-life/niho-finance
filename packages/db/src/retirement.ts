import { findTemplateAccount } from "@niho-finance/ledger";
import {
  PAYROLL_SUB_ACCOUNTS,
  RETIREMENT_EXPENSE_CODES,
  RETIREMENT_RESIDENT_SUB,
  retirementDeadlines,
  retirementEntry,
  retirementServiceYears,
  retirementTax,
  summarizeRetirement,
} from "@niho-finance/payroll";
import { z } from "zod";
import { appendAuditLog, type Db } from "./audit";
import { auditPersonalDataAccess, personalDataCipher } from "./crypto";
import { fromDbDate, todayInJapan, toDbDate } from "./dates";
import { SettingsError } from "./errors";
import { newId } from "./ids";
import { postJournalEntryInTransaction } from "./journal";
import { syncStaffReminders } from "./payroll-absences";
import { feePayeeHeadcount } from "./payable-withholding";
import {
  assertPaidPaymentsUnchanged,
  ensurePayrollSubAccounts,
  loadLedgerRefs,
  toJournalEntry,
} from "./payroll";
import {
  booleanField,
  idField,
  optionalNonNegativeYen,
  optionalText,
  positiveYen,
  requiredDate,
  requiredText,
} from "./schemas/fields";
import { lockSettings, runInTransaction } from "./transaction";

const inputSchema = z.object({
  from: requiredDate("勤続期間の開始日"),
  through: requiredDate("勤続期間の終了日"),
  paidOn: requiredDate("支給日"),
  amount: positiveYen("支給額"),
  walletId: idField("出金口座"),
  address: requiredText("現住所", 300),
  januaryAddress: requiredText("1月1日の住所", 300),
  municipality: requiredText("住民税の納入先", 60),
  disability: booleanField("障害による退職"),
  declared: booleanField("退職所得の受給に関する申告書あり"),
  reviewed: booleanField("他の退職手当又は複数区分あり"),
  history: optionalText("過去の退職手当・計算の確認内容", 1600),
  deduction: optionalNonNegativeYen("確認済み控除額"),
  taxable: optionalNonNegativeYen("確認済み課税退職所得"),
  incomeTax: optionalNonNegativeYen("確認済み源泉所得税"),
  municipalTax: optionalNonNegativeYen("確認済み市町村民税"),
  prefecturalTax: optionalNonNegativeYen("確認済み都道府県民税"),
  specialDue: booleanField("所得税の納期の特例"),
});

async function retirementDraft(db: Db, employeeId: string, raw: unknown) {
  const values = inputSchema.parse(raw);
  const { from, through, paidOn, amount, reviewed, history, declared, disability } = values;
  const [employee, company] = await Promise.all([
    db.employee.findUnique({
      where: { payrollReady: true, id: employeeId },
      select: { name: true, kind: true, leftOn: true },
    }),
    db.company.findFirst({ select: { name: true, address: true } }),
  ]);
  if (!employee?.leftOn || !company) throw new SettingsError("退職日と会社情報を登録してください");
  const leftOn = fromDbDate(employee.leftOn);
  if (from > through || through > leftOn)
    throw new SettingsError("勤続期間は開始日から退職日までの範囲で指定してください");
  if (paidOn < leftOn || paidOn > todayInJapan())
    throw new SettingsError("支給日は退職日から今日までの日付を指定してください");
  if (values.specialDue && (await feePayeeHeadcount(db, paidOn)) >= 10)
    throw new SettingsError("納期の特例を使う場合は、給与の受給者数を確認してください");
  const years = retirementServiceYears(from, through);
  const baseline = retirementTax({
    amount,
    years,
    officer: employee.kind === "officer",
    disability,
    declared,
  });
  const { deduction, taxable, incomeTax, municipalTax, prefecturalTax } = values;
  if (
    reviewed &&
    (!history ||
      deduction === null ||
      taxable === null ||
      (declared && incomeTax === null) ||
      municipalTax === null ||
      prefecturalTax === null)
  )
    throw new SettingsError(
      "過去の退職手当等の内訳・確認内容と、確認した控除額・課税額・税額を入力してください",
    );
  const tax = reviewed
    ? {
        category: baseline.category,
        deduction: deduction ?? baseline.deduction,
        taxable: taxable ?? baseline.taxable,
        incomeTax: declared ? (incomeTax ?? baseline.incomeTax) : baseline.incomeTax,
        municipalTax: municipalTax ?? baseline.municipalTax,
        prefecturalTax: prefecturalTax ?? baseline.prefecturalTax,
      }
    : baseline;
  const net = amount - tax.incomeTax - tax.municipalTax - tax.prefecturalTax;
  if (net < 0n) throw new SettingsError("控除する税額が支給額を超えています");
  return { values, tax, net, employee, company, leftOn, years };
}

export async function previewRetirement(db: Db, employeeId: string, raw: unknown) {
  const { tax, net, values, years } = await retirementDraft(db, employeeId, raw);
  return { tax, net, years, amount: values.amount };
}

export async function postRetirement(db: Db, employeeId: string, raw: unknown, actor: string) {
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "payroll");
    const previous = await tx.retirementPayment.findFirst({
      where: { employeeId, journalEntry: { status: "posted" } },
      select: { id: true },
    });
    if (previous) throw new SettingsError("この退職者の退職手当は登録済みです");
    const { values, tax, employee, company, leftOn, years } = await retirementDraft(
      tx,
      employeeId,
      raw,
    );
    const { paidOn, amount, walletId, specialDue } = values;
    const refs = await loadLedgerRefs(tx, {
      date: paidOn,
      walletId,
      lock: true,
      dateField: "paidOn",
      walletField: "walletId",
    });
    const code = RETIREMENT_EXPENSE_CODES[employee.kind];
    await lockSettings(tx, "standardData");
    const existingAccount = await tx.account.findUnique({ where: { code } });
    const template = findTemplateAccount(code);
    if (
      !template ||
      (existingAccount &&
        (existingAccount.name !== template.name ||
          existingAccount.kind !== template.kind ||
          !existingAccount.isActive))
    )
      throw new SettingsError(
        `勘定科目 ${code}（${template?.name ?? "退職手当"}）を設定で確かめてください`,
      );
    const account =
      existingAccount ??
      (await tx.account.create({
        data: {
          id: newId(),
          code,
          name: template.name,
          kind: template.kind,
          group: "sga",
          defaultTaxCategoryCode: "na",
          sortOrder: Number(code),
        },
      }));
    if (!existingAccount)
      await appendAuditLog(tx, {
        actor,
        action: "account.create",
        entity: "account",
        entityId: account.id,
        after: { code, name: template.name },
      });
    refs.accounts.set(code, account);
    await ensurePayrollSubAccounts(tx, refs, { actor }, [
      PAYROLL_SUB_ACCOUNTS.withholdingTax,
      RETIREMENT_RESIDENT_SUB,
    ]);
    const deadlines = retirementDeadlines(paidOn, leftOn, specialDue);
    const slot = deadlines.income;
    const existing = await tx.calendarItem.findFirst({
      where: { fiscalYearId: null, ruleKey: slot.ruleKey },
    });
    if (existing?.completedAt)
      throw new SettingsError(
        "この期間の源泉所得税は納付済みです。支給日・納期の設定を確かめてください",
      );
    await assertPaidPaymentsUnchanged(
      tx,
      [summarizeRetirement(paidOn, tax.incomeTax, specialDue)],
      "paidOn",
    );

    const id = newId();
    const { entry } = toJournalEntry(retirementEntry(amount, tax, employee.kind), refs, {
      date: paidOn,
      sourceId: id,
      pendingSubAccounts: false,
    });
    const posted = await postJournalEntryInTransaction(
      tx,
      { ...entry, fiscalYearId: refs.fiscalYear.id },
      { actor },
    );
    const details = {
      worker: employee.name,
      payer: company.name,
      payerAddress: company.address ?? "",
      leftOn,
      years,
      from: values.from,
      through: values.through,
      address: values.address,
      januaryAddress: values.januaryAddress,
      municipality: values.municipality,
      history: values.history,
      disability: values.disability,
      declared: values.declared,
      reviewed: values.reviewed,
      category: values.reviewed ? "reviewed" : tax.category,
      deduction: tax.deduction.toString(),
      taxable: tax.taxable.toString(),
      report: employee.kind === "officer" || paidOn >= "2026-01-01",
    };
    const encrypted = personalDataCipher().encrypt(JSON.stringify(details), {
      id,
      field: "retirement_payment",
    });
    await tx.retirementPayment.create({
      data: {
        id,
        employeeId,
        journalEntryId: posted.id,
        amount,
        paidOn: toDbDate(paidOn),
        incomeTax: tax.incomeTax,
        municipalTax: tax.municipalTax,
        prefecturalTax: tax.prefecturalTax,
        withholdingSpecialDue: specialDue,
        encrypted,
      },
    });
    if (!existing) {
      const item = await tx.calendarItem.create({
        data: {
          id: newId(),
          title: slot.title,
          dueDate: toDbDate(slot.dueDate),
          ruleKey: slot.ruleKey,
          kind: "payment",
        },
      });
      await appendAuditLog(tx, {
        actor,
        action: "calendar_item.create",
        entity: "calendar_item",
        entityId: item.id,
        after: { ruleKey: slot.ruleKey },
      });
    }
    const prefix = `payroll.retirement.${employeeId}.`;
    await syncStaffReminders(
      tx,
      prefix,
      [
        {
          key: prefix + id + ".certificate",
          title: "退職所得の源泉徴収票・特別徴収票の交付",
          date: deadlines.certificate,
        },
        ...(details.report
          ? [
              {
                key: prefix + id + ".report",
                title: "退職所得の源泉徴収票・特別徴収票の提出",
                date: deadlines.certificate,
              },
            ]
          : []),
        ...(tax.municipalTax + tax.prefecturalTax > 0n
          ? [
              {
                key: prefix + id + ".resident",
                title: "退職所得の住民税の納入",
                date: deadlines.resident,
              },
            ]
          : []),
      ],
      actor,
    );
    await appendAuditLog(tx, {
      actor,
      action: "retirement_payment.post",
      entity: "retirement_payment",
      entityId: id,
      after: { employeeId, journalEntryId: posted.id, reviewed: values.reviewed },
    });
    return { id };
  });
}

const detailsSchema = z.object({
  worker: z.string(),
  payer: z.string(),
  payerAddress: z.string(),
  leftOn: requiredDate("退職日"),
  years: z.number(),
  from: requiredDate("勤続期間の初日"),
  through: requiredDate("勤続期間の最終日"),
  address: z.string(),
  januaryAddress: z.string(),
  municipality: z.string(),
  history: z.string().nullish(),
  disability: z.boolean(),
  declared: z.boolean(),
  reviewed: z.boolean(),
  category: z.enum(["general", "short", "officer", "reviewed"]),
  deduction: z.string(),
  taxable: z.string(),
  report: z.boolean(),
});

export async function loadRetirement(
  db: Db,
  employeeId: string,
  actor: string,
  mode: "view" | "export",
) {
  const row = await db.retirementPayment.findFirst({
    where: { employeeId, journalEntry: { status: "posted" } },
    include: { journalEntry: { select: { no: true } } },
  });
  if (!row) return null;
  const target = { id: row.id, field: "retirement_payment" as const };
  const details = detailsSchema.parse(
    JSON.parse(personalDataCipher().decrypt(row.encrypted, target)),
  );
  await auditPersonalDataAccess(db, actor, mode, target);
  return { row, details };
}
