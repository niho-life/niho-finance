import { z } from "zod";
import {
  aggregateSocialInsurance,
  BONUS_WITHHOLDING_METHOD_LABELS,
  calculateBonus,
  calculatePayroll,
  calculateYearEnd,
  DEDUCTION_LABELS,
  DEPENDENT_CATEGORIES,
  DISABILITY_KINDS,
  emptyYearEndDeclaration,
  EMPLOYMENT_INSURANCE_BUSINESSES,
  findKenpoTable,
  findPensionTable,
  findTableById,
  isYearMonth,
  KENPO_BRANCHES,
  REGISTERED_TABLES,
  PayrollInputError,
  SELF_DISABILITY_KINDS,
  socialInsurancePremiums,
  WIDOW_STATUSES,
  type SocialInsurancePremiums,
  type TableRef,
} from "@niho-finance/payroll";
import { date, defineOperation, yen, type Basis, type Part } from "../operation";

const month = z
  .string()
  .refine(isYearMonth, { error: "月は YYYY-MM で指定してください" })
  .transform((value) => value);
const count = z.int().min(0);
const amount = yen.default(0n);

const coverage = z.strictObject({
  health: z.boolean().describe("健康保険"),
  care: z.boolean().describe("介護保険（40〜64 歳）"),
  pension: z.boolean().describe("厚生年金"),
  employment: z.boolean().describe("雇用保険（役員は false）"),
});
const taxColumn = z.discriminatedUnion("column", [
  z.strictObject({ column: z.literal("kou"), dependents: count.describe("扶養親族等の数") }),
  z.strictObject({ column: z.literal("otsu"), secondaryDependents: count.optional() }),
]);
const insurance = z.strictObject({
  kenpoPrefecture: z
    .enum(KENPO_BRANCHES.map((row) => row.prefecture))
    .describe("協会けんぽの支部（都道府県コード 2 桁）"),
  employmentInsuranceBusiness: z
    .enum(EMPLOYMENT_INSURANCE_BUSINESSES)
    .default("general")
    .describe("雇用保険の業種"),
});
const worker = z.enum(["officer", "employee"]).describe("officer: 役員、employee: 従業員");

const basisOf = (refs: readonly (TableRef | null | undefined)[]): Basis[] =>
  refs.flatMap((ref) => {
    const table = ref && findTableById(ref.id);
    return table
      ? [
          {
            id: table.id,
            title: table.title,
            from: table.effectiveFrom,
            to: table.effectiveTo,
          },
        ]
      : [];
  });

/** What the person pays. The employer's share is made for the whole office (`office-insurance`). */
const premiums = ({ health, pension, employeeTotal }: SocialInsurancePremiums) => ({
  health: health.employee,
  pension: pension.employee,
  total: employeeTotal,
});

function deduction(key: keyof typeof DEDUCTION_LABELS, amount: bigint) {
  return { key, name: DEDUCTION_LABELS[key], amount };
}

function insuranceAndTaxRows(
  social: SocialInsurancePremiums,
  employment: bigint,
  incomeTax: bigint,
) {
  return [
    deduction("health", social.health.employee),
    deduction("pension", social.pension.employee),
    deduction("employmentInsurance", employment),
    deduction("incomeTax", incomeTax),
  ];
}

const monthly = defineOperation({
  name: "monthly",
  title: "1 人の 1 か月の給与",
  input: z.strictObject({
    insurance,
    paymentDate: date.describe("支払日。源泉徴収税額表の年分を決める"),
    wageCutoffDate: date.nullish().describe("賃金締切日。雇用保険料率を決める"),
    premiumMonth: month.describe("社会保険料の対象月"),
    worker,
    taxablePay: yen.describe("課税の支給額"),
    nonTaxablePay: amount.describe("非課税の支給額（通勤手当など）"),
    standardRemuneration: z
      .strictObject({ health: yen, pension: yen })
      .describe("標準報酬月額。健康保険と厚生年金で別に指定する"),
    employmentWages: yen.optional().describe("雇用保険の対象の賃金。省くと総支給額"),
    postTaxDeductions: yen.optional().describe("税の後で引く額（社宅など）"),
    coverage,
    taxColumn,
    residentTax: amount.describe("住民税（特別徴収）"),
    adjustments: z.strictObject({ incomeTax: amount, socialInsurance: amount }).optional(),
  }),
  run({ insurance: settings, ...input }) {
    const {
      tables,
      socialInsurance,
      employmentInsurance,
      extraPremium: _,
      ...rest
    } = calculatePayroll(input, settings);
    const adjustment = rest.adjustments.incomeTax + rest.adjustments.socialInsurance;
    return {
      result: {
        ...rest,
        socialInsurance: premiums(socialInsurance),
        employmentInsurance: employmentInsurance?.employee ?? 0n,
        deductionLines: [
          ...insuranceAndTaxRows(
            socialInsurance,
            employmentInsurance?.employee ?? 0n,
            rest.incomeTax,
          ),
          deduction("residentTax", rest.residentTax),
          ...(input.postTaxDeductions
            ? [{ key: "postTaxDeductions", name: "その他の控除", amount: input.postTaxDeductions }]
            : []),
          ...(adjustment ? [{ key: "adjustment", name: "調整", amount: adjustment }] : []),
        ],
      },
      basis: basisOf(Object.values(tables)),
    };
  },
});

