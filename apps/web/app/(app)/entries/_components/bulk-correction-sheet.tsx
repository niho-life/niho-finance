"use client";

import type { BulkCorrectionPreview } from "@niho-finance/db";
import { offersTaxCategory } from "@niho-finance/ledger";
import { useState, useTransition, type FormEvent } from "react";
import { Button, ButtonLink } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Sheet } from "@/components/ui/sheet";
import { useToast } from "@/components/ui/toast";
import { formatYenDisplay } from "@/lib/format";
import { correctEntriesAction, previewBulkCorrectionAction } from "../actions";
import { recordCopyHref } from "./record-copy";

export interface BulkOption {
  id: string;
  label: string;
  isActive: boolean;
  /** 税区分 only: 売上 and 仕入 cannot replace each other. */
  direction?: "sales" | "purchase" | "none";
}

export interface BulkOptions {
  account: BulkOption[];
  segment: BulkOption[];
  tag: BulkOption[];
  partner: BulkOption[];
  tax: BulkOption[];
}

const FIELD = "w-full rounded-lg border border-border bg-surface px-3 py-2";
const LABELS = {
  partner: "取引先",
  tax: "税区分",
  account: "科目",
  segment: "セグメント",
  tag: "タグ",
};
type Kind = keyof BulkOptions;

export function SelectionActions({
  ids,
  firstDate,
  copyId,
  total,
  options,
  onClear,
}: {
  ids: string[];
  /** The earliest date of the selection: a 税区分 without a rate on it is not offered. */
  firstDate: string;
  copyId: string | undefined;
  total: bigint;
  options: BulkOptions;
  onClear: () => void;
}) {
  const [open, setOpen] = useState(false);
  const toast = useToast();
  return (
    <>
      <div className="fixed inset-x-0 bottom-[calc(4rem+env(safe-area-inset-bottom))] z-30 flex flex-wrap items-center gap-2 border-y border-border bg-surface px-3 py-2 text-[13px] shadow-float md:static md:z-auto md:mb-2 md:rounded-card md:border md:shadow-none">
        <p className="mr-auto flex flex-wrap items-baseline gap-x-2">
          <strong>{ids.length.toLocaleString("ja-JP")} 件を選択中</strong>
          <span className="num text-muted">合計 {formatYenDisplay(total)} 円</span>
        </p>
        {copyId ? (
          <ButtonLink href={recordCopyHref(copyId)} size="sm" variant="ghost">
            コピーして記録
          </ButtonLink>
        ) : null}
        <Button size="sm" variant="primary" onClick={() => setOpen(true)}>
          まとめて訂正
        </Button>
        <Button size="sm" variant="ghost" onClick={onClear}>
          選択を外す
        </Button>
      </div>
      {open ? (
        <BulkCorrectionSheet
          ids={ids}
          firstDate={firstDate}
          options={options}
          onClose={() => setOpen(false)}
          onDone={(count) => {
            toast(`${count} 件を訂正しました`);
            onClear();
          }}
        />
      ) : null}
    </>
  );
}

function BulkCorrectionSheet({
  ids,
  firstDate,
  options,
  onClose,
  onDone,
}: {
  ids: string[];
  firstDate: string;
  options: BulkOptions;
  onClose: () => void;
  onDone: (count: number) => void;
}) {
  const [kind, setKind] = useState<Kind>(options.segment.length ? "segment" : "account");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [reason, setReason] = useState("");
  const [preview, setPreview] = useState<BulkCorrectionPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const fromDirection = options[kind].find((option) => option.id === from)?.direction;
  const targets = options[kind].filter(
    (option) =>
      option.isActive &&
      option.id !== from &&
      (kind !== "tax" || offersTaxCategory(option.id, firstDate)) &&
      (!fromDirection ||
        fromDirection === "none" ||
        option.direction === "none" ||
        option.direction === fromDirection),
  );
  const values = { ids, change: { kind, from, to }, reason };

  function review(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setConfirmError(null);
    startTransition(async () => {
      const result = await previewBulkCorrectionAction(values);
      if (result.ok) setPreview(result.data);
      else setError(result.error);
    });
  }

  function correct() {
    if (!preview) return;
    setConfirmError(null);
    startTransition(async () => {
      const result = await correctEntriesAction(values, preview);
      if (result.ok) onDone(result.data);
      else setConfirmError(result.error);
    });
  }

  return (
    <Sheet
      open
      title="まとめて訂正"
      description={`${ids.length} 件を選択中`}
      onClose={() => {
        if (!pending) onClose();
      }}
      footer={
        <Button type="submit" form="bulk-correction" variant="primary" disabled={pending}>
          訂正を確かめる
        </Button>
      }
    >
      <form id="bulk-correction" onSubmit={review} className="space-y-4 text-sm">
        <label className="block space-y-1">
          <span className="block font-semibold">変更する項目</span>
          <select
            className={FIELD}
            value={kind}
            onChange={(event) => {
              setKind(event.target.value as Kind);
              setFrom("");
              setTo("");
            }}
          >
            {options.segment.length ? <option value="segment">セグメント</option> : null}
            <option value="account">科目</option>
            <option value="partner">取引先</option>
            <option value="tax">税区分</option>
            <option value="tag">タグ</option>
          </select>
        </label>
        {kind === "account" || kind === "tax" ? (
          <label className="block space-y-1">
            <span className="block font-semibold">変更元の{LABELS[kind]}</span>
            <select
              className={FIELD}
              value={from}
              onChange={(event) => {
                setFrom(event.target.value);
                setTo("");
              }}
              required
            >
              <option value="">選択してください</option>
              {options[kind].map((option) => (
                <option key={option.id} value={option.id}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <label className="block space-y-1">
          <span className="block font-semibold">
            {kind === "tag" ? "加えるタグ" : `変更先の${LABELS[kind]}`}
          </span>
          <select
            className={FIELD}
            value={to}
            onChange={(event) => setTo(event.target.value)}
            required
          >
            <option value="">選択してください</option>
            {targets.map((option) => (
              <option key={option.id} value={option.id}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        <label className="block space-y-1">
          <span className="block font-semibold">訂正の理由</span>
          <textarea
            className={FIELD}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            rows={3}
            maxLength={500}
            required
          />
        </label>
        {error ? (
          <p role="alert" className="text-danger">
            {error}
          </p>
        ) : null}
      </form>
      <ConfirmDialog
        open={preview !== null}
        title={preview ? `${preview.count} 件を「${preview.destination}」で訂正` : ""}
        confirmLabel={`${preview?.count ?? ids.length} 件を訂正`}
        pending={pending}
        confirmDisabled={preview?.count === 0}
        error={confirmError}
        onConfirm={correct}
        onCancel={() => setPreview(null)}
      >
        {preview ? (
          <>
            <p>合計 {formatYenDisplay(preview.amount)} 円</p>
            {preview.excluded.map(({ reason, count }) => (
              <p key={reason}>
                対象外: {reason} {count} 件
              </p>
            ))}
            {preview.taxChanges.length > 0 ? (
              <div className="mt-2">
                <p className="font-semibold">税区分</p>
                <ul>
                  {preview.taxChanges.map(({ before, after, count }) => (
                    <li key={before}>
                      {before} → {after}（{count} 件）
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </>
        ) : null}
      </ConfirmDialog>
    </Sheet>
  );
}
