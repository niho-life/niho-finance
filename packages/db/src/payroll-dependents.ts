import {
  dependentDeductions,
  findYearEndTable,
  PayrollTableMissingError,
  type YearEndDeclaration,
  type YearEndDependent,
  type YearEndTable,
} from "@niho-finance/payroll";

export function dependentFromBirthDate(year: number, birthDate: string): YearEndDependent {
  const { birthDates } = findYearEndTable(year);
  const category = isMinor(birthDate, birthDates.age16To)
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

function isMinor(birthDate: string, age16To: string) {
  return birthDate > age16To;
}

export function onboardingDependentCount(
  year: number,
  family: { relation: string; birthDate: string }[],
) {
  // The age boundary is available even before the year's tables arrive.
  let age16To = `${year - 15}-01-01`;
  try {
    age16To = findYearEndTable(year).birthDates.age16To;
  } catch (error) {
    if (!(error instanceof PayrollTableMissingError)) throw error;
  }
  return family.filter(
    ({ relation, birthDate }) => /配偶者|妻|夫/.test(relation) || !isMinor(birthDate, age16To),
  ).length;
}

export function withholdingDependentCount(
  declaration: YearEndDeclaration,
  table: YearEndTable,
  totalIncome: bigint,
) {
  const { self, spouse, dependents, specificRelatives } = declaration;
  const disability = (kind: string) =>
    kind === "special_cohabiting" ? 2 : kind === "none" ? 0 : 1;
  const own = dependentDeductions(table, declaration, totalIncome);
  let count =
    disability(self.disability) +
    Number(own.widowOrSingleParent > 0n) +
    Number(own.workingStudent > 0n);
  for (const dependent of dependents) {
    if (dependent.category !== "minor") count++;
    count += disability(dependent.disability);
  }
  if (spouse) {
    if (spouse.totalIncome <= 950_000n && totalIncome <= 9_000_000n) count++;
    if (spouse.totalIncome <= table.dependents.incomeLimit) count += disability(spouse.disability);
  }
  return count + specificRelatives.filter(({ totalIncome }) => totalIncome <= 1_000_000n).length;
}
