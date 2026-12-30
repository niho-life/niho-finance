"use client";

import type { loadMonthlyAdjustments } from "@niho-finance/db";
import { expenseAllocation, type CalendarDate } from "@niho-finance/ledger";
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
  rows: { name: string; months: number; amount: bigint; cumulative: bigint; annual?: bigint }[];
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
        onCancel={() => setOpen(false)}
        onConfirm={register}
        pending={pending}
        error={error}
      >
        <ul className="divide-y divide-border">
          {rows.map((row, index) => (
            <li key={index} className="py-2 break-words">
              <strong>{row.name}</strong> {row.months > 1 && `${row.months} か月分`}
              <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-2 text-[13px]">
                <dt>今月の額</dt>
                <dd className="num text-right font-bold">{formatYenDisplay(row.amount)} 円</dd>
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
          {canRecord && rows.length > 0 && (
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
    selected && selected >= row.startMonth && selected <= month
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
        <FormField label="解約月" htmlFor="cancel-month">
          <Input
            type="month"
            className="min-w-0 max-w-full"
            id="cancel-month"
            value={selected}
            min={row.startMonth}
            max={month}
            disabled={!!yearId}
            onChange={(event) => setMonth(event.currentTarget.value)}
          />
        </FormField>
        <FormField label="残額の処理" htmlFor="cancel-kind">
          <Select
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
      </ConfirmDialog>
    </>
  );
}

export function PrepaidExpenses({ data, month, yearId, canRecord }: Props) {
  const { rows, proposals, posted, later, total, move, transfer } = data;
  const canPost = canRecord && !later;
  const title = transfer ? "前払費用振替" : "前払費用";
  return (
    <div className="min-w-0 space-y-2 py-3 text-sm break-words">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <strong>前払費用</strong>
          <div>
            {proposals.length
              ? `未登録 ${proposals.length} 件`
              : posted
                ? "登録済み"
                : "登録対象なし"}{" "}
            <span className="num">{formatYenDisplay(total)} 円</span>
          </div>
          {later && <span>後の月の前払費用を先に取り消してください</span>}
        </div>
        {canPost && proposals.length > 0 && (
          <RegisterAdjustment
            title="前払費用"
            rows={proposals}
            run={() =>
              postExpensesAction(
                month,
                proposals.map(({ scheduleId, amount }) => ({ scheduleId, amount })),
                yearId,
              )
            }
          />
        )}
        {canPost && (posted || transfer > 0n) && (
          <ReasonAction
            label="取り消す"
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
          />
        )}
      </div>
      {yearId && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span>
            長期前払費用から前払費用への振替{" "}
            {proposals.length
              ? "按分後に確認"
              : `${formatYenDisplay(transfer || move)} 円${transfer ? " 登録済み" : ""}`}
          </span>
          {canPost && move > 0n && (
            <RegisterAdjustment
              title="前払費用振替"
              rows={[
                { name: "長期前払費用から前払費用", months: 0, amount: move, cumulative: move },
              ]}
              run={() => postExpensesAction(month, move, yearId)}
            />
          )}
        </div>
      )}
      <details>
        <summary className="cursor-pointer font-bold">前払費用の一覧 {rows.length} 件</summary>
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
              {row.cancelled ? "中止" : row.remaining ? "按分中" : "終了"}
              <div className="flex flex-wrap gap-x-3">
                <span>総額 {formatYenDisplay(row.total)} 円</span>
                <span>残額 {formatYenDisplay(row.remaining)} 円</span>
                <span>終了月 {row.endMonth}</span>
              </div>
              {canPost && !transfer && row.remaining > row.amount && row.startMonth <= month && (
                <CancelSchedule row={row} month={month} yearId={yearId} partners={data.partners} />
              )}
            </li>
          ))}
        </ul>
      </details>
    </div>
  );
}
