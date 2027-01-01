import { parseYenInput, type Money } from "@niho-finance/ledger";
import {
  COMMUTE_METHODS,
  SHORT_TIME_CATEGORIES,
  DEPENDENT_CATEGORIES,
  DISABILITY_KINDS,
  isYearMonth,
  PREMIUM_TIMINGS,
  SELF_DISABILITY_KINDS,
  WIDOW_STATUSES,
  type YearMonth,
} from "@niho-finance/payroll";
import { z } from "zod";

import {
  requiredText,
  optionalText,
  requiredDate,
  optionalDate,
  optionalSignedYen,
  integerInRange,
  optionalIntegerInRange,
  idField,
  optionalIdField,
  booleanField,
  enumField,
  type Conversion,
  fromText,
  ok,
  problem,
  toHalfWidthDigits,
  nonNegativeYen,
} from "../schema-fields";
import { optionalPositiveYen } from "./fields";
// ---------------------------------------------------------------------------
// 給与 (22-payroll §5.6・§6)
// ---------------------------------------------------------------------------

/** Whole yen, 0 or more. Empty → `emptyAs` when given, otherwise 「…を入力してください」. */
/** Whole yen, negative allowed (a correction); empty → 0. */
export function signedYenOrZero(label: string) {
  return fromText(label, (text): Conversion<Money> => {
    if (text === "") return ok(0n);
    const amount = parseYenInput(text, { allowNegative: true });
    if (amount === null)
      return problem(`${label}は円の整数で入力してください（マイナスも入れられます）`);
    return ok(amount);
  });
}

/** A month as `YYYY-MM`. */
export function yearMonthField(label: string) {
  return fromText(label, (text): Conversion<YearMonth> => {
    if (text === "") return problem(`${label}を入力してください`);
    if (!isYearMonth(text)) return problem(`${label}は 2026-12 の形にしてください`);
    return ok(text);
  });
}

export const EMPLOYEE_KINDS = ["officer", "employee"] as const;
export const EMPLOYEE_TAX_COLUMNS = ["kou", "otsu"] as const;

const employeeFields = {
  payType: z.enum(["monthly", "daily", "hourly"]).default("monthly"),
  unitPay: optionalPositiveYen("単価").default(null),
  dailyWorkMinutes: optionalIntegerInRange("1 日の所定労働時間", 1, 1440).default(null),
  shortTime: z.enum(SHORT_TIME_CATEGORIES).optional(),
  commuteMethod: z.enum(COMMUTE_METHODS).optional(),
  commuteKm: fromText("片道の距離", (raw) => {
    const text = raw.normalize("NFKC");
    return !text
      ? ok(null)
      : /^\d{1,5}(?:\.\d{1,3})?$/.test(text)
        ? ok(Number(text))
        : problem("片道の距離は小数第 3 位までの km で入力してください");
  }).optional(),
  commuteFare: nonNegativeYen("運賃", { emptyAs: null }).optional(),
  commuteParking: nonNegativeYen("駐車場の料金", { emptyAs: 0n }).optional(),
  commuteToll: nonNegativeYen("有料道路の料金", { emptyAs: 0n }).optional(),
  commuteDaily: booleanField("通勤手当の単位").default(false),
  name: requiredText("名前", 100),
  kind: enumField("区分", EMPLOYEE_KINDS),
  birthDate: requiredDate("生年月日"),
  basePay: nonNegativeYen("課税支給"),
  commuteAllowance: nonNegativeYen("通勤手当", { emptyAs: 0n }),
  socialInsured: booleanField("社会保険"),
  insuredFrom: optionalDate("資格取得日"),
  healthSmr: optionalPositiveYen("標準報酬月額（健康保険）"),
  pensionSmr: optionalPositiveYen("標準報酬月額（厚生年金）"),
  employmentInsured: booleanField("雇用保険"),
  taxColumn: enumField("源泉徴収の区分", EMPLOYEE_TAX_COLUMNS),
  dependents: integerInRange("扶養親族等の数", 0, 99),
  residentTax: nonNegativeYen("住民税", { emptyAs: 0n }),
  /** 退職日 (22-payroll §12.3); empty = 在職. */
  leftOn: optionalDate("退職日"),
  hiredOn: optionalDate("入社日・就任日").optional(),
};

type EmployeeFieldsOutput = z.output<z.ZodObject<typeof employeeFields>>;

