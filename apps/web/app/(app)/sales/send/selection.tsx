"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, useTransition, type ReactNode } from "react";
import { Button, ButtonLink, buttonClass } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useToast } from "@/components/ui/toast";
import { SALE_SEND_LIMIT } from "@/lib/sales-query";
import { markSalesSentAction } from "./actions";

export function SendSelection({
  list,
  unsent,
  receipt,
  children,
}: {
  list: string;
  unsent: boolean;
  receipt: boolean;
  children: ReactNode;
}) {
  const router = useRouter();
  const formRef = useRef<HTMLFormElement>(null);
  const toast = useToast();
  const [selected, setSelected] = useState<string[]>([]);
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const count = selected.length;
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
        <p>郵送・手渡しした書類 {count} 件</p>
      </ConfirmDialog>
    </>
  );
}
