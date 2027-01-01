import { SELF_SERVICE_FILE_MAX_BYTES } from "@niho-finance/ledger";
import { addDays, dateParts, isCalendarDate, parseYenInput } from "@niho-finance/ledger";
import {
  emptyYearEndDeclaration,
  EMPLOYMENT_LABELS,
  EMPLOYMENT_TYPES,
  findYearEndTable,
  ONBOARDING_CHECKS,
  ONBOARDING_STEPS,
  PayrollTableMissingError,
} from "@niho-finance/payroll";
import { z } from "zod";
import banks from "zengin-code";
import type { ActionItem } from "./action-center";
import { appendAuditLog, type Db } from "./audit";
import { onboardingDependentCount } from "./payroll-dependents";
import { wageCertificateFor } from "./labor-registers";
import { auditPersonalDataAccess, personalDataCipher } from "./crypto";
import { fromDbDate, toDbDate } from "./dates";
import { SettingsError } from "./errors";
import { assertPayrollReady } from "./payroll-employee";
import { newId } from "./ids";
import { queueNotification } from "./notifications";
import { normalizeTransferKana } from "./partner-directory";
import type { ActorOptions } from "./journal";
import { createEmployee, toEmployeeRecord, updateEmployee } from "./payroll";
import { getYearEndDeclaration, saveYearEndDeclaration } from "./payroll-yearend";
import type { EmployeeOnboarding } from "./prisma";
import { employeeCreateSchema } from "./schemas/payroll";
import { idField, requiredDate, requiredText } from "./schemas/fields";
import { lockSettings, runInTransaction } from "./transaction";

const text = (max = 100) => z.string().trim().max(max).default("");
const flag = z.boolean().default(false);
const yen = text(24).refine((value) => !value || parseYenInput(value) !== null, {
  error: "金額を円の整数で入力してください",
});
const numberField = (length: number) =>
  text(length + 4)
    .transform((value) => value.normalize("NFKC").replace(/[-\s]/g, ""))
    .refine((value) => !value || (value.length === length && /^\d+$/.test(value)), {
      error: "番号の桁数を確かめてください",
    });
const optionalDate = text(10).refine((value) => !value || isCalendarDate(value), {
  error: "日付を確かめてください",
});
const optionalMonth = text(7).refine((value) => !value || /^\d{4}-(0[1-9]|1[0-2])$/.test(value), {
  error: "年月を確かめてください",
});

const profileInput = z.object({
  legalName: text(),
  kana: text(),
  birthDate: optionalDate,
  employmentType: z.enum(EMPLOYMENT_TYPES).default("permanent"),
  postalCode: numberField(7),
  municipality: text(),
  street: text(160),
  januarySame: z.boolean().default(true),
  januaryMunicipality: text(),
  januaryStreet: text(160),
  dependents: z
    .array(z.object({ name: text(), relation: text(30), birthDate: optionalDate }))
    .max(15)
    .default([]),
  emergencyName: text(),
  emergencyPhone: text(24),
  pensionNumber: numberField(10),
  employmentNumber: numberField(11),
  pensionUnknown: flag,
  employmentUnknown: flag,
  commuteRoute: text(150),
  commuteAllowance: yen,
  bankName: text(),
  bankBranch: text(),
  bankType: z.enum(["ordinary", "current"]).default("ordinary"),
  bankNumber: numberField(7),
  bankHolder: text(),
  hasPrevious: flag,
  previousName: text(),
  previousPay: yen,
  previousInsurance: yen,
  previousTax: yen,
  previousCertified: flag,
  residentTransfer: z.enum(["none", "continue", "change"]).default("none"),
  residentStart: optionalMonth,
  residentAmount: yen,
  taxDeclaration: flag,
  electronicPayslipConsent: flag,
});

const addressSchema = profileInput.pick({ postalCode: true, municipality: true, street: true });
const bankSchema = profileInput
  .pick({
    bankName: true,
    bankBranch: true,
    bankNumber: true,
    bankHolder: true,
  })
  .extend({
    bankCode: z
      .string()
      .regex(/^\d{4}$/)
      .optional(),
    branchCode: z
      .string()
      .regex(/^\d{3}$/)
      .optional(),
    bankType: z.enum(["ordinary", "current"]).optional(),
  });
const filingProfileSchema = profileInput.pick({
  kana: true,
  pensionNumber: true,
  employmentNumber: true,
});

export type OnboardingProfileInput = z.output<typeof profileInput>;

const stepFields = [
  [
    "legalName",
    "kana",
    "birthDate",
    "employmentType",
    "postalCode",
    "municipality",
    "street",
    "januarySame",
    "januaryMunicipality",
    "januaryStreet",
    "taxDeclaration",
  ],
  ["dependents", "emergencyName", "emergencyPhone"],
  ["pensionNumber", "employmentNumber", "pensionUnknown", "employmentUnknown"],
  [
    "commuteRoute",
    "commuteAllowance",
    "bankName",
    "bankBranch",
    "bankType",
    "bankNumber",
    "bankHolder",
  ],
  [
    "hasPrevious",
    "previousName",
    "previousPay",
    "previousInsurance",
    "previousTax",
    "previousCertified",
    "residentTransfer",
    "residentStart",
    "residentAmount",
  ],
  ["electronicPayslipConsent"],
] as const satisfies readonly (readonly (keyof OnboardingProfileInput)[])[];

const stepSchema = z
  .number()
  .int()
  .min(0)
  .max(ONBOARDING_STEPS.length - 1);

function encryptedDraft(row: EmployeeOnboarding): OnboardingProfileInput {
  if (!row.draftEncrypted) {
    return profileInput.parse({
      legalName: row.name,
      employmentType: row.workerKind === "officer" ? "officer" : "permanent",
    });
  }
  return profileInput.parse(
    JSON.parse(
      personalDataCipher().decrypt(row.draftEncrypted, {
        id: row.id,
        field: "employee_onboarding",
      }),
    ),
  );
}

