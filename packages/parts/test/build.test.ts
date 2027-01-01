import { realpathSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { bundle } from "../scripts/bundle.mjs";
import { collectSources } from "../scripts/source-graph";
import * as reports from "../src/reports";
import { PARTS } from "../scripts/catalog";

describe("書き出し", () => {
  it.each(["process.env.VALUE", "Date.now()", "new Date()", "Math.random()", "fetch(url)"])(
    "rejects %s in bundled code",
    async (contents) => {
      await expect(
        bundle({ stdin: { contents: "export const x=" + contents }, format: "esm", bundle: true }),
      ).rejects.toThrow(/network/);
    },
  );
  it("exports calculations without downloads", () => {
    expect(reports).toHaveProperty("buildFinancialStatements");
    expect(reports).toHaveProperty("buildConsumptionTaxSummary");
    for (const name of [
      "zipFiles",
      "buildBackupFiles",
      "buildDocumentsArchive",
      "writeHandoverPackage",
      "buildHot010Zip",
      "encodeCsv",
      "buildHot010Files",
      "consumptionTaxCsv",
      "accountDetailsCsv",
      "buildBeancount",
    ])
      expect(reports).not.toHaveProperty(name);
  });
  it("excludes the archive and download tests", () => {
    const excluded = PARTS.find((row) => row.part.name === "reports")?.tests[0]?.exclude;
    for (const name of ["backup.test.ts", "handover-package.test.ts", "csv.test.ts"])
      expect(excluded).toContain(name);
  });
  it.each([
    "import x, {y} from './lib/src/index'",
    "import {} from './lib/src/index'",
    "import './lib/src/index'",
    "import {y} from './lib/src/index'",
  ])("rejects unsupported imports in %s", (statement) => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "parts-")));
    try {
      writeFileSync(
        join(root, "tsconfig.base.json"),
        JSON.stringify({ compilerOptions: { module: "ESNext", moduleResolution: "Bundler" } }),
      );
      const dir = join(root, "packages");
      mkdirSync(join(dir, "lib/src"), { recursive: true });
      writeFileSync(
        join(dir, "lib/src/index.ts"),
        (statement.includes("import {y}") || statement.startsWith("import '")
          ? "import './side'; "
          : "") + "export const y=1; export default y;",
      );
      writeFileSync(join(dir, "lib/src/side.ts"), "export {}");
      const entry = join(dir, "entry.ts");
      writeFileSync(entry, statement);
      expect(() => collectSources(dir, [entry])).toThrow(/import/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
