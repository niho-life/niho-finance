import { SELF_SERVICE_FILE_MAX_BYTES } from "@niho-finance/ledger";
import { addDays, isCalendarDate } from "@niho-finance/ledger";
import {
  emptyYearEndDeclaration,
  findYearEndTable,
  type YearEndDependent,
} from "@niho-finance/payroll";
import { z } from "zod";
import type { ActionItem } from "./action-center";
import { appendAuditLog, toAuditJson, type Db } from "./audit";
import { auditPersonalDataAccess, personalDataCipher } from "./crypto";
import { fromDbDate, toDbDate, todayInJapan } from "./dates";
import { SettingsError } from "./errors";
import { newId } from "./ids";
import type { ActorOptions } from "./journal";
import { queueNotification } from "./notifications";
import { getYearEndDeclaration, saveYearEndDeclaration } from "./payroll-yearend";
import type { YearEndSubmission } from "./prisma";
import {
  idField,
  normalizeUserEmail,
  requiredDate,
  requiredText,
  yearEndDeclarationSchema,
} from "./schemas";
import { lockSettings, runInTransaction } from "./transaction";

const yearInput = z.number().int().min(2000).max(2100);
const stepInput = z.number().int().min(0).max(6);
const writable = ["requested", "draft", "returned"];
const reviewable = ["submitted", "accepted", "returned"];

function cipherKey(id: string) {
  return { field: "year_end_submission" as const, id };
}

function decryptDeclaration(row: YearEndSubmission) {
  if (!row.encrypted) return null;
  return yearEndDeclarationSchema.parse(
    JSON.parse(personalDataCipher().decrypt(row.encrypted, cipherKey(row.id))),
  );
}

function viewSubmission(row: YearEndSubmission) {
  return {
    id: row.id,
    year: row.year,
    status: row.status,
    step: row.step,
    revision: row.revision,
    returnStep: row.returnStep,
    returnRequestedAt: row.returnRequestedAt,
    due: fromDbDate(row.dueDate),
    returnReason: row.returnReason
      ? personalDataCipher().decrypt(row.returnReason, cipherKey(`${row.id}:return`))
      : null,
  };
}

const requestInput = z.object({
  year: yearInput,
  due: requiredDate("提出期限"),
  employeeId: idField("従業員").optional(),
});

export async function requestYearEndSubmissions(db: Db, input: unknown, { actor }: ActorOptions) {
  const { year, due, employeeId } = requestInput.parse(input);
  findYearEndTable(year);
  if (due < todayInJapan()) throw new SettingsError("提出期限は今日以降の日付を選んでください");
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "payroll");
    const last = toDbDate(`${year}-12-31`);
    const employees = await tx.employee.findMany({
      where: {
        id: employeeId,
        isActive: true,
        taxColumn: "kou",
        OR: [{ leftOn: null }, { leftOn: { gte: last } }],
        AND: [{ OR: [{ hiredOn: null }, { hiredOn: { lte: last } }] }],
        user: { is: { isActive: true, role: { not: "viewer" } } },
      },
      include: { user: { select: { id: true } } },
    });
    let count = 0;
    for (const employee of employees) {
      if (!employee.user) continue;
      const key = { year_employeeId: { year, employeeId: employee.id } };
      if (await tx.payrollYearEnd.findUnique({ where: key, select: { id: true } })) continue;
      const previous = await tx.yearEndSubmission.findUnique({ where: key });
      if (previous && !writable.includes(previous.status)) continue;
      const data = { dueDate: toDbDate(due), reminderAt: null };
      const row = await tx.yearEndSubmission.upsert({
        where: key,
        create: { ...data, id: newId(), year, employeeId: employee.id },
        update: data,
      });
      await queueNotification(tx, {
        recipientId: employee.user.id,
        kind: "year_end_requested",
        eventKey: `year-end:${row.id}:${due}`,
        resourceId: row.id,
      });
      await appendAuditLog(tx, {
        actor,
        action: "year_end_submission.request",
        entity: "year_end_submission",
        entityId: row.id,
        after: { year, due },
      });
      count += 1;
    }
    if (count === 0)
      throw new SettingsError(
        "依頼できる従業員がいません。本人の利用者登録と源泉徴収の区分を確かめてください",
      );
    return count;
  });
}

