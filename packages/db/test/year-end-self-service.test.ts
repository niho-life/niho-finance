import { emptyYearEndDeclaration, findYearEndTable } from "@niho-finance/payroll";
import { onboardingDependentCount, withholdingDependentCount } from "../src/payroll-dependents";
import { describe, expect, it } from "vitest";
import { dependentFromBirthDate } from "../src/year-end-self-service";

describe("年末調整の家族の区分", () => {
  it("uses the tax table boundaries for people born on January 1", () => {
    expect(dependentFromBirthDate(2026, "2011-01-01")).toMatchObject({
      category: "general",
      under23: true,
    });
    expect(dependentFromBirthDate(2026, "2011-01-02")).toMatchObject({ category: "minor" });
    expect(dependentFromBirthDate(2026, "1957-01-01")).toMatchObject({ category: "elderly" });
    expect(dependentFromBirthDate(2026, "1957-01-02")).toMatchObject({
      category: "general",
      under23: false,
    });
    expect(dependentFromBirthDate(2026, "2008-01-01")).toMatchObject({ category: "specific" });
  });
});

it("uses the hire year's age boundary and counts a spouse separately", () => {
  const family = [
    { relation: "子", birthDate: "2011-01-01" },
    { relation: "子", birthDate: "2011-01-02" },
    { relation: "配偶者", birthDate: "1995-04-01" },
  ];
  expect(onboardingDependentCount(2026, family)).toBe(2);
  expect(onboardingDependentCount(2027, family)).toBe(3);
});

it("compares the withholding count including disability additions and income limits", () => {
  const declaration = emptyYearEndDeclaration();
  declaration.dependents = [
    dependentFromBirthDate(2026, "2011-01-01"),
    { ...dependentFromBirthDate(2026, "2011-01-02"), disability: "special_cohabiting" },
  ];
  declaration.spouse = { totalIncome: 950_000n, disability: "none", elderly: false };
  declaration.specificRelatives = [{ totalIncome: 1_000_000n }, { totalIncome: 1_000_001n }];
  declaration.self.workingStudent = true;
  const table = findYearEndTable(2026);
  expect(withholdingDependentCount(declaration, table, 900_000n)).toBe(5);
  expect(withholdingDependentCount(declaration, table, 9_000_001n)).toBe(4);
  const own = emptyYearEndDeclaration();
  const { personal } = table;
  own.self.workingStudent = true;
  expect(withholdingDependentCount(own, table, personal.workingStudentIncomeLimit)).toBe(1);
  expect(withholdingDependentCount(own, table, personal.workingStudentIncomeLimit + 1n)).toBe(0);
  own.self = { ...own.self, workingStudent: false, widowStatus: "single_parent" };
  expect(withholdingDependentCount(own, table, personal.singleParentIncomeLimit)).toBe(1);
  expect(withholdingDependentCount(own, table, personal.singleParentIncomeLimit + 1n)).toBe(0);
});