function validateStep(profile: OnboardingProfileInput, step: number) {
  const require = (name: keyof OnboardingProfileInput, label: string) => {
    if (!profile[name]) throw new SettingsError(`${label}を入力してください`, { field: name });
  };
  if (step === 0) {
    require("legalName", "氏名");
    require("birthDate", "生年月日");
    require("postalCode", "郵便番号");
    require("municipality", "市区町村");
    require("street", "番地と建物名");
    if (!profile.januarySame) {
      require("januaryMunicipality", "1 月 1 日時点の市区町村");
      require("januaryStreet", "1 月 1 日時点の番地と建物名");
    }
  }
  if (step === 1) {
    if (
      profile.dependents.some(({ name, relation, birthDate }) => !name || !relation || !birthDate)
    ) {
      throw new SettingsError("扶養家族の氏名・続柄・生年月日を入力してください", {
        field: "dependents",
      });
    }
    if (Boolean(profile.emergencyName) !== Boolean(profile.emergencyPhone)) {
      throw new SettingsError("緊急連絡先は氏名と電話番号を入力してください", {
        field: "emergencyName",
      });
    }
  }
  if (
    step === 3 &&
    (profile.bankName || profile.bankBranch || profile.bankNumber || profile.bankHolder)
  ) {
    require("bankName", "銀行名");
    require("bankBranch", "支店名");
    require("bankNumber", "口座番号");
    require("bankHolder", "口座名義");
  }
  if (step === 4 && profile.residentTransfer !== "none") {
    require("residentStart", "特別徴収を始める月");
    require("residentAmount", "通知の月額");
  }
  if (step === 4 && profile.hasPrevious && profile.previousCertified) {
    require("previousName", "前職の勤務先");
    require("previousPay", "前職の支払金額");
  }
}

export async function getOwnOnboarding(db: Db, userId: string) {
  const row = await db.employeeOnboarding.findUnique({
    where: { userId },
    include: { attachments: { select: { kind: true } } },
  });
  if (!row || row.status === "imported") return null;
  const feedback = row.returnEncrypted
    ? personalDataCipher().decrypt(row.returnEncrypted, {
        id: `${row.id}:feedback`,
        field: "employee_onboarding",
      })
    : null;
  return {
    name: row.name,
    kind: row.workerKind,
    hiredOn: fromDbDate(row.hiredOn),
    status: row.status,
    step: row.step,
    revision: row.revision,
    returnStep: row.returnStep,
    feedback,
    attachments: row.attachments.map(({ kind }) => kind),
    profile: encryptedDraft(row),
  };
}

const stepInput = z.object({
  step: stepSchema,
  revision: z.number().int().min(0),
  fields: z.record(z.string(), z.unknown()),
  submit: flag,
});

export async function saveOnboardingStep(
  db: Db,
  userId: string,
  values: unknown,
  { actor }: ActorOptions,
) {
  const input = stepInput.parse(values);
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "payroll");
    const row = await tx.employeeOnboarding.findUnique({ where: { userId } });
    if (!row || !["requested", "draft", "returned"].includes(row.status)) {
      throw new SettingsError("この依頼は編集できません。画面を読み込み直してください");
    }
    if (row.revision !== input.revision || input.step > row.step) {
      throw new SettingsError("別の画面で入力が変わりました。画面を読み込み直してください");
    }
    const draft = encryptedDraft(row);
    const patch = Object.fromEntries(
      Object.entries(input.fields).filter(([key]) =>
        (stepFields[input.step] as readonly string[]).includes(key),
      ),
    );
    const profile = profileInput.parse({
      ...draft,
      ...patch,
      ...(row.workerKind === "officer" ? { employmentType: "officer", employmentNumber: "" } : {}),
    });
    if (row.workerKind !== "officer" && profile.employmentType === "officer") {
      throw new SettingsError("雇用形態を選び直してください", { field: "employmentType" });
    }
    validateStep(profile, input.step);
    if (input.submit) {
      if (input.step !== ONBOARDING_STEPS.length - 1) {
        throw new SettingsError("確認の画面から提出してください");
      }
      for (let step = 0; step < stepFields.length; step++) validateStep(profile, step);
      if (profile.birthDate >= fromDbDate(row.hiredOn)) {
        throw new SettingsError("生年月日は入社日・就任日より前にしてください", {
          field: "birthDate",
        });
      }
    }
    const saved = await tx.employeeOnboarding.update({
      where: { id: row.id },
      data: {
        status: input.submit ? "submitted" : row.status === "returned" ? "returned" : "draft",
        step: Math.max(row.step, Math.min(input.step + 1, ONBOARDING_STEPS.length - 1)),
        revision: { increment: 1 },
        submittedAt: input.submit ? new Date() : row.submittedAt,
        draftEncrypted: personalDataCipher().encrypt(JSON.stringify(profile), {
          id: row.id,
          field: "employee_onboarding",
        }),
        ...(input.submit ? { returnStep: null, returnEncrypted: null } : {}),
      },
    });
    await appendAuditLog(tx, {
      actor,
      entity: "employee_onboarding",
      entityId: row.id,
      action: input.submit ? "employee_onboarding.submit" : "employee_onboarding.save",
      before: { status: row.status, step: row.step },
      after: { status: saved.status, step: input.step },
    });
    return { status: saved.status, revision: saved.revision };
  });
}

export async function listOnboardingRequests(db: Db) {
  const rows = await db.employeeOnboarding.findMany({
    orderBy: [{ createdAt: "desc" }, { id: "asc" }],
    select: {
      id: true,
      employeeId: true,
      name: true,
      hiredOn: true,
      status: true,
      workerKind: true,
    },
  });
  return rows.map(({ hiredOn, ...row }) => ({ ...row, hiredOn: fromDbDate(hiredOn) }));
}

export async function getOnboardingReview(db: Db, id: string, { actor }: ActorOptions) {
  const row = await db.employeeOnboarding.findUnique({
    where: { id },
    include: { attachments: { select: { kind: true } } },
  });
  if (!row) return null;
  const view = {
    id: row.id,
    name: row.name,
    employeeId: row.employeeId,
    hiredOn: fromDbDate(row.hiredOn),
    kind: row.workerKind,
    status: row.status,
    revision: row.revision,
    attachments: row.attachments.map(({ kind }) => kind),
  };
  if (row.status !== "submitted") return { ...view, profile: null };
  const profile = encryptedDraft(row);
  await auditPersonalDataAccess(db, actor, "view", { id: row.id, field: "employee_onboarding" });
  // The review screen displays operational fields and masked personal data.
  return {
    ...view,
    profile: {
      name: profile.legalName,
      birthDate: profile.birthDate,
      employmentType: profile.employmentType,
      municipality: profile.municipality,
      dependents: profile.dependents.length,
      withholdingCandidate: onboardingDependentCount(
        dateParts(view.hiredOn).year,
        profile.dependents,
      ),
      commuteRoute: profile.commuteRoute,
      commuteAllowance: profile.commuteAllowance,
      bankMasked: bankSummary(profile),
      previousCertified: profile.previousCertified,
      residentTransfer: profile.residentTransfer,
      residentStart: profile.residentStart,
      residentAmount: profile.residentAmount,
    },
  };
}

