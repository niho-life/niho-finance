import type * as FinanceDb from "@niho-finance/db";
import { companyInputSchema, listImportableWallets, listStatementSources } from "@niho-finance/db";
import type * as Navigation from "next/navigation";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { CompanyForm } from "@/components/settings/company-form";
import { toCompanyFormValues } from "@/lib/form-values";
import { NihoAppEnabled } from "@/lib/niho-app/visibility";
import { isNihoAppEnabled } from "@/lib/niho-app/enabled";
import WalletsPage from "../app/(app)/settings/wallets/page";
import ImportsPage from "../app/(app)/imports/page";
import WalletImportSettingsPage from "../app/(app)/imports/wallets/[walletId]/page";
import { RuleSheet } from "../app/(app)/settings/rules/rule-sheet";
import { emptyRuleValues } from "../app/(app)/settings/rules/rule-values";

const cash = { id: "cash", kind: "cash", name: "現金口座", isActive: true, openingBalance: null };
const linked = {
  ...cash,
  id: "linked",
  name: "接続口座",
  nihoApp: { lastSyncedAt: null, method: "cash" },
};
vi.mock("@niho-finance/db", async (importOriginal) => ({
  ...(await importOriginal<typeof FinanceDb>()),
  loadRootEnv: vi.fn(),
  listWallets: () => [cash, linked],
  listImportableWallets: vi.fn(() => [cash, linked]),
  listImportBatches: () => [],
  listStatementSources: vi.fn(() => []),
  todayInJapan: () => "2027-02-10",
  listAccountOptions: () => [],
  listSegmentOptions: () => [],
  listBankLinkStatuses: () => [],
  listFiscalYears: () => [],
  getCompany: () => null,
}));
vi.mock("@/lib/data", () => ({ db: () => ({}), loadCompanyFeatures: () => ({ segments: false }) }));
vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof Navigation>()),
  useRouter: () => ({ refresh: vi.fn() }),
}));
vi.mock("@/components/ui/toast", () => ({ useToast: () => vi.fn() }));
vi.mock("@/components/app-shell/section-tabs", () => ({ SectionTabs: () => null }));
vi.mock("@/components/wallets/default-wallets-prompt", () => ({
  DefaultWalletsPrompt: () => null,
}));
vi.mock("../app/(app)/settings/wallets/wallets-table", () => ({
  WalletsTable: ({ wallets }: { wallets: { importerLabel: string | null }[] }) => (
    <>{wallets.map((w) => w.importerLabel)}</>
  ),
}));
vi.mock("../app/(app)/settings/rules/actions", () => ({}));
vi.mock("../app/(app)/imports/actions", () => ({}));
vi.mock("../app/(app)/imports/statement-actions", () => ({}));
vi.mock("../app/(app)/imports/_components/sync-button", () => ({ SyncButton: () => null }));
vi.mock("../app/(app)/imports/wallets/[walletId]/niho-app-link-form", () => ({
  NihoAppLinkForm: () => null,
}));
vi.mock("../app/(app)/imports/wallets/[walletId]/stripe-forms", () => ({}));
vi.mock("../app/(app)/imports/wallets/[walletId]/importer-form", () => ({}));

afterEach(() => vi.unstubAllEnvs());

it("会社の決算月は未選択で始まり、空欄では保存できない", () => {
  const initial = toCompanyFormValues(null);
  const html = renderToStaticMarkup(
    <CompanyForm
      action={vi.fn()}
      locked={false}
      initial={initial}
      chooseBooks
      buildingName="架空ビル"
      submitLabel="保存"
      showRegisteredOn={false}
    />,
  );
  expect(html).toContain("帳簿の付け方");
  expect(html).toContain('value="niho">このアプリで付ける');
  expect(html).toContain('value="external">別の会計ソフトに仕訳を渡す');
  expect(html).toContain('name="buildingName"');
  expect(html).toContain('value="架空ビル"');
  expect(html).toContain('value="" selected="">選んでください');
  const input = { ...initial, name: "架空商会", foundedOn: "2026-04-01" };
  expect(companyInputSchema.safeParse(input).success).toBe(false);
  expect(companyInputSchema.safeParse({ ...input, fiscalYearEndMonth: "3" }).success).toBe(true);
});

