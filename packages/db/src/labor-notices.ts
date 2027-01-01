import { addDays } from "@niho-finance/ledger";
import { addMonthsClamped } from "@niho-finance/ledger";
import { z } from "zod";
import { appendAuditLog, type Db } from "./audit";
import { auditPersonalDataAccess, personalDataCipher } from "./crypto";
import { fromDbDate, todayInJapan } from "./dates";
import { SettingsError } from "./errors";
import { newId } from "./ids";
import { queueNotification } from "./notifications";
import { syncStaffReminders } from "./payroll-absences";
import type { LaborNotice } from "./prisma";
import {
  booleanField,
  integerInRange,
  optionalDate,
  optionalText,
  requiredDate,
  requiredText,
} from "./schemas/fields";
import { lockSettings, runInTransaction } from "./transaction";

export const LABOR_NOTICE_FIELDS = {
  workplace: "就業の場所",
  workplaceScope: "就業場所の変更範囲",
  duties: "従事する業務",
  dutiesScope: "業務の変更範囲",
  workingTime: "始業・終業・休憩・時間外労働",
  holidays: "休日・休暇",
  wages: "基本給・手当・割増賃金",
  payCycle: "賃金の締め日・支払日・支払方法",
  payRaise: "昇給",
  separation: "退職・解雇の事由と手続",
} as const;

const terms = z.object({
  kind: z.enum(["indefinite", "fixed"]),
  startsOn: requiredDate("契約の開始日"),
  endsOn: optionalDate("契約の終了日"),
  serviceFrom: optionalDate("通算する契約の初日"),
  renewal: optionalText("更新の有無と判断基準", 480),
  renewalLimit: optionalText("更新の上限", 300),
  limitReason: optionalText("更新上限を新設・短縮する理由", 480),
  conversion: optionalText("無期転換後の労働条件", 900),
  workplace: requiredText(LABOR_NOTICE_FIELDS.workplace, 480),
  workplaceScope: requiredText(LABOR_NOTICE_FIELDS.workplaceScope, 480),
  duties: requiredText(LABOR_NOTICE_FIELDS.duties, 480),
  dutiesScope: requiredText(LABOR_NOTICE_FIELDS.dutiesScope, 480),
  workingTime: requiredText(LABOR_NOTICE_FIELDS.workingTime, 480),
  holidays: requiredText(LABOR_NOTICE_FIELDS.holidays, 480),
  wages: requiredText(LABOR_NOTICE_FIELDS.wages, 480),
  payCycle: requiredText(LABOR_NOTICE_FIELDS.payCycle, 480),
  payRaise: requiredText(LABOR_NOTICE_FIELDS.payRaise, 480),
  separation: requiredText(LABOR_NOTICE_FIELDS.separation, 480),
  additional: optionalText("その他の労働条件", 1200),
  signature: booleanField("署名欄"),
});
const snapshot = z.object({
  terms,
  worker: z.string(),
  company: z.string(),
  address: z.string(),
  representative: z.string(),
  conversionAvailable: z.boolean(),
});
const issueInput = terms.extend({ currentVersion: integerInRange("通知書の版", 0, 1_000_000) });
export type LaborNoticeTerms = z.infer<typeof terms>;

function noticeTarget(id: string) {
  return { id, field: "labor_notice" as const };
}

function decodeNotice(row: LaborNotice) {
  const data = snapshot.parse(
    JSON.parse(personalDataCipher().decrypt(row.encrypted, noticeTarget(row.id))),
  );
  return { id: row.id, version: row.version, issuedAt: row.issuedAt, ...data };
}

export function listLaborNotices(db: Db, employeeId: string, own = false) {
  return db.laborNotice.findMany({
    where: { employeeId, ...(own ? { consentAt: { not: null } } : {}) },
    orderBy: { version: "desc" },
    select: { id: true, version: true, issuedAt: true, consentAt: true },
  });
}

export async function loadLaborNotice(
  db: Db,
  employeeId: string,
  id: string,
  actor: string,
  mode: "view" | "export",
  own = false,
) {
  const row = await db.laborNotice.findFirst({
    where: { id, employeeId, ...(own ? { consentAt: { not: null } } : {}) },
  });
  if (!row) return null;
  const notice = decodeNotice(row);
  await auditPersonalDataAccess(db, actor, mode, noticeTarget(id));
  return notice;
}

