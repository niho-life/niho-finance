"use client";

import { displayDate, getTaxCategory } from "@niho-finance/ledger";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import {
  loadNihoAppSalesStatementAction,
  prepareNihoAppSalesFeeAction,
  registerNihoAppSalesStatementAction,
  saveNihoAppSalesPayoutAction,
  type SettledStatement,
} from "../actions";
import { DialogAlert, Modal } from "./modal";
import { signedAmount, type ClientStatementRow } from "./model";

type View = Extract<
  Awaited<ReturnType<typeof loadNihoAppSalesStatementAction>>,
  { ok: true }
>["data"];

function PayoutControls({ id, payout }: { id: string; payout: NonNullable<View["payout"]> }) {
  const [current, setCurrent] = useState(payout);
  const [selected, setSelected] = useState(
    () => new Set(payout.candidates.filter((row) => row.allocated).map((row) => row.id)),
  );
  const [complete, setComplete] = useState(payout.complete);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [busy, start] = useTransition();
  const router = useRouter();

  function save() {
    start(async () => {
      setError(null);
      setStatus(null);
      try {
        const result = await saveNihoAppSalesPayoutAction(id, [...selected], complete);
        if (!result.ok) setError(result.error);
        else if (result.data) {
          setCurrent(result.data);
          setStatus("精算を更新しました");
        }
      } catch {
        setError("精算の更新結果を確認できません。内訳を開き直してください");
      }
    });
  }

  function prepareFee() {
    const amount = current.amount;
    if (!amount) return;
    start(async () => {
      setError(null);
      setStatus(null);
      try {
        const result = await prepareNihoAppSalesFeeAction(id, amount);
        if (!result.ok) setError(result.error);
        else {
          setCurrent({ ...current, feePending: true });
          setStatus("手数料の明細を作成しました");
          router.refresh();
        }
      } catch {
        setError("明細の作成結果を確認できません。画面を読み込み直してください");
      }
    });
  }

  return (
    <details className="border-t border-border pt-3">
      <summary className="cursor-pointer text-[13px] font-bold">銀行振込の精算</summary>
      <div className="mt-2 space-y-2 text-[13px]">
        {current.candidates.length ? (
          <fieldset disabled={busy}>
            <legend className="text-muted">この期間の振込</legend>
            <ul className="divide-y divide-border">
              {current.candidates.map((row) => (
                <li key={row.id} className="py-2">
                  <label className="flex items-start gap-2">
                    <input
                      type="checkbox"
                      checked={selected.has(row.id)}
                      disabled={!row.valid && !selected.has(row.id)}
                      onChange={(event) => {
                        const next = new Set(selected);
                        if (event.target.checked) next.add(row.id);
                        else next.delete(row.id);
                        setSelected(next);
                      }}
                    />
                    <span className="min-w-0 flex-1">
                      {displayDate(row.date)} · {row.wallet} · {row.description}
                      {row.valid ? "" : "（振替を確認）"}
                    </span>
                    <span className="num shrink-0">{signedAmount(row.amount)}</span>
                  </label>
                </li>
              ))}
            </ul>
          </fieldset>
        ) : (
          <p className="text-muted">
            銀行の入金明細を、この精算口座からの振替として登録してください。
          </p>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-1.5">
            <input
              type="checkbox"
              checked={complete}
              disabled={busy}
              onChange={(event) => setComplete(event.target.checked)}
            />
            この期間の振込が完了
          </label>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={busy || (complete && !selected.size)}
            onClick={save}
          >
            精算を保存
          </Button>
        </div>
        {current.isProvisional ? (
          <p className="text-muted">予約サイトの利用月の額が確定すると、差額を確認できます。</p>
        ) : null}
        {current.amount ? (
          <p>
            支払手数料の候補 <span className="num font-bold">{signedAmount(current.amount)}</span>
          </p>
        ) : null}
        {current.feeChanged ? (
          <p className="text-danger">手数料に訂正があります。元の仕訳を確認してください。</p>
        ) : null}
        {current.feeEntryId ? (
          <Link href={`/entries/${current.feeEntryId}`} className="text-primary underline">
            手数料の仕訳を開く
          </Link>
        ) : null}
        {current.amount && !current.feePosted && !current.feePending ? (
          <Button
            type="button"
            size="sm"
            disabled={busy || current.salesPending}
            onClick={prepareFee}
          >
            手数料の明細を作成
          </Button>
        ) : null}
        {current.feePending ? (
          <Link href="/statements" className="text-primary underline">
            未処理の手数料を確認
          </Link>
        ) : null}
        {status ? (
          <p role="status" className="text-muted">
            {status}
          </p>
        ) : null}
        <DialogAlert messages={error ? [error] : []} />
      </div>
    </details>
  );
}

function DetailList({ details, title }: { details: View["details"]; title: string }) {
  if (!details.length) return null;
  return (
    <details>
      <summary className="cursor-pointer text-[13px] font-bold">
        {title} {details.length} 件
      </summary>
      <ul className="mt-2 divide-y divide-border text-[13px]">
        {details.map((row, index) => (
          <li key={index} className="flex items-start justify-between gap-3 py-2">
            <div className="min-w-0 break-words">
              <span className="block text-[12px] text-muted">
                {displayDate(row.date)}
                {row.categoryName ? ` · ${row.categoryName}` : ""}
              </span>
              {row.description}
              {row.documentIds.map((id, number) => (
                <Link
                  key={id}
                  href={`/documents/${id}`}
                  className="ml-2 text-primary underline"
                  target="_blank"
                >
                  証憑{row.documentIds.length > 1 ? ` ${number + 1}` : ""}
                </Link>
              ))}
            </div>
            <span className="num shrink-0">{signedAmount(row.amount)}</span>
          </li>
        ))}
      </ul>
    </details>
  );
}

export function NihoAppSalesDialog({
  row,
  onClose,
  onSaved,
}: {
  row: ClientStatementRow;
  onClose: () => void;
  onSaved: (result: SettledStatement) => void;
}) {
  const [view, setView] = useState<View | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, start] = useTransition();
  useEffect(() => {
    let cancelled = false;
    void loadNihoAppSalesStatementAction(row.id)
      .then((result) => {
        if (cancelled) return;
        if (result.ok) setView(result.data);
        else setError(result.error);
      })
      .catch(() => {
        if (!cancelled) setError("売上集計を読み込めませんでした");
      });
    return () => {
      cancelled = true;
    };
  }, [row.id]);

  function register() {
    const token = view?.token;
    if (!token) return;
    start(async () => {
      setError(null);
      try {
        const result = await registerNihoAppSalesStatementAction(row.id, token);
        if (result.ok) onSaved(result.data);
        else setError(result.error);
      } catch {
        setError("登録結果を確認できません。明細を読み込み直してください");
      }
    });
  }

  return (
    <Modal
      wide
      title={row.descriptionRaw}
      busy={busy}
      onClose={onClose}
      onSubmit={register}
      footer={
        <>
          <Button type="button" variant="secondary" disabled={busy} onClick={onClose}>
            閉じる
          </Button>
          {view?.token ? (
            <Button type="submit" variant="primary" disabled={busy}>
              {view.effect === "replace"
                ? "訂正を登録"
                : view.effect === "unchanged"
                  ? "内訳を確認済みにする"
                  : "売上を登録"}
            </Button>
          ) : null}
        </>
      }
    >
      {!view && !error ? <p role="status">内訳を読み込み中…</p> : null}
      {view ? (
        <>
          <p className="text-[13px] text-muted">仕訳日 {displayDate(view.date)}</p>
          {view.pending && !view.token ? (
            <p role="status" className="text-[13px] text-muted">
              {view.syncing
                ? "同期完了後に登録できます。"
                : "登録できる会計期間を確認してください。"}
            </p>
          ) : null}
          {view.buckets.length ? (
            <ul className="divide-y divide-border rounded-card border border-border px-3 text-[13px]">
              {view.buckets.map((bucket, index) => (
                <li key={index} className="flex justify-between gap-3 py-2">
                  <span>
                    {bucket.categoryName ?? "区分なし"} ·{" "}
                    {bucket.taxCategoryCode
                      ? (getTaxCategory(bucket.taxCategoryCode)?.name ?? "税区分未確認")
                      : "税区分未確認"}
                  </span>
                  <span className="num shrink-0">{signedAmount(bucket.amount)}</span>
                </li>
              ))}
            </ul>
          ) : null}
          <DetailList details={view.details} title="元の記録と証憑" />
          <DetailList details={view.removed} title="訂正前の記録と証憑" />
          {view.payout ? <PayoutControls id={row.id} payout={view.payout} /> : null}
        </>
      ) : null}
      <DialogAlert messages={error ? [error] : []} />
    </Modal>
  );
}