export async function returnOnboardingRequest(db: Db, values: unknown, { actor }: ActorOptions) {
  const input = z
    .object({
      id: idField("入社の依頼"),
      step: stepSchema,
      reason: requiredText("差戻しの理由", 500),
      revision: z.number().int().min(0),
    })
    .parse(values);
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "payroll");
    const row = await tx.employeeOnboarding.findUnique({ where: { id: input.id } });
    if (row?.status !== "submitted" || row.revision !== input.revision) {
      throw new SettingsError("提出された内容が変わりました。画面を読み込み直してください");
    }
    await tx.employeeOnboarding.update({
      where: { id: row.id },
      data: {
        status: "returned",
        revision: { increment: 1 },
        returnStep: input.step,
        step: input.step,
        returnEncrypted: personalDataCipher().encrypt(input.reason, {
          id: `${row.id}:feedback`,
          field: "employee_onboarding",
        }),
      },
    });
    await appendAuditLog(tx, {
      actor,
      entity: "employee_onboarding",
      entityId: row.id,
      action: "employee_onboarding.return",
      before: { status: row.status },
      after: { status: "returned", step: input.step },
    });
    if (row.userId) {
      await queueNotification(tx, {
        recipientId: row.userId,
        kind: "onboarding_returned",
        eventKey: `onboarding_returned:${row.id}:${row.revision + 1}`,
        resourceId: row.id,
      });
    }
  });
}

function bankSummary(
  profile: Pick<OnboardingProfileInput, "bankName" | "bankBranch" | "bankNumber" | "bankType">,
) {
  return profile.bankNumber
    ? `${profile.bankName} ${profile.bankBranch} ${profile.bankType === "ordinary" ? "普通" : "当座"} ••••${profile.bankNumber.slice(-4)}`
    : null;
}

export async function updateEmployeeProfile(
  db: Db,
  employeeId: string,
  values: unknown,
  { actor }: ActorOptions,
) {
  const input = z
    .object({
      profile: profileInput,
      defaultSegmentId: idField("既定のセグメント").nullable(),
      year: z.number().int().min(1900).max(9999),
      electronicConsentAt: z.date().optional(),
    })
    .parse(values);
  const profile = input.profile;
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "payroll");
    const employee = await tx.employee.findUnique({
      where: { payrollReady: true, id: employeeId },
    });
    if (!employee) throw new SettingsError("従業員が見つかりません");
    if (
      input.defaultSegmentId &&
      !(await tx.segment.findFirst({
        where: { id: input.defaultSegmentId, isActive: true },
        select: { id: true },
      }))
    )
      throw new SettingsError("有効なセグメントを選んでください", { field: "defaultSegmentId" });
    const cipher = personalDataCipher();
    const address = {
      postalCode: profile.postalCode,
      municipality: profile.municipality,
      street: profile.street,
    };
    const bank = {
      bankName: profile.bankName,
      bankBranch: profile.bankBranch,
      bankType: profile.bankType,
      bankNumber: profile.bankNumber,
      bankHolder: profile.bankHolder,
    };
    const details = {
      kana: profile.kana,
      dependents: profile.dependents,
      emergencyName: profile.emergencyName,
      emergencyPhone: profile.emergencyPhone,
      pensionNumber: profile.pensionUnknown ? "" : profile.pensionNumber,
      employmentNumber: profile.employmentUnknown ? "" : profile.employmentNumber,
      commuteRoute: profile.commuteRoute,
      residentTransfer: profile.residentTransfer,
      previousName: profile.previousName,
      previousPay: profile.previousPay,
      previousInsurance: profile.previousInsurance,
      previousTax: profile.previousTax,
    };
    const data = {
      employmentType: employee.kind === "officer" ? "officer" : profile.employmentType,
      defaultSegmentId: input.defaultSegmentId,
      addressEncrypted: profile.municipality
        ? cipher.encrypt(JSON.stringify(address), { id: employeeId, field: "employee_address" })
        : null,
      addressMunicipality: profile.municipality || null,
      bankEncrypted: profile.bankNumber
        ? cipher.encrypt(JSON.stringify(bank), { id: employeeId, field: "employee_bank_account" })
        : null,
      bankMasked: bankSummary(profile),
      ...(profile.residentTransfer === "none" || !profile.residentStart
        ? {}
        : {
            residentTaxStart: profile.residentStart,
            residentTaxAmount: parseYenInput(profile.residentAmount),
          }),
      ...(input.electronicConsentAt ? { electronicConsentAt: input.electronicConsentAt } : {}),
      detailsEncrypted: cipher.encrypt(JSON.stringify(details), {
        id: employeeId,
        field: "employee_profile",
      }),
    };
    const yearAddress = profile.januarySame
      ? address
      : {
          postalCode: "",
          municipality: profile.januaryMunicipality,
          street: profile.januaryStreet,
        };
    if (yearAddress.municipality) {
      const addressEncrypted = cipher.encrypt(JSON.stringify(yearAddress), {
        id: `${employeeId}:${input.year}`,
        field: "employee_address",
      });
      await tx.employeeAddressYear.upsert({
        where: { employeeId_year: { employeeId, year: input.year } },
        create: {
          employeeId,
          year: input.year,
          municipality: yearAddress.municipality,
          addressEncrypted,
        },
        update: { municipality: yearAddress.municipality, addressEncrypted },
      });
    }
    const state = Object.fromEntries(
      ONBOARDING_CHECKS.map(({ key }) => [
        key,
        key === "tax"
          ? profile.taxDeclaration
          : key === "previous"
            ? !profile.hasPrevious || profile.previousCertified
            : false,
      ]),
    );
    await tx.employeeProfile.upsert({
      where: { employeeId },
      create: { employeeId, ...data, checklist: state },
      update: data,
    });
    await appendAuditLog(tx, {
      actor,
      action: "employee_profile.update",
      entity: "employee",
      entityId: employeeId,
      after: {
        employmentType: data.employmentType,
        address: Boolean(data.addressEncrypted),
        bank: Boolean(data.bankEncrypted),
        year: input.year,
      },
    });
  });
}

