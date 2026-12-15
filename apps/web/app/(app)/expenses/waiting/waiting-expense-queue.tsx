"use client";

import type { ExpenseWaitListRow } from "@niho-finance/db";
import { useEffect, useState, useTransition } from "react";
import { Button, ButtonLink } from "@/components/ui/button";
import { Input } from "@/components/ui/form";
import { formatDate, formatYenDisplay } from "@/lib/format";
import {
  cancelExpenseWaitAction,
  registerExpenseWaitFromStatementAction,
  undoExpenseWaitMatchAction,
} from "./actions";

export function WaitingExpenseQueue({ rows }: { rows: readonly ExpenseWaitListRow[] }) {
  const [items, setItems] = useState(rows);
  const [undoId, setUndoId] = useState<string | null>(null);
  const [seconds, setSeconds] = useState(5);
  const [message, setMessage] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  useEffect(() => {
    if (!undoId) return;
    const deadline = Date.now() + 5_000;
    const timer = window.setInterval(() => {
      const left = Math.max(0, deadline - Date.now());
      setSeconds(Math.ceil(left / 1_000));
      if (left <= 0) setUndoId(null);
    }, 100);
    return () => window.clearInterval(timer);
  }, [undoId]);

  function match(row: ExpenseWaitListRow, statementId: string) {
    setMessage(null);
    startTransition(async () => {
      const result = await registerExpenseWaitFromStatementAction(row.id, statementId);
      if (!result.ok) {
        setMessage(result.error ?? "明細を登録できませんでした。候補を読み直してください");
        return;
      }
      setItems((current) => current.filter((item) => item.id !== row.id));
      setUndoId(row.id);
      setSeconds(5);
      setMessage(`仕訳 ${result.data.entryNo.toLocaleString("ja-JP")} で記録しました`);
    });
  }

  function cancel(row: ExpenseWaitListRow, reason: string) {
    setMessage(null);
    startTransition(async () => {
      const result = await cancelExpenseWaitAction(row.id, { reason });
      if (!result.ok) {
        setMessage(result.error ?? "待機中の経費を取り消せませんでした");
        return;
      }
      setItems((current) => current.filter((item) => item.id !== row.id));
      setMessage("待機中の経費を取り消しました");
    });
  }

  function undo() {
    if (!undoId) return;
    const id = undoId;
    startTransition(async () => {
      const result = await undoExpenseWaitMatchAction(id);
      if (!result.ok) {
        setMessage(result.error ?? "取消できませんでした。取引の状態を確認してください");
        setUndoId(null);
        return;
      }
      setUndoId(null);
      setMessage(
        `仕訳 ${result.data.reversalNo.toLocaleString("ja-JP")} を反対仕訳で取り消し、明細を未処理に戻しました`,
      );
      window.location.reload();
    });
  }

  return (
    <div className="flex max-w-4xl flex-col gap-3">
      {message ? (
        <p role="status" className="rounded-lg bg-surface-2 px-3.5 py-2.5 text-sm">
          {message}
        </p>
      ) : null}
      {undoId ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border px-3.5 py-2.5">
          <p className="text-sm">登録直後の取消はあと {seconds} 秒できます</p>
          <Button size="sm" variant="secondary" disabled={pending || seconds === 0} onClick={undo}>
            取り消す
          </Button>
        </div>
      ) : null}
      {items.map((row) => (
        <article
          key={row.id}
          id={`wait-${row.id}`}
          className="rounded-card border border-border bg-surface p-4"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <h2 className="break-words text-base font-bold">{row.description}</h2>
              <p className="mt-1 text-sm text-muted">
                {formatDate(row.spentOn)} · {row.walletName} · {row.partnerName ?? "取引先未設定"}
              </p>
              {row.documentName ? <p className="mt-1 text-sm">証憑: {row.documentName}</p> : null}
            </div>
            <p className="num shrink-0 text-lg font-bold">
              {formatYenDisplay(BigInt(row.amount))} 円
            </p>
          </div>
          {row.candidates.length ? (
            <section aria-label="一致する明細" className="mt-4 flex flex-col gap-2">
              <h3 className="text-[12px] font-bold text-muted">金額・日付・取引先が近い明細</h3>
              {row.candidates.map((candidate) => (
                <div
                  key={candidate.id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-surface-2 p-3"
                >
                  <div className="min-w-0">
                    <p className="break-words text-sm font-semibold">{candidate.description}</p>
                    <p className="mt-0.5 text-[12px] text-muted">
                      {formatDate(candidate.txnDate)} · {formatYenDisplay(BigInt(candidate.amount))}{" "}
                      円{candidate.samePartner ? " · 取引先も一致" : ""}
                    </p>
                  </div>
                  <Button size="sm" disabled={pending} onClick={() => match(row, candidate.id)}>
                    この明細で記録
                  </Button>
                </div>
              ))}
            </section>
          ) : (
            <p className="mt-4 rounded-lg bg-surface-2 px-3 py-2 text-sm text-muted">
              まだ一致する明細がありません。明細が届くと候補が表示されます。
            </p>
          )}
          <div className="mt-4">
            <ButtonLink
              href={`/record?type=expense&wait=${encodeURIComponent(row.id)}&payment=company`}
              size="sm"
              variant="secondary"
            >
              内容を編集
            </ButtonLink>
          </div>
          <details className="mt-4 border-t border-border pt-3">
            <summary className="cursor-pointer text-[13px] font-semibold text-muted">
              この経費を取り消す
            </summary>
            <CancelForm onCancel={(reason) => cancel(row, reason)} disabled={pending} />
          </details>
        </article>
      ))}
    </div>
  );
}

function CancelForm({
  onCancel,
  disabled,
}: {
  onCancel: (reason: string) => void;
  disabled: boolean;
}) {
  const [reason, setReason] = useState("");
  return (
    <form
      className="mt-3 flex flex-wrap items-end gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        onCancel(reason);
      }}
    >
      <label className="min-w-56 flex-1 text-[12px] font-semibold">
        取消理由
        <Input
          className="mt-1"
          value={reason}
          maxLength={200}
          required
          onChange={(event) => setReason(event.currentTarget.value)}
        />
      </label>
      <Button type="submit" size="sm" variant="ghost" disabled={disabled || !reason.trim()}>
        取消
      </Button>
    </form>
  );
}
