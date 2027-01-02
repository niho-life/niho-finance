"use client";

import {
  CASH_PLAN_KINDS,
  CASH_PLAN_KIND_LABELS,
  type CashPlanAssumption,
  type CashPlanKind,
} from "@niho-finance/reports";
import { useRouter } from "next/navigation";
import { useState, useTransition, type FormEvent, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Input, Select, Textarea } from "@/components/ui/form";
import { Sheet } from "@/components/ui/sheet";
import { useToast } from "@/components/ui/toast";
import {
  deleteCashPlanLineAction,
  importCashPlanAction,
  previewCashPlanImportAction,
  saveCashPlanLineAction,
  settleCashPlanLineAction,
} from "../cashflow/plan-actions";

import type { BreakdownItem, lineStatus } from "../_lib/cash-plan-view";
import { formatAmountDisplay, formatDate } from "@/lib/format";
import Link from "next/link";

type LineDetails = { status?: ReturnType<typeof lineStatus>; overlapMonths?: string[] };
export interface CashPlanChoices {
  accounts: readonly { id: string; name: string }[];
  partners: readonly { id: string; name: string }[];
  segments: readonly { id: string; name: string }[];
  showSegments: boolean;
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="grid gap-1 text-sm">
      <span className="text-xs font-bold text-muted">{label}</span>
      {children}
    </label>
  );
}

function Choice({
  name,
  label,
  value,
  options,
}: {
  name: string;
  label: string;
  value?: string | null;
  options: CashPlanChoices["accounts"];
}) {
  return (
    <Field label={label}>
      <Select name={name} defaultValue={value ?? ""}>
        <option value="">指定しない</option>
        {options.map((option) => (
          <option key={option.id} value={option.id}>
            {option.name}
          </option>
        ))}
      </Select>
    </Field>
  );
}

type PlanInitial = { name: string; amount: string; accountId: string };