export async function listEmployeeProfileSummaries(db: Db) {
  return db.employeeProfile.findMany({
    select: {
      employeeId: true,
      employmentType: true,
      defaultSegmentId: true,
      addressMunicipality: true,
      bankMasked: true,
      checklist: true,
      residentTaxStart: true,
      residentTaxAmount: true,
    },
  });
}

export async function revealEmployeePersonalData(
  db: Db,
  employeeId: string,
  type: "address" | "bank",
  { actor }: ActorOptions,
) {
  const row = await db.employeeProfile.findUnique({ where: { employeeId } });
  if (!row) throw new SettingsError("従業員台帳に個人情報がありません");
  const envelope = type === "address" ? row.addressEncrypted : row.bankEncrypted;
  if (!envelope) throw new SettingsError("登録されていません");
  const target = {
    id: employeeId,
    field: type === "address" ? "employee_address" : "employee_bank_account",
  } as const;
  const decoded: unknown = JSON.parse(personalDataCipher().decrypt(envelope, target));
  const fields =
    type === "address"
      ? Object.values(addressSchema.parse(decoded))
      : Object.values(bankSchema.parse(decoded));
  await auditPersonalDataAccess(db, actor, "view", target);
  return fields.filter(Boolean).join(" ");
}

const requestInput = z.object({
  name: requiredText("氏名"),
  email: z.email("メールアドレスを確かめてください").trim().toLowerCase(),
  hiredOn: requiredDate("入社日・就任日"),
  workerKind: z.enum(["employee", "officer"]),
  employeeId: idField("従業員").nullish(),
});

export async function requestEmployeeOnboarding(db: Db, values: unknown, { actor }: ActorOptions) {
  const input = requestInput.parse(values);
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "payroll");
    await lockSettings(tx, "users");
    const employee = input.employeeId
      ? await tx.employee.findFirst({
          where: { payrollReady: true, id: input.employeeId, isActive: true },
        })
      : null;
    if (input.employeeId && !employee) throw new SettingsError("有効な従業員を選んでください");
    if (employee && employee.kind !== input.workerKind) {
      throw new SettingsError("従業員台帳と同じ区分を選んでください");
    }
    const existingUser = await tx.user.findUnique({ where: { email: input.email } });
    if (
      existingUser &&
      (!existingUser.isActive ||
        (existingUser.employeeId && existingUser.employeeId !== input.employeeId))
    ) {
      throw new SettingsError("設定 › 利用者でメールアドレスの登録を確かめてください", {
        field: "email",
      });
    }
    if (
      employee &&
      (await tx.user.findFirst({
        where: {
          employeeId: employee.id,
          ...(existingUser ? { id: { not: existingUser.id } } : {}),
        },
      }))
    )
      throw new SettingsError("この従業員には別の利用者が登録されています");
    const duplicate = await tx.employeeOnboarding.findFirst({
      where: { OR: [{ email: input.email }, ...(employee ? [{ employeeId: employee.id }] : [])] },
    });
    if (duplicate) throw new SettingsError("この従業員の入社の依頼は登録済みです");
    const user =
      existingUser ??
      (await tx.user.create({
        data: {
          id: newId(),
          email: input.email,
          name: input.name,
          role: "employee",
          employeeId: employee?.id,
        },
      }));
    if (!existingUser) {
      await appendAuditLog(tx, {
        actor,
        action: "user.invite",
        entity: "user",
        entityId: user.id,
        after: { role: user.role, employeeId: user.employeeId },
      });
    }
    const row = await tx.employeeOnboarding.create({
      data: {
        id: newId(),
        email: input.email,
        name: input.name,
        hiredOn: toDbDate(input.hiredOn),
        workerKind: input.workerKind,
        userId: user.id,
        employeeId: employee?.id,
      },
    });
    await appendAuditLog(tx, {
      actor,
      entity: "employee_onboarding",
      entityId: row.id,
      action: "employee_onboarding.request",
      after: { status: row.status, employeeId: row.employeeId, userId: user.id },
    });
    await queueNotification(tx, {
      recipientId: user.id,
      kind: "onboarding_requested",
      eventKey: `onboarding_requested:${row.id}`,
      resourceId: row.id,
    });
    return { id: row.id };
  });
}

async function setPreviousEmployment(
  db: Db,
  employeeId: string,
  year: number,
  profile: OnboardingProfileInput,
  options: ActorOptions,
) {
  if (!profile.hasPrevious || !profile.previousCertified) return;
  try {
    findYearEndTable(year);
  } catch (error) {
    if (error instanceof PayrollTableMissingError) return;
    throw error;
  }
  const existing = await getYearEndDeclaration(db, year, employeeId);
  if (existing?.declaration.previousEmployer) return;
  await saveYearEndDeclaration(
    db,
    {
      employeeId,
      year,
      declaration: {
        ...(existing?.declaration ?? emptyYearEndDeclaration()),
        previousEmployer: {
          paid: parseYenInput(profile.previousPay) ?? 0n,
          socialInsurance: parseYenInput(profile.previousInsurance) ?? 0n,
          withheld: parseYenInput(profile.previousTax) ?? 0n,
        },
      },
    },
    options,
  );
}

const importInput = z.object({
  id: idField("入社の依頼"),
  revision: z.number().int().min(0),
  payroll: z.record(z.string(), z.unknown()),
  defaultSegmentId: idField("既定のセグメント").nullable(),
});