/** 役員は雇用保険なし; 社会保険ありなら資格取得日と標準報酬月額 2 つが要る (22-payroll §5.1). */
function refineEmployee(value: EmployeeFieldsOutput, ctx: z.RefinementCtx): void {
  const { commuteMethod } = value;
  if (
    (commuteMethod === "transit" || commuteMethod === "both") &&
    (value.commuteFare === null || value.commuteFare === undefined)
  )
    ctx.addIssue({ code: "custom", path: ["commuteFare"], message: "運賃を入力してください" });
  if (
    (commuteMethod === "vehicle" || commuteMethod === "both") &&
    (value.commuteKm === null || value.commuteKm === undefined)
  )
    ctx.addIssue({ code: "custom", path: ["commuteKm"], message: "片道の距離を入力してください" });
  if (value.payType === "monthly") {
    if (value.unitPay !== null || value.dailyWorkMinutes !== null || value.commuteDaily)
      ctx.addIssue({
        code: "custom",
        path: ["payType"],
        message: "月給では単価と所定時間を空にし、通勤手当を月額にしてください",
      });
  } else {
    if (value.kind === "officer")
      ctx.addIssue({ code: "custom", path: ["payType"], message: "役員は月給にしてください" });
    if (!value.unitPay)
      ctx.addIssue({ code: "custom", path: ["unitPay"], message: "単価は 1 円以上にしてください" });
    if (!value.dailyWorkMinutes)
      ctx.addIssue({
        code: "custom",
        path: ["dailyWorkMinutes"],
        message: "1 日の所定労働時間を入力してください",
      });
  }
  if (
    value.hiredOn &&
    (value.hiredOn <= value.birthDate || (value.leftOn && value.hiredOn > value.leftOn))
  ) {
    ctx.addIssue({
      code: "custom",
      path: ["hiredOn"],
      message: "入社日・就任日は生年月日より後で、退職日以前にしてください",
    });
  }
  if (value.leftOn !== null && value.leftOn <= value.birthDate) {
    ctx.addIssue({
      code: "custom",
      path: ["leftOn"],
      message: "退職日は生年月日より後の日付にしてください",
    });
  }
  if (value.kind === "officer" && value.employmentInsured) {
    ctx.addIssue({
      code: "custom",
      path: ["employmentInsured"],
      message: "役員は雇用保険の被保険者になりません。雇用保険を「なし」にしてください",
    });
  }
  if (!value.socialInsured) return;
  const required = [
    ["insuredFrom", value.insuredFrom, "資格取得日"],
    ["healthSmr", value.healthSmr, "標準報酬月額（健康保険）"],
    ["pensionSmr", value.pensionSmr, "標準報酬月額（厚生年金）"],
  ] as const;
  for (const [path, field, label] of required) {
    if (field === null) {
      ctx.addIssue({
        code: "custom",
        path: [path],
        message: `社会保険ありのときは${label}を入力してください`,
      });
    }
  }
}

/** Without social insurance the 資格取得日 and 標準報酬月額 are not kept. */
function normalizeEmployee<T extends EmployeeFieldsOutput>(value: T) {
  return {
    ...value,
    ...(value.commuteMethod === undefined
      ? {}
      : {
          commuteFare:
            value.commuteMethod === "transit" || value.commuteMethod === "both"
              ? (value.commuteFare ?? 0n)
              : 0n,
          commuteKm:
            value.commuteMethod === "vehicle" || value.commuteMethod === "both"
              ? (value.commuteKm ?? 0)
              : 0,
          commuteParking:
            value.commuteMethod === "vehicle" || value.commuteMethod === "both"
              ? (value.commuteParking ?? 0n)
              : 0n,
          commuteToll:
            value.commuteMethod === "vehicle" || value.commuteMethod === "both"
              ? (value.commuteToll ?? 0n)
              : 0n,
        }),
    insuredFrom: value.socialInsured ? value.insuredFrom : null,
    healthSmr: value.socialInsured ? value.healthSmr : null,
    pensionSmr: value.socialInsured ? value.pensionSmr : null,
    dependents: value.dependents,
  };
}

/** 従業員の追加 (22-payroll §6.2). */
export const employeeCreateSchema = z
  .object(employeeFields)
  .superRefine(refineEmployee)
  .transform(normalizeEmployee);
export type EmployeeCreateInput = z.input<typeof employeeCreateSchema>;
export type ParsedEmployeeInput = z.output<typeof employeeCreateSchema>;

