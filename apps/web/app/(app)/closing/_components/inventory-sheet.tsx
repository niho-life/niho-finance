"use client";

import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { FormField, Input } from "@/components/ui/form";
import { MoneyInput } from "@/components/ui/money-input";
import { Sheet } from "@/components/ui/sheet";
import { useToast } from "@/components/ui/toast";
import { useFormSubmit } from "@/components/settings/inline";
import { FormError } from "@/components/settings/row-parts";
import {
  postMonthlyInventoryAction,
  voidMonthlyAdjustmentAction,
  postInventoryAction,
  voidZeroInventoryAction,
} from "../actions";
import { ReasonAction } from "./reason-action";
import { VoidYearEndEntryButton } from "./void-year-end-entry-button";

export function InventorySheet({
  fiscalYearId,
  month,
  canPost,
  posted,
  zero,
  entries,
  opening,
  endDate,
}: {
  fiscalYearId: string;
  month?: string;
  /** 期首の商品, formatted. */
  opening: string;
  /** Formatted. */
  endDate: string;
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
      month
        ? postMonthlyInventoryAction(month, form.get("ending"))
        : postInventoryAction(fiscalYearId, { ending: form.get("ending"), memo: form.get("memo") }),
    {
      onSuccess: () => {
        setOpen(false);
        toast("棚卸を登録しました");
      },
    },
  );
  if (posted) {
    if (month)
      return canPost ? (
        <ReasonAction
          triggerClassName="max-md:min-h-11"
          label="取り消す"
          title="月末の棚卸を取り消します"
          confirmLabel="取り消す"
          reasonRequired
          variant="danger"
          run={(reason) => voidMonthlyAdjustmentAction(month, "inventory", reason)}
          doneMessage={() => "棚卸を取り消しました"}
        />
      ) : null;
    if (zero && canPost)
      return (
        <ReasonAction
          triggerClassName="max-md:min-h-11"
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
      <Button size="sm" className="max-md:min-h-11" onClick={() => setOpen(true)}>
        棚卸の仕訳を登録
      </Button>
      {open ? (
        <Sheet
          open
          title="棚卸"
          description={month ? endDate : `期末日 ${endDate} 付の決算整理仕訳`}
          onClose={() => setOpen(false)}
          footer={
            <>
              <Button variant="ghost" onClick={() => setOpen(false)}>
                キャンセル
              </Button>
              <Button
                className="max-md:min-h-11"
                type="submit"
                form={`${id}-form`}
                variant="primary"
                disabled={pending}
              >
                {pending ? "登録中…" : "棚卸の仕訳を登録"}
              </Button>
            </>
          }
        >
          <form id={`${id}-form`} onSubmit={onSubmit} className="flex flex-col gap-4">
            <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-1 text-[14px]">
              <dt className="text-muted">期首の商品（円）</dt>
              <dd className="num text-right">{opening}</dd>
            </dl>
            <FormField
              label={month ? "月末の商品（円）" : "期末の商品（円）"}
              htmlFor={id}
              required
            >
              <MoneyInput id={id} name="ending" required />
            </FormField>
            {!month && (
              <FormField label="棚卸表の保管場所" htmlFor={`${id}-memo`}>
                <Input id={`${id}-memo`} name="memo" maxLength={160} />
              </FormField>
            )}
            <FormError error={error} />
          </form>
        </Sheet>
      ) : null}
    </>
  );
}