export async function importOnboardingRequest(db: Db, values: unknown, options: ActorOptions) {
  const input = importInput.parse(values);
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "payroll");
    await lockSettings(tx, "users");
    const row = await tx.employeeOnboarding.findUnique({
      where: { id: input.id },
      include: { attachments: { select: { kind: true } } },
    });
    if (row?.status !== "submitted" || row.revision !== input.revision || !row.userId) {
      throw new SettingsError("提出内容が変わりました。画面を読み込み直してください");
    }
    const submitted = encryptedDraft(row);
    const profile = {
      ...submitted,
      taxDeclaration:
        submitted.taxDeclaration || row.attachments.some(({ kind }) => kind === "tax"),
      previousCertified:
        (submitted.previousCertified || row.attachments.some(({ kind }) => kind === "previous")) &&
        Boolean(submitted.previousPay && submitted.previousName),
    };
    const hiredOn = fromDbDate(row.hiredOn);
    const year = dateParts(hiredOn).year;
    const existingEmployee = row.employeeId
      ? await tx.employee.findUniqueOrThrow({ where: { payrollReady: true, id: row.employeeId } })
      : null;
    // The person states a monthly amount, which must never become the amount of one day.
    if (input.payroll.commuteDaily === true && input.payroll.commuteAllowance === undefined)
      throw new SettingsError("通勤手当の日額を入力してください");
    const payroll = employeeCreateSchema.parse({
      ...input.payroll,
      name: profile.legalName,
      kind: row.workerKind,
      birthDate: profile.birthDate,
      hiredOn,
      commuteAllowance: input.payroll.commuteAllowance ?? profile.commuteAllowance,
      taxColumn: profile.taxDeclaration ? "kou" : "otsu",
      leftOn: existingEmployee?.leftOn ? fromDbDate(existingEmployee.leftOn) : null,
      residentTax: existingEmployee?.residentTax ?? 0n,
    });
    const result = row.employeeId
      ? await updateEmployee(tx, { ...payroll, id: row.employeeId }, options)
      : await createEmployee(tx, payroll, options);
    const employeeId = result.employee.id;
    const user = await tx.user.findUnique({ where: { id: row.userId } });
    if (!user?.isActive || (user.employeeId !== null && user.employeeId !== employeeId)) {
      throw new SettingsError("本人の利用者登録を確かめてください");
    }
    await updateEmployeeProfile(
      tx,
      employeeId,
      {
        profile,
        defaultSegmentId: input.defaultSegmentId,
        year,
        electronicConsentAt: profile.electronicPayslipConsent
          ? (row.submittedAt ?? undefined)
          : undefined,
      },
      options,
    );
    await tx.user.update({
      where: { id: user.id },
      data: { employeeId, defaultSegmentId: input.defaultSegmentId },
    });
    await appendAuditLog(tx, {
      actor: options.actor,
      action: "user.organization",
      entity: "user",
      entityId: user.id,
      before: { employeeId: user.employeeId, defaultSegmentId: user.defaultSegmentId },
      after: { employeeId, defaultSegmentId: input.defaultSegmentId },
    });
    await setPreviousEmployment(tx, employeeId, year, profile, options);
    await tx.employeeOnboarding.update({
      where: { id: row.id },
      data: { employeeId, status: "imported", revision: { increment: 1 }, draftEncrypted: null },
    });
    await appendAuditLog(tx, {
      actor: options.actor,
      entity: "employee_onboarding",
      entityId: row.id,
      action: "employee_onboarding.import",
      before: { status: row.status },
      after: {
        status: "imported",
        employeeId,
        electronicPayslipConsent: profile.electronicPayslipConsent,
      },
    });
    return { employeeId, name: result.employee.name };
  });
}

export async function toggleOnboardingCheck(
  db: Db,
  employeeId: string,
  key: string,
  done: boolean,
  { actor }: ActorOptions,
) {
  if (!ONBOARDING_CHECKS.some((entry) => entry.key === key) || typeof done !== "boolean") {
    throw new SettingsError("確認する項目を選び直してください");
  }
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "payroll");
    const current = await tx.employeeProfile.findUnique({ where: { employeeId } });
    if (!current) throw new SettingsError("取込後の確認項目がありません");
    const before = z.record(z.string(), z.boolean()).parse(current.checklist);
    if (before[key] === done) return;
    await tx.employeeProfile.update({
      where: { employeeId },
      data: { checklist: { ...before, [key]: done } },
    });
    await appendAuditLog(tx, {
      actor,
      entity: "employee",
      entityId: employeeId,
      action: "employee_profile.check",
      after: { key, done },
    });
  });
}

export const EMPLOYEE_FILING_TYPES = [
  "social-acquire",
  "social-loss",
  "employment-acquire",
  "employment-loss",
  "separation",
  "resident-change",
] as const;
type FilingType = (typeof EMPLOYEE_FILING_TYPES)[number];

export const EMPLOYEE_FILING_LABELS: Record<FilingType, string> = {
  "social-acquire": "健康保険・厚生年金 資格取得届",
  "social-loss": "健康保険・厚生年金 資格喪失届",
  "employment-acquire": "雇用保険 資格取得届",
  "employment-loss": "雇用保険 資格喪失届",
  separation: "離職証明書 賃金欄",
  "resident-change": "給与所得者異動届出書",
};

