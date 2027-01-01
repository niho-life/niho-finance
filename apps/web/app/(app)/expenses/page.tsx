import { payrollVisibility } from "@/lib/authz";
import {
  fromDbDate,
  listManualOpenTrades,
  tradeOrigin,
  listOpenExpenseReports,
  listPayables,
  listPartners,
  listRecordedExpenses,
  listRecordedManualTrades,
  listRecordedPayables,
  listWallets,
  roleAtLeast,
  loadCurrentFiscalYear,
  loadExpenseOverview,
  loadTransferOptions,
  todayInJapan,
} from "@niho-finance/db";
import { addDays, type CalendarDate } from "@niho-finance/ledger";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { ButtonLink } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { Pagination } from "@/components/ui/pagination";
import { currentUser } from "@/lib/authz";
import { showProxyExpenseClaim } from "@/lib/expense-claim-action";
import { db, loadCompanyFeatures } from "@/lib/data";
import { formatAmountDisplay, walletLabel } from "@/lib/format";
import { TransferSelection } from "../payables/transfers/selection";
import { manualTradeHref } from "../_manual-trades/href";
import { features as appFeatures } from "@/features";
import { ExpenseQueueFilter } from "./_components/expense-queue-filter";
import { ExpenseQueueNav, type ExpenseQueueCounts } from "./_components/expense-queue-nav";
import { ExpenseQueueTable, type ExpenseQueueTableRow } from "./_components/expense-queue-table";
import { ClaimPayButton, UnpaidSection } from "./_components/unpaid-section";
import { PaymentsTable, VoidedClaims } from "./_components/history-sections";
import { toGroupView, toPaymentView, toVoidedView } from "./_components/views";
import {
  EXPENSE_PAYMENT_METHODS,
  expenseQueueContextQuery,
  expenseQueueFilters,
  expenseQueueUsesPeriod,
  expenseQueueHref,
  expenseQueueQuery,
  legacyExpenseQueueHref,
  unfilteredExpenseQueueHref,
  type ExpensePaymentMethod,
  type ExpenseQueueFilters,
} from "./_lib/queue";

export const metadata: Metadata = { title: "経費・支払" };

const PAGE_SIZE = 50;
const MAX_PAYMENTS = 1_000;

type DateRange = { from?: CalendarDate; to?: CalendarDate };
type RowKind = "due" | "overdue" | "claim" | "recorded";

interface QueueRow extends ExpenseQueueTableRow {
  kind: RowKind;
  partnerId: string | null;
  searchText: string;
  sortDate: CalendarDate | null;
  sortName: string;
}

function dateRange(
  period: ExpenseQueueFilters["period"],
  today: CalendarDate,
  fiscalYear: Awaited<ReturnType<typeof loadCurrentFiscalYear>>,
): DateRange {
  if (period === "all") return {};
  if (period === "month") {
    const monthStart = addDays(today, 1 - Number(today.slice(8, 10)));
    const lastDay = new Date(
      Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)), 0),
    ).getUTCDate();
    return {
      from: monthStart,
      to: `${today.slice(0, 7)}-${String(lastDay).padStart(2, "0")}` as CalendarDate,
    };
  }
  if (fiscalYear) return { from: fiscalYear.startDate, to: fiscalYear.endDate };
  const year = today.slice(0, 4);
  return { from: `${year}-01-01` as CalendarDate, to: `${year}-12-31` as CalendarDate };
}

function inRange(date: CalendarDate, range: DateRange): boolean {
  return (!range.from || date >= range.from) && (!range.to || date <= range.to);
}

function normalized(value: string): string {
  return value.normalize("NFKC").toLocaleLowerCase("ja");
}

function methodLabel(method: ExpensePaymentMethod): string {
  return EXPENSE_PAYMENT_METHODS.find((option) => option.value === method)?.label ?? method;
}

