"use client";
import { useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Sheet } from "@/components/ui/sheet";
import { Input } from "@/components/ui/form";
import { useRowStatus, SaveStatus } from "@/components/settings/inline";
import { useToast } from "@/components/ui/toast";
import { searchCustomersAction, undoMergeAction } from "../actions";
import { customerUrl, MENU_ITEM } from "../view";

export function MergeSearch({ id }: { id: string }) {
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<{ id: string; name: string }[]>();
  const { pending, track, status } = useRowStatus();
  async function search(value: string) {
    const result = await track(() => searchCustomersAction(value));
    if (result.ok) setRows(result.data.rows.filter((row) => row.id !== id));
  }
  return (
    <>
      <Button
        variant="ghost"
        className={MENU_ITEM}
        onClick={() => {
          setRows(undefined);
          setOpen(true);
        }}
      >
        ほかの顧客と統合
      </Button>
      <Sheet title="ほかの顧客と統合" open={open} onClose={() => setOpen(false)}>
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            const value = new FormData(e.currentTarget).get("q");
            if (typeof value === "string") void search(value);
          }}
        >
          <Input
            type="search"
            name="q"
            aria-label="名前・電話・メール"
            placeholder="名前・電話・メール"
            maxLength={100}
            required
          />
          <Button type="submit" disabled={pending}>
            検索
          </Button>
        </form>
        {status.state === "error" && <SaveStatus status={status} asCell={false} />}
        {rows?.length === 0 && <p>条件に合う顧客はいません</p>}
        {rows?.map((row) => (
          <Link
            key={row.id}
            className="flex min-h-11 items-center border-b border-border font-bold"
            href={customerUrl("/customers/merge", { a: id, b: row.id, source: "detail" })}
          >
            {row.name}
          </Link>
        ))}
      </Sheet>
    </>
  );
}
export function UndoMerge({ id, name }: { id: string; name: string }) {
  const [open, setOpen] = useState(false);
  const { pending, track, status } = useRowStatus();
  const toast = useToast();
  return (
    <>
      <Button size="sm" onClick={() => setOpen(true)}>
        元に戻す
      </Button>
      <ConfirmDialog
        open={open}
        title="顧客の統合を元に戻しますか"
        confirmLabel="統合を元に戻す"
        pending={pending}
        error={status.state === "error" ? status.message : null}
        onCancel={() => setOpen(false)}
        onConfirm={() => {
          void track(() => undoMergeAction(id)).then((r) => {
            if (r.ok) {
              setOpen(false);
              toast("元に戻しました");
            }
          });
        }}
      >
        「{name}」を別の顧客に戻し、統合で移した対応・予定・案件・連絡先を返します。
      </ConfirmDialog>
    </>
  );
}
