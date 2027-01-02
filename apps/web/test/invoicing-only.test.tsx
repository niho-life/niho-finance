// Requires features: invoicing journal-export
import "./support/feature-mocks";
import { renderToStaticMarkup } from "react-dom/server";
import { type PrismaClient } from "@niho-finance/db";
import { CompanyStep } from "@/app/setup/company-step";
import { expect, it, vi } from "vitest";
import { invoicing as ui } from "@/features/invoicing";
import { journalExport } from "@/features/journal-export";
import { invoicing as db } from "../../../packages/db/src/features/invoicing";
import { checkEntrances } from "./support/feature-entrances";

vi.mock("@/features", () => ({
  get features() {
    return [ui, journalExport];
  },
}));
vi.mock("../../../packages/db/src/features", () => ({
  get features() {
    return [db];
  },
}));

checkEntrances("invoicing", "売上・請求", "/sales", ["invoicing"], {
  key: "invoice:example",
  kind: "invoice",
  category: "sales",
  date: "2026-01-01",
  status: "未完了",
  title: "入金待ち",
  label: "請求書を開く",
  href: "/sales/invoices/example",
});

it("帳簿が無い構成の会社の登録では、帳簿を選ばせない", async () => {
  const html = renderToStaticMarkup(await CompanyStep({ prisma: {} as PrismaClient }));
  expect(html).toContain("インボイス登録番号");
  expect(html).not.toContain("別の会計ソフト");
});
