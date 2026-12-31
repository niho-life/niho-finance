import {
  loadCardReceiptDefaults,
  buildReadingProposal,
  expenseEvidenceDetails,
  getDocumentDetail,
  listRecordableEvidenceIds,
  loadReadingStates,
  type getPrismaClient,
  type ReadingState,
} from "@niho-finance/db";
import type { ReadingSummary, ReadingWaitState } from "./reading-wait";

type Db = ReturnType<typeof getPrismaClient>;

export function readingWaitState(state: ReadingState | undefined): ReadingWaitState {
  if (state === "queued" || state === "reading") return "reading";
  return state === "proposed" || state === "needs_review" || state === "saved" ? "ready" : "manual";
}

export async function isReadingPending(db: Db, id: string): Promise<boolean> {
  return readingWaitState((await loadReadingStates(db, [id])).get(id)) === "reading";
}

/** The documents of `ids` that exist and are not voided, with what may start a form (§10.5). */
export async function loadReadingSummaries(
  db: Db,
  ids: readonly string[],
): Promise<ReadingSummary[]> {
  const [cards, states, recordable] = await Promise.all([
    loadCardReceiptDefaults(db, [...ids]),
    loadReadingStates(db, ids),
    listRecordableEvidenceIds(db, ids),
  ]);
  const summaries = await Promise.all(
    ids.map(async (id): Promise<ReadingSummary | null> => {
      const detail = await getDocumentDetail(db, id);
      if (!detail || detail.status === "voided") return null;
      const draft = expenseEvidenceDetails(
        detail,
        await buildReadingProposal(db, id),
        cards.get(id),
      );
      return {
        id,
        state: readingWaitState(states.get(id)),
        date: draft.date ?? null,
        amount: draft.amount?.toString() ?? null,
        partnerName: draft.partner.kind === "none" ? null : draft.partner.name,
        recordable: recordable.includes(id),
        staged: detail.staged,
      };
    }),
  );
  return summaries.filter((summary) => summary !== null);
}