it("未取込の期間と明細のページを口座の行に表示する", async () => {
  const wallet = {
    id: "test",
    name: "テスト銀行",
    kind: "bank" as const,
    importer: null,
    importerConfig: null,
    stripe: null,
    lastBatch: null,
  };
  const statementUrl = "https://bank.example/statements";
  const coverage = {
    walletId: wallet.id,
    walletName: wallet.name,
    kind: wallet.kind,
    through: "2026-12-31" as const,
    statementUrl,
    gap: { from: "2027-01-01" as const, to: "2027-01-31" as const },
  };
  vi.mocked(listImportableWallets).mockResolvedValueOnce([wallet]);
  vi.mocked(listStatementSources).mockResolvedValueOnce([
    { walletId: wallet.id, statementUrl, coverage },
  ]);
  const html = renderToStaticMarkup(await ImportsPage());
  expect(html).toContain('href="https://bank.example/statements"');
  expect(html).toContain('target="_blank" rel="noopener noreferrer"');
  expect(html).toContain('aria-label="テスト銀行の明細のページを開く（新しいタブ）"');
  expect(html).toContain('aria-hidden="true">↗');
  expect(html).toContain("1/1〜1/31が未取込");
  expect(html).not.toContain("12/31 まで");
  expect(html).toContain("取引なし");
  expect(html).not.toContain("/imports/csv?wallet=test");
});

it.each([false, true])("接続設定 %s で現金口座と区分キーを表示する", async (enabled) => {
  vi.stubEnv("NIHO_FINANCE_NIHO_APP_API_ORIGIN", "https://example.test");
  vi.stubEnv("NIHO_FINANCE_NIHO_APP_AUDIENCE", enabled ? "example" : "");
  expect(isNihoAppEnabled()).toBe(enabled);
  const wallets = renderToStaticMarkup(
    await WalletsPage({ searchParams: Promise.resolve({}), params: Promise.resolve({}) }),
  );
  expect(wallets.includes("NIHO アプリ未接続")).toBe(enabled);
  expect(wallets).toContain("NIHO アプリ接続済み");
  const imports = renderToStaticMarkup(await ImportsPage());
  expect(imports.includes(cash.name)).toBe(enabled);
  expect(imports).toContain(linked.name);
  const settings = async (walletId: string) =>
    renderToStaticMarkup(
      await WalletImportSettingsPage({
        params: Promise.resolve({ walletId }),
        searchParams: Promise.resolve({}),
      }),
    );
  expect((await settings(cash.id)).includes("NIHO アプリの接続")).toBe(enabled);
  expect(await settings(linked.id)).toContain("NIHO アプリの接続");
  const rule = (nihoAppCategory: string) =>
    renderToStaticMarkup(
      <NihoAppEnabled.Provider value={isNihoAppEnabled()}>
        <RuleSheet
          initial={emptyRuleValues()}
          rule={
            nihoAppCategory
              ? {
                  id: "rule",
                  displayName: "区分",
                  walletName: null,
                  matchSummary: "",
                  actionSummary: "",
                  autoPost: false,
                  priority: 1,
                  hitCount: 0,
                  lastHitAt: null,
                  isActive: true,
                  valid: true,
                  values: { ...emptyRuleValues(), nihoAppCategory },
                }
              : null
          }
          options={{ accounts: [], taxCategories: [], partners: [], segments: [], wallets: [] }}
          showSegments={false}
          onClose={vi.fn()}
        />
      </NihoAppEnabled.Provider>,
    );
  expect(rule("").includes("NIHO アプリの区分キー")).toBe(enabled);
  expect(rule("例")).toContain("NIHO アプリの区分キー");
});
