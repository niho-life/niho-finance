// Requires features: deal-profit hours
import { expect, it } from "vitest";
import { openApiDocument } from "../src";
it("OpenAPIの案件・工数に給与由来の項目を出さない", () => {
  const doc = openApiDocument() as { paths: Record<string, unknown> };
  const paths = JSON.stringify(
    Object.entries(doc.paths).filter(([path]) => /^\/(deals|hours)/.test(path)),
  );
  expect(paths).toContain("deals.feeResults.replace");
  expect(paths).toContain("from 以後に確定した成果の全部を毎回送る");
  expect(paths).toContain("目印に氏名などの個人情報を入れない");
  expect(paths).toContain("原価に人件費は含みません");
  expect(paths.replaceAll("原価に人件費は含みません", "")).not.toMatch(
    /人件費|時間単価|labour|hourRate|gross|forecast|給与/,
  );
});