export async function employeeFilingSource(
  db: Db,
  employeeId: string,
  filing: FilingType,
  { actor }: ActorOptions,
) {
  return runInTransaction(db, async (tx) => {
    const row = await tx.employee.findUnique({
      where: { payrollReady: true, id: employeeId },
      include: { profile: true },
    });
    if (!row) throw new SettingsError("従業員が見つかりません");
    const employee = toEmployeeRecord(row);
    const cipher =
      row.profile?.addressEncrypted || row.profile?.detailsEncrypted ? personalDataCipher() : null;
    const address = addressSchema.parse(
      row.profile?.addressEncrypted && cipher
        ? JSON.parse(
            cipher.decrypt(row.profile.addressEncrypted, {
              id: employeeId,
              field: "employee_address",
            }),
          )
        : {},
    );
    const profile = filingProfileSchema.parse(
      row.profile?.detailsEncrypted && cipher
        ? JSON.parse(
            cipher.decrypt(row.profile.detailsEncrypted, {
              id: employeeId,
              field: "employee_profile",
            }),
          )
        : {},
    );
    const employer = await tx.company.findFirst({ select: { name: true } });
    const fields = [
      ["事業所", employer?.name ?? ""],
      ["氏名", employee.name],
      ["氏名（カナ）", profile.kana ?? ""],
      ["生年月日", employee.birthDate],
      ["郵便番号", address.postalCode ?? ""],
      ["住所", [address.municipality, address.street].filter(Boolean).join(" ")],
      [employee.kind === "officer" ? "就任日" : "入社日", employee.hiredOn ?? ""],
    ];
    if (filing.endsWith("loss") || filing === "separation" || filing === "resident-change") {
      fields.push(["退職・異動日", employee.leftOn ?? "要確認"]);
    }
    if (filing.endsWith("loss")) {
      fields.push(["資格喪失日", employee.leftOn ? addDays(employee.leftOn, 1) : "要確認"]);
    }
    if (filing.startsWith("social")) {
      fields.push(
        ["基礎年金番号", profile.pensionNumber || "要確認"],
        ["資格取得日", employee.insuredFrom ?? "要確認"],
        ["標準報酬月額（健康保険）", String(employee.healthSmr ?? "要確認")],
        ["標準報酬月額（厚生年金）", String(employee.pensionSmr ?? "要確認")],
      );
    }
    if (filing.startsWith("employment") || filing === "separation") {
      if (!employee.employmentInsured)
        throw new SettingsError("雇用保険の加入状況を確かめてください");
      fields.push(
        ["雇用保険被保険者番号", profile.employmentNumber || "要確認"],
        [
          "雇用の区分",
          EMPLOYMENT_LABELS[row.profile?.employmentType as keyof typeof EMPLOYMENT_LABELS] ??
            "要確認",
        ],
      );
    }
    if (filing === "resident-change") {
      fields.push(
        ["特別徴収を始める月", row.profile?.residentTaxStart ?? ""],
        ["特別徴収月額", String(row.profile?.residentTaxAmount ?? employee.residentTax)],
      );
    }
    const wages: string[][] = [];
    if (filing === "separation" && employee.leftOn) {
      const statement = await wageCertificateFor(tx, employeeId, employee.leftOn);
      fields.push(["基礎日数11日以上の完全月", String(statement.qualifying)]);
      if (statement.qualifying < 12)
        fields.push(["80時間以上を含む完全月", String(statement.qualifyingWithHours)]);
      for (const period of statement.rows)
        wages.push([
          period.payMonth,
          period.paymentDate,
          String(period.wages),
          `${period.startsOn} – ${period.endsOn}`,
          String(period.basisDays),
          String(period.basisMinutes ?? ""),
        ]);
      for (const { run, item } of statement.unconfirmed)
        wages.push([
          run.payMonth,
          run.paymentDate,
          String(item.input.breakdown?.employmentWages ?? item.result.grossPay),
          "要確認",
          "要確認",
          "",
        ]);
    }
    if (address.municipality)
      await auditPersonalDataAccess(tx, actor, "export", {
        id: employeeId,
        field: "employee_address",
      });
    await auditPersonalDataAccess(tx, actor, "export", {
      id: employeeId,
      field: "employee_profile",
    });
    return { title: EMPLOYEE_FILING_LABELS[filing], fields, wages };
  });
}

export async function hasOnboardingRequest(db: Db, userId: string) {
  return Boolean(
    await db.employeeOnboarding.findFirst({
      where: { userId, status: { not: "imported" } },
      select: { id: true },
    }),
  );
}

export async function ownEmployeeProfile(db: Db, employeeId: string, actor: string) {
  await assertPayrollReady(db, employeeId);
  const [row, pending] = await Promise.all([
    db.employeeProfile.findUnique({ where: { employeeId } }),
    db.employeeProfileChangeRequest.count({ where: { employeeId, status: "pending" } }),
  ]);
  if (!row) return null;
  const address = row.addressEncrypted
    ? addressSchema.parse(
        JSON.parse(
          personalDataCipher().decrypt(row.addressEncrypted, {
            id: employeeId,
            field: "employee_address",
          }),
        ),
      )
    : null;
  if (address)
    await auditPersonalDataAccess(db, actor, "view", { id: employeeId, field: "employee_address" });
  return {
    address: address
      ? [address.postalCode, address.municipality, address.street].filter(Boolean).join(" ")
      : null,
    bank: row.bankMasked,
    pending: pending > 0,
  };
}

const attachmentKind = z.enum(["tax", "previous"]);

export async function saveOnboardingAttachment(
  db: Db,
  userId: string,
  kind: unknown,
  raw: Uint8Array,
  { actor }: ActorOptions,
) {
  const type = attachmentKind.parse(kind);
  if (raw.length === 0 || raw.length > SELF_SERVICE_FILE_MAX_BYTES)
    throw new SettingsError("10 MB 以下の画像か PDF を添付してください");
  const bytes = Buffer.from(raw);
  const mediaType =
    bytes.subarray(0, 5).toString("ascii") === "%PDF-"
      ? "application/pdf"
      : bytes.subarray(0, 3).toString("hex") === "ffd8ff"
        ? "image/jpeg"
        : bytes.subarray(0, 8).toString("hex") === "89504e470d0a1a0a"
          ? "image/png"
          : null;
  if (!mediaType) throw new SettingsError("JPEG、PNG または PDF のファイルを選んでください");
  await runInTransaction(db, async (tx) => {
    await lockSettings(tx, "payroll");
    const row = await tx.employeeOnboarding.findUnique({ where: { userId } });
    if (!row || !["requested", "draft", "returned"].includes(row.status)) {
      throw new SettingsError("この依頼には添付できません");
    }
    const encrypted = personalDataCipher().encrypt(bytes.toString("base64"), {
      id: `${row.id}:attachment:${type}`,
      field: "employee_onboarding",
    });
    await tx.employeeOnboardingAttachment.upsert({
      where: { onboardingId_kind: { onboardingId: row.id, kind: type } },
      create: { onboardingId: row.id, kind: type, mediaType, encrypted },
      update: { mediaType, encrypted },
    });
    await appendAuditLog(tx, {
      actor,
      entity: "employee_onboarding",
      entityId: row.id,
      action: "employee_onboarding.attach",
      after: { kind: type },
    });
  });
}

export async function loadOnboardingAttachment(
  db: Db,
  id: string,
  kind: unknown,
  { actor }: ActorOptions,
) {
  const type = attachmentKind.parse(kind);
  const row = await db.employeeOnboardingAttachment.findFirst({
    where: {
      onboardingId: id,
      kind: type,
      onboarding: { status: { in: ["submitted", "imported"] } },
    },
  });
  if (!row) return null;
  const bytes = Buffer.from(
    personalDataCipher().decrypt(row.encrypted, {
      id: `${id}:attachment:${type}`,
      field: "employee_onboarding",
    }),
    "base64",
  );
  await auditPersonalDataAccess(db, actor, "export", { id, field: "employee_onboarding" });
  return { bytes, mediaType: row.mediaType };
}

