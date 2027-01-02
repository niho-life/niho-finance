import { isNihoAppEnabled } from "@/lib/niho-app/enabled";
import {
  MAX_CSV_FILE_BYTES,
  listAccountOptions,
  listSegmentOptions,
  getCompany,
  listFiscalYears,
  listPendingStatementMail,
  roleAtLeast,
  listImportableWallets,
  listStatementSources,
  todayInJapan,
  formatStatementGap,
  type StatementCoverage,
  listImportBatches,
  type ImportableWallet,
  type ImportBatchSummary,
} from "@niho-finance/db";
import {
  isFoundingYear,
  formatMonthDay,
  WALLET_KIND_LABELS,
  type CalendarDate,
} from "@niho-finance/ledger";
import type { Metadata } from "next";
import Link from "next/link";
import { SectionTabs } from "@/components/app-shell/section-tabs";
import { buttonClass, ButtonLink } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { Table, TableHead, TableRow, Td, Th } from "@/components/ui/table";
import { db, loadCompanyFeatures } from "@/lib/data";
import { currentUser } from "@/lib/authz";
import { formatDate, formatDateTime } from "@/lib/format";
import { StatementIntake } from "./_components/statement-intake";
import { RowLink } from "./_components/row-link";
import { StatementNoneButton } from "./_components/statement-none-button";
import { SyncButton } from "./_components/sync-button";
import { firstLine, importErrorMessage, importSourceLabel } from "./_lib/format";
import {
  CSV_WALLET_KINDS,
  csvFormatOptions,
  importerLabel,
  isCsvFormatKey,
  isCsvWalletKind,
} from "./_lib/labels";

export const metadata: Metadata = { title: "明細の取込" };

const WALLET_COLUMNS = {
  columns: "minmax(0,1.2fr) minmax(0,0.9fr) minmax(0,1.7fr) 198px 54px",
  mobileColumns: "minmax(0,1fr) auto",
};

const HISTORY_COLUMNS = {
  columns: "128px minmax(0,1fr) 60px minmax(0,1.4fr) 112px minmax(0,1fr)",
  mobileColumns: "minmax(0,1fr) auto",
};

/**
 * A sync stamps `lastSyncedAt` when it starts and its batch a moment later: only a sync clearly
 * after the latest batch is one that fetched nothing new.
 */
const SYNC_AFTER_BATCH_MS = 60_000;

/**
 * 最終取込 of a wallet: its latest batch, or — for Stripe — a later sync that fetched nothing new
 * (such a sync records no batch, 12-imports §4.2).
 */
function lastImport(wallet: ImportableWallet): { at: Date; text: string; failed: boolean } | null {
  const batch = wallet.lastBatch;
  const synced = wallet.nihoApp?.lastSyncedAt ?? wallet.stripe?.lastSyncedAt ?? null;
  if (synced && (!batch || synced.getTime() - batch.executedAt.getTime() > SYNC_AFTER_BATCH_MS)) {
    return { at: synced, text: "新規 0 件", failed: false };
  }
  if (!batch) return null;
  return batch.error
    ? { at: batch.executedAt, text: "失敗", failed: true }
    : { at: batch.executedAt, text: `新規 ${batch.importedCount} 件`, failed: false };
}

function LastImport({ wallet }: { wallet: ImportableWallet }) {
  const last = lastImport(wallet);
  if (!last) return <span className="text-muted">—</span>;
  return (
    <>
      <span className="num text-muted">{formatDateTime(last.at)}</span>{" "}
      <span className={last.failed ? "font-bold text-danger" : ""}>{last.text}</span>
    </>
  );
}

type StatementSource = Awaited<ReturnType<typeof listStatementSources>>[number];

