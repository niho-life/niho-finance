"use client";

import type { loadMonthlyAdjustments } from "@niho-finance/db";
import { expenseAllocation, type CalendarDate } from "@niho-finance/ledger";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useToast } from "@/components/ui/toast";
import { formatDate, formatYenDisplay } from "@/lib/format";
import { Select, FormField, Input } from "@/components/ui/form";
import type { ActionResult } from "@/lib/action-types";
import {
  postExpensesAction,
  cancelExpenseAction,
  voidYearEndExpensesAction,
  postMonthlyDepreciationAction,
  voidMonthlyAdjustmentAction,
} from "../actions";
import { InventorySheet } from "./inventory-sheet";
import { ReasonAction } from "./reason-action";

type Adjustments = NonNullable<Awaited<ReturnType<typeof loadMonthlyAdjustments>>>;

function RegisterAdjustment({
  title,
  rows,
  run,
}: {
  title: string;
  rows: {
    name: string;
    months: number;
    amount: bigint;
    cumulative: bigint;
    annual?: bigint;
    move?: bigint;
  }[];
  run: () => Promise<ActionResult>;
}) {
  const router = useRouter();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function register() {
    startTransition(async () => {
      const result = await run();
      if (!result.ok) return setError(result.error);
      setOpen(false);
      toast(title + "を登録しました");
      router.refresh();
    });
  }

  return (
    <>
      <Button
        size="sm"
        className="max-md:min-h-11"
        onClick={() => {
          setError(null);
          setOpen(true);
        }}
      >
        {rows.length} 件を登録
      </Button>
      <ConfirmDialog
        open={open}
        title={title}
        confirmLabel="登録"
        buttonClassName="max-md:min-h-11"
        onCancel={() => setOpen(false)}
        onConfirm={register}
        pending={pending}
        error={error}
      >
        {rows.some((row) => row.move) && (
          <div className="flex flex-wrap gap-x-3">
            <span>費用 {formatYenDisplay(rows.reduce((sum, row) => sum + row.amount, 0n))} 円</span>
            <span>
              振替 {formatYenDisplay(rows.reduce((sum, row) => sum + (row.move ?? 0n), 0n))} 円
            </span>
          </div>
        )}
        <ul className="divide-y divide-border">
          {rows.map((row, index) => (
            <li key={index} className="py-2 break-words">
              <strong>{row.name}</strong> {row.months > 1 && `${row.months} か月分`}
              <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-2 text-[13px]">
                <dt>{row.move === undefined ? "今月の額" : "費用"}</dt>
                <dd className="num text-right font-bold">{formatYenDisplay(row.amount)} 円</dd>
                {!!row.move && (
                  <>
                    <dt>振替</dt>
                    <dd className="num text-right font-bold">{formatYenDisplay(row.move)} 円</dd>
                  </>
                )}
                <dt>累計</dt>
                <dd className="num text-right">{formatYenDisplay(row.cumulative)} 円</dd>
                {row.annual !== undefined && (
                  <>
                    <dt>当期の額</dt>
                    <dd className="num text-right">{formatYenDisplay(row.annual)} 円</dd>
                  </>
                )}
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
  const blocked =
    rows.find((row) => row.disposalReason)?.disposalReason ?? depreciation.cancelReason;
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
            {blocked && (
              <Link href="/closing/assets" className="block underline">
                {blocked}
              </Link>
            )}
            {posted && later && <span>後の月の償却を先に取り消してください</span>}
          </div>
          {canRecord && posted && !later && !blocked && (
            <ReasonAction
              label="取り消す"
              triggerClassName="max-md:min-h-11"
              title="今月の減価償却を取り消します"
              confirmLabel="取り消す"
              reasonRequired
              variant="danger"
              run={(reason) => voidMonthlyAdjustmentAction(month, "depreciation", reason)}
              doneMessage={() => "減価償却を取り消しました"}
            >
              {depreciation.count} 件 {formatYenDisplay(total)} 円
            </ReasonAction>
          )}
          {canRecord && rows.length > 0 && !blocked && (
            <RegisterAdjustment
              title="減価償却"
              rows={rows}
              run={() =>
                postMonthlyDepreciationAction(
                  month,
                  rows.map(({ assetId, amount }) => ({ assetId, amount })),
                )
              }
            />
          )}
        </div>
      )}
      {data.prepaid && <PrepaidExpenses data={data.prepaid} month={month} canRecord={canRecord} />}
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

type Prepaid = NonNullable<Adjustments["prepaid"]>;
type Props = { data: Prepaid; month: string; yearId?: string; canRecord: boolean };

function CancelSchedule({
  row,
  month,
  yearId,
  partners,
}: {
  row: Prepaid["rows"][number];
  month: string;
  yearId?: string | undefined;
  partners: Prepaid["partners"];
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [kind, setKind] = useState<"expense" | "refund">("refund");
  const [partnerId, setPartner] = useState(row.partnerId ?? "");
  const [selected, setMonth] = useState(month);
  const balance =
    selected && selected >= row.paymentMonth && selected <= month
      ? row.total -
        expenseAllocation(
          {
            startMonth: `${row.startMonth}-01` as CalendarDate,
            months: row.monthsTotal,
            amount: row.total,
          },
          `${selected}-01` as CalendarDate,
          0n,
        ).cumulative
      : 0n;
  return (
    <>
      <Button
        size="sm"
        className="max-md:min-h-11"
        variant="ghost"
        onClick={() => {
          setOpen(true);
          setError(null);
        }}
      >
        解約する
      </Button>
      <ConfirmDialog
        title={row.name}
        open={open}
        pending={pending}
        error={error}
        onCancel={() => setOpen(false)}
        confirmLabel="解約を登録"
        buttonClassName="max-md:min-h-11"
        confirmDisabled={!balance || (kind === "refund" && !partnerId)}
        onConfirm={() => {
          startTransition(async () => {
            const result = await cancelExpenseAction(
              selected,
              { scheduleId: row.scheduleId, kind, ...(partnerId ? { partnerId } : {}) },
              yearId,
            );
            if (!result.ok) return setError(result.error);
            setOpen(false);
            router.refresh();
          });
        }}
      >
        <div className="space-y-4">
          <FormField label="解約月" htmlFor="cancel-month">
            <Input
              type="month"
              className="min-w-0 max-w-full max-md:min-h-11"
              id="cancel-month"
              value={selected}
              min={row.paymentMonth}
              max={month}
              disabled={!!yearId}
              onChange={(event) => setMonth(event.currentTarget.value)}
            />
          </FormField>
          <FormField label="残額の処理" htmlFor="cancel-kind">
            <Select
              className="min-w-0 max-w-full max-md:min-h-11"
              id="cancel-kind"
              value={kind}
              onChange={(event) =>
                setKind(event.currentTarget.value === "refund" ? "refund" : "expense")
              }
            >
              <option value="refund">返金として受け取る（未収入金）</option>
              <option value="expense">残りを費用にする</option>
            </Select>
          </FormField>
          {kind === "refund" && !row.partnerId && (
            <FormField label="取引先" htmlFor="refund-partner">
              <Select
                className="min-w-0 max-w-full max-md:min-h-11"
                id="refund-partner"
                value={partnerId}
                onChange={(event) => setPartner(event.currentTarget.value)}
              >
                <option value="">選んでください</option>
                {partners.map((partner) => (
                  <option key={partner.id} value={partner.id}>
                    {partner.name}
                  </option>
                ))}
              </Select>
            </FormField>
          )}
          <div>残額 {formatYenDisplay(balance)} 円</div>
        </div>
      </ConfirmDialog>
    </>
  );
}

export function PrepaidExpenses({ data, month, yearId, canRecord }: Props) {
  const { rows, eligible, posted, later, transfer, refund, missingMonth, registered } = data;
  const expenses = registered.reduce((sum, row) => sum + row.current, 0n);
  const pending = eligible.reduce((sum, row) => sum + row.amount, 0n);
  const pendingMove = eligible.reduce((sum, row) => sum + row.move, 0n);
  const canPost = canRecord && !missingMonth;
  const title = "前払費用";
  return (
    <div className="min-w-0 space-y-2 py-3 text-sm break-words">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <strong>前払費用</strong>
          {posted && (
            <div>
              登録済み <span className="num">{formatYenDisplay(expenses)} 円</span>
            </div>
          )}
          {refund > 0n && <div>返金 {formatYenDisplay(refund)} 円</div>}
          {transfer > 0n && <div>振替済み {formatYenDisplay(transfer)} 円</div>}
          {eligible.length > 0 && (
            <div>
              未登録 {eligible.length} 件{" "}
              <span className="num">{formatYenDisplay(pending)} 円</span>
            </div>
          )}
          {pendingMove > 0n && <div>振替 {formatYenDisplay(pendingMove)} 円</div>}
          {!posted && !eligible.length && !missingMonth && <div>登録対象なし</div>}
          {missingMonth && (
            <Link className="block underline" href={`/closing?tab=review&month=${missingMonth}`}>
              {missingMonth} の前払費用を先に登録してください
            </Link>
          )}
          {(later || data.proposals.some((row) => row.later)) && (
            <span>後の月の前払費用を先に取り消してください</span>
          )}
          {data.proposals.some((row) => row.transfer) && (
            <span>前払費用振替を先に取り消してください</span>
          )}
        </div>
        {canPost && eligible.length > 0 && (
          <RegisterAdjustment
            title="前払費用"
            rows={eligible}
            run={() =>
              postExpensesAction(
                month,
                eligible.map(({ scheduleId, amount, move }) => ({ scheduleId, amount, move })),
                yearId,
              )
            }
          />
        )}
        {canRecord && !later && posted && (
          <ReasonAction
            label="取り消す"
            triggerClassName="max-md:min-h-11"
            title={title + "を取り消します"}
            confirmLabel="取り消す"
            reasonRequired
            variant="danger"
            run={(reason) =>
              yearId
                ? voidYearEndExpensesAction(yearId, reason)
                : voidMonthlyAdjustmentAction(month, "prepaid", reason)
            }
            doneMessage={() => title + "を取り消しました"}
          >
            <div>{registered.length} 件</div>
            <div>費用 {formatYenDisplay(expenses)} 円</div>
            {refund > 0n && <div>返金 {formatYenDisplay(refund)} 円</div>}
            {transfer > 0n && <div>振替 {formatYenDisplay(transfer)} 円</div>}
          </ReasonAction>
        )}
      </div>
      <details>
        <summary className="cursor-pointer font-bold max-md:min-h-11">
          前払費用の一覧 {rows.length} 件
        </summary>
        <ul className="divide-y divide-border">
          {data.balances.map((item) => (
            <li key={item.code} className="py-2">
              <strong>{item.code === "1300" ? "前払費用" : "長期前払費用"}</strong>
              <div className="flex flex-wrap gap-x-3">
                <span>科目残高 {formatYenDisplay(item.ledger)} 円</span>
                <span>台帳残高 {formatYenDisplay(item.scheduled)} 円</span>
                <span>差額 {formatYenDisplay(item.difference)} 円</span>
              </div>
            </li>
          ))}
          {rows.map((row) => (
            <li key={row.scheduleId} className="py-2">
              <strong>{row.name}</strong> {row.partner}{" "}
              {row.cancelled ? "解約済み" : row.remaining ? "按分中" : "終了"}
              <div className="flex flex-wrap gap-x-3">
                <span>総額 {formatYenDisplay(row.total)} 円</span>
                <span>残額 {formatYenDisplay(row.remaining)} 円</span>
                {!row.cancelled && <span>終了月 {row.endMonth}</span>}
              </div>
              {canRecord &&
                !row.later &&
                !row.missingMonth &&
                !row.transfer &&
                row.remaining > row.amount &&
                row.paymentMonth <= month && (
                  <CancelSchedule
                    row={row}
                    month={month}
                    yearId={yearId}
                    partners={data.partners}
                  />
                )}
            </li>
          ))}
        </ul>
      </details>
    </div>
  );
}
