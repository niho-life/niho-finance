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