function WalletAction({
  wallet,
  source,
  today,
}: {
  wallet: ImportableWallet;
  source: StatementSource | undefined;
  today: CalendarDate;
}) {
  if (wallet.nihoApp) {
    return <SyncButton walletId={wallet.id} walletName={wallet.name} source="nihoApp" />;
  }
  if (wallet.kind === "cash") {
    return (
      <ButtonLink href={`/imports/wallets/${wallet.id}`} size="sm">
        接続する
      </ButtonLink>
    );
  }
  if (!wallet.stripe) {
    const gap = source?.coverage?.gap;
    return (
      <>
        {source?.statementUrl ? (
          <a
            href={source.statementUrl}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={`${wallet.name}の明細のページを開く（新しいタブ）`}
            className={buttonClass({ size: "sm", className: "max-md:px-2" })}
          >
            明細のページ<span aria-hidden="true">↗</span>
          </a>
        ) : gap ? (
          <ButtonLink
            href={`/imports/wallets/${wallet.id}#statement-source`}
            size="sm"
            className="max-md:px-2"
          >
            ページを登録
          </ButtonLink>
        ) : null}
        {gap && (
          <StatementNoneButton
            walletId={wallet.id}
            walletName={wallet.name}
            through={gap.to ?? today}
          />
        )}
      </>
    );
  }
  if (wallet.stripe.connected) return <SyncButton walletId={wallet.id} walletName={wallet.name} />;
  return (
    <ButtonLink href={`/imports/wallets/${wallet.id}`} size="sm">
      接続する
    </ButtonLink>
  );
}

function SettingsLink({ wallet }: { wallet: ImportableWallet }) {
  return (
    <RowLink href={`/imports/wallets/${wallet.id}`} label={`${wallet.name} の取込の設定`}>
      設定
    </RowLink>
  );
}

/** 取込の状況: what is missing, or how far the statements go (12-imports §1.6), then 最終取込. */
function ImportStatus({
  wallet,
  coverage,
  today,
}: {
  wallet: ImportableWallet;
  coverage: StatementCoverage | null | undefined;
  today: CalendarDate;
}) {
  return (
    <span className="flex flex-col">
      {coverage?.gap ? (
        <span className="font-bold text-warn">
          {formatStatementGap(coverage.gap, today)}が未取込
        </span>
      ) : coverage ? (
        <span className="num">{formatMonthDay(coverage.through)} まで</span>
      ) : null}
      <span className={coverage ? "text-[12px]" : undefined}>
        <LastImport wallet={wallet} />
      </span>
    </span>
  );
}

/**
 * PC: 名前（種類）・取込形式・取込の状況・操作・設定. Phones: 名前 and the actions on the first line,
 * 取込形式・取込の状況 and 設定 on the second.
 */
function WalletsTable({
  wallets,
  sources,
  today,
}: {
  wallets: readonly ImportableWallet[];
  sources: readonly StatementSource[];
  today: CalendarDate;
}) {
  const byWallet = new Map(sources.map((source) => [source.walletId, source]));
  return (
    <Table label="取り込める口座" minWidth={720}>
      <TableHead {...WALLET_COLUMNS}>
        <Th>名前</Th>
        <Th>取込形式</Th>
        <Th>取込の状況</Th>
        <Th />
        <Th />
      </TableHead>
      {wallets.map((wallet) => {
        const source = byWallet.get(wallet.id);
        const status = <ImportStatus wallet={wallet} coverage={source?.coverage} today={today} />;
        return (
          <TableRow key={wallet.id} {...WALLET_COLUMNS}>
            <Td className="font-bold break-words">
              {wallet.name}
              <span className="ml-2 inline-block text-[11px] font-normal text-muted md:ml-0 md:block md:text-[12px]">
                {WALLET_KIND_LABELS[wallet.kind]}
              </span>
            </Td>
            <Td sm="hide" className="truncate">
              {importerLabel(wallet)}
            </Td>
            <Td sm="hide" className="text-[13px]">
              {status}
            </Td>
            <Td className="flex justify-end gap-1">
              <WalletAction wallet={wallet} source={source} today={today} />
            </Td>
            <Td sm="hide" className="justify-end md:flex">
              <SettingsLink wallet={wallet} />
            </Td>
            <span
              role="cell"
              data-sm="full"
              className="flex min-w-0 items-center gap-2 text-[12px] text-muted md:hidden"
            >
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate">{importerLabel(wallet)}</span>
                {status}
              </span>
              <SettingsLink wallet={wallet} />
            </span>
          </TableRow>
        );
      })}
    </Table>
  );
}

