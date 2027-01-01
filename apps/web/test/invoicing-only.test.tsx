import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { type PrismaClient } from "@niho-finance/db";
import { CompanyStep } from "@/app/setup/company-step";
import { invoicing } from "../../../packages/db/src/features/invoicing";
import { journalExport } from "../../../packages/db/src/features/journal-export";

vi.mock("../../../packages/db/src/features", () => ({
  get features() {
    return [invoicing, journalExport];
  },
}));
vi.mock("@niho-finance/db", async (original) => ({
  ...(await original<object>()),
  getCompany: () => null,
  listFiscalYears: () => [],
}));

it("帳簿が無い構成の会社の登録では、帳簿を選ばせない", async () => {
  const html = renderToStaticMarkup(await CompanyStep({ prisma: {} as PrismaClient }));
  expect(html).toContain("インボイス登録番号");
  expect(html).not.toContain("別の会計ソフト");
});