export async function onboardingActionItems(db: Db): Promise<ActionItem[]> {
  const rows = await db.employeeOnboarding.findMany({
    where: { status: "submitted" },
    select: { id: true, submittedAt: true, name: true },
    orderBy: [{ submittedAt: "asc" }, { id: "asc" }],
  });
  return rows.map(({ id, submittedAt, name }) => ({
    key: `employee_onboarding:${id}`,
    category: "payment",
    kind: "problem",
    date: submittedAt ? fromDbDate(submittedAt) : null,
    title: "入社の情報を確かめる",
    detail: name,
    status: "提出済み",
    label: "内容を確かめる",
    href: `/payroll/employees/onboarding?id=${id}`,
  }));
}

const employeeProfileChangeInputSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("name"), name: requiredText("氏名", 100) }),
  addressSchema.extend({
    kind: z.literal("address"),
    municipality: requiredText("市区町村", 100),
    street: requiredText("番地・建物", 160),
  }),
  z.object({
    kind: z.literal("bank"),
    bankCode: z.string().regex(/^\d{4}$/, "金融機関を公式の一覧から選んでください"),
    branchCode: z.string().regex(/^\d{3}$/, "支店を公式の一覧から選んでください"),
    bankType: z.enum(["ordinary", "current"]),
    bankHolder: z
      .string()
      .trim()
      .min(1, "口座名義を入力してください")
      .max(100)
      .transform(normalizeTransferKana)
      .pipe(
        z
          .string()
          .max(30)
          .regex(/^[0-9A-Z .()\-ｦ-ﾟ]+$/, "口座名義のカナを確認してください"),
      ),
    bankNumber: numberField(7).refine(Boolean, "口座番号を入力してください"),
  }),
]);

const storedEmployeeProfileChangeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("name"), name: requiredText("氏名", 100) }),
  addressSchema.extend({
    kind: z.literal("address"),
    municipality: requiredText("市区町村", 100),
    street: requiredText("番地・建物", 160),
  }),
  bankSchema.extend({
    kind: z.literal("bank"),
    bankType: z.enum(["ordinary", "current"]).default("ordinary"),
  }),
]);

type StoredEmployeeProfileChange = z.infer<typeof storedEmployeeProfileChangeSchema>;
type EmployeeProfileChange =
  | Extract<StoredEmployeeProfileChange, { kind: "name" }>
  | Extract<StoredEmployeeProfileChange, { kind: "address" }>
  | (Extract<StoredEmployeeProfileChange, { kind: "bank" }> & {
      bankCode: string;
      branchCode: string;
    });
const profileChangeKey = (id: string) => ({
  id: `change:${id}`,
  field: "employee_profile" as const,
});
const profileChangeReasonKey = (id: string) => ({
  id: `change:${id}:return`,
  field: "employee_profile" as const,
});

function directoryName(value: string) {
  return value.normalize("NFKC").replace(/\s/g, "").toLowerCase();
}

function bankFromLegacyName(name: string) {
  const text = directoryName(name);
  return Object.values(banks).find((bank) =>
    [bank.name, bank.kana, bank.hira].some((value) => directoryName(value) === text),
  );
}

function branchFromLegacyName(bankCode: string, name: string) {
  const text = directoryName(name);
  const bank = banks[bankCode];
  return Object.values(bank?.branches ?? {}).find((branch) =>
    [branch.name, branch.kana, branch.hira, `${branch.name}支店`].some(
      (value) => directoryName(value) === text,
    ),
  );
}

function parseEmployeeProfileChange(input: unknown): EmployeeProfileChange {
  const change = employeeProfileChangeInputSchema.parse(input);
  if (change.kind !== "bank") return change;
  const bank = banks[change.bankCode];
  const branch = bank?.branches[change.branchCode];
  if (!bank || !branch) throw new SettingsError("金融機関と支店を公式の一覧から選んでください");
  return { ...change, bankName: bank.name, bankBranch: branch.name };
}

function verifiedStoredChange(change: StoredEmployeeProfileChange): EmployeeProfileChange {
  if (change.kind !== "bank") return change;
  const bank = change.bankCode ? banks[change.bankCode] : bankFromLegacyName(change.bankName);
  const branch = bank
    ? change.branchCode
      ? bank.branches[change.branchCode]
      : branchFromLegacyName(bank.code, change.bankBranch)
    : undefined;
  if (!bank || !branch)
    throw new SettingsError(
      "金融機関と支店を確認できません。本人に変更届を出し直してもらってください",
    );
  return parseEmployeeProfileChange({
    kind: "bank",
    bankCode: bank.code,
    branchCode: branch.code,
    bankType: change.bankType,
    bankNumber: change.bankNumber,
    bankHolder: change.bankHolder,
  });
}

function changeAuditValue(change: EmployeeProfileChange) {
  if (change.kind === "name") return { name: change.name };
  if (change.kind === "address") return { addressMunicipality: change.municipality };
  return { bankMasked: bankSummary(change) };
}

async function applyProfileChange(
  tx: Db,
  employeeId: string,
  change: EmployeeProfileChange,
  actor: string,
) {
  const employee = await tx.employee.findUnique({
    where: { payrollReady: true, id: employeeId },
    include: { profile: true },
  });
  if (!employee) throw new SettingsError("従業員を選び直してください");
  const before =
    change.kind === "name"
      ? { name: employee.name }
      : change.kind === "address"
        ? { addressMunicipality: employee.profile?.addressMunicipality ?? null }
        : { bankMasked: employee.profile?.bankMasked ?? null };
  if (change.kind === "name") {
    await tx.employee.update({ where: { id: employeeId }, data: { name: change.name } });
  } else {
    const { kind, ...value } = change;
    const cipher = personalDataCipher();
    const data =
      change.kind === "bank"
        ? {
            bankEncrypted: cipher.encrypt(JSON.stringify(value), {
              id: employeeId,
              field: "employee_bank_account",
            }),
            bankMasked: bankSummary(change),
          }
        : {
            addressEncrypted: cipher.encrypt(JSON.stringify(value), {
              id: employeeId,
              field: "employee_address",
            }),
            addressMunicipality: change.municipality,
          };
    await tx.employeeProfile.upsert({
      where: { employeeId },
      create: {
        employeeId,
        employmentType: employee.kind === "officer" ? "officer" : "permanent",
        checklist: {},
        ...data,
      },
      update: data,
    });
  }
  await appendAuditLog(tx, {
    actor,
    action: "employee_profile.change",
    entity: "employee",
    entityId: employeeId,
    before,
    after: changeAuditValue(change),
  });
}

