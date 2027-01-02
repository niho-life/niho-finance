"use client";

import Link from "next/link";
import { UndoBar as SharedUndoBar } from "@/components/ui/undo-bar";
import type { SettledStatement } from "../actions";
import { ruleSuggestionHref } from "../../settings/rules/rule-values";

export function undoGroup({ entry, transactionIds }: SettledStatement) {
  const [id] = transactionIds;
  return id ? { id, ids: transactionIds, journalEntryId: entry?.id ?? null } : null;
}

export function skippedUndoMessage(count: number) {
  return `${count} 件は登録が変わったため取り消していません`;
}

export interface UndoState {
  /** A new key for every settle: the 5 seconds start again and the previous bar is replaced. */
  key: number;
  message: string;
  calendarId?: string;
  ruleSuggestionId?: string;
  /** One group per settle: the line acted on (reopened with 「登録直後の取消」) and every line settled. */
  groups: { id: string; ids: string[]; journalEntryId: string | null }[];
}

export function UndoBar({
  undo,
  onUndo,
  onExpire,
}: {
  undo: UndoState | null;
  onUndo: (undo: UndoState) => void;
  onExpire: () => void;
}) {
  return (
    <SharedUndoBar undo={undo} onUndo={onUndo} onExpire={onExpire}>
      {undo?.ruleSuggestionId ? (
        <Link
          href={ruleSuggestionHref(undo.ruleSuggestionId)}
          className="inline-flex min-h-7 shrink-0 items-center rounded-lg px-2 font-bold text-accent hover:bg-white/10"
        >
          ルールにする
        </Link>
      ) : null}
    </SharedUndoBar>
  );
}