/** ファイル名 (CSV) or the period fetched (Stripe). */
function batchSubject(batch: ImportBatchSummary): string {
  if (batch.source === "csv") return batch.originalName ?? "—";
  if (batch.periodFrom && batch.periodTo) {
    return batch.periodFrom === batch.periodTo
      ? formatDate(batch.periodFrom)
      : `${formatDate(batch.periodFrom)} – ${formatDate(batch.periodTo)}`;
  }
  return "—";
}

function BatchStatus({ batch }: { batch: ImportBatchSummary }) {
  if (batch.cancelledAt) return <span className="text-muted">取消済み</span>;
  if (!batch.error) return <span className="text-muted">完了</span>;
  const reason = firstLine(importErrorMessage(batch.error));
  return (
    <span className="block min-w-0 truncate" title={reason}>
      <span className="font-bold text-danger">失敗</span>
      <span className="ml-1.5 text-[12px] text-muted">{reason}</span>
    </span>
  );
}

function HistoryTable({ batches }: { batches: readonly ImportBatchSummary[] }) {
  return (
    <Table label="取込の履歴" minWidth={760}>
      <TableHead {...HISTORY_COLUMNS}>
        <Th>日時</Th>
        <Th>口座</Th>
        <Th>元</Th>
        <Th>ファイル名・期間</Th>
        <Th align="right">新規 / 重複 / 失敗</Th>
        <Th>状態</Th>
      </TableHead>
      {batches.map((batch) => {
        const counts = `${batch.importedCount} / ${batch.duplicateCount} / ${batch.failedCount}`;
        return (
          <TableRow key={batch.id} {...HISTORY_COLUMNS} className="relative hover:bg-black/[0.02]">
            <Td sm="hide" className="num text-[13px] text-muted">
              {formatDateTime(batch.executedAt)}
            </Td>
            <Td>
              <span className="num mr-2 text-[12px] text-muted md:hidden">
                {formatDateTime(batch.executedAt)}
              </span>
              <Link
                href={`/imports/${batch.id}`}
                className="font-semibold after:absolute after:inset-0 after:content-[''] focus-visible:outline-none focus-visible:after:rounded-sm focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-primary"
              >
                {batch.walletName}
              </Link>
            </Td>
            <Td sm="hide" className="text-muted">
              {importSourceLabel(batch)}
            </Td>
            <Td sm="hide" className="truncate text-[13px]">
              <span title={batchSubject(batch)}>{batchSubject(batch)}</span>
            </Td>
            <Td sm="hide" align="right">
              {counts}
            </Td>
            <Td className="text-[13px]">
              <BatchStatus batch={batch} />
            </Td>
            <span
              role="cell"
              data-sm="full"
              className="num min-w-0 truncate text-[12px] text-muted md:hidden"
            >
              {importSourceLabel(batch)} · {batchSubject(batch)} · 新規 {batch.importedCount}・重複{" "}
              {batch.duplicateCount}・失敗 {batch.failedCount}
            </span>
          </TableRow>
        );
      })}
    </Table>
  );
}