export function dependentFromBirthDate(year: number, birthDate: string): YearEndDependent {
  const { birthDates } = findYearEndTable(year);
  const category =
    birthDate > birthDates.age16To
      ? "minor"
      : birthDate <= birthDates.elderlyTo
        ? "elderly"
        : birthDate >= birthDates.specificFrom && birthDate <= birthDates.specificTo
          ? "specific"
          : "general";
  return {
    category,
    disability: "none" as const,
    under23: category === "general" && birthDate >= birthDates.under23From,
  };
}

async function prepareDeclaration(db: Db, year: number, employeeId: string) {
  const [current, previous, employee] = await Promise.all([
    getYearEndDeclaration(db, year, employeeId),
    getYearEndDeclaration(db, year - 1, employeeId),
    db.employee.findUniqueOrThrow({
      where: { id: employeeId },
      select: { hiredOn: true, profile: { select: { detailsEncrypted: true } } },
    }),
  ]);
  const prior = previous?.declaration;
  const joined = employee.hiredOn ? fromDbDate(employee.hiredOn) : null;
  const needsPreviousEmployer =
    joined !== null && joined > `${year}-01-01` && joined <= `${year}-12-31`;
  const declaration = current?.declaration ?? emptyYearEndDeclaration();
  let inherited = current?.declared === true || Boolean(prior);
  if (!current?.declared && prior) {
    Object.assign(declaration, {
      self: prior.self,
      spouse: prior.spouse,
      dependents: prior.dependents,
      specificRelatives: prior.specificRelatives,
    });
  }
  if (!current?.declared && !prior && employee.profile?.detailsEncrypted) {
    const target = { id: employeeId, field: "employee_profile" as const };
    const raw: unknown = JSON.parse(
      personalDataCipher().decrypt(employee.profile.detailsEncrypted, target),
    );
    const family = z
      .object({
        dependents: z.array(z.object({ relation: z.string(), birthDate: z.string() })).default([]),
      })
      .safeParse(raw);
    if (family.success) {
      for (const { relation, birthDate } of family.data.dependents) {
        if (/配偶者|妻|夫/.test(relation)) {
          declaration.spouse = { totalIncome: 0n, disability: "none", elderly: false };
          inherited = true;
        } else if (isCalendarDate(birthDate)) {
          declaration.dependents.push(dependentFromBirthDate(year, birthDate));
          inherited = true;
        }
      }
    }
  }
  return {
    declaration,
    inherited,
    askPrevious: needsPreviousEmployer && !current?.declaration.previousEmployer,
  };
}

export async function getOwnYearEndSubmission(
  db: Db,
  employeeId: string,
  actor: string,
  year?: number,
) {
  const row = await db.yearEndSubmission.findFirst({
    where: { employeeId, year },
    orderBy: { year: "desc" },
    include: { attachments: { select: { id: true, category: true } } },
  });
  if (!row) return null;
  const initial = await prepareDeclaration(db, row.year, employeeId);
  const saved = decryptDeclaration(row);
  const yearEndConfirmed =
    row.status === "accepted"
      ? await db.payrollYearEnd.findUnique({
          where: { year_employeeId: { year: row.year, employeeId } },
          select: { id: true },
        })
      : null;
  if (saved || row.returnReason)
    await auditPersonalDataAccess(db, actor, "view", cipherKey(row.id));
  return {
    ...initial,
    ...viewSubmission(row),
    declaration: saved ?? initial.declaration,
    files: row.attachments,
    canRequestReturn: row.status === "accepted" && !yearEndConfirmed,
  };
}

const submissionInput = z.object({
  id: idField("年末調整の依頼"),
  step: stepInput,
  revision: z.number().int().min(0),
  back: z.boolean().optional(),
  submit: z.boolean().optional(),
  declaration: yearEndDeclarationSchema,
});

