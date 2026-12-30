"use client";

import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { FormField, Input } from "@/components/ui/form";
import { MoneyInput } from "@/components/ui/money-input";
import { Sheet } from "@/components/ui/sheet";
import { useToast } from "@/components/ui/toast";
import { useFormSubmit } from "@/components/settings/inline";
import { FormError } from "@/components/settings/row-parts";
import { postInventoryAction, voidZeroInventoryAction } from "../actions";
import { ReasonAction } from "./reason-action";
import { VoidYearEndEntryButton } from "./void-year-end-entry-button";

export function InventorySheet({
  fiscalYearId,
  canPost,
  posted,
  zero,
  entries,
}: {
  fiscalYearId: string;
  canPost: boolean;
  posted: boolean;
  zero: boolean;
  entries: { id: string; no: number }[];
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const toast = useToast();
  const { onSubmit, pending, error } = useFormSubmit(
    (form) =>
      postInventoryAction(fiscalYearId, { ending: form.get("ending"), memo: form.get("memo") }),
    {
      onSuccess: () => {
        setOpen(false);
        toast("棚卸を登録しました");
      },
    },
  );
  if (posted) {
    if (zero && canPost)
      return (
        <ReasonAction
          label="取り消す"
          title="棚卸の確認を取り消します"
          confirmLabel="取り消す"
          reasonRequired
          variant="danger"
          run={(reason) => voidZeroInventoryAction(fiscalYearId, reason)}
          doneMessage={() => "棚卸の確認を取り消しました"}
        />
      );
    const first = entries[0];
    return first ? <VoidYearEndEntryButton entryId={first.id} no={first.no} inventory /> : null;
  }
  if (!canPost) return <span className="text-sm text-muted">決算整理を始めると計上できます</span>;
  return (
    <>
      <Button size="sm" onClick={() => setOpen(true)}>
        棚卸の仕訳を登録
      </Button>
      {open ? (
        <Sheet open title="棚卸" onClose={() => setOpen(false)}>
          <form onSubmit={onSubmit} className="flex flex-col gap-4">
            <FormField label="期末の商品" htmlFor={id} required>
              <MoneyInput id={id} name="ending" required />
            </FormField>
            <FormField label="棚卸表の保管場所" htmlFor={`${id}-memo`}>
              <Input id={`${id}-memo`} name="memo" maxLength={160} />
            </FormField>
            <FormError error={error} />
            <Button type="submit" disabled={pending}>
              棚卸の仕訳を登録
            </Button>
          </form>
        </Sheet>
      ) : null}
    </>
  );
}