function claimGroupsInRange(
  groups: ReturnType<typeof toGroupView>[],
  range: DateRange,
  options: { query?: string; partner?: string } = {},
) {
  const query = options.query ? normalized(options.query) : "";
  return groups.flatMap((group) => {
    const claimantMatches = !query || normalized(group.claimantName).includes(query);
    const claims = group.claims.filter((claim) => {
      if (!inRange(claim.spentOn, range)) return false;
      if (options.partner && claim.partnerId !== options.partner) return false;
      if (!query || claimantMatches) return true;
      return [claim.description, claim.account, claim.partnerName ?? ""].some((item) =>
        normalized(item).includes(query),
      );
    });
    if (claims.length === 0) return [];
    return [
      {
        ...group,
        claims,
        count: claims.length,
        total: claims.reduce((total, claim) => total + BigInt(claim.amount), 0n).toString(),
      },
    ];
  });
}

function sortedRows(rows: QueueRow[]): QueueRow[] {
  const rank = (kind: RowKind) =>
    kind === "overdue" ? 0 : kind === "due" ? 1 : kind === "claim" ? 2 : 3;
  return rows.sort((a, b) => {
    const rankDiff = rank(a.kind) - rank(b.kind);
    if (rankDiff !== 0) return rankDiff;
    if (a.kind === "claim" || b.kind === "claim") {
      return a.sortName.localeCompare(b.sortName, "ja");
    }
    if (a.kind === "recorded" && b.kind === "recorded") {
      const aDate = a.sortDate ?? "0000-00-00";
      const bDate = b.sortDate ?? "0000-00-00";
      return aDate === bDate ? a.payee.localeCompare(b.payee, "ja") : aDate > bDate ? -1 : 1;
    }
    const aDate = a.sortDate ?? "9999-12-31";
    const bDate = b.sortDate ?? "9999-12-31";
    return aDate === bDate ? a.payee.localeCompare(b.payee, "ja") : aDate < bDate ? -1 : 1;
  });
}

function queueRowsForClaims(
  groups: ReturnType<typeof toGroupView>[],
  wallets: ReturnType<typeof walletOptions>,
  today: CalendarDate,
  listQuery: string,
): QueueRow[] {
  return groups.map((group) => {
    const accounts = [...new Set(group.claims.map((claim) => claim.account))];
    const latestDate = group.claims.reduce<CalendarDate>(
      (latest, claim) => (claim.spentOn > latest ? claim.spentOn : latest),
      group.claims[0]!.spentOn,
    );
    const detail = accounts.length > 1 ? `${accounts[0]} ほか` : (accounts[0] ?? "立替精算");
    const searchText = [
      group.claimantName,
      ...group.claims.flatMap((claim) => [
        claim.description,
        claim.account,
        claim.partnerName ?? "",
      ]),
    ].join(" ");
    const firstClaim = group.claims[0]!;
    const partnerIds = new Set(group.claims.map((claim) => claim.partnerId));
    return {
      id: `claim:${group.claimantId}`,
      transferRefs: group.claims.map((claim) => `claim:${claim.id}`),
      kind: "claim",
      date: latestDate,
      payee: group.claimantName,
      subtext: `立替 ${group.count} 件`,
      detail,
      paymentMethod: methodLabel("employee"),
      walletName: null,
      amount: BigInt(group.total),
      hasDocument: group.claims.every((claim) => claim.hasDocument),
      href: `/entries/${firstClaim.entry.id}?list=${encodeURIComponent(listQuery || "queue=recorded")}`,
      actionLabel: "精算を記録",
      actionKind: "primary",
      actionContent: <ClaimPayButton group={group} wallets={wallets} today={today} />,
      partnerId: partnerIds.size === 1 ? (group.claims[0]!.partnerId ?? null) : null,
      searchText,
      sortDate: null,
      sortName: group.claimantName,
      ...(listQuery
        ? { href: `/entries/${firstClaim.entry.id}?list=${encodeURIComponent(listQuery)}` }
        : {}),
    };
  });
}

