import { describe, expect, it } from "vitest";
import { buildFreeeJournalExport, buildYayoiJournalExport } from "@niho-finance/reports";
import { BOOK, FY1 } from "../../reports/test/fixtures/book";
import { proposeExternalFiscalYear } from "../src/settings";
import type { Db } from "../src/audit";
import { createJournalExport, exportRows } from "../src/journal-export";

describe("帳簿を別のソフトに置く会社の最初の期", () => {
  it("設立したばかりなら設立日から始める", () => {
    expect(
      proposeExternalFiscalYear({ foundedOn: "2027-04-15", fiscalYearEndMonth: 12 }, "2027-05-01"),
    ).toEqual({ endDate: "2027-12-31", carryOver: undefined });
  });
  it("設立から7年後の期を設立の期から数える", () => {
    expect(
      proposeExternalFiscalYear({ foundedOn: "2020-03-01", fiscalYearEndMonth: 2 }, "2027-07-01"),
    ).toEqual({ endDate: "2028-02-29", carryOver: { no: 8, startDate: "2027-03-01" } });
  });
  it("期が替わって1か月なら前期を含める", () => {
    expect(
      proposeExternalFiscalYear({ foundedOn: "2020-06-01", fiscalYearEndMonth: 12 }, "2027-02-01"),
    ).toEqual({ endDate: "2026-12-31", carryOver: { no: 7, startDate: "2026-01-01" } });
  });
});

describe("会計ソフトへの書き出し", () => {
  it("権限検査の直後に給与が確定したら書き出しを拒否する", async () => {
    const db = {
      $queryRaw: () => [],
      company: { findFirstOrThrow: () => ({ id: "sample", booksEnabled: false }) },
      journalEntry: {
        findFirst: () => null,
        findMany: () => [{ id: "sample-payroll", sourceKind: "payroll" }],
      },
    } as unknown as Db;
    await expect(
      createJournalExport(db, "freee", { actor: "accountant@example.com" }),
    ).rejects.toThrow("給与の閲覧権限");
  });
  for (const format of ["freee", "yayoi"] as const) {
    const convert = format === "freee" ? buildFreeeJournalExport : buildYayoiJournalExport;
    const range = { from: FY1.startDate, to: FY1.endDate };
    const ids = new Set(
      BOOK.entries
        .filter((entry) => entry.entryDate >= range.from && entry.entryDate <= range.to)
        .map((entry) => entry.id),
    );
    it(format + " の明細と警告が既存の変換と一致する", () => {
      const original = convert(BOOK, range);
      expect(exportRows(BOOK, ids, format, new Map())).toEqual(original);
      const account = BOOK.entries.find((entry) => ids.has(entry.id))!.lines[0]!.accountId;
      const renamed = {
        ...BOOK,
        accounts: BOOK.accounts.map((row) =>
          row.id === account ? { ...row, name: "架空科目" } : row,
        ),
      };
      expect(exportRows(BOOK, ids, format, new Map([[account, "架空科目"]]))).toEqual(
        convert(renamed, range),
      );
      expect(exportRows(BOOK, ids, format, new Map([[account, ""]]))).toEqual(original);
    });
    it(format + " の反対仕訳だけを選んでも元仕訳を参照する", () => {
      const reversal = BOOK.entries.find((row) => row.reversalOfId)!;
      const selected = new Set([reversal.id]);
      const rows = exportRows(BOOK, selected, format, new Map());
      expect(rows).toEqual(
        convert(BOOK, { from: reversal.entryDate, to: reversal.entryDate }, selected),
      );
      expect(rows.rows.length).toBeGreaterThan(format === "freee" ? 1 : 0);
    });
  }
});
