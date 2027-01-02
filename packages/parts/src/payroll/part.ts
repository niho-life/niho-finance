import { z } from "zod";
import {
  aggregateSocialInsurance,
  BONUS_WITHHOLDING_METHOD_LABELS,
  calculateBonus,
  calculatePayroll,
  calculateYearEnd,
  coverageByAge,
  DEDUCTION_LABELS,
  DEPENDENT_CATEGORIES,
  DISABILITY_KINDS,
  emptyYearEndDeclaration,
  EMPLOYMENT_INSURANCE_BUSINESSES,
  findCommutingTable,
  findKenpoTable,
  findPensionTable,
  findTableById,
  isYearMonth,
  KENPO_BRANCHES,
  REGISTERED_TABLES,
  PayrollInputError,
  PayrollTableMissingError,
  SELF_DISABILITY_KINDS,
  socialInsurancePremiums,
  splitCommute,
  WIDOW_STATUSES,
  yearMonthOf,
  type SocialInsuranceCoverage,
  type SocialInsurancePremiums,
  type TableRef,
  type YearMonth,
} from "@niho-finance/payroll";
import type { CalendarDate } from "@niho-finance/ledger";
import { date, defineOperation, yen, type Basis, type Part } from "../operation";

const month = z
  .string()
  .refine(isYearMonth, { error: "月は YYYY-MM で指定してください" })
  .transform((value) => value)
  .describe("社会保険料の対象月（YYYY-MM）。この月で年齢を判定する");
const count = z.int().min(0);
const amount = yen.default(0n);

const birthDate = date
  .optional()
  .describe(
    "生年月日（YYYY-MM-DD）。指定すると誕生日の前日に年齢に達する決まりで介護保険・厚生年金・健康保険の対象を判定する",
  );
const socialCoverage = z.strictObject({
  health: z.boolean().describe("健康保険の加入。生年月日を指定すると75歳の誕生日の月から対象外"),
  care: z
    .boolean()
    .optional()
    .describe(
      "介護保険の対象。生年月日がなければ必須。生年月日があれば省略でき、健康保険の対象で40歳に達する月から65歳に達する月の前月まで対象。falseで除外",
    ),
  pension: z.boolean().describe("厚生年金の加入。生年月日を指定すると70歳に達する月から対象外"),
});
const coverage = socialCoverage.extend({
  employment: z.boolean().describe("雇用保険の加入（役員は false）。年齢による変更なし"),
});

function resolveCoverage(
  input: z.output<typeof socialCoverage>,
  birth: CalendarDate | undefined,
  premiumMonth: YearMonth,
  paymentDate?: CalendarDate,
): SocialInsuranceCoverage {
  if (!birth) {
    if (input.care === undefined) {
      throw new PayrollInputError([
        {
          code: "INVALID_COVERAGE",
          field: "coverage.care",
          message: "介護保険の対象かどうかを指定するか、birthDate（生年月日）を渡してください",
        },
      ]);
    }
    return { ...input, care: input.care };
  }
  if (birth < "0001-01-01" || birth > "9924-12-31") {
    throw new PayrollInputError([
      {
        code: "INVALID_DATE",
        field: "birthDate",
        message: "年齢を判定できる生年月日を指定してください",
      },
    ]);
  }
  if (yearMonthOf(birth) > premiumMonth || (paymentDate && birth > paymentDate)) {
    throw new PayrollInputError([
      {
        code: "INVALID_DATE",
        field: "birthDate",
        message: "生年月日は社会保険料の対象月と支払日より後の日付にできません",
      },
    ]);
  }
  const age = coverageByAge(birth, premiumMonth);
  const health = input.health && age.health;
  return {
    health,
    care: health && (input.care ?? true) && age.care,
    pension: input.pension && age.pension,
  };
}

