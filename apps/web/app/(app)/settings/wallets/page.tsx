import { isNihoAppEnabled } from "@/lib/niho-app/enabled";
import {
  getCompany,
  listFiscalYears,
  getStripeAccountLink,
  listAccountOptions,
  listBankLinkStatuses,
  listImportableWallets,
  listSegmentOptions,
  listWallets,
  type PrismaClient,
  type WalletSettings,
} from "@niho-finance/db";
import { isFoundingYear } from "@niho-finance/ledger";
import type { Metadata } from "next";
import { DefaultWalletsPrompt } from "@/components/wallets/default-wallets-prompt";
import {
  csvImporterLabel,
  isCsvWalletKind,
  stripeImporterLabel,
} from "@/app/(app)/imports/_lib/labels";
import { PageHeader } from "@/components/ui/page-header";
import { db, loadCompanyFeatures } from "@/lib/data";
import { WalletsTable } from "./wallets-table";

export const metadata: Metadata = { title: "口座" };

/**
 * 取込形式 of each wallet (12-imports §1.5): the format of a bank / card / other wallet, whether a
 * Stripe wallet is connected, and `null` for cash and 役員立替 (entered by hand).
 */
async function importerLabels(
  prisma: PrismaClient,
  wallets: readonly WalletSettings[],
): Promise<Map<string, string | null>> {
  const importable = new Map(
    (await listImportableWallets(prisma, { includeCash: true })).map((wallet) => [
      wallet.id,
      wallet,
    ]),
  );
  const enabled = isNihoAppEnabled();
  const labels = new Map<string, string | null>();
  for (const wallet of wallets) {
    if (wallet.kind === "stripe") {
      // Inactive wallets are not importable: their connection is looked up on its own.
      const listed = importable.get(wallet.id)?.stripe;
      const connected = listed
        ? listed.connected
        : (await getStripeAccountLink(prisma, wallet.id)) !== null;
      labels.set(wallet.id, stripeImporterLabel(connected));
    } else if (importable.get(wallet.id)?.nihoApp || (wallet.kind === "cash" && enabled)) {
      labels.set(
        wallet.id,
        importable.get(wallet.id)?.nihoApp ? "NIHO アプリ接続済み" : "NIHO アプリ未接続",
      );
    } else {
      labels.set(
        wallet.id,
        isCsvWalletKind(wallet.kind) ? csvImporterLabel(wallet.importer) : null,
      );
    }
  }
  return labels;
}

/** 設定 › 口座: the list, and a sheet to add or edit (10 §4.5). */
export default async function WalletsPage({ searchParams }: PageProps<"/settings/wallets">) {
  const fromImports = (await searchParams).from === "imports";
  const prisma = await db();
  const wallets = await listWallets(prisma);
  const accounts = await listAccountOptions(prisma, { kinds: ["asset", "liability"] });
  const segments = await listSegmentOptions(prisma);
  const { segments: showSegments, books = true } = await loadCompanyFeatures();
  const company = await getCompany(prisma);
  const first = (await listFiscalYears(prisma))[0];
  const importers = books
    ? await importerLabels(prisma, wallets)
    : new Map<string, string | null>();
  // 銀行 API の接続 of bank wallets (19-bank-api §1.2): shown instead of the CSV format.
  const bankLinks = new Map(
    (books ? await listBankLinkStatuses(prisma) : []).map((link) => [link.walletId, link.status]),
  );
  return (
    <>
      <PageHeader
        title="口座"
        back={
          fromImports && books
            ? { href: "/imports", label: "明細の取込" }
            : { href: "/settings", label: "設定" }
        }
      />
      <DefaultWalletsPrompt
        wallets={wallets.map(({ kind, isActive }) => ({ kind, isActive }))}
        className="mb-4"
      />
      <WalletsTable
        books={books}
        wallets={wallets.map((wallet) => ({
          ...wallet,
          openingBalance: wallet.openingBalance === null ? null : String(wallet.openingBalance),
          importerLabel: importers.get(wallet.id) ?? null,
          bankApiStatus: wallet.kind === "bank" ? (bankLinks.get(wallet.id) ?? null) : null,
        }))}
        accounts={accounts}
        segments={segments}
        showSegments={showSegments}
        foundedOn={first?.startDate ?? company?.foundedOn ?? null}
        carried={!!first && !!company && !isFoundingYear(first, company.foundedOn)}
        fromImports={books && fromImports}
      />
    </>
  );
}