function walletOptions(wallets: Awaited<ReturnType<typeof listWallets>>) {
  return wallets
    .filter((wallet) => wallet.isActive && (wallet.kind === "bank" || wallet.kind === "cash"))
    .map((wallet) => ({ id: wallet.id, name: wallet.name, label: walletLabel(wallet) }));
}

/** 経費・支払 (05 §2.4): status queues over recorded expenses, payables and employee claims. */
export default async function ExpensesPage({ searchParams }: PageProps<"/expenses">) {
  const params = await searchParams;
  const legacyHref = legacyExpenseQueueHref(params);
  if (legacyHref) redirect(legacyHref);
  const documents = appFeatures.find((feature) => feature.supplierDocuments)?.supplierDocuments;
  if (documents && (params.type === "purchase-order" || params.type === "payment-notice")) {
    return <documents.SupplierDocumentsPage type={params.type} params={params} />;
  }

  const features = await loadCompanyFeatures();
  const filters = expenseQueueFilters(params);
  if (!features.books && ["recorded", "missing-evidence"].includes(filters.queue))
    filters.queue = "due";
  const prisma = await db();
  const today = todayInJapan();
  const user = await currentUser();
  const canManageContracts = user.state !== "unregistered" && roleAtLeast(user.role, "accountant");
  const linkedEmployeeId = user.state === "unregistered" ? null : user.employeeId;
  const fiscalYear = await loadCurrentFiscalYear(prisma, today);
  const todayEpoch = Date.parse(`${today}T00:00:00.000Z`);
  const range = dateRange(filters.period, today, fiscalYear);
  const openRange = filters.queue === "all" ? range : {};
  const [
    payablesResult,
    manualTrades,
    overview,
    recorded,
    paidManualTrades,
    paidPayables,
    partners,
    rawWallets,
    contractCount,
    linkedEmployee,
  ] = await Promise.all([
    listPayables(prisma, { status: "open", view: "due" }, 1, {
      today,
      pageSize: 100_000,
    }),
    listManualOpenTrades(prisma, "payable", { limit: 100_000 }),
    loadExpenseOverview(prisma, { paymentsLimit: Math.min(filters.payments, MAX_PAYMENTS) }),
    listRecordedExpenses(prisma, { ...range, page: 1, pageSize: 100_000 }),
    listRecordedManualTrades(prisma, range),
    listRecordedPayables(prisma, range),
    listPartners(prisma),
    listWallets(prisma),
    canManageContracts ? prisma.serviceContract.count({ where: { cancelledAt: null } }) : null,
    linkedEmployeeId
      ? prisma.employee.findUnique({ where: { id: linkedEmployeeId }, select: { kind: true } })
      : Promise.resolve(null),
  ]);
  const showProxyClaimAction =
    features.expenseRequests && showProxyExpenseClaim(linkedEmployee?.kind);
  const wallets = walletOptions(rawWallets);
  const baseGroups = overview.unpaid.groups.map(toGroupView);
  const periodGroups = claimGroupsInRange(baseGroups, openRange);
  const visibleGroups = claimGroupsInRange(baseGroups, openRange, {
    query: filters.query,
    partner: filters.partner,
  });
  const partnerName = partners.find((partner) => partner.id === filters.partner)?.name ?? null;
  const listQuery = expenseQueueContextQuery(filters);

  const payableRows: QueueRow[] = payablesResult.rows.map((row) => ({
    id: `payable:${row.documentId}`,
    kind: row.overdue ? "overdue" : "due",
    overdue: row.overdue,
    date: row.dueDate ?? row.invoiceDate,
    payee: row.partnerName || "支払先なし",
    subtext: "受領した請求書",
    detail: row.title,
    paymentMethod: methodLabel("unpaid"),
    walletName: null,
    amount: row.remaining > 0n ? row.remaining : 0n,
    hasDocument: true,
    href: `/payables/${row.documentId}${listQuery ? `?list=${encodeURIComponent(listQuery)}` : ""}`,
    actionLabel: "支払を記録",
    actionKind: "primary",
    partnerId: row.partnerId,
    searchText: [row.partnerName, row.title, row.originalName ?? ""].join(" "),
    sortDate: row.dueDate,
    sortName: row.partnerName,
  }));
  const manualRows: QueueRow[] = manualTrades
    .map((row) => ({
      date: fromDbDate(row.dueDate),
      sortDate: fromDbDate(row.dueDate),
      row,
    }))
    .map(({ row, date }) => ({
      id: `manual:${row.id}`,
      kind: date < today ? "overdue" : "due",
      overdue: date < today,
      date,
      payee: row.partner.name,
      subtext: row.journalEntryId ? "手入力の未払" : "引き継ぎ",
      detail: tradeOrigin(row).title,
      paymentMethod: methodLabel("unpaid"),
      walletName: null,
      amount: row.balance,
      hasDocument: (row.journalEntry?._count.documentLinks ?? 0) > 0,
      href: manualTradeHref("payable", row.id, listQuery),
      evidenceHref: tradeOrigin(row).href,
      actionLabel: "支払を記録",
      actionKind: "primary",
      partnerId: row.partnerId,
      searchText: [row.partner.name, tradeOrigin(row).title].join(" "),
      sortDate: date,
      sortName: row.partner.name,
    }));
  const claimRows = queueRowsForClaims(visibleGroups, wallets, today, listQuery).map((row) =>
    features.books ? row : { ...row, href: "/expenses?queue=claims" },
  );
  const recordedExpenseRows: QueueRow[] = (features.books ? recorded.rows : []).map((row) => ({
    id: `recorded:${row.id}`,
    kind: "recorded",
    date: row.spentOn,
    payee: row.payee,
    subtext: row.accounts.length > 0 ? row.accounts.join("・") : undefined,
    description: row.description,
    detail: row.accounts.length > 0 ? row.accounts.join("・") : row.description,
    paymentMethod: methodLabel(row.paymentMethod),
    walletName: row.walletName,
    amount: row.amount,
    hasDocument: row.hasDocument,
    href: `/entries/${row.entryId}?list=${encodeURIComponent(listQuery || "queue=recorded")}`,
    actionLabel: "取引を確認",
    actionKind: "secondary",
    partnerId: row.partnerId,
    searchText: [row.payee, row.description, ...row.accounts].join(" "),
    sortDate: row.spentOn,
    sortName: row.payee,
  }));
  const recordedPayableRows: QueueRow[] = paidPayables.map((row) => ({
    id: `recorded-payable:${row.id}`,
    kind: "recorded",
    date: row.spentOn,
    payee: row.payee,
    subtext: row.accounts.length > 0 ? row.accounts.join("・") : undefined,
    description: row.description,
    detail: row.accounts.length > 0 ? row.accounts.join("・") : row.description,
    paymentMethod: methodLabel(row.paymentMethod),
    walletName: row.walletName,
    amount: row.amount,
    hasDocument: row.hasDocument,
    href: `/payables/${row.id}${listQuery ? `?list=${encodeURIComponent(listQuery)}` : ""}`,
    actionLabel: "取引を確認",
    actionKind: "secondary",
    partnerId: row.partnerId,
    searchText: [row.payee, row.description, ...row.accounts].join(" "),
    sortDate: row.spentOn,
    sortName: row.payee,
  }));
  const recordedManualTradeRows: QueueRow[] = paidManualTrades.map((row) => ({
    id: `recorded-manual:${row.id}`,
    kind: "recorded",
    date: row.spentOn,
    payee: row.payee,
    subtext: row.accounts.length > 0 ? row.accounts.join("・") : undefined,
    description: row.description,
    detail: row.accounts.length > 0 ? row.accounts.join("・") : row.description,
    paymentMethod: methodLabel(row.paymentMethod),
    walletName: row.walletName,
    amount: row.amount,
    hasDocument: row.hasDocument,
    href: `/entries/${row.entryId}?list=${encodeURIComponent(listQuery)}`,
    actionLabel: "取引を確認",
    actionKind: "secondary",
    partnerId: row.partnerId,
    searchText: [row.payee, row.description, ...row.accounts].join(" "),
    sortDate: row.spentOn,
    sortName: row.payee,
  }));
  const recordedRows = features.books
    ? [...recordedExpenseRows, ...recordedManualTradeRows, ...recordedPayableRows]
    : [];

  const openRows = features.books ? [...payableRows, ...manualRows] : payableRows;
  const overdueAmount = openRows.reduce((sum, row) => sum + (row.overdue ? row.amount : 0n), 0n);
  const unpaidAmount =
    openRows.reduce((sum, row) => sum + row.amount, 0n) +
    baseGroups.reduce((sum, group) => sum + BigInt(group.total), 0n);
  const periodOpenRows = openRows.filter((row) => inRange(row.date, openRange));
  const dueRows = periodOpenRows.filter((row) => row.kind === "due");
  const overdueRows = periodOpenRows.filter((row) => row.kind === "overdue");
  const allRows = [...overdueRows, ...dueRows, ...claimRows, ...recordedRows];
  const missingRows = allRows.filter((row) => !row.hasDocument);
  const missingCount =
    [...overdueRows, ...dueRows].filter((row) => !row.hasDocument).length +
    periodGroups.filter((group) => group.claims.some((claim) => !claim.hasDocument)).length +
    recordedRows.filter((row) => !row.hasDocument).length;
  const counts: ExpenseQueueCounts = {
    due: dueRows.length + periodGroups.length,
    overdue: overdueRows.length,
    claims: periodGroups.length,
    recorded: recordedRows.length,
    missingEvidence: missingCount,
    all: overdueRows.length + dueRows.length + periodGroups.length + recordedRows.length,
  };

  const queueRows =
    filters.queue === "due"
      ? [...dueRows, ...claimRows]
      : filters.queue === "overdue"
        ? overdueRows
        : filters.queue === "claims"
          ? claimRows
          : filters.queue === "recorded"
            ? recordedRows
            : filters.queue === "missing-evidence"
              ? missingRows
              : allRows;
  const visibleRows = sortedRows(
    queueRows.filter((row) => {
      if (filters.partner && row.partnerId !== filters.partner) return false;
      if (filters.method && row.kind === "claim" && filters.method !== "employee") return false;
      if (filters.method && row.kind !== "claim") {
        const option = EXPENSE_PAYMENT_METHODS.find((item) => item.label === row.paymentMethod);
        if (option?.value !== filters.method) return false;
      }
      return !filters.query || normalized(row.searchText).includes(normalized(filters.query));
    }),
  );
  const pageCount = Math.max(1, Math.ceil(visibleRows.length / PAGE_SIZE));
  const page = Math.min(filters.page, pageCount);
  const rows = visibleRows.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  const isFiltered = Boolean(
    filters.query ||
    filters.method ||
    (expenseQueueUsesPeriod(filters.queue) && filters.period !== "year") ||
    filters.partner,
  );
  const paymentLink = (payments: number) => {
    const query = expenseQueueQuery({ ...filters, payments });
    return query ? `/expenses?${query}` : "/expenses";
  };

  const empty = isFiltered ? (
    <EmptyState
      title="条件に合う経費・支払はありません"
      action={
        <ButtonLink href={unfilteredExpenseQueueHref(filters)} size="sm">
          絞り込みを外す
        </ButtonLink>
      }
    />
  ) : filters.queue === "due" ? (
    <EmptyState
      title="支払予定はありません"
      action={
        features.payables ? (
          <ButtonLink href="/payables/new" size="sm">
            受領した請求書を登録
          </ButtonLink>
        ) : undefined
      }
    />
  ) : filters.queue === "claims" ? (
    <EmptyState
      title="支払待ちの立替精算はありません"
      action={
        showProxyClaimAction ? (
          <ButtonLink href="/me/expenses/new" size="sm">
            代理で申請
          </ButtonLink>
        ) : undefined
      }
    />
  ) : filters.queue === "recorded" ? (
    <EmptyState
      title="記録済みの経費はありません"
      action={
        features.books ? (
          <ButtonLink href="/record?type=expense&from=expenses" size="sm">
            経費を記録
          </ButtonLink>
        ) : undefined
      }
    />
  ) : filters.queue === "overdue" ? (
    <EmptyState title="期日超過の支払はありません" />
  ) : filters.queue === "missing-evidence" ? (
    <EmptyState
      title="証憑のない経費・支払はありません"
      action={
        <ButtonLink href={expenseQueueHref(filters, "recorded")} size="sm">
          記録済みの経費を見る
        </ButtonLink>
      }
    />
  ) : (
    <EmptyState title="経費・支払はありません" />
  );

  const voidedClaims = overview.voided
    .map(toVoidedView)
    .filter((claim) => inRange(claim.spentOn, range))
    .filter(
      (claim) =>
        !filters.query ||
        normalized(`${claim.claimantName} ${claim.description} ${claim.account}`).includes(
          normalized(filters.query),
        ),
    );

  const transferOptions =
    canManageContracts &&
    rows.length &&
    (filters.queue === "due" || filters.queue === "overdue" || filters.queue === "claims")
      ? await loadTransferOptions(
          prisma,
          "general",
          undefined,
          rows.flatMap((row) => row.transferRefs ?? [row.id]),
          await payrollVisibility(),
        )
      : null;
  const table = rows.length ? (
    <ExpenseQueueTable
      rows={rows}
      queue={filters.queue}
      transferOptions={transferOptions ?? undefined}
      partnerSettingsAvailable={appFeatures.some((feature) => feature.DepositEvidence)}
    />
  ) : (
    empty
  );

  const pendingReports = canManageContracts
    ? (await listOpenExpenseReports(prisma)).filter((row) => row.status === "pending")
    : [];

  return (
    <>
      <PageHeader
        title="経費・支払"
        meta={features.books && fiscalYear ? `第${fiscalYear.no}期` : undefined}
        actions={
          <>
            {canManageContracts && features.payables ? (
              <ButtonLink href="/payables/new" variant="secondary" size="sm">
                支払予定を登録
              </ButtonLink>
            ) : null}
            {features.books && filters.queue !== "claims" ? (
              <ButtonLink href="/record?type=expense&from=expenses" variant="primary" size="sm">
                経費を記録
              </ButtonLink>
            ) : null}
            {showProxyClaimAction && (filters.queue === "claims" || filters.queue === "all") ? (
              <ButtonLink href="/me/expenses/new" variant="ghost" size="sm">
                代理で申請
              </ButtonLink>
            ) : null}
          </>
        }
      />

      {documents && <documents.ExpenseDocumentTabs active="payments" />}
      {pendingReports.length > 0 ? (
        <section className="mb-4 rounded-lg border border-border p-3">
          <h2 className="font-bold">承認待ち（ほかの承認者）</h2>
          <p className="text-[13px] text-muted">
            {pendingReports.length} 件 ·{" "}
            {pendingReports.reduce((sum, row) => sum + row.amount, 0n).toLocaleString("ja-JP")} 円
          </p>
          <ul className="mt-2 space-y-1 text-[13px]">
            {pendingReports.map((row) => (
              <li key={row.id}>
                <Link href={`/me/expenses/${row.id}`} className="font-bold underline">
                  {row.title}
                </Link>
                {" · "}
                {row.approver ?? "承認者"} ·{" "}
                {Math.max(
                  0,
                  Math.floor(
                    (todayEpoch -
                      Date.parse(
                        `${new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Tokyo" }).format(row.updatedAt)}T00:00:00.000Z`,
                      )) /
                      86400000,
                  ),
                )}{" "}
                日
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {typeof params.registered === "string" ? (
        <p
          role="status"
          className="mb-4 rounded-lg bg-success-soft px-3.5 py-2.5 text-[13px] text-success"
        >
          支払予定に登録しました
        </p>
      ) : null}

      <div className="min-w-0">
        <ExpenseQueueNav
          filters={filters}
          counts={counts}
          contractCount={contractCount}
          features={features}
        />
        {features.payables || features.expenseRequests || unpaidAmount > 0n ? (
          <p className="mb-3 text-sm">
            未払の合計 <strong className="num">{formatAmountDisplay(unpaidAmount)} 円</strong>
            <span className="text-muted">
              （立替を含む · 期日超過 {formatAmountDisplay(overdueAmount)} 円）
            </span>
          </p>
        ) : null}
        {features.books && (filters.queue === "due" || filters.queue === "overdue") ? (
          <Link
            href="/reports/aging?side=payable"
            className="mb-3 inline-block text-[13px] font-bold underline"
          >
            取引先ごとの残高を見る
          </Link>
        ) : null}
        <div className="min-w-0">
          <details open={isFiltered} className="mb-3 text-sm">
            <summary className="cursor-pointer text-muted">検索と絞り込み</summary>
            <div className="mt-2">
              <ExpenseQueueFilter
                filters={filters}
                partnerName={partnerName}
                showClear={isFiltered && rows.length > 0}
              />
            </div>
          </details>

          {transferOptions ? (
            <TransferSelection kind="general" options={transferOptions} selectAllInTable>
              {table}
            </TransferSelection>
          ) : (
            table
          )}
          {rows.length > 0 ? (
            <Pagination
              page={page}
              pageCount={pageCount}
              total={visibleRows.length}
              href={(nextPage) => {
                const query = expenseQueueQuery(filters, { page: nextPage });
                return query ? `/expenses?${query}` : "/expenses";
              }}
            />
          ) : null}

          {visibleGroups.length > 0 &&
          (filters.queue === "due" ||
            filters.queue === "claims" ||
            filters.queue === "all" ||
            filters.queue === "missing-evidence") ? (
            <details className="mt-5 rounded-card border border-border bg-surface px-4 py-3">
              <summary className="cursor-pointer text-[13px] font-bold">
                立替の内容・取消（{visibleGroups.reduce((total, group) => total + group.count, 0)}{" "}
                件）
              </summary>
              <div className="mt-4">
                <UnpaidSection
                  groups={visibleGroups}
                  wallets={wallets}
                  today={today}
                  showPayAction={false}
                />
              </div>
            </details>
          ) : null}

          {filters.queue === "claims" ? (
            <section className="mt-7 flex flex-col gap-3" aria-labelledby="claim-payment-history">
              <h2 id="claim-payment-history" className="text-[15px] font-extrabold">
                立替精算の支払履歴
              </h2>
              {overview.payments.rows.length > 0 ? (
                <PaymentsTable payments={overview.payments.rows.map(toPaymentView)} />
              ) : (
                <p className="text-[13px] text-muted">支払はまだありません</p>
              )}
              {overview.payments.hasMore ? (
                <Link
                  href={paymentLink(Math.min(filters.payments + 20, MAX_PAYMENTS))}
                  scroll={false}
                  className="w-fit text-[13px] font-bold text-muted underline-offset-4 hover:underline"
                >
                  さらに表示
                </Link>
              ) : null}
              <VoidedClaims claims={voidedClaims} />
            </section>
          ) : null}
        </div>
      </div>
    </>
  );
}