/** 明細の取込 (12-imports §1.1): the importable wallets and the latest 20 imports. */
export default async function ImportsPage({ searchParams }: Partial<PageProps<"/imports">> = {}) {
  const prisma = await db();
  const { document } = (await searchParams) ?? {};
  const user = typeof document === "string" && document ? await currentUser() : null;
  const initial =
    user &&
    user.state !== "unregistered" &&
    roleAtLeast(user.role, "accountant") &&
    typeof document === "string"
      ? await prisma.document.findFirst({
          where: { id: { in: await listPendingStatementMail(prisma, document) } },
          select: {
            id: true,
            originalName: true,
            emailAttachments: {
              orderBy: { emailId: "asc" },
              take: 1,
              select: { emailId: true, email: { select: { sender: true } } },
            },
          },
        })
      : null;
  const enabled = isNihoAppEnabled();
  const today = todayInJapan();
  const [importable, sources] = await Promise.all([
    listImportableWallets(prisma, { includeCash: true }),
    listStatementSources(prisma, today),
  ]);
  const wallets = importable.filter(
    (wallet) => enabled || wallet.kind !== "cash" || wallet.nihoApp,
  );
  const takesFiles = wallets.some((wallet) => isCsvWalletKind(wallet.kind));
  const batches = await listImportBatches(prisma, { limit: 20 });
  const [accounts, segments, company, years, features] = await Promise.all([
    listAccountOptions(prisma, { kinds: ["asset", "liability"] }),
    listSegmentOptions(prisma),
    getCompany(prisma),
    listFiscalYears(prisma),
    loadCompanyFeatures(),
  ]);
  const first = years[0];

  return (
    <>
      <SectionTabs section="books" current="statements" />
      <PageHeader
        title="明細の取込"
        actions={
          <Link
            href="/settings/wallets"
            className="inline-flex min-h-8 items-center gap-1 rounded-lg px-2 text-[13px] font-bold text-muted hover:bg-black/5 hover:text-text"
          >
            口座の設定
            <span aria-hidden="true">›</span>
          </Link>
        }
      />
      {/* 現金 and Stripe take no file: a company with only those still has its bank to register. */}
      {!takesFiles && (
        <div className="mb-8">
          <EmptyState
            title="銀行・カードの口座がありません"
            action={
              <ButtonLink href="/settings/wallets?from=imports" size="sm">
                口座を登録
              </ButtonLink>
            }
          />
        </div>
      )}
      {(initial || takesFiles) && (
        <StatementIntake
          initial={
            initial?.emailAttachments[0] && {
              id: initial.id,
              name: initial.originalName,
              mail: {
                id: initial.emailAttachments[0].emailId,
                sender: initial.emailAttachments[0].email.sender,
              },
            }
          }
          maxBytes={MAX_CSV_FILE_BYTES}
          formats={csvFormatOptions()}
          walletOptions={{
            allowedKinds: CSV_WALLET_KINDS,
            accounts,
            segments,
            books: features.books,
            showSegments: features.segments,
            foundedOn: first?.startDate ?? company?.foundedOn ?? null,
            carried: !!first && !!company && !isFoundingYear(first, company.foundedOn),
          }}
          wallets={wallets
            .filter((wallet) => isCsvWalletKind(wallet.kind))
            .map((wallet) => ({
              id: wallet.id,
              name: wallet.name,
              kind: wallet.kind,
              kindLabel: WALLET_KIND_LABELS[wallet.kind],
              importer: isCsvFormatKey(wallet.importer) ? wallet.importer : null,
              config: wallet.importerConfig,
            }))}
        />
      )}
      {wallets.length > 0 && (
        <section aria-labelledby="imports-wallets" className="mb-8">
          <h2 id="imports-wallets" className="mb-2 text-[15px] font-extrabold">
            口座
          </h2>
          <WalletsTable wallets={wallets} sources={sources} today={today} />
        </section>
      )}
      <section aria-labelledby="imports-history">
        <h2 id="imports-history" className="mb-2 text-[15px] font-extrabold">
          取込の履歴
        </h2>
        {batches.length > 0 ? (
          <HistoryTable batches={batches} />
        ) : (
          <EmptyState title="まだ取込がありません" />
        )}
      </section>
    </>
  );
}