const bonus = defineOperation({
  name: "bonus",
  title: "1 人の賞与",
  input: z.strictObject({
    insurance,
    paymentDate: date,
    worker,
    bonus: yen.describe("賞与の額"),
    coverage,
    socialInsuranceExempt: z.boolean().optional().describe("育児休業などで社会保険料を免除"),
    taxColumn,
    previousMonth: z
      .strictObject({
        pay: yen.describe("社会保険料を引いた後の前月の給与"),
        incomeTax: yen.describe("前月の給与の源泉所得税"),
      })
      .nullable()
      .describe("前月の給与が無ければ null"),
    calcPeriodOver6Months: z.boolean().default(false),
    priorHealthStandardBonus: yen.describe(
      "同じ年度（4 月〜）の、免除された月も含めた標準賞与額の合計（前回まで）",
    ),
  }),
  run({ insurance: settings, ...input }) {
    const { tables, socialInsurance, employmentInsurance, withholding, ...rest } = calculateBonus(
      input,
      settings,
    );
    const { rate: _, ...method } = withholding;
    return {
      result: {
        ...rest,
        withholding: {
          ...method,
          methodLabel: BONUS_WITHHOLDING_METHOD_LABELS[method.method],
        },
        socialInsurance: premiums(socialInsurance),
        employmentInsurance: employmentInsurance?.employee ?? 0n,
        deductionLines: insuranceAndTaxRows(
          socialInsurance,
          employmentInsurance?.employee ?? 0n,
          rest.incomeTax,
        ),
      },
      basis: basisOf(Object.values(tables)),
    };
  },
});

const officeInsurance = defineOperation({
  name: "office-insurance",
  title: "会社全体の 1 か月の社会保険料（納入告知額と会社負担）",
  input: z.strictObject({
    kenpoPrefecture: insurance.shape.kenpoPrefecture,
    premiumMonth: month,
    people: z
      .array(
        z.strictObject({
          standardRemuneration: z.strictObject({ health: yen, pension: yen }),
          coverage: coverage.omit({ employment: true }),
        }),
      )
      .min(1),
  }),
  run({ kenpoPrefecture, premiumMonth, people }) {
    const kenpo = findKenpoTable(premiumMonth, kenpoPrefecture);
    const pension = findPensionTable(premiumMonth);
    return {
      result: aggregateSocialInsurance(
        people.map((person, index) => {
          try {
            return socialInsurancePremiums(
              kenpo,
              pension,
              premiumMonth,
              person.standardRemuneration,
              person.coverage,
            );
          } catch (error) {
            if (!(error instanceof PayrollInputError)) throw error;
            throw new PayrollInputError(
              error.issues.map((issue) => ({ ...issue, field: `people.${index}.${issue.field}` })),
            );
          }
        }),
      ),
      basis: basisOf([kenpo, pension]),
    };
  },
});

const nothing = emptyYearEndDeclaration();
const yearEnd = defineOperation({
  name: "year-end",
  title: "1 人の年末調整",
  input: z.strictObject({
    year: z.int().describe("年分"),
    taxColumn: z.enum(["kou", "otsu"]),
    salary: z
      .strictObject({
        pay: yen.describe("給与の課税支給額の合計"),
        bonus: amount.describe("賞与の合計"),
        socialInsurance: yen.describe("給与・賞与から引いた社会保険料等の合計"),
        withheld: yen.describe("引いた源泉所得税の合計"),
      })
      .describe("その年に支払った分"),
    declaration: z
      .strictObject({
        dependents: z
          .array(
            z.strictObject({
              category: z.enum(DEPENDENT_CATEGORIES),
              disability: z.enum(DISABILITY_KINDS).default("none"),
              under23: z.boolean().default(false),
            }),
          )
          .default([])
          .describe("扶養親族"),
        self: z
          .strictObject({
            disability: z.enum(SELF_DISABILITY_KINDS).default("none"),
            widowStatus: z.enum(WIDOW_STATUSES).default("none"),
            workingStudent: z.boolean().default(false),
          })
          .default(nothing.self),
        otherIncome: amount.describe("給与以外の所得の見積額"),
        spouse: z
          .strictObject({
            totalIncome: yen,
            elderly: z.boolean().default(false),
            disability: z.enum(DISABILITY_KINDS).default("none"),
          })
          .nullable()
          .default(null),
        specificRelatives: z.array(z.strictObject({ totalIncome: yen })).default([]),
        incomeAdjustment: z.boolean().default(false),
        insurance: z
          .strictObject({
            newGeneral: amount,
            oldGeneral: amount,
            medical: amount,
            newPension: amount,
            oldPension: amount,
            under23Dependent: z.boolean().default(false),
            earthquake: amount,
            oldLongTerm: amount,
            socialInsurance: amount,
            smallBusinessMutualAid: amount,
          })
          .default(nothing.insurance)
          .describe("保険料控除申告書の支払額"),
        housingLoanCredit: amount,
        previousEmployer: z
          .strictObject({ paid: yen, socialInsurance: yen, withheld: yen })
          .nullable()
          .default(null)
          .describe("前職の源泉徴収票の額"),
      })
      .default(nothing),
  }),
  run(input) {
    try {
      const { table, ...result } = calculateYearEnd(input);
      return {
        result: { ...result, settlement: result.eligible ? result.settlement : null },
        basis: basisOf([table]),
      };
    } catch (error) {
      if (!(error instanceof PayrollInputError)) throw error;
      throw new PayrollInputError(
        error.issues.map((issue) => ({
          ...issue,
          field: /^(year|taxColumn|salary\.)/.test(issue.field)
            ? issue.field
            : "declaration." + issue.field,
        })),
      );
    }
  },
});

export const payrollPart: Part = {
  name: "payroll",
  title: "給与の計算",
  version: "1.1.0",
  operations: [monthly, bonus, officeInsurance, yearEnd],
  periods: REGISTERED_TABLES.map(({ id, title, effectiveFrom, effectiveTo }) => ({
    id,
    title,
    from: effectiveFrom,
    to: effectiveTo,
  })),
};
