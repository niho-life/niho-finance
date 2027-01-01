import { AccountingSetup } from "@/app/setup/accounting";
import type { Feature } from "./types";
export const accountingSetup: NonNullable<Feature["setup"]> = {
  Page: AccountingSetup,
  steps: [
    { step: "fiscal_year", slug: "fiscal-year", label: "会計期間" },
    { step: "wallets", slug: "wallets", label: "口座" },
  ],
};