const commuteAmount = count.pipe(yen);
const allowance = commuteAmount.describe("月の通勤手当の総額（円）");
const fare = commuteAmount.describe("公共交通機関の1か月の運賃（円）");
const vehicle = {
  km: count.describe("片道の距離（km）。1 km 未満の端数を切り捨てた整数"),
  parking: commuteAmount.default(0n).describe("月の駐車場代（円）。省略時は0"),
  toll: commuteAmount.default(0n).describe("月の有料道路の通行料（円）。省略時は0"),
};
const commuting = z
  .discriminatedUnion("method", [
    z.strictObject({ method: z.literal("transit").describe("公共交通機関"), allowance, fare }),
    z.strictObject({ method: z.literal("vehicle").describe("車など"), allowance, ...vehicle }),
    z.strictObject({
      method: z.literal("both").describe("公共交通機関と車などの併用"),
      allowance,
      fare,
      ...vehicle,
    }),
  ])
  .optional()
  .describe(
    "通勤手当を支払日の表で非課税と課税に分ける。指定するときは taxablePay と nonTaxablePay に通勤手当を含めない",
  );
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
    paymentDate: date.describe("支払日（YYYY-MM-DD）。源泉徴収税額表の年分と通勤手当の表を決める"),
    wageCutoffDate: date
      .nullish()
      .describe("賃金締切日（YYYY-MM-DD）。雇用保険料率を決める。省略時は支払日"),
    premiumMonth: month,
    worker,
    taxablePay: yen.describe("課税の支給額（円）。commuting を指定するときは通勤手当を除く"),
    nonTaxablePay: amount.describe(
      "非課税の支給額（円）。commuting を指定するときは通勤手当を除く",
    ),
    commuting,
    standardRemuneration: z
      .strictObject({ health: yen, pension: yen })
      .describe("標準報酬月額（円）。健康保険と厚生年金で別に指定する。未加入の保険は 0"),
    employmentWages: yen.optional().describe("雇用保険の対象の賃金。省くと総支給額"),
    postTaxDeductions: yen.optional().describe("税の後で引く額（社宅など）"),
    birthDate,
    coverage,
    taxColumn,
    residentTax: amount.describe("住民税（特別徴収）"),
    adjustments: z.strictObject({ incomeTax: amount, socialInsurance: amount }).optional(),
  }),
  run({ insurance: settings, birthDate, commuting, ...input }) {
    const coverage = {
      ...resolveCoverage(input.coverage, birthDate, input.premiumMonth, input.paymentDate),
      employment: input.coverage.employment,
    };
    const commuteTable = commuting && findCommutingTable(input.paymentDate);
    if (commuting && !commuteTable) {
      throw new PayrollTableMissingError(
        "commuting",
        input.paymentDate,
        "支払日の通勤手当の表がありません",
      );
    }
    let split;
    if (commuting) {
      const { limit, nonTaxable, taxable } = splitCommute(commuting.allowance, input.paymentDate, {
        commuteMethod: commuting.method,
        commuteFare: commuting.method === "vehicle" ? 0n : commuting.fare,
        commuteKm: commuting.method === "transit" ? 0 : commuting.km,
        commuteParking: commuting.method === "transit" ? 0n : commuting.parking,
        commuteToll: commuting.method === "transit" ? 0n : commuting.toll,
      });
      split = { limit, nonTaxable, taxable };
      input.taxablePay += taxable;
      input.nonTaxablePay += nonTaxable;
    }
    const {
      tables,
      socialInsurance,
      employmentInsurance,
      extraPremium: _,
      ...rest
    } = calculatePayroll({ ...input, coverage }, settings);
    const adjustment = rest.adjustments.incomeTax + rest.adjustments.socialInsurance;
    return {
      result: {
        ...rest,
        coverage,
        commuting: split,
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
      basis: basisOf([...Object.values(tables), commuteTable]),
    };
  },
});

const bonus = defineOperation({
  name: "bonus",
  title: "1 人の賞与",
  input: z.strictObject({
    insurance,
    paymentDate: date.describe(
      "賞与の支払日（YYYY-MM-DD）。支払日の月で社会保険料率と年齢を決める",
    ),
    worker,
    bonus: yen.describe("賞与の額（円）。同じ月に複数回支払うときは合計額を指定する"),
    birthDate,
    coverage,
    socialInsuranceExempt: z.boolean().optional().describe("育児休業などで社会保険料を免除"),
    taxColumn,
    previousMonth: z
      .strictObject({
        pay: yen.describe("前月に支払った給与の monthly の結果の withholdingBase（円）"),
        incomeTax: yen.describe("前月に支払った給与の monthly の結果の incomeTax（円）"),
      })
      .nullable()
      .describe("前月に支払った給与。前月に給与を支払っていなければ null"),
    calcPeriodOver6Months: z
      .boolean()
      .default(false)
      .describe("賞与の計算期間が6か月を超える場合は true"),
    priorHealthStandardBonus: yen.describe(
      "同じ年度（4 月〜翌年 3 月）に支払った前回までの賞与の結果の standardBonus.health の合計（円）。社会保険料を免除した賞与も含める。初回は 0",
    ),
  }),
  run({ insurance: settings, birthDate, ...input }) {
    const coverage = {
      ...resolveCoverage(
        input.coverage,
        birthDate,
        yearMonthOf(input.paymentDate),
        input.paymentDate,
      ),
      employment: input.coverage.employment,
    };
    const { tables, socialInsurance, employmentInsurance, withholding, ...rest } = calculateBonus(
      { ...input, coverage },
      settings,
    );
    const { rate: _, ...method } = withholding;
    return {
      result: {
        ...rest,
        coverage,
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
          standardRemuneration: z
            .strictObject({ health: yen, pension: yen })
            .describe("標準報酬月額（円）。未加入の保険は 0"),
          birthDate,
          coverage: socialCoverage,
        }),
      )
      .min(1)
      .describe("会社全体の対象者。1 人ずつ加入状況と標準報酬月額を指定する"),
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
              resolveCoverage(person.coverage, person.birthDate, premiumMonth),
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
  version: "1.2.0",
  operations: [monthly, bonus, officeInsurance, yearEnd],
  periods: REGISTERED_TABLES.map(({ id, title, effectiveFrom, effectiveTo }) => ({
    id,
    title,
    from: effectiveFrom,
    to: effectiveTo,
  })),
};