export async function issueLaborNotice(db: Db, employeeId: string, raw: unknown, actor: string) {
  const { currentVersion, ...input } = issueInput.parse(raw);
  const { kind, startsOn, endsOn } = input;
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "payroll");
    const [employee, company, previous] = await Promise.all([
      tx.employee.findFirst({
        where: { payrollReady: true, id: employeeId, kind: "employee" },
        include: { user: { select: { id: true, isActive: true, role: true } } },
      }),
      tx.company.findFirst({ select: { name: true, address: true, representative: true } }),
      tx.laborNotice.findFirst({ where: { employeeId }, orderBy: { version: "desc" } }),
    ]);
    if (!employee || !company) throw new SettingsError("従業員と事業主の情報を確かめてください");
    if ((previous?.version ?? 0) !== currentVersion)
      throw new SettingsError("新しい版が発行されています。画面を開き直してください");
    const lastTerms = previous ? decodeNotice(previous).terms : null;
    const serviceFrom =
      kind === "fixed" ? (input.serviceFrom ?? lastTerms?.serviceFrom ?? startsOn) : null;
    if (
      kind === "fixed" &&
      (!endsOn ||
        endsOn < startsOn ||
        !serviceFrom ||
        serviceFrom > startsOn ||
        !input.renewal ||
        !input.renewalLimit)
    )
      throw new SettingsError("有期契約の期間、更新条件、更新上限を確かめてください");

    const conversionAvailable =
      kind === "fixed" &&
      Boolean(endsOn && serviceFrom && endsOn >= addMonthsClamped(serviceFrom, 60));
    if (conversionAvailable && !input.conversion)
      throw new SettingsError("無期転換後の労働条件を入力してください");
    const issue = {
      terms: { ...input, endsOn: kind === "fixed" ? endsOn : null, serviceFrom },
      company: company.name,
      address: company.address ?? "",
      representative: company.representative ?? "",
      worker: employee.name,
      conversionAvailable,
    };
    const version = currentVersion + 1;
    const id = newId();
    const recipient = employee.user;
    const electronic =
      recipient?.isActive && recipient.role !== "viewer" ? employee.laborNoticeConsentAt : null;
    await tx.laborNotice.create({
      data: {
        id,
        employeeId,
        version,
        consentAt: electronic,
        encrypted: personalDataCipher().encrypt(JSON.stringify(issue), noticeTarget(id)),
      },
    });
    if (electronic && recipient) {
      await queueNotification(tx, {
        recipientId: recipient.id,
        kind: "labor_notice_issued",
        eventKey: `labor_notice:${id}`,
        resourceId: id,
      });
    }
    const prefix = `payroll.contract.${employeeId}.`;
    await syncStaffReminders(
      tx,
      prefix,
      kind === "fixed" && endsOn
        ? [
            {
              key: prefix + endsOn,
              title: `契約の更新（${employee.name}）`,
              date: addDays(endsOn, -30),
            },
          ]
        : [],
      actor,
    );
    await appendAuditLog(tx, {
      actor,
      action: "labor_notice.issue",
      entity: "labor_notice",
      entityId: id,
      after: { employeeId, version, electronic: Boolean(electronic) },
    });
    return { id, version };
  });
}

export async function setOwnLaborNoticeConsent(
  db: Db,
  userId: string,
  consent: boolean,
  actor: string,
) {
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "payroll");
    const user = await tx.user.findFirst({
      where: {
        id: userId,
        isActive: true,
        role: { not: "viewer" },
        employee: { payrollReady: true },
      },
      include: { employee: true },
    });
    const employee = user?.employee;
    if (
      !employee ||
      employee.kind !== "employee" ||
      (employee.leftOn && fromDbDate(employee.leftOn) < todayInJapan())
    )
      throw new SettingsError("有効な従業員情報を確かめてください");
    if (Boolean(employee.laborNoticeConsentAt) === consent) return;
    await tx.employee.update({
      where: { id: employee.id },
      data: { laborNoticeConsentAt: consent ? new Date() : null },
    });
    await appendAuditLog(tx, {
      actor,
      action: "labor_notice.consent",
      entity: "employee",
      entityId: employee.id,
      after: { consent },
    });
  });
}

export async function activeLaborNoticeIds(
  db: Db,
  recipientId: string,
  ids: readonly (string | null)[],
) {
  const rows = await db.laborNotice.findMany({
    where: {
      id: { in: ids.filter((id): id is string => id !== null) },
      consentAt: { not: null },
      employee: {
        payrollReady: true,
        user: { id: recipientId, isActive: true, role: { not: "viewer" } },
      },
    },
    select: { id: true },
  });
  return rows.map(({ id }) => id);
}
