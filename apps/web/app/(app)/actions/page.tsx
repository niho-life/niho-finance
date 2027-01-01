import {
  ACTION_CATEGORY_LABELS,
  loadEntryFormOptions,
  loadEntryTemplates,
  loadPendingStatementDetails,
  loadRuleSuggestions,
  type ActionItem,
} from "@niho-finance/db";
import { dateParts } from "@niho-finance/ledger";
import type { Metadata } from "next";
import Link from "next/link";
import { ButtonLink } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/form";
import { PageHeader } from "@/components/ui/page-header";
import { Pagination } from "@/components/ui/pagination";
import {
  actionHref,
  actionQuery,
  filterActionItems,
  selectedActionIndex,
  type ActionFilter,
} from "@/lib/action-center-view";
import { currentUser } from "@/lib/authz";
import { db } from "@/lib/data";
import { loadActions } from "@/lib/actions";
import { loadShell } from "@/lib/shell";
import { loadCompanyFeatures } from "@/lib/data";
import type { ClientStatementRow } from "../statements/_components/model";
import { ActionList } from "./action-list";
import { DepositEvidence } from "./deposit-evidence";
import { EvidenceReading } from "./evidence-reading";
import { RuleSuggestion } from "./rule-suggestion";

export const metadata: Metadata = { title: "要対応" };
const PAGE_SIZE = 50;
const CATEGORIES: readonly ActionFilter[] = [
  "all",
  "record",
  "sales",
  "payment",
  "deadline",
  "waiting",
];
const LABELS = { all: "すべて", ...ACTION_CATEGORY_LABELS, waiting: "待機中" };