/** 従業員の変更: every field is sent again (the Sheet edits the whole row). */
export const employeeUpdateSchema = z
  .object({ id: idField("従業員"), ...employeeFields })
  .superRefine(refineEmployee)
  .transform(normalizeEmployee);
export type EmployeeUpdateInput = z.input<typeof employeeUpdateSchema>;

/** One person of a pay run: what the screen lets change (master data comes from the database). */
export const payrollRunItemSchema = z
  .object({
    employeeId: idField("従業員"),
    allowances: z
      .array(
        z.object({
          id: idField("手当・控除"),
          amount: nonNegativeYen("変動の額", { emptyAs: 0n }),
        }),
      )
      .max(100)
      .default([]),
    taxablePay: nonNegativeYen("課税支給").nullable(),
    salaryCorrection: signedYenOrZero("課税支給の訂正").default(0n),
    /** Empty is not 0: a daily allowance without attendance has to be typed in. */
    commuteAllowance: nonNegativeYen("通勤手当", { emptyAs: null }),
    residentTax: nonNegativeYen("住民税", { emptyAs: 0n }),
    incomeTaxAdjustment: signedYenOrZero("源泉所得税の調整"),
    socialInsuranceAdjustment: signedYenOrZero("社会保険料の調整"),
    adjustmentNote: optionalText("調整のメモ", 200),
  })
  .superRefine((value, ctx) => {
    const adjusted =
      value.salaryCorrection !== 0n ||
      value.incomeTaxAdjustment !== 0n ||
      value.socialInsuranceAdjustment !== 0n;
    if (adjusted && value.adjustmentNote === null) {
      ctx.addIssue({
        code: "custom",
        path: ["adjustmentNote"],
        message: "調整したときは、何を直したかをメモに書いてください",
      });
    }
  })
  .transform((value) => ({
    ...value,
    adjustmentNote:
      value.salaryCorrection !== 0n ||
      value.incomeTaxAdjustment !== 0n ||
      value.socialInsuranceAdjustment !== 0n
        ? value.adjustmentNote
        : null,
  }));
export type PayrollRunItemFormInput = z.input<typeof payrollRunItemSchema>;

const tableIdText = z.string().trim().min(1).max(100);

/** The table versions the preview used: the confirmation then computes with the same ones. */
export const payrollTableIdsSchema = z.object({
  withholding: tableIdText,
  kenpo: tableIdText,
  pension: tableIdText,
  employment: tableIdText.nullable(),
});

/** The totals the owner confirmed (the preview's): the confirmation is refused when they differ. */
export const payrollExpectedSchema = z.object({
  grossPay: signedYenOrZero("総支給の合計"),
  netPay: signedYenOrZero("差引支給の合計"),
  employerTotal: signedYenOrZero("会社負担の合計"),
});

function payrollRunItems<T extends z.ZodType>(item: T) {
  return z
    .array(item, { error: "従業員ごとの入力の形式が正しくありません" })
    .min(1, { error: "支給する従業員がいません。従業員を追加してください" })
    .max(100, { error: "従業員は 100 人までです" });
}

/** 支給の計算 → 確定 (22-payroll §6.3). */
export const payrollRunSchema = z.object({
  payMonth: yearMonthField("支給月"),
  daysOff: z.array(z.number().int().min(1).max(31)).max(31).default([]),
  extraWorkdays: z.array(z.number().int().min(1).max(31)).max(31).default([]),
  expectedDigest: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  paymentDate: requiredDate("支払日"),
  wageCutoffDate: optionalDate("賃金締切日").optional(),
  premiumTiming: enumField("社会保険料の控除", PREMIUM_TIMINGS),
  /** Empty → 未払金〔給与〕. */
  payFromWalletId: optionalIdField("支払元"),
  withholdingSpecialDue: booleanField("源泉所得税の納期の特例"),
  residentTaxSpecialDue: booleanField("住民税の納期の特例"),
  items: payrollRunItems(payrollRunItemSchema),
  tableIds: payrollTableIdsSchema.nullish().transform((value) => value ?? null),
  expected: payrollExpectedSchema.nullish().transform((value) => value ?? null),
});
// Match the roster even when a row's amounts fail validation.
export const payrollRunPreviewSchema = payrollRunSchema.extend({
  items: payrollRunItems(
    z.looseObject({ employeeId: idField("従業員") }).transform((row) => {
      const parsed = payrollRunItemSchema.safeParse(row);
      return parsed.success
        ? parsed.data
        : { employeeId: row.employeeId, issues: parsed.error.issues };
    }),
  ),
});
export type ParsedPayrollPreview = z.output<typeof payrollRunPreviewSchema>;
export type PayrollRunInput = z.input<typeof payrollRunSchema>;
export type ParsedPayrollRun = z.output<typeof payrollRunSchema>;

