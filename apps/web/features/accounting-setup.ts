import { AccountingSetup } from "@/app/setup/accounting";
import type { Feature } from "./types";
export const accountingSetup: NonNullable<Feature["setup"]> = {
  Page: AccountingSetup,
  steps: [
    { step: "fiscal_year", slug: "fiscal-year", label: "会計期間" },
    { step: "accounts", slug: "accounts", label: "勘定科目" },
    { step: "wallets", slug: "wallets", label: "口座" },
    { step: "opening", slug: "opening", label: "開始仕訳" },
  ],
};