export function changeEmployeeProfileFields(
  db: Db,
  employeeId: string,
  input: unknown,
  actor: string,
) {
  const change = parseEmployeeProfileChange(input);
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "payroll");
    await applyProfileChange(tx, employeeId, change, actor);
  });
}

export function requestOwnProfileChange(db: Db, employeeId: string, input: unknown, actor: string) {
  const change = parseEmployeeProfileChange(input);
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "payroll");
    const employee = await tx.employee.findUnique({
      where: { payrollReady: true, id: employeeId },
      include: { profile: true },
    });
    if (!employee) throw new SettingsError("給与の情報が未登録です");
    const changeRequestId = newId();
    const encrypted = personalDataCipher().encrypt(
      JSON.stringify(change),
      profileChangeKey(changeRequestId),
    );
    await tx.employeeProfileChangeRequest.create({
      data: { id: changeRequestId, employeeId, encrypted },
    });
    const before =
      change.kind === "name"
        ? { name: employee.name }
        : change.kind === "address"
          ? { addressMunicipality: employee.profile?.addressMunicipality ?? null }
          : { bankMasked: employee.profile?.bankMasked ?? null };
    await appendAuditLog(tx, {
      actor,
      action: "employee_profile.request_change",
      entity: "employee",
      entityId: employeeId,
      before,
      after: { changeRequestId, ...changeAuditValue(change) },
    });
    return changeRequestId;
  });
}

export async function readProfileChange(db: Db, id: string, actor: string) {
  const row = await db.employeeProfileChangeRequest.findFirst({
    where: { id, status: "pending" },
    select: { encrypted: true },
  });
  if (!row) throw new SettingsError("確認待ちの変更届が見つかりません");
  const change = storedEmployeeProfileChangeSchema.parse(
    JSON.parse(personalDataCipher().decrypt(row.encrypted, profileChangeKey(id))),
  );
  await auditPersonalDataAccess(db, actor, "view", profileChangeKey(id));
  return change;
}

export function acceptProfileChange(db: Db, id: string, actor: string) {
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "payroll");
    const row = await tx.employeeProfileChangeRequest.findFirst({
      where: { id, status: "pending" },
      select: { employeeId: true },
    });
    if (!row) throw new SettingsError("変更届が変わりました。画面を読み込み直してください");
    const change = verifiedStoredChange(await readProfileChange(tx, id, actor));
    await applyProfileChange(tx, row.employeeId, change, actor);
    const decidedAt = new Date();
    await tx.employeeProfileChangeRequest.update({
      where: { id },
      data: { status: "accepted", decidedAt },
    });
    await appendAuditLog(tx, {
      actor,
      action: "employee_profile.change_request.accept",
      entity: "employee_profile_change_request",
      entityId: id,
      before: { status: "pending" },
      after: { status: "accepted", decidedAt },
    });
  });
}

export function returnProfileChange(db: Db, id: string, reasonInput: unknown, actor: string) {
  const reason = requiredText("差し戻す理由", 400).parse(reasonInput);
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "payroll");
    const row = await tx.employeeProfileChangeRequest.findFirst({
      where: { id, status: "pending" },
      select: { employeeId: true },
    });
    if (!row) throw new SettingsError("変更届が変わりました。画面を読み込み直してください");
    const reasonEncrypted = personalDataCipher().encrypt(reason, profileChangeReasonKey(id));
    const decidedAt = new Date();
    await tx.employeeProfileChangeRequest.update({
      where: { id },
      data: { status: "returned", reasonEncrypted, decidedAt },
    });
    const user = await tx.user.findFirst({
      where: { employeeId: row.employeeId, isActive: true },
      select: { id: true },
    });
    if (user)
      await queueNotification(tx, {
        recipientId: user.id,
        kind: "employee_profile_returned",
        resourceId: id,
        detail: "経理から登録情報の変更届が差し戻されました",
        eventKey: `employee-profile-returned:${id}`,
      });
    await appendAuditLog(tx, {
      actor,
      action: "employee_profile.change_request.return",
      entity: "employee_profile_change_request",
      entityId: id,
      before: { status: "pending" },
      after: { status: "returned", decidedAt },
    });
  });
}

export function withdrawOwnProfileChange(db: Db, id: string, employeeId: string, actor: string) {
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "payroll");
    await assertPayrollReady(tx, employeeId);
    const row = await tx.employeeProfileChangeRequest.findFirst({
      where: { id, employeeId, status: "pending" },
      select: { id: true },
    });
    if (!row) throw new SettingsError("確認前の変更届が見つかりません");
    const decidedAt = new Date();
    await tx.employeeProfileChangeRequest.update({
      where: { id },
      data: { status: "withdrawn", decidedAt },
    });
    await appendAuditLog(tx, {
      actor,
      action: "employee_profile.change_request.withdraw",
      entity: "employee_profile_change_request",
      entityId: id,
      before: { status: "pending" },
      after: { status: "withdrawn", decidedAt },
    });
  });
}

export async function listOwnProfileChanges(db: Db, employeeId: string, actor: string) {
  await assertPayrollReady(db, employeeId);
  const rows = await db.employeeProfileChangeRequest.findMany({
    where: { employeeId },
    select: {
      id: true,
      encrypted: true,
      status: true,
      reasonEncrypted: true,
      createdAt: true,
      decidedAt: true,
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });
  return Promise.all(
    rows.map(async ({ id, encrypted, reasonEncrypted, ...row }) => {
      await auditPersonalDataAccess(db, actor, "view", profileChangeKey(id));
      return {
        id,
        ...row,
        change: storedEmployeeProfileChangeSchema.parse(
          JSON.parse(personalDataCipher().decrypt(encrypted, profileChangeKey(id))),
        ),
        reason: reasonEncrypted
          ? personalDataCipher().decrypt(reasonEncrypted, profileChangeReasonKey(id))
          : null,
      };
    }),
  );
}

export async function listProfileChanges(db: Db) {
  const rows = await db.employeeProfileChangeRequest.findMany({
    where: { status: "pending", employee: { payrollReady: true } },
    select: { id: true, employeeId: true, createdAt: true, employee: { select: { name: true } } },
    orderBy: [{ employee: { name: "asc" } }, { createdAt: "asc" }, { id: "asc" }],
  });
  return rows.map(({ id, ...row }) => ({ ...row, changeRequestId: id }));
}