export async function saveOwnYearEndSubmission(
  db: Db,
  employeeId: string,
  values: unknown,
  { actor }: ActorOptions,
) {
  const input = submissionInput.parse(values);
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "payroll");
    const row = await tx.yearEndSubmission.findFirst({ where: { id: input.id, employeeId } });
    if (!row || !writable.includes(row.status))
      throw new SettingsError("編集できる年末調整の依頼を開いてください");
    if (row.revision !== input.revision)
      throw new SettingsError("入力が変わりました。画面を読み込み直してください");
    if (input.submit && input.step !== 6)
      throw new SettingsError("最後の段で内容を確かめてください");
    const saved = await tx.yearEndSubmission.update({
      where: { id: row.id },
      data: {
        status: input.submit ? "submitted" : row.status === "returned" ? "returned" : "draft",
        step: input.submit ? 6 : Math.max(0, Math.min(6, input.step + (input.back ? -1 : 1))),
        encrypted: personalDataCipher().encrypt(
          JSON.stringify(toAuditJson(input.declaration)),
          cipherKey(row.id),
        ),
        revision: { increment: 1 },
        ...(input.submit ? { submittedAt: new Date(), returnStep: null, returnReason: null } : {}),
      },
    });
    await appendAuditLog(tx, {
      actor,
      action: input.submit ? "year_end_submission.submit" : "year_end_submission.save",
      entity: "year_end_submission",
      entityId: row.id,
      before: { status: row.status },
      after: { step: input.step, status: saved.status, revision: saved.revision },
    });
    return { status: saved.status, revision: saved.revision, step: saved.step };
  });
}

export function withdrawOwnYearEndSubmission(
  db: Db,
  employeeId: string,
  id: string,
  revision: number,
  actor: string,
) {
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "payroll");
    const before = await tx.yearEndSubmission.findFirst({
      where: { id, employeeId, status: "submitted", revision },
    });
    if (!before) throw new SettingsError("提出の状態が変わりました。画面を読み込み直してください");
    await tx.yearEndSubmission.update({
      where: { id },
      data: {
        status: "draft",
        submittedAt: null,
        revision: { increment: 1 },
      },
    });
    await appendAuditLog(tx, {
      actor,
      action: "year_end_submission.withdraw",
      entity: "year_end_submission",
      entityId: id,
      before: { status: before.status, revision },
      after: { status: "draft", revision: revision + 1 },
    });
  });
}

export function requestOwnYearEndReturnSubmission(
  db: Db,
  employeeId: string,
  id: string,
  revision: number,
  actor: string,
) {
  const data = z
    .object({
      employeeId: idField("従業員"),
      id: idField("年末調整の依頼"),
      revision: z.number().int().min(0),
    })
    .parse({ employeeId, id, revision });
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "payroll");
    const before = await tx.yearEndSubmission.findFirst({
      where: {
        id: data.id,
        employeeId: data.employeeId,
        status: "accepted",
        revision: data.revision,
        returnRequestedAt: null,
      },
    });
    if (!before)
      throw new SettingsError("年末調整の状態が変わりました。画面を読み込み直してください");
    if (
      await tx.payrollYearEnd.findUnique({
        where: { year_employeeId: { year: before.year, employeeId: data.employeeId } },
        select: { id: true },
      })
    ) {
      throw new SettingsError("年末調整の確定後は変更できません。経理に相談してください");
    }
    const returnRequestedAt = new Date();
    const updated = await tx.yearEndSubmission.update({
      where: { id: data.id },
      data: { returnRequestedAt, revision: { increment: 1 } },
    });
    await appendAuditLog(tx, {
      actor,
      action: "year_end_submission.request_return",
      entity: "year_end_submission",
      entityId: data.id,
      before: { status: before.status, revision: data.revision },
      after: { status: updated.status, returnRequestedAt, revision: updated.revision },
    });
  });
}

const SELF_REVIEW_REASON = "本人の申告";

