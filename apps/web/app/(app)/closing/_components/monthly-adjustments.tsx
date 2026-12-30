"use client";

import type { loadMonthlyAdjustments } from "@niho-finance/db";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useToast } from "@/components/ui/toast";
import { formatDate, formatYenDisplay } from "@/lib/format";
import { postMonthlyDepreciationAction, voidMonthlyAdjustmentAction } from "../actions";
import { InventorySheet } from "./inventory-sheet";
import { ReasonAction } from "./reason-action";

type Adjustments = NonNullable<Awaited<ReturnType<typeof loadMonthlyAdjustments>>>;

function RegisterDepreciation({
  month,
  rows,
}: {
  month: string;
  rows: Adjustments["depreciation"]["rows"];
}) {
  const router = useRouter();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function register() {
    startTransition(async () => {
      const result = await postMonthlyDepreciationAction(
        month,
        rows.map(({ assetId, amount }) => ({ assetId, amount })),
      );
      if (!result.ok) return setError(result.error);
      setOpen(false);
      toast("減価償却を登録しました");
      router.refresh();
    });
  }

  return (
    <>
      <Button
        size="sm"
        onClick={() => {
          setError(null);
          setOpen(true);
        }}
      >
        {rows.length} 件を登録
      </Button>
      <ConfirmDialog
        open={open}
        title="減価償却"
        confirmLabel="登録"
        onCancel={() => setOpen(false)}
        onConfirm={register}
        pending={pending}
        error={error}
      >
        <ul className="divide-y divide-border">
          {rows.map((row) => (
            <li key={row.assetId} className="py-2 break-words">
              <strong>{row.name}</strong> {row.months > 1 && `${row.months} か月分`}
              <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-2 text-[13px]">
                <dt>今月の額</dt>
                <dd className="num text-right font-bold">{formatYenDisplay(row.amount)} 円</dd>
                <dt>累計</dt>
                <dd className="num text-right">{formatYenDisplay(row.cumulative)} 円</dd>
                <dt>当期の額</dt>
                <dd className="num text-right">{formatYenDisplay(row.annual)} 円</dd>
              </dl>
            </li>
          ))}
        </ul>
      </ConfirmDialog>
    </>
  );
}

export function MonthlyAdjustments({
  month,
  canRecord,
  data,
}: {
  month: string;
  canRecord: boolean;
  data: Adjustments;
}) {
  const { depreciation, inventory, enabled } = data;
  const { rows, total, posted, later } = depreciation;
  const stockPosted = inventory !== null && inventory.ending !== null;
  const rowStyle = "flex flex-wrap items-center justify-between gap-2 py-3 text-sm break-words";
  return (
    <section className="mt-6 border-t border-border py-4" aria-labelledby="monthly-adjustments">
      <h2 id="monthly-adjustments" className="text-[16px] font-extrabold">
        月次の決算整理
      </h2>
      {(enabled || posted) && (
        <div className={rowStyle}>
          <div className="min-w-0">
            <strong>減価償却</strong>
            <div>
              {posted
                ? "登録済み"
                : rows.length
                  ? `未登録 ${rows.length} 件`
                  : "登録するものはありません"}
              {(posted || rows.length > 0) && (
                <span className="num ml-2">{formatYenDisplay(total)} 円</span>
              )}
            </div>
            {posted && later && <span>後の月の償却を先に取り消してください</span>}
          </div>
          {canRecord && posted && !later && (
            <ReasonAction
              label="取り消す"
              title="今月の減価償却を取り消します"
              confirmLabel="取り消す"
              reasonRequired
              variant="danger"
              run={(reason) => voidMonthlyAdjustmentAction(month, "depreciation", reason)}
              doneMessage={() => "減価償却を取り消しました"}
            />
          )}
          {canRecord && rows.length > 0 && <RegisterDepreciation month={month} rows={rows} />}
        </div>
      )}
      {inventory && (
        <div className={rowStyle}>
          <div className="min-w-0">
            <strong>棚卸</strong>
            <div>
              {stockPosted ? `登録済み ${formatYenDisplay(inventory.ending!)} 円` : "未登録"}
            </div>
          </div>
          {canRecord && (
            <InventorySheet
              month={month}
              fiscalYearId={data.fiscalYearId}
              canPost
              posted={stockPosted}
              zero={false}
              entries={[]}
              opening={formatYenDisplay(inventory.opening)}
              endDate={formatDate(data.date)}
            />
          )}
        </div>
      )}
    </section>
  );
}