/** 納付を登録 (22-payroll §5.4・§6.6). `amount` empty → the scheduled amount. */
export const payrollPaymentSchema = z.object({
  calendarItemId: idField("納付予定"),
  walletId: idField("支払元の口座"),
  paymentDate: requiredDate("納付日"),
  amount: optionalPositiveYen("納付額"),
});
export type PayrollPaymentInput = z.input<typeof payrollPaymentSchema>;
export type ParsedPayrollPayment = z.output<typeof payrollPaymentSchema>;

// ---------------------------------------------------------------------------
// 賞与 (22-payroll §10)
// ---------------------------------------------------------------------------

/**
 * One person of a bonus run: what the screen lets change (master data comes from the database).
 * A bonus of 0 (or empty) means the person gets none in this run.
 */
export const payrollBonusItemSchema = z.object({
  employeeId: idField("従業員"),
  bonus: nonNegativeYen("賞与の額", { emptyAs: 0n }),
  /** 前月の給与（社会保険料等控除後）. Empty → 前月の給与なし. */
  previousMonthPay: optionalSignedYen("前月の給与（社会保険料等控除後）"),
  /** 前月の税額 (月額表). Empty → 0. */
  previousMonthTax: nonNegativeYen("前月の税額", { emptyAs: 0n }),
  /** 役員: 事前確定届出給与の届出の支給日 (§10.3). */
  filingDate: optionalDate("届け出た支給日"),
  /** 役員: 事前確定届出給与の届出の金額 (§10.3). */
  filingAmount: optionalPositiveYen("届け出た金額"),
});
export type PayrollBonusItemFormInput = z.input<typeof payrollBonusItemSchema>;

/** The table versions the preview used: the confirmation then computes with the same ones. */
export const payrollBonusTableIdsSchema = z.object({
  bonusWithholding: tableIdText,
  withholding: tableIdText,
  kenpo: tableIdText,
  pension: tableIdText,
  employment: tableIdText.nullable(),
});

/** 賞与の計算 → 確定 (22-payroll §10.5). */
export const payrollBonusRunSchema = z.object({
  payMonth: yearMonthField("支給月"),
  paymentDate: requiredDate("支払日"),
  title: requiredText("題名", 40),
  /** 賞与の計算期間が 6 か月を超える. */
  calcPeriodOver6Months: booleanField("計算期間"),
  /** Empty → 未払金〔給与〕. */
  payFromWalletId: optionalIdField("支払元"),
  withholdingSpecialDue: booleanField("源泉所得税の納期の特例"),
  items: z
    .array(payrollBonusItemSchema, { error: "従業員ごとの入力の形式が正しくありません" })
    .min(1, { error: "賞与を支給する従業員がいません。従業員を追加してください" })
    .max(100, { error: "従業員は 100 人までです" }),
  tableIds: payrollBonusTableIdsSchema.nullish().transform((value) => value ?? null),
  expected: payrollExpectedSchema.nullish().transform((value) => value ?? null),
});
export type PayrollBonusRunInput = z.input<typeof payrollBonusRunSchema>;
export type ParsedPayrollBonusRun = z.output<typeof payrollBonusRunSchema>;

// ---------------------------------------------------------------------------
// 年末調整 (22-payroll §11)
// ---------------------------------------------------------------------------

/** An amount of a declaration: whole yen, 0 or more; empty → 0. */
const yearEndAmount = (label: string) => nonNegativeYen(label, { emptyAs: 0n });

/** At most this many 扶養親族 / 特定親族 rows. */
export const YEAR_END_PEOPLE_MAX = 30;

/** A text of a 法定調書 field: trimmed, "" allowed, at most `max` characters. */
function slipText(label: string, max: number) {
  return fromText(label, (text): Conversion<string> => {
    if (text.length > max) return problem(`${label}は ${max} 文字以内にしてください`);
    return ok(text);
  });
}

