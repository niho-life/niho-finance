import type * as Db from "@niho-finance/db";
import { describe, expect, it, vi } from "vitest";
import { createItems } from "@/components/app-shell/create-menu";
import { booksPath } from "@/lib/books-paths";
import { booksJob } from "@/lib/books-jobs";
import { featureEntrances, entranceUrls } from "../scripts/feature-entrances";
import { itemsInUse, NAV_ITEMS, MORE_GROUPS } from "@/components/app-shell/nav-items";
import { exportReminder } from "../../../packages/db/src/features/books";
import { CALENDAR_RULES } from "../../../packages/db/src/calendar";
import { calendarVisible, PAYROLL_FILING_KEYS } from "../../../packages/db/src/calendar-visibility";
import { requireBooks } from "@/lib/books-guard";
import { postSupplierOrderPayableAction } from "@/app/(app)/expenses/_components/supplier-document-actions";
import {
  connectBankAction,
  chooseBankAccountAction,
  syncBankWalletAction,
  disconnectBankAction,
} from "@/app/(app)/settings/wallets/[walletId]/bank/actions";

vi.mock("@/lib/authz", () => ({ authorizeAction: () => null }));

const company = vi.hoisted(() => ({ booksEnabled: false, payrollEnabled: true }));
vi.mock("@niho-finance/db", async (importOriginal) => ({
  ...(await importOriginal<typeof Db>()),
  getPrismaClient: () => ({ company: { findFirst: () => company } }),
}));
describe("帳簿を使わない会社の入口", () => {
  it("画面・操作・ダウンロードを同じ経路で制限する", async () => {
    const path = (href: string) => booksPath(new URL(href, "https://example.invalid"));
    for (const href of [
      ...entranceUrls(featureEntrances.books),
      ...(featureEntrances.books.createMenu ?? []),
    ])
      expect(path(href), href).toBe(true);
    for (const href of [
      "/entries/new",
      "/reports/export",
      "/settings/export/download",
      "/closing/assets/export",
      "/settings/wallets/example/bank",
      "/books/transactions/example",
      "/search?kind=entry",
      "/record?type=expense",
      "/sales?tab=statements",
      "/api/bank/gmo-aozora/authorize",
    ])
      expect(path(href), href).toBe(true);
    for (const href of [
      "/books?tab=evidence",
      "/books/evidence/example",
      "/invoices/new",
      "/expenses",
      "/payroll",
      "/settings/features",
      "/settings/users",
      "/export",
      "/export/download",
      "/settings/export",
      "/settings/export/download?kind=documents",
      "/settings/export/download?kind=backup",
    ])
      expect(path(href), href).toBe(false);
    await expect(requireBooks()).rejects.toThrow();
  });
  it("発注書の支払予定と銀行連携の操作を拒否する", async () => {
    await expect(
      postSupplierOrderPayableAction("sample", "sample", {} as Db.SimpleEntryFormInput),
    ).rejects.toThrow("NEXT_HTTP_ERROR_FALLBACK");
    for (const action of [
      connectBankAction,
      chooseBankAccountAction,
      syncBankWalletAction,
      disconnectBankAction,
    ])
      await expect(action("sample")).rejects.toThrow("NEXT_HTTP_ERROR_FALLBACK");
  });
  it("作成メニューから仕訳入力を除く", () => {
    for (const variant of ["sidebar", "tab"] as const) {
      const links = createItems(variant, false).flatMap((item) =>
        item.kind === "link" ? [item.href] : [],
      );
      expect(links.some((href) => booksPath(new URL(href, "https://example.invalid")))).toBe(false);
    }
  });
  it("帳簿の代わりに書き出しを表示する", () => {
    const features = { books: false, invoicing: true, payroll: true, attendance: true };
    const nav = itemsInUse(NAV_ITEMS, features).map((item) => item.href);
    expect(nav).toContain("/export");
    expect(nav.slice(-2)).toEqual(["/books?tab=evidence", "/export"]);
    expect(nav).not.toContain("/books");
    expect(nav).not.toContain("/closing");
    expect(itemsInUse(MORE_GROUPS, features).map((item) => item.key)).not.toContain("closing");
  });
  it("月が変わったときだけ未渡しを一行にまとめる", async () => {
    const findFirst = vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce({ id: "example" });
    const db = { journalEntry: { findFirst, count: () => 3 } } as unknown as Db.Db;
    expect(await exportReminder(db, "2027-01-31")).toEqual([]);
    const reminder = await exportReminder(db, "2027-02-01");
    expect(reminder).toHaveLength(1);
    expect(reminder[0]?.title).toBe("渡していない仕訳が 3 件あります");
    expect(findFirst).toHaveBeenCalledWith({
      where: {
        exports: { none: { cancelledAt: null } },
        createdAt: { lt: new Date("2027-01-31T15:00:00Z") },
      },
      select: { id: true },
    });
  });
  it("帳簿のジョブと決算期限を除く", async () => {
    expect(featureEntrances.books.jobs?.every(booksJob)).toBe(true);
    expect(booksJob("backup")).toBe(false);
    expect(booksJob("invoice-pdfs")).toBe(false);
    expect(booksJob("document-mail")).toBe(false);
    const db = { company: { findFirst: () => company } } as unknown as Parameters<
      typeof calendarVisible
    >[0];
    expect(JSON.stringify(await calendarVisible(db))).toContain('"fiscalYearId":null');
  });
  it("給与を使う会社にだけ、給与に関わる届出の期限を残す", async () => {
    const keys = CALENDAR_RULES.map((rule) => rule.key);
    expect(PAYROLL_FILING_KEYS.filter((key) => !keys.includes(key))).toEqual([]);
    const visible = async (payrollEnabled: boolean) =>
      JSON.stringify(
        await calendarVisible({
          company: { findFirst: () => ({ booksEnabled: false, payrollEnabled }) },
        } as unknown as Parameters<typeof calendarVisible>[0]),
      );
    expect(await visible(true)).toContain("annual.withholding-special-jul");
    expect(await visible(true)).not.toContain("annual.tax-return");
    expect(await visible(false)).not.toContain("annual.withholding-special-jul");
  });
});