export function AddUncoveredExpense({
  initial,
  month,
  choices,
}: {
  initial: PlanInitial;
  month: string;
  choices: CashPlanChoices;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        size="sm"
        type="button"
        variant="secondary"
        aria-label={initial.name + "を予定に足す"}
        onClick={() => setOpen(true)}
      >
        予定に足す
      </Button>
      {open ? (
        <PlanSheet
          initial={initial}
          kind="contract"
          month={month}
          choices={choices}
          close={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}

function PlanSheet({
  initial,
  current,
  status,
  overlapMonths,
  kind,
  month,
  choices,
  close,
}: {
  initial?: PlanInitial;
  current?: CashPlanAssumption;
  kind: CashPlanKind;
  month: string;
  choices: CashPlanChoices;
  close: () => void;
} & LineDetails) {
  const [error, setError] = useState<string>();
  const [pending, transition] = useTransition();
  const router = useRouter();
  const toast = useToast();
  const save = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setError(undefined);
    transition(async () => {
      const result = await saveCashPlanLineAction(current?.id ?? null, data);
      if (!result.ok) return setError(result.error);
      close();
      router.refresh();
      toast(current ? "行を保存しました" : "行を追加しました");
    });
  };
  const remove = () => {
    if (!current) return;
    transition(async () => {
      const result = await deleteCashPlanLineAction(current.id, true);
      if (!result.ok) return setError(result.error);
      close();
      router.refresh();
      toast("行を削除しました", {
        action: {
          label: "取消",
          run: () =>
            void (async () => {
              const restored = await deleteCashPlanLineAction(current.id, false);
              if (restored.ok) {
                router.refresh();
                toast("行を戻しました");
              } else toast(restored.error, { tone: "error" });
            })(),
        },
      });
    });
  };
  return (
    <Sheet open title={CASH_PLAN_KIND_LABELS[kind]} onClose={close}>
      <form className="grid gap-3" onSubmit={save}>
        {overlapMonths?.length ? (
          <p className="text-sm text-muted">
            {overlapMonths.map((key) => key.replace("-", "/")).join("・")}{" "}
            に、同じ取引先の受注か定期請求があります
          </p>
        ) : null}
        {status && current ? (
          <div className="flex flex-wrap items-center gap-2 text-sm">
            {status.actual !== null ? (
              <span>この科目の今月の実績 {formatAmountDisplay(status.actual)} 円</span>
            ) : null}
            <Button
              type="button"
              variant="secondary"
              disabled={pending}
              onClick={() =>
                transition(async () => {
                  setError(undefined);
                  const result = await settleCashPlanLineAction(
                    current.id,
                    status.updatedAt,
                    !status.settled,
                  );
                  if (!result.ok) return setError(result.error);
                  close();
                  router.refresh();
                  toast(status.settled ? "済みを取り消しました" : "今月分を済みにしました");
                })
              }
            >
              {status.settled ? "済みを取り消す" : "今月分は済みにする"}
            </Button>
          </div>
        ) : null}
        <input type="hidden" name="kind" value={kind} />
        <Field label="名前">
          <Input
            name="name"
            required
            maxLength={100}
            defaultValue={current?.name ?? initial?.name}
          />
        </Field>
        <Field label={kind === "once" ? "金額（円）" : "毎月の額（円）"}>
          <Input
            name="amount"
            required
            inputMode="numeric"
            pattern="[0-9]+"
            defaultValue={current?.amount.toString() ?? initial?.amount}
          />
        </Field>
        <Field label="開始月">
          <Input
            name="startMonth"
            type="month"
            required
            defaultValue={current?.startMonth ?? month}
          />
        </Field>
        {kind === "once" ? (
          <Field label="入出金">
            <Select name="direction" defaultValue={current?.direction ?? "out"}>
              <option value="out">出金</option>
              <option value="in">入金</option>
            </Select>
          </Field>
        ) : null}
        {kind === "hire" ? (
          <label className="flex items-center gap-2">
            <input name="insured" type="checkbox" defaultChecked={current?.insured ?? true} />
            社会保険に加入する
          </label>
        ) : null}
        <details>
          <summary className="cursor-pointer text-sm font-bold">詳しく</summary>
          <div className="mt-2 grid gap-3">
            {kind === "once" ? null : (
              <>
                <Field label="終了月">
                  <Input name="endMonth" type="month" defaultValue={current?.endMonth ?? ""} />
                </Field>
                <Field label="毎月の定額の増減（円）">
                  <Input
                    name="growthYen"
                    type="number"
                    step="1"
                    defaultValue={current?.growthYen.toString() ?? ""}
                  />
                </Field>
                <Field label="毎月の増減率（%）">
                  <Input
                    name="growthPercent"
                    type="number"
                    min="-100"
                    max="100"
                    step="0.01"
                    defaultValue={current ? current.growthBps / 100 : ""}
                  />
                </Field>
              </>
            )}
            <Field label={kind === "sale" ? "入金の時期" : "決済の時期"}>
              <Select name="timing" defaultValue={current?.timing ?? ""}>
                <option value="">取引先の支払条件</option>
                <option value="0">同じ月</option>
                <option value="1">翌月</option>
                <option value="2">翌々月</option>
                {current?.timing === 3 && <option value="3">3か月後（取引先の支払条件）</option>}
              </Select>
            </Field>
            <Choice
              label="科目"
              name="accountId"
              value={current?.accountId ?? initial?.accountId}
              options={choices.accounts}
            />
            {choices.showSegments ? (
              <Choice
                label="セグメント"
                name="segmentId"
                value={current?.segmentId}
                options={choices.segments}
              />
            ) : (
              <input type="hidden" name="segmentId" value={current?.segmentId ?? ""} />
            )}
            <Choice
              label="取引先"
              name="partnerId"
              value={current?.partnerId}
              options={choices.partners}
            />
            <Field label="相手の名前">
              <Input
                name="counterparty"
                maxLength={100}
                defaultValue={current?.counterparty ?? ""}
              />
            </Field>
          </div>
        </details>
        {error ? (
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
        ) : null}
        <div className="flex gap-2">
          <Button type="submit" disabled={pending}>
            保存する
          </Button>
          {current ? (
            <Button type="button" variant="secondary" disabled={pending} onClick={remove}>
              削除
            </Button>
          ) : null}
        </div>
      </form>
    </Sheet>
  );
}

function ImportSheet({ close }: { close: () => void }) {
  const [text, setText] = useState("");
  const [preview, setPreview] = useState<{
    add: number;
    update: number;
    revision: number;
    total: string;
  }>();
  const [error, setError] = useState<string>();
  const [pending, transition] = useTransition();
  const router = useRouter();
  const toast = useToast();
  const submit = () =>
    transition(async () => {
      setError(undefined);
      if (!preview) {
        const result = await previewCashPlanImportAction(text);
        if (result.ok && result.data) setPreview(result.data);
        else if (!result.ok) setError(result.error);
        return;
      }
      const result = await importCashPlanAction(text, preview.revision);
      if (!result.ok) {
        setPreview(undefined);
        return setError(result.error);
      }
      close();
      router.refresh();
      toast("収支の見込みの行を取り込みました");
    });
  return (
    <Sheet open onClose={close} title="表計算から貼り付ける">
      <div className="grid gap-3">
        <Field label="書き出した表の「種類」「名前」から始まる手入力の行">
          <Textarea
            rows={8}
            value={text}
            onChange={(event) => {
              setText(event.currentTarget.value);
              setPreview(undefined);
            }}
          />
        </Field>
        {preview ? (
          <p>
            追加 {preview.add} 行・変更 {preview.update} 行。月額の入出金差引{" "}
            {BigInt(preview.total).toLocaleString("ja-JP")} 円。
          </p>
        ) : null}
        {error ? (
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
        ) : null}
        <Button
          type="button"
          disabled={
            pending || !text.trim() || (preview !== undefined && preview.add + preview.update === 0)
          }
          onClick={submit}
        >
          {preview ? `${preview.add + preview.update} 行を取り込む` : "内容を確かめる"}
        </Button>
      </div>
    </Sheet>
  );
}

export function CashPlanAdd({
  month,
  choices,
  hires,
}: {
  month: string;
  choices: CashPlanChoices;
  /** 予定の採用 needs 給与を扱う. */
  hires: boolean;
}) {
  const [open, setOpen] = useState<CashPlanKind | "import" | null>(null);
  const close = () => setOpen(null);
  return (
    <details className="relative">
      <summary className="control min-h-8 cursor-pointer whitespace-nowrap py-1 text-[13px]">
        行を足す
      </summary>
      <div className="absolute right-0 z-20 mt-1 grid w-max rounded-card border border-border bg-surface p-2 shadow-md">
        {CASH_PLAN_KINDS.filter((kind) => hires || kind !== "hire").map((kind) => (
          <button
            key={kind}
            type="button"
            className="px-3 py-1.5 text-left text-sm"
            onClick={() => setOpen(kind)}
          >
            {CASH_PLAN_KIND_LABELS[kind]}
          </button>
        ))}
        <button
          type="button"
          className="px-3 py-1.5 text-left text-sm"
          onClick={() => setOpen("import")}
        >
          表計算から貼り付ける
        </button>
      </div>
      {open === "import" ? (
        <ImportSheet close={close} />
      ) : open ? (
        <PlanSheet kind={open} month={month} choices={choices} close={close} />
      ) : null}
    </details>
  );
}

export function CashPlanEdit({
  line,
  choices,
  status,
  overlapMonths,
}: {
  line: CashPlanAssumption;
  choices: CashPlanChoices;
} & LineDetails) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className="min-h-6 break-words text-left underline underline-offset-4"
        onClick={() => setOpen(true)}
      >
        {line.name}
      </button>
      {open ? (
        <PlanSheet
          kind={line.kind}
          current={line}
          status={status}
          overlapMonths={overlapMonths}
          month={line.startMonth}
          choices={choices}
          close={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}

export function OutlookBreakdown({ label, items }: { label: string; items: BreakdownItem[] }) {
  const [open, setOpen] = useState(false);
  if (!items.length)
    return (
      <>
        {label}
        <span className="block text-xs text-muted">顧客を扱う人が内訳を見られます</span>
      </>
    );
  const months = [...new Set(items.map((item) => item.month))].sort();
  return (
    <>
      <button
        type="button"
        className="min-h-6 text-left underline underline-offset-4"
        onClick={() => setOpen(true)}
      >
        {label}
      </button>
      {open ? (
        <Sheet open title={label} onClose={() => setOpen(false)}>
          {months.map((month) => {
            const rows = items.filter((item) => item.month === month);
            return (
              <section key={month} className="mb-5 text-sm">
                <h3 className="flex justify-between gap-2 font-bold">
                  {month.replace("-", "/")}
                  <span>
                    小計 {formatAmountDisplay(rows.reduce((sum, row) => sum + row.amount, 0n))} 円
                  </span>
                </h3>
                {rows.map((item, i) => (
                  <div
                    key={i}
                    className="grid grid-cols-[1fr_auto] gap-2 border-b border-border py-2"
                  >
                    <div>
                      <Link className="inline-flex min-h-6 break-words underline" href={item.href}>
                        {item.label}
                      </Link>
                      <p className="text-xs text-muted">
                        {item.counterparty} {formatDate(item.date)}
                      </p>
                      {item.note === "overdue" ? (
                        <p className="text-xs text-muted">納期を過ぎています</p>
                      ) : null}
                    </div>
                    <span className="num">{formatAmountDisplay(item.amount)} 円</span>
                  </div>
                ))}
              </section>
            );
          })}
        </Sheet>
      ) : null}
    </>
  );
}
