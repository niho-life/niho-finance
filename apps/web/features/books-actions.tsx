import { documentDeal } from "@/lib/document-deals";
import {
  loadEntryFormOptions,
  loadEntryTemplates,
  loadPendingStatementDetails,
  loadRuleSuggestions,
} from "@niho-finance/db";
import type { ActionDetailsProps } from "@/app/(app)/actions/page";
import { actionHref } from "@/lib/action-center-view";
import { db } from "@/lib/data";
import type { ClientStatementRow } from "@/app/(app)/statements/_components/model";
import { ActionList } from "@/app/(app)/actions/action-list";
import { EvidenceReading } from "@/app/(app)/actions/evidence-reading";
import { RuleSuggestion } from "@/app/(app)/actions/rule-suggestion";
export async function BooksActions({
  rows,
  completeCalendarItem,
  reopenCalendarItem,
  query,
  viewer,
  books,
  today,
  filtered,
  empty,
  initialItem,
  nextPageItem,
  previousPageItem,
  thisYear,
}: ActionDetailsProps) {
  const prisma = await db();
  const page = query.page;
  const statementIds = rows.flatMap((item) =>
    item.statementId && (!item.href || item.canRecordStatement) ? [item.statementId] : [],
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
  return (
    <>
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
        deal={details.length ? await documentDeal(prisma, {}) : null}
        key={actionHref({ ...query, page })}
        rows={rows}
        completeCalendarItem={completeCalendarItem}
        reopenCalendarItem={reopenCalendarItem}
        statements={statements}
        options={
          options ? { ...options, entryTemplates: await loadEntryTemplates(prisma, options) } : null
        }
        today={today}
        thisYear={thisYear}
        initialItem={initialItem}
        query={{ ...query, page }}
        nextPageItem={nextPageItem}
        previousPageItem={previousPageItem}
        empty={empty}
      />
    </>
  );
}
