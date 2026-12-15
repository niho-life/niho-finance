import { describe, expect, it } from "vitest";
import {
  buildCashbook,
  buildGeneralLedger,
  buildSubsidiaryLedger,
  cashbookWallets,
  SUBSIDIARY_AXES,
} from "../src";
import { BOOK, FY1_YEAR } from "./fixtures/book";

describe("cashbook and subsidiary ledgers", () => {
  it("uses the same opening and closing balances as the selected wallet's ledger", () => {
    const wallet = cashbookWallets(BOOK).find(({ kind }) => kind === "bank")!;
    const cashbook = buildCashbook(BOOK, FY1_YEAR, wallet);
    const ledger = buildGeneralLedger(BOOK, FY1_YEAR, {
      accountId: wallet.accountId,
      subAccountId: wallet.subAccountId,
    });
    expect(cashbook).toMatchObject({
      opening: ledger.opening,
      closing: ledger.closing,
      debitTotal: ledger.debitTotal,
      creditTotal: ledger.creditTotal,
    });
    expect(cashbook.rows.map(({ balance }) => balance)).toEqual(
      ledger.rows.map(({ balance }) => balance),
    );
    expect(cashbookWallets(BOOK).every(({ kind }) => kind !== "owner" && kind !== "card")).toBe(
      true,
    );
  });

  it.each(SUBSIDIARY_AXES)("partitions the balance of each account by %s", (axis) => {
    for (const account of BOOK.accounts) {
      const target = { accountId: account.id };
      const ledger = buildGeneralLedger(BOOK, FY1_YEAR, target);
      const { rows } = buildSubsidiaryLedger(BOOK, FY1_YEAR, target, axis);
      expect(rows.reduce((sum, row) => sum + row.closing, 0n)).toBe(ledger.closing);
      expect(rows.reduce((sum, row) => sum + row.debit, 0n)).toBe(ledger.debitTotal);
      if (rows.some(({ key }) => key === "none")) expect(rows.at(-1)?.key).toBe("none");
    }
  });
});
