import { attendancePart } from "../src/attendance/part";
import { ledgerPart } from "../src/ledger/part";
import { payrollPart } from "../src/payroll/part";
import type { Part } from "../src/operation";
import { reportsPart } from "../src/reports/part";
import { zenginPart } from "../src/zengin/part";

export interface PartExport {
  part: Part;
  /** Test files of the calculations, relative to `packages/`. */
  tests: { dir: string; only?: readonly string[]; exclude?: readonly string[] }[];
  /** Files read by path rather than imported: rate tables and test fixtures, relative to `packages/`. */
  assets: readonly string[];
}

const own = (name: string) => ({
  dir: "parts/test",
  only: ["operation.test.ts", `${name}.test.ts`],
});

export const PARTS: readonly PartExport[] = [
  {
    part: payrollPart,
    tests: [{ dir: "payroll/test" }, own("payroll")],
    assets: ["payroll/data"],
  },
  {
    part: attendancePart,
    tests: [
      {
        dir: "payroll/test",
        only: [
          "workday.test.ts",
          "attendance-month.test.ts",
          "overtime-limit.test.ts",
          "paid-leave.test.ts",
        ],
      },
      own("attendance"),
    ],
    assets: [],
  },
  { part: ledgerPart, tests: [{ dir: "ledger/test" }, own("ledger")], assets: [] },
  {
    part: zenginPart,
    tests: [{ dir: "importers/test", only: ["zengin-transfer.test.ts"] }, own("zengin")],
    assets: ["importers/test/fixtures/zengin"],
  },
  {
    part: reportsPart,
    tests: [
      {
        dir: "reports/test",
        exclude: [
          "backup.test.ts",
          "handover-package.test.ts",
          "csv.test.ts",
          "exports.test.ts",
          "beancount.test.ts",
          "financial-statements/hot010.test.ts",
          "financial-statements/etax.test.ts",
          "financial-statements/documents.test.ts",
          "financial-statements/consumption-tax.test.ts",
        ],
      },
      own("reports"),
    ],
    assets: ["reports/test", "reports/data"],
  },
];