/** フリガナ: カタカナ・ひらがな (全角・半角), spaces, ー and ・ only. */
function furiganaField(label: string, max = 60) {
  return fromText(label, (text): Conversion<string> => {
    if (text.length > max) return problem(`${label}は ${max} 文字以内にしてください`);
    if (
      !/^[\u3041-\u3096\u309b\u309c\u30a1-\u30fa\u30fc\u30fb\uff65-\uff9f\s\u3000]*$/.test(text)
    ) {
      return problem(`${label}はカタカナかひらがなで入れてください`);
    }
    return ok(text);
  });
}

/**
 * A relative's name on 法定調書 (22-payroll §12.2): DB only, never a マイナンバー. Optional on every
 * person of the declaration so that declarations saved before §12 still read.
 */
export const yearEndPersonSchema = z.object({
  name: slipText("氏名", 30),
  furigana: furiganaField("フリガナ"),
  nonResident: booleanField("非居住者"),
});

/** The recipient's fields of 給与支払報告書 (§12.2). */
export const yearEndRecipientSchema = z.object({
  furigana: furiganaField("受給者のフリガナ"),
  address: slipText("住所", 60),
  municipalityCode: fromText("提出先市町村コード", (text): Conversion<string> => {
    const digits = toHalfWidthDigits(text);
    if (digits !== "" && !/^\d{6}$/.test(digits)) {
      return problem("提出先市町村コードは 6 桁の数字（全国地方公共団体コード）にしてください");
    }
    return ok(digits);
  }),
  recipientNo: fromText("受給者番号", (text): Conversion<string> => {
    const value = toHalfWidthDigits(text);
    if (value.length > 25) return problem("受給者番号は 25 文字以内にしてください");
    if (!/^[0-9A-Za-z-]*$/.test(value)) {
      return problem("受給者番号は半角の英数字とハイフンにしてください");
    }
    return ok(value);
  }),
});

/** 前職の支払者 (源泉徴収票の摘要・統一 CSV の他の支払者). */
export const yearEndPreviousPayerSchema = z.object({
  name: slipText("前職の支払者の名称", 30),
  address: slipText("前職の支払者の住所", 60),
  leftOn: optionalDate("前職の退職日"),
});

const yearEndDependentSchema = z
  .object({
    person: yearEndPersonSchema.optional(),
    category: enumField("扶養親族の区分", DEPENDENT_CATEGORIES),
    disability: enumField("障害の区分", DISABILITY_KINDS),
    /** 一般の扶養親族だけ: 16〜18 歳 (23 歳未満). */
    under23: booleanField("23 歳未満"),
  })
  .transform((value) => ({
    ...value,
    under23: value.category === "general" ? value.under23 : false,
  }));

const yearEndSpouseSchema = z.object({
  totalIncome: yearEndAmount("配偶者の合計所得の見積額"),
  elderly: booleanField("老人控除対象配偶者"),
  disability: enumField("配偶者の障害の区分", DISABILITY_KINDS),
  person: yearEndPersonSchema.optional(),
});

const yearEndInsuranceSchema = z.object({
  newGeneral: yearEndAmount("一般の生命保険料（新）"),
  oldGeneral: yearEndAmount("一般の生命保険料（旧）"),
  medical: yearEndAmount("介護医療保険料"),
  newPension: yearEndAmount("個人年金保険料（新）"),
  oldPension: yearEndAmount("個人年金保険料（旧）"),
  under23Dependent: booleanField("23 歳未満の扶養親族"),
  earthquake: yearEndAmount("地震保険料"),
  oldLongTerm: yearEndAmount("旧長期損害保険料"),
  socialInsurance: yearEndAmount("申告による社会保険料"),
  smallBusinessMutualAid: yearEndAmount("小規模企業共済等掛金"),
});

const yearEndPreviousEmployerSchema = z.object({
  paid: yearEndAmount("前職の支払金額"),
  socialInsurance: yearEndAmount("前職の社会保険料"),
  withheld: yearEndAmount("前職の源泉徴収税額"),
  payer: yearEndPreviousPayerSchema.optional(),
});

/**
 * 年末調整の申告 (22-payroll §11.4): categories, counts and income estimates, and (§12.2, optional)
 * the names, フリガナ and addresses of 法定調書 — never a マイナンバー. Validates both the form's values
 * and the stored JSON (`PayrollYearEndDeclaration.declarations`, amounts as decimal strings); the
 * output is `YearEndDeclaration` of the payroll core.
 */