export default async function ActionsPage({ searchParams }: PageProps<"/actions">) {
  const raw = await searchParams;
  const query = actionQuery(raw);
  const { today } = await loadShell();
  const [center, prisma, user] = await Promise.all([loadActions(today), db(), currentUser()]);
  const { books } = await loadCompanyFeatures();
  const viewer = user.state === "registered" && user.role === "viewer";
  const categories: readonly ActionFilter[] = viewer ? ["all", "record", "deadline"] : CATEGORIES;
  const { total, counts, waiting, items } = center;
  const filtered = filterActionItems(query.category === "waiting" ? waiting : items, query);
  const selectedIndex = selectedActionIndex(filtered, query);
  const requestedPage = selectedIndex >= 0 ? Math.floor(selectedIndex / PAGE_SIZE) + 1 : query.page;
  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const page = Math.min(pageCount, requestedPage);
  const rows = filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  const statementIds = rows.flatMap((item) =>
    item.statementId && !item.href ? [item.statementId] : [],
  );
  const [details, suggestions] = await Promise.all([
    loadPendingStatementDetails(prisma, statementIds),
    books &&
    !viewer &&
    (query.category === "all" || query.category === "record") &&
    query.source !== "document"
      ? loadRuleSuggestions(prisma, query.wallet ? { walletId: query.wallet } : {})
      : [],
  ]);
  const [suggestion] = suggestions;
  const referenced = details.flatMap(({ suggestion, candidates }) =>
    [
      suggestion?.accountId,
      suggestion?.taxCategoryCode,
      suggestion?.partnerId,
      suggestion?.segmentId,
      suggestion?.transferToWalletId,
      ...candidates.map((candidate) => candidate.walletId),
    ].flatMap((id) => (id ? [id] : [])),
  );
  const options = details.length
    ? await loadEntryFormOptions(prisma, { includeIds: referenced })
    : null;
  const statements: ClientStatementRow[] = details.map(
    ({ amount, candidates, settledAt: _settledAt, ...row }) => ({
      ...row,
      amount: String(amount),
      candidates: candidates.map((candidate) => ({
        ...candidate,
        amount: String(candidate.amount),
      })),
    }),
  );
  const chips = { all: total, ...counts, waiting: waiting.length };
  const clear = actionHref({ ...query, q: "", item: "", page: 1 });
  const narrowed = Boolean(query.source || query.wallet);
  const empty = (
    <EmptyState
      title={
        query.q || narrowed
          ? "条件に合う項目がありません"
          : query.category === "waiting"
            ? "待機中の経費はありません"
            : "要対応はありません"
      }
      action={
        query.q ? (
          <ButtonLink href={clear} size="sm">
            検索語を消す
          </ButtonLink>
        ) : narrowed ? (
          <ButtonLink href={actionHref({ category: query.category })} size="sm">
            絞り込みを外す
          </ButtonLink>
        ) : null
      }
    />
  );
  const dateLabel = dateParts(today).year;

  return (
    <>
      <PageHeader
        title="要対応"
        meta={`${total.toLocaleString("ja-JP")} 件`}
        actions={
          viewer ? undefined : (
            <>
              <DepositEvidence initialOpen={raw.upload === "1"} />
              {books ? (
                <ButtonLink href="/books?tab=statements&action=import" size="sm">
                  明細を取り込む
                </ButtonLink>
              ) : null}
            </>
          )
        }
      />
      <div className="mb-3.5 flex flex-wrap items-center justify-between gap-2.5">
        <nav aria-label="絞り込み" className="flex flex-wrap items-center gap-1.5">
          {categories
            .filter((category) => books || category !== "waiting")
            .map((category) => {
              const active = query.category === category;
              return (
                <Link
                  key={category}
                  href={actionHref({ category, q: query.q })}
                  aria-current={active ? "page" : undefined}
                  title={category === "waiting" ? "要対応の件数には含めません" : undefined}
                  className={`inline-flex min-h-8 items-center gap-1.5 rounded-full border px-3 text-[13px] font-semibold focus-visible:outline-2 focus-visible:outline-primary ${
                    active
                      ? "border-text bg-track text-text"
                      : "border-border text-muted hover:border-border-2 hover:text-text"
                  } ${category === "waiting" ? "border-dashed" : ""}`}
                >
                  {LABELS[category]}
                  <span className="num font-bold text-muted">
                    {chips[category].toLocaleString("ja-JP")}
                  </span>
                </Link>
              );
            })}
        </nav>
        <form
          action="/actions"
          method="get"
          className="flex w-full min-w-0 items-center gap-1.5 sm:w-auto"
        >
          {query.category !== "all" ? (
            <input type="hidden" name="category" value={query.category} />
          ) : null}
          {query.source ? <input type="hidden" name="source" value={query.source} /> : null}
          {query.wallet ? <input type="hidden" name="wallet" value={query.wallet} /> : null}
          <Input
            key={query.q}
            id="action-search"
            name="q"
            aria-label="摘要・取引先・金額で探す"
            placeholder="摘要・取引先・金額で探す"
            type="search"
            defaultValue={query.q}
            maxLength={200}
            className="w-full min-w-0 sm:w-56"
          />
          <button type="submit" className="sr-only focus:not-sr-only">
            検索
          </button>
        </form>
      </div>
      {narrowed ? (
        <p className="mb-3 flex flex-wrap items-center gap-2 text-[13px] text-muted">
          {query.source === "document"
            ? "証憑"
            : query.source === "statement"
              ? "明細"
              : "口座で絞り込み中"}
          <Link
            href={actionHref({ ...query, source: "", wallet: "", item: "", page: 1 })}
            className="font-bold underline underline-offset-4"
          >
            絞り込みを外す
          </Link>
        </p>
      ) : null}
      {suggestion ? (
        <RuleSuggestion
          key={suggestion.statementId}
          suggestion={suggestion}
          otherCount={suggestions.length - 1}
        />
      ) : null}
      {!viewer && query.source === "document" ? (
        <EvidenceReading
          ids={filtered.flatMap((item) => (item.documentId ? [item.documentId] : []))}
          today={today}
        />
      ) : null}
      <ActionList
        key={actionHref({ ...query, page })}
        rows={rows}
        statements={statements}
        options={
          options ? { ...options, entryTemplates: await loadEntryTemplates(prisma, options) } : null
        }
        today={today}
        thisYear={dateLabel}
        initialItem={filtered[selectedIndex]?.key ?? ""}
        query={{ ...query, page }}
        nextPageItem={filtered[page * PAGE_SIZE]?.key ?? ""}
        previousPageItem={filtered[(page - 1) * PAGE_SIZE - 1]?.key ?? ""}
        empty={empty}
      />
      {pageCount > 1 ? (
        <Pagination
          page={page}
          pageCount={pageCount}
          total={filtered.length}
          href={(target) => actionHref({ ...query, item: "", page: target })}
        />
      ) : null}
      {query.category === "waiting" && waiting.length ? (
        <Link
          className="mt-3 inline-block text-[13px] font-semibold text-muted underline underline-offset-4"
          href="/expenses/waiting"
        >
          待機中の照合・取消を開く
        </Link>
      ) : null}
      {hasStatements(rows) ? (
        <Link
          className="mt-3 ml-auto block w-fit text-[13px] font-semibold text-muted underline underline-offset-4"
          href="/actions/statements"
        >
          口座ごとにまとめて処理
        </Link>
      ) : null}
    </>
  );
}

function hasStatements(rows: readonly ActionItem[]) {
  return rows.some((item) => Boolean(item.statementId));
}
