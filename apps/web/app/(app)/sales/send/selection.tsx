"use client";

import { formatAmountDisplay } from "@/lib/format";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition, type ReactNode } from "react";
import { Button, ButtonLink, buttonClass } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useToast } from "@/components/ui/toast";
import { SALE_SEND_LIMIT } from "@/lib/sales-query";
import { editInvoiceHref } from "../../invoices/_components/list-query";
import { consolidateSalesAction, markSalesSentAction } from "./actions";

export function SendSelection({
  list,
  unsent,
  receipt,
  children,
  combine,
  documents,
}: {
  list: string;
  documents: readonly { id: string; title: string; amount: string }[];
  unsent: boolean;
  receipt: boolean;
  combine?: Record<
    string,
    { partnerId?: string; pricesIncludeTax: boolean; eligible: boolean; orderedQuote?: boolean }
  >;
  children: ReactNode;
}) {
  const router = useRouter();
  const formRef = useRef<HTMLFormElement>(null);
  const toast = useToast();
  const [selected, setSelected] = useState<string[]>([]);
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [combineError, setCombineError] = useState<string | null>(null);
  const count = selected.length;
  const chosenDocuments = documents.filter(({ id }) => selected.includes(id));
  const total = chosenDocuments.reduce((sum, row) => sum + BigInt(row.amount), 0n);
  const inputs = combine ? selected.map((id) => combine[id]) : [];
  const combineReason = !combine
    ? null
    : inputs.some((row) => row?.orderedQuote)
      ? "この見積書は受注になっています。受注から作ってください"
      : count < 2
        ? "書類を 2 通以上選んでください"
        : count > SALE_SEND_LIMIT
          ? "書類は 50 通まで選べます"
          : inputs.some((row) => !row?.eligible)
            ? "請求書のない発行済み書類を選んでください"
            : new Set(inputs.map((row) => row?.partnerId)).size !== 1
              ? "同じ取引先の書類を選んでください"
              : new Set(inputs.map((row) => row?.pricesIncludeTax)).size !== 1
                ? "税込・税抜の扱いをそろえてください"
                : null;
  const selection = new URLSearchParams(selected.map((id) => ["id", id]));
  if (receipt) selection.set("type", "receipt");
  const download = `/sales/pdf?${selection}`;
  selection.set("list", list);
  const review = `/sales/send?${selection}`;
  return (
    <>
      <form
        ref={formRef}
        onSubmit={(event) => event.preventDefault()}
        onChange={(event) => {
          setCombineError(null);
          setSelected(new FormData(event.currentTarget).getAll("id").map(String));
        }}
      >
        {count > 0 ? (
          <div className="mb-3 flex flex-wrap items-center gap-2 border-y border-border py-2.5">
            <span aria-live="polite" className="text-sm">
              {count} 件を選択（最大 {SALE_SEND_LIMIT} 件）
            </span>
            {unsent ? (
              <>
                {count <= SALE_SEND_LIMIT ? (
                  <ButtonLink href={review} size="sm" variant="primary">
                    メールで送る
                  </ButtonLink>
                ) : (
                  <Button size="sm" disabled>
                    メールで送る
                  </Button>
                )}
                <Button
                  size="sm"
                  disabled={count > SALE_SEND_LIMIT || pending}
                  onClick={() => {
                    setError(null);
                    setOpen(true);
                  }}
                >
                  送付済みにする
                </Button>
              </>
            ) : null}
            {combine ? (
              <>
                <Button
                  variant={unsent ? "secondary" : "primary"}
                  size="sm"
                  disabled={Boolean(combineReason) || pending}
                  onClick={() =>
                    start(async () => {
                      setCombineError(null);
                      const result = await consolidateSalesAction(selected);
                      if (!result.ok) return setCombineError(result.error);
                      const { id, difference } = result.data;
                      const diff = BigInt(difference ?? "0");
                      toast(
                        diff !== 0n
                          ? `請求書の下書きを作りました · 消費税の端数で ${formatAmountDisplay(diff < 0n ? -diff : diff)} 円の差があります`
                          : "請求書の下書きを作りました",
                      );
                      router.push(editInvoiceHref(id, list, true));
                    })
                  }
                >
                  請求書にまとめる
                </Button>
                {combineReason || combineError ? (
                  <span role="status" className="text-xs text-muted">
                    {combineReason ?? combineError}
                  </span>
                ) : null}
              </>
            ) : null}
            {count <= SALE_SEND_LIMIT ? (
              <a href={download} download className={buttonClass({ size: "sm" })}>
                PDF をまとめて保存
              </a>
            ) : (
              <Button size="sm" disabled>
                PDF をまとめて保存
              </Button>
            )}
          </div>
        ) : null}
        {children}
      </form>
      <ConfirmDialog
        open={open}
        title="送付済みにする"
        confirmLabel="送付済みにする"
        pending={pending}
        error={error}
        onCancel={() => setOpen(false)}
        onConfirm={() => {
          start(async () => {
            const result = await markSalesSentAction(selected, receipt);
            if (!result.ok) {
              setError(result.error);
              return;
            }
            const { succeeded, failed } = result.data;
            setOpen(false);
            toast(
              failed
                ? `送付済み ${succeeded} 件 · 記録できなかった書類 ${failed} 件`
                : `${succeeded} 件を送付済みにしました`,
            );
            formRef.current?.reset();
            setSelected([]);
            router.refresh();
          });
        }}
      >
        <p>
          郵送・手渡しした書類 {count} 件 · 合計 {formatAmountDisplay(total)} 円
        </p>
        <ul className="mt-2 list-disc pl-5">
          {chosenDocuments.slice(0, 5).map(({ id, title }) => (
            <li key={id}>{title}</li>
          ))}
        </ul>
      </ConfirmDialog>
    </>
  );
}