async function yearEndSelfReviews(
  db: Db,
  submissions: readonly Pick<YearEndSubmission, "id" | "status">[],
  reviewer: string,
) {
  const submitted = submissions.filter(({ status }) => status === "submitted").map(({ id }) => id);
  const accepted = submissions.filter(({ status }) => status === "accepted").map(({ id }) => id);
  if (!submitted.length && !accepted.length) return new Set<string>();
  const events = await db.auditLog.findMany({
    where: {
      entity: "year_end_submission",
      OR: [
        { action: "year_end_submission.submit", entityId: { in: submitted } },
        { action: "year_end_submission.accept", entityId: { in: accepted } },
      ],
    },
    orderBy: [{ at: "desc" }, { id: "desc" }],
    select: { entityId: true, action: true, actor: true, reason: true },
  });
  const seen = new Set<string>();
  const result = new Set<string>();
  for (const event of events) {
    if (!event.entityId || seen.has(event.entityId)) continue;
    seen.add(event.entityId);
    const selfReview =
      event.action === "year_end_submission.accept"
        ? event.reason === SELF_REVIEW_REASON
        : normalizeUserEmail(event.actor) === normalizeUserEmail(reviewer);
    if (selfReview) result.add(event.entityId);
  }
  return result;
}

export async function listYearEndSubmissions(db: Db, year: number, reviewer?: string) {
  const rows = await db.yearEndSubmission.findMany({
    where: { year },
    select: {
      id: true,
      employeeId: true,
      status: true,
      dueDate: true,
      returnRequestedAt: true,
    },
  });
  const selfReviews = reviewer ? await yearEndSelfReviews(db, rows, reviewer) : null;
  return rows.map((row) => ({ ...row, selfReview: selfReviews?.has(row.id) ?? false }));
}

export async function reviewYearEndSubmission(
  db: Db,
  year: number,
  employeeId: string,
  actor: string,
) {
  const row = await db.yearEndSubmission.findFirst({
    where: { year, employeeId, status: { in: ["submitted", "returned", "accepted"] } },
    include: { attachments: { select: { id: true, category: true } } },
  });
  if (!row) return null;
  const declaration = decryptDeclaration(row);
  if (declaration) await auditPersonalDataAccess(db, actor, "view", cipherKey(row.id));
  const selfReview = (await yearEndSelfReviews(db, [row], actor)).has(row.id);
  return { ...viewSubmission(row), declaration, files: row.attachments, selfReview };
}

const reviewInput = z.object({
  id: idField("年末調整の依頼"),
  revision: z.number().int().min(0),
  outcome: z.enum(["accept", "return"]),
  reason: requiredText("差し戻す理由", 400).optional(),
  step: stepInput.optional(),
});

export async function finishYearEndReview(db: Db, input: unknown, { actor }: ActorOptions) {
  const data = reviewInput.parse(input);
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "payroll");
    const row = await tx.yearEndSubmission.findUnique({ where: { id: data.id } });
    const returnRequest =
      row?.status === "accepted" && row.returnRequestedAt !== null && data.outcome === "return";
    if ((!returnRequest && row?.status !== "submitted") || row.revision !== data.revision) {
      throw new SettingsError("提出内容が変わりました。画面を読み込み直してください");
    }
    const accepting = data.outcome === "accept";
    const selfReview = accepting && (await yearEndSelfReviews(tx, [row], actor)).has(row.id);
    if (accepting) {
      const declaration = decryptDeclaration(row);
      if (!declaration) throw new SettingsError("提出された申告がありません");
      await saveYearEndDeclaration(
        tx,
        { year: row.year, employeeId: row.employeeId, declaration },
        { actor },
      );
    } else if (!data.reason || data.step === undefined) {
      throw new SettingsError("差し戻す段と理由を入れてください");
    }
    const updated = await tx.yearEndSubmission.update({
      where: { id: row.id },
      data: {
        status: accepting ? "accepted" : "returned",
        step: accepting ? row.step : data.step,
        returnRequestedAt: null,
        revision: { increment: 1 },
        ...(!accepting && data.reason
          ? {
              returnStep: data.step,
              returnReason: personalDataCipher().encrypt(
                data.reason,
                cipherKey(`${row.id}:return`),
              ),
            }
          : {}),
      },
    });
    if (!accepting) {
      const user = await tx.user.findFirst({
        where: { employeeId: row.employeeId, isActive: true },
        select: { id: true },
      });
      if (user)
        await queueNotification(tx, {
          recipientId: user.id,
          kind: "year_end_requested",
          resourceId: row.id,
          eventKey: `year-end-return:${row.id}:${updated.revision}`,
        });
    }
    await appendAuditLog(tx, {
      actor,
      action: returnRequest
        ? "year_end_submission.return_request.approve"
        : accepting
          ? "year_end_submission.accept"
          : "year_end_submission.return",
      ...(selfReview ? { reason: SELF_REVIEW_REASON } : {}),
      entity: "year_end_submission",
      entityId: row.id,
      before: {
        status: row.status,
        ...(returnRequest ? { returnRequestedAt: row.returnRequestedAt } : {}),
      },
      after: {
        status: updated.status,
        returnStep: updated.returnStep,
        encryptedReason: updated.returnReason,
      },
    });
  });
}

