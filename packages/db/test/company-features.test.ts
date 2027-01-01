// Requires features: books invoicing expenses attendance payroll
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  COMPANY_FEATURES,
  enabledFeatures,
  featureRecord,
  requiredFeature,
} from "../src/company-features";

describe("使う機能の一覧", () => {
  it("会社の列は Boolean で既定が一覧と一致する", () => {
    const schema = readFileSync(new URL("../prisma/schema.prisma", import.meta.url), "utf8");
    const company = schema.match(/^model Company \{([\s\S]*?)^\}/mu)?.[1];
    expect(company).toBeDefined();
    for (const { column, initial } of COMPANY_FEATURES) {
      const line = company?.split("\n").find((row) => row.trim().split(/\s+/u)[0] === column);
      expect(line, column).toMatch(/^\s*\w+\s+Boolean\s/u);
      expect(line?.match(/@default\((true|false)\)/u)?.[1], column).toBe(String(initial));
    }
  });

  it("新しい機能の既定は切", () => {
    expect(
      COMPANY_FEATURES.filter(({ initial }) => initial)
        .map(({ key }) => key)
        .sort(),
      "新しい機能の既定は切にしてください",
    ).toEqual(["books", "expenseRequests", "invoicing", "payables", "payroll", "planning"]);
    expect(enabledFeatures(null)).toEqual(featureRecord("key", ({ initial }) => initial));
  });

  it("キーと列は重複せず、前提は一覧内で循環しない", () => {
    expect(new Set(COMPANY_FEATURES.map(({ key }) => key)).size).toBe(COMPANY_FEATURES.length);
    expect(new Set(COMPANY_FEATURES.map(({ column }) => column)).size).toBe(
      COMPANY_FEATURES.length,
    );
    for (const feature of COMPANY_FEATURES) {
      const seen = new Set<string>();
      let current = feature;
      while ("requires" in current) {
        expect(seen.has(current.key), feature.key).toBe(false);
        seen.add(current.key);
        const required = requiredFeature(current);
        expect(required, current.requires).toBeDefined();
        if (!required) break;
        current = required;
      }
    }
  });

  it("前提が切なら保存された選択を保持したまま切として読む", () => {
    const company = featureRecord("column", () => true);
    for (const feature of COMPANY_FEATURES) {
      expect(enabledFeatures(company)[feature.key]).toBe(true);
      const required = requiredFeature(feature);
      if (required) {
        expect(enabledFeatures({ ...company, [required.column]: false })[feature.key]).toBe(false);
      }
    }
  });
});