export const yearEndDeclarationSchema = z.object({
  dependents: z
    .array(yearEndDependentSchema, { error: "扶養親族の形式が正しくありません" })
    .max(YEAR_END_PEOPLE_MAX, { error: `扶養親族は ${YEAR_END_PEOPLE_MAX} 人までです` }),
  self: z.object({
    disability: enumField("本人の障害", SELF_DISABILITY_KINDS),
    widowStatus: enumField("寡婦・ひとり親", WIDOW_STATUSES),
    workingStudent: booleanField("勤労学生"),
  }),
  otherIncome: yearEndAmount("給与以外の所得の見積額"),
  spouse: yearEndSpouseSchema.nullish().transform((value) => value ?? null),
  specificRelatives: z
    .array(
      z.object({
        totalIncome: yearEndAmount("特定親族の合計所得の見積額"),
        person: yearEndPersonSchema.optional(),
      }),
      { error: "特定親族の形式が正しくありません" },
    )
    .max(YEAR_END_PEOPLE_MAX, { error: `特定親族は ${YEAR_END_PEOPLE_MAX} 人までです` }),
  incomeAdjustment: booleanField("所得金額調整控除の要件"),
  insurance: yearEndInsuranceSchema,
  housingLoanCredit: yearEndAmount("住宅借入金等特別控除額"),
  previousEmployer: yearEndPreviousEmployerSchema.nullish().transform((value) => value ?? null),
  recipient: yearEndRecipientSchema.optional(),
});
export type YearEndDeclarationFormInput = z.input<typeof yearEndDeclarationSchema>;

/**
 * 法定調書の欄を保存 (22-payroll §12.2): the recipient's fields and the names of the saved
 * declaration's people (by their order there), and 前職の支払者. Saved even after 年末調整 is
 * confirmed (nothing of the calculation changes).
 */
export const yearEndStatementSaveSchema = z.object({
  year: integerInRange("年分", 2000, 2100),
  employeeId: idField("従業員"),
  recipient: yearEndRecipientSchema,
  spouse: yearEndPersonSchema.nullish().transform((value) => value ?? null),
  dependents: z
    .array(yearEndPersonSchema, { error: "扶養親族の形式が正しくありません" })
    .max(YEAR_END_PEOPLE_MAX),
  specificRelatives: z
    .array(yearEndPersonSchema, { error: "特定親族の形式が正しくありません" })
    .max(YEAR_END_PEOPLE_MAX),
  previousPayer: yearEndPreviousPayerSchema.nullish().transform((value) => value ?? null),
});
export type YearEndStatementSaveInput = z.input<typeof yearEndStatementSaveSchema>;

/** 申告を保存 (§11.5). */
export const yearEndDeclarationSaveSchema = z.object({
  year: integerInRange("年分", 2000, 2100),
  employeeId: idField("従業員"),
  declaration: yearEndDeclarationSchema,
});
export type YearEndDeclarationSaveInput = z.input<typeof yearEndDeclarationSaveSchema>;

/** The year and the person of 年末調整を確定, with what the confirmation dialog showed. */
export const yearEndConfirmSchema = z.object({
  year: integerInRange("年分", 2000, 2100),
  employeeId: idField("従業員"),
  settlementLabel: z.string().max(60).optional(),
  /** 年調年税額 and 過不足 shown: the confirmation is refused when they changed meanwhile. */
  expected: z
    .object({
      annualTax: signedYenOrZero("年調年税額"),
      difference: signedYenOrZero("過不足"),
    })
    .nullish()
    .transform((value) => value ?? null),
});
export type YearEndConfirmInput = z.input<typeof yearEndConfirmSchema>;

/** The inputs kept in `PayrollYearEnd.snapshot.input` (amounts as decimal strings). */
export const yearEndSnapshotInputSchema = z.object({
  year: integerInRange("年分", 2000, 2100),
  taxColumn: enumField("源泉徴収の区分", EMPLOYEE_TAX_COLUMNS),
  salary: z.object({
    pay: yearEndAmount("給与の課税支給額"),
    bonus: yearEndAmount("賞与の額"),
    socialInsurance: yearEndAmount("社会保険料"),
    withheld: yearEndAmount("源泉所得税"),
  }),
  declaration: yearEndDeclarationSchema,
});