export const YEAR_END_CERTIFICATES = [
  "life",
  "earthquake",
  "social",
  "mutual",
  "housing",
  "previous",
] as const;

export async function saveYearEndFile(
  db: Db,
  employeeId: string,
  id: string,
  categoryInput: unknown,
  raw: Uint8Array,
  { actor }: ActorOptions,
) {
  const category = z.enum(YEAR_END_CERTIFICATES).parse(categoryInput);
  if (!raw.length || raw.length > SELF_SERVICE_FILE_MAX_BYTES)
    throw new SettingsError("10 MB 以下の画像か PDF を選んでください");
  const bytes = Buffer.from(raw);
  const mime =
    bytes.subarray(0, 5).toString("ascii") === "%PDF-"
      ? "application/pdf"
      : bytes.subarray(0, 3).toString("hex") === "ffd8ff"
        ? "image/jpeg"
        : bytes.subarray(0, 8).toString("hex") === "89504e470d0a1a0a"
          ? "image/png"
          : null;
  if (!mime) throw new SettingsError("JPEG、PNG または PDF を選んでください");
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "payroll");
    const row = await tx.yearEndSubmission.findFirst({ where: { id, employeeId } });
    if (!row || !writable.includes(row.status))
      throw new SettingsError("この依頼には添付できません");
    if ((await tx.yearEndSubmissionFile.count({ where: { submissionId: row.id } })) >= 18) {
      throw new SettingsError("添付は 18 件までです");
    }
    const fileId = newId();
    await tx.yearEndSubmissionFile.create({
      data: {
        id: fileId,
        submissionId: row.id,
        category,
        mime,
        encrypted: personalDataCipher().encrypt(bytes.toString("base64"), cipherKey(fileId)),
      },
    });
    await appendAuditLog(tx, {
      actor,
      action: "year_end_submission.attach",
      entity: "year_end_submission",
      entityId: row.id,
      after: { category, fileId },
    });
    return { id: fileId, category, mime };
  });
}

export async function readYearEndFile(
  db: Db,
  year: number,
  employeeId: string,
  id: string,
  actor: string,
) {
  const file = await db.yearEndSubmissionFile.findFirst({
    where: { id, submission: { year, employeeId } },
    include: { submission: { select: { status: true } } },
  });
  if (!file || !reviewable.includes(file.submission.status)) return null;
  const key = cipherKey(file.id);
  await auditPersonalDataAccess(db, actor, "export", key);
  return {
    mime: file.mime,
    bytes: Buffer.from(personalDataCipher().decrypt(file.encrypted, key), "base64"),
  };
}

