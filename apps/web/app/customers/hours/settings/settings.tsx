"use client";
import { useState, useTransition } from "react";
import type { loadHoursSettings } from "@niho-finance/db";
import type { CalendarDate } from "@niho-finance/ledger";
import { Button, ButtonLink } from "@/components/ui/button";
import { FormField, Input, Select } from "@/components/ui/form";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useToast } from "@/components/ui/toast";
import { formatAmountDisplay as yen, formatMonth } from "@/lib/format";
import { CustomerSheet } from "../../fields";
import { categoryAction, previewAction, rateAction, estimateAction } from "../actions";

type Data = Awaited<ReturnType<typeof loadHoursSettings>>;
type Category = Data["categories"][number];
type Rate = Data["rates"][number];
const month = (date: string) => formatMonth(date as CalendarDate);
function CategoryEditor({ row, position }: { row?: Category; position: number }) {
  const [open, setOpen] = useState(false);
  const title = row ? "社内業務を変更" : "社内業務を追加";
  return (
    <>
      <Button
        className="min-h-11"
        aria-label={row ? row.name + " を変更" : undefined}
        onClick={() => setOpen(true)}
      >
        {row ? "変更" : title}
      </Button>
      {open && (
        <CustomerSheet title={title} save={categoryAction} close={() => setOpen(false)}>
          <input type="hidden" name="id" value={row?.id ?? ""} />
          <input type="hidden" name="revision" value={row?.revision ?? 0} />
          <FormField label="名称" htmlFor="name">
            <Input className="min-h-11" name="name" id="name" required defaultValue={row?.name} />
          </FormField>
          <FormField label="表示順" htmlFor="position">
            <Input
              className="min-h-11"
              name="position"
              id="position"
              type="number"
              required
              min={0}
              defaultValue={row?.position ?? position}
            />
          </FormField>
          <FormField label="利用" htmlFor="active">
            <Select
              className="min-h-11"
              id="active"
              name="active"
              defaultValue={row?.isActive === false ? "no" : "yes"}
            >
              <option value="yes">使う</option>
              <option value="no">使わない</option>
            </Select>
          </FormField>
        </CustomerSheet>
      )}
    </>
  );
}
function RateEditor({
  row,
  closed,
  canEstimate,
}: {
  row?: Rate;
  closed: string | null;
  canEstimate: boolean;
}) {
  const [amount, setAmount] = useState(row?.amount.toString() ?? "");
  const [estimate, setEstimate] = useState<{
    months: number;
    people: number;
    excluded: number;
  } | null>(null);
  function calculate() {
    setError("");
    setEstimate(null);
    start(async () => {
      const result = await estimateAction();
      if (!result.ok) setError(result.error);
      else if (!result.data) setError("勤務時間のある確定済みの給与がありません");
      else {
        setAmount(String(result.data.rate));
        setEstimate(result.data);
      }
    });
  }
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  const [error, setError] = useState("");
  const [preview, setPreview] = useState<{
    input: {
      id?: string | undefined;
      remove?: true;
      month?: FormDataEntryValue | null;
      amount?: FormDataEntryValue | null;
    };
    deals: number;
    difference: bigint;
  } | null>(null);
  const toast = useToast();
  const title = row ? "時間単価を変更" : "時間単価を追加";
  function check(input: NonNullable<typeof preview>["input"]) {
    setError("");
    start(async () => {
      const result = await previewAction(input);
      if (result.ok) setPreview({ input, ...result.data });
      else setError(result.error);
    });
  }
  return (
    <>
      <Button
        className="min-h-11"
        disabled={pending}
        onClick={() => {
          setEstimate(null);
          setError("");
          setAmount(row?.amount.toString() ?? "");
          setOpen(!open);
        }}
      >
        {row ? "変更" : title}
      </Button>
      {row && (
        <Button
          className="min-h-11"
          disabled={pending}
          onClick={() => check({ id: row.id, remove: true })}
        >
          削除
        </Button>
      )}
      {open && (
        <form
          className="flex flex-wrap gap-2 items-end"
          onSubmit={(event) => {
            event.preventDefault();
            const fields = new FormData(event.currentTarget);
            check({ id: row?.id, month: fields.get("month"), amount: fields.get("amount") });
          }}
        >
          <label>
            開始月
            <Input
              className="min-h-11"
              type="month"
              name="month"
              defaultValue={row?.month}
              required
            />
          </label>
          <label>
            時間単価（円）
            <Input
              className="min-h-11"
              value={amount}
              onChange={(event) => {
                setAmount(event.target.value);
                setEstimate(null);
              }}
              name="amount"
              inputMode="numeric"
              required
            />
          </label>
          {canEstimate && (
            <Button onClick={calculate} disabled={pending}>
              給与から計算
            </Button>
          )}
          <Button type="submit" className="min-h-11" disabled={pending}>
            差額を確認
          </Button>
          {estimate && (
            <div className="w-full text-sm" role="status">
              <p>
                直近 {estimate.months} か月・{estimate.people}{" "}
                人の給与・賞与と会社負担を、勤務時間で割った平均です
              </p>
              {estimate.excluded > 0 && (
                <p>勤務時間の記録が無い {estimate.excluded} 人は含みません</p>
              )}
              {estimate.people <= 2 && (
                <p>この額から給与が推測できます。見られる人を確かめてください</p>
              )}
            </div>
          )}
        </form>
      )}
      {error && !preview && <p role="alert">{error}</p>}
      <ConfirmDialog
        open={!!preview}
        title="人件費の変更"
        confirmLabel={preview?.input.remove ? "削除" : "保存"}
        onCancel={() => {
          setPreview(null);
          setError("");
        }}
        pending={pending}
        error={error}
        onConfirm={() =>
          start(async () => {
            if (!preview) return;
            const result = await rateAction(preview.input, {
              deals: preview.deals,
              difference: preview.difference,
            });
            if (!result.ok) {
              setError(result.error);
              return;
            }
            setPreview(null);
            setOpen(false);
            toast("時間単価を保存しました");
          })
        }
      >
        <p>
          {!preview?.deals
            ? "人件費が変わる案件はありません。"
            : `案件 ${preview.deals} 件の人件費が、合わせて ${yen(preview.difference < 0n ? -preview.difference : preview.difference)} 円${preview.difference < 0n ? "減ります" : "増えます"}。`}
        </p>
        {closed && <p>{month(closed)}までは確定済みのため、変わりません。</p>}
      </ConfirmDialog>
    </>
  );
}
export function Settings({ data }: { data: Data }) {
  const position = Math.max(-1, ...data.categories.map((c) => c.position)) + 1;
  return (
    <div className="space-y-4 [&_input]:min-h-11 [&_button]:min-h-11">
      <ButtonLink className="min-h-11" href="/customers/hours">
        工数に戻る
      </ButtonLink>
      <h2 className="font-bold">社内業務</h2>
      {data.categories.map((c) => (
        <div key={c.id} className="flex flex-wrap items-center gap-3 border-t border-border py-2">
          <span className="min-w-0 flex-1">
            {c.name} {c.isActive ? "" : "利用停止"}
          </span>
          {data.owner && <CategoryEditor row={c} position={position} />}
        </div>
      ))}
      {data.owner && <CategoryEditor position={position} />}
      <h2 className="font-bold">時間単価</h2>
      <p className="text-sm text-muted">
        案件の粗利に入れる人件費の計算に使います。帳簿に仕訳は作りません。
      </p>
      {data.rates.map((r) => (
        <div
          key={r.id + ":" + r.month + ":" + r.amount}
          className="flex flex-wrap items-center gap-2 border-t border-border py-2"
        >
          <span className="whitespace-nowrap">{month(r.month + "-01")}から</span>
          <span className="tabular-nums">{yen(r.amount)} 円</span>
          {data.closed && r.month <= data.closed.slice(0, 7)
            ? "確定済み"
            : data.canSet && (
                <RateEditor canEstimate={data.canEstimate} row={r} closed={data.closed} />
              )}
        </div>
      ))}
      {!data.rates.length && <p>時間単価がありません</p>}
      {data.canSet && <RateEditor canEstimate={data.canEstimate} closed={data.closed} />}
    </div>
  );
}