export async function yearEndReviewActionItems(db: Db): Promise<ActionItem[]> {
  const [rows, returnRequests] = await Promise.all([
    db.yearEndSubmission.groupBy({
      by: ["year"],
      where: { status: "submitted" },
      _count: true,
    }),
    db.yearEndSubmission.groupBy({
      by: ["year"],
      where: { status: "accepted", returnRequestedAt: { not: null } },
      _count: true,
    }),
  ]);
  return [
    ...rows.map(({ year, _count: count }) => ({
      key: `year-end-submitted:${year}`,
      date: null,
      kind: "problem" as const,
      category: "payment" as const,
      title: `年末調整の申告を確かめる（${count} 人）`,
      status: "提出済み",
      label: "申告を確かめる",
      href: `/payroll/year-end?year=${year}`,
    })),
    ...returnRequests.map(({ year, _count: count }) => ({
      key: `year-end-return-request:${year}`,
      date: null,
      kind: "problem" as const,
      category: "payment" as const,
      title: `年末調整の差戻し依頼を確かめる（${count} 人）`,
      status: "本人から依頼",
      label: "差戻し依頼を確かめる",
      href: `/payroll/year-end?year=${year}&status=accepted`,
    })),
  ];
}

export async function queueYearEndReminders(db: Db, now: Date) {
  await runInTransaction(db, async (tx) => {
    await lockSettings(tx, "payroll");
    const rows = await tx.yearEndSubmission.findMany({
      where: {
        status: { in: ["requested", "draft", "returned"] },
        reminderAt: null,
        dueDate: { gte: toDbDate(todayInJapan(now)), lte: toDbDate(addDays(todayInJapan(now), 3)) },
      },
      include: { employee: { select: { user: { select: { id: true, isActive: true } } } } },
    });
    for (const row of rows) {
      const user = row.employee.user;
      if (!user?.isActive) continue;
      await queueNotification(tx, {
        recipientId: user.id,
        kind: "year_end_requested",
        resourceId: row.id,
        eventKey: `year-end-remind:${row.id}:${fromDbDate(row.dueDate)}`,
      });
      await tx.yearEndSubmission.update({ where: { id: row.id }, data: { reminderAt: now } });
    }
  });
}

export const YEAR_END_SETTLEMENTS = [
  "december_salary",
  "january_salary",
  "december_bonus",
  "january_bonus",
] as const;
export type YearEndSettlement = (typeof YEAR_END_SETTLEMENTS)[number];

export async function saveYearEndSettlementSetting(
  db: Db,
  input: unknown,
  { actor }: ActorOptions,
) {
  const data = z
    .object({
      year: yearInput,
      target: z.enum(YEAR_END_SETTLEMENTS),
      januaryApproved: z.boolean(),
    })
    .parse(input);
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "payroll");
    if (await tx.payrollYearEnd.count({ where: { year: data.year } })) {
      throw new SettingsError("年末調整を確定した年の精算先は変更できません");
    }
    await tx.yearEndSettlementSetting.upsert({
      where: { year: data.year },
      create: data,
      update: data,
    });
    await appendAuditLog(tx, {
      actor,
      action: "year_end_settlement_setting.save",
      entity: "year_end_settlement_setting",
      entityId: String(data.year),
      after: data,
    });
  });
}

export function yearEndSettlementLabel(year: number, target: YearEndSettlement) {
  const january = target.startsWith("january");
  return `${year + Number(january)} 年 ${january ? "1" : "12"} 月の${target.endsWith("bonus") ? "賞与" : "給与"}`;
}

export async function getYearEndSettlementSetting(db: Db, year: number) {
  const row = await db.yearEndSettlementSetting.findUnique({ where: { year } });
  const target = z.enum(YEAR_END_SETTLEMENTS).parse(row?.target ?? "december_salary");
  return {
    target,
    januaryApproved: row?.januaryApproved ?? false,
    label: yearEndSettlementLabel(year, target),
  };
}

export async function postedYearEndDelta(
  db: Db,
  kind: "monthly" | "bonus",
  runId: string,
  employeeId: string,
) {
  const records = await db.payrollYearEnd.findMany({
    where: {
      employeeId,
      ...(kind === "monthly"
        ? { settledRunId: runId, settledBonusRunId: null }
        : { settledBonusRunId: runId }),
      settlementEntry: { status: "posted" },
    },
    select: { difference: true },
  });
  return records.reduce((sum, { difference }) => sum + difference, 0n);
}
