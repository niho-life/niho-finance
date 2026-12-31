"use client";

import type { PriorPayment } from "@niho-finance/db";
import { priorFields, priorLabel, type PriorCells, type PriorField } from "@niho-finance/payroll";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { FormField, Input, Select, Textarea } from "@/components/ui/form";
import { useToast } from "@/components/ui/toast";
import { formatAmountDisplay } from "@/lib/format";
import { deletePriorAction, previewPriorAction, savePriorAction } from "./actions";
import { PANEL, PRIOR_LABELS, TOTAL_NOTICE } from "./labels";
import { Issues, type Preview } from "./review";

type Row = Omit<PriorPayment, "history">;

const HOURS = new Set<PriorField>(["workMinutes", "overtime", "holiday", "night"]);
const DATES = new Set<PriorField>(["paymentDate", "startsOn", "endsOn"]);
/** Only for one month's pay, and only when the old software has them. */
const DETAILS: PriorField[] = [
  "employmentWages",
  "healthSmr",
  "pensionSmr",
  "fixedPay",
  "basisDays",
  "workDays",
  "workMinutes",
  "overtime",
  "holiday",
  "night",
  "startsOn",
  "endsOn",
];

function cellsOf(row: Row): PriorCells {
  const cells: PriorCells = {
    kind: row.kind === "bonus" ? "賞与" : "給与",
    taxColumn: row.taxColumn === "kou" ? "甲" : "乙",
  };
  for (const key of priorFields) {
    if (key === "employee" || key === "kind" || key === "taxColumn" || key === "payMonth") continue;
    if (row.kind === "bonus" && key === "employmentWages") continue;
    const value = row[key];
    if (value === null) continue;
    cells[key] = HOURS.has(key)
      ? `${Math.floor(Number(value) / 60)}:${String(Number(value) % 60).padStart(2, "0")}`
      : String(value);
  }
  return cells;
}

/** 1 件ずつの登録・訂正・削除, with this person's records above the form. */
export function PriorPayManual({
  employeeId,
  defaults,
  rows,
}: {
  employeeId: string;
  /** What a new record starts from: the person's 税額表・扶養, and the first month of a total. */
  defaults: { cells: PriorCells; startMonth: number };
  rows: Row[];
}) {
  const router = useRouter();
  const toast = useToast();
  const [pending, start] = useTransition();
  const [error, setError] = useState("");
  const [selected, setSelected] = useState<Row | null>(null);
  const [cells, setCells] = useState<PriorCells>(defaults.cells);
  const [reason, setReason] = useState("");
  const [removing, setRemoving] = useState(false);
  /** Shown before saving: errors, or warnings to look at once. */
  const [preview, setPreview] = useState<Preview | null>(null);
  const bonus = cells.kind === "賞与";
  const total = Boolean(cells.fromMonth);

  const select = (row: Row | null) => {
    setSelected(row);
    setCells(row ? cellsOf(row) : defaults.cells);
    setReason("");
    setPreview(null);
    setError("");
  };
  const change = (key: PriorField, value: string) => {
    const next = { ...cells, [key]: value };
    if (next.kind === "賞与")
      for (const field of ["fromMonth", "nonTaxablePay", "residentTax"] as const)
        delete next[field];
    if (next.kind === "賞与" || next.fromMonth) for (const field of DETAILS) delete next[field];
    if (next.taxColumn === "乙") delete next.dependents;
    setCells(next);
    setPreview(null);
    setError("");
  };
  const edit = selected ? { id: selected.id, version: selected.version, reason } : undefined;
  const finish = (message: string) => {
    select(null);
    setRemoving(false);
    toast(message);
    router.refresh();
  };
  const save = () =>
    start(async () => {
      setError("");
      const form = new FormData();
      form.set("manual", "1");
      const options = { employeeId, cells, edit };
      let version = preview?.version;
      if (!version) {
        const checked = await previewPriorAction(form, options);
        if (!checked.ok) {
          setError(checked.error);
          return;
        }
        const row = checked.data.rows[0];
        if (!checked.data.ready || row?.warnings.length) {
          setPreview(checked.data);
          return;
        }
        version = checked.data.version;
      }
      const result = await savePriorAction(form, options, version);
      if (!result.ok) {
        setPreview(null);
        setError(result.error);
        return;
      }
      finish(selected ? "訂正しました" : "登録しました");
    });
  const remove = () =>
    start(async () => {
      const result = await deletePriorAction(edit);
      if (!result.ok) {
        setRemoving(false);
        setError(result.error);
        return;
      }
      finish("削除しました");
    });

  const field = (key: PriorField, required = false) => (
    <FormField
      key={key}
      htmlFor={`prior-${key}`}
      label={
        key === "taxablePay" && bonus
          ? "賞与額"
          : key === "paymentDate" && total
            ? "最後の支給日"
            : PRIOR_LABELS[key]
      }
      required={required}
    >
      <Input
        id={`prior-${key}`}
        value={cells[key] ?? ""}
        type={DATES.has(key) ? "date" : "text"}
        inputMode={DATES.has(key) || HOURS.has(key) || key === "memo" ? undefined : "numeric"}
        onChange={(event) => change(key, event.target.value)}
      />
    </FormField>
  );
  const grid = "grid gap-3 sm:grid-cols-2";

  return (
    <div className="min-w-0 max-w-3xl space-y-5">
      {rows.length > 0 ? (
        <ul aria-label="登録済みの給与" className="border-t border-border text-sm">
          {rows.map((row) => (
            <li
              key={row.id}
              className="flex items-center justify-between gap-x-3 border-b border-border py-1.5"
            >
              <span className="min-w-0 break-words">
                <strong className="mr-2">{priorLabel(row).replace("導入前 ", "")}</strong>
                <span className="num inline-block text-muted">
                  {row.paymentDate.replaceAll("-", "/")} · {formatAmountDisplay(row.taxablePay)} 円
                </span>
              </span>
              <Button
                variant="ghost"
                className="min-h-11 shrink-0"
                disabled={pending}
                aria-pressed={selected?.id === row.id}
                aria-label={`${priorLabel(row)}を訂正する`}
                onClick={() => select(selected?.id === row.id ? null : row)}
              >
                {selected?.id === row.id ? "訂正をやめる" : "訂正する"}
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      <fieldset disabled={pending} className={PANEL}>
        <legend className="sr-only">{selected ? "訂正" : "登録"}</legend>
        <h2 className="font-bold">
          {selected ? `${priorLabel(selected).replace("導入前 ", "")}の訂正` : "1 件の登録"}
        </h2>
        <div className={grid}>
          <FormField label="種類" htmlFor="prior-kind">
            <Select
              id="prior-kind"
              value={bonus ? "賞与" : total ? "合計" : "給与"}
              onChange={(event) => {
                const kind = event.target.value;
                const next = { ...cells };
                delete next.fromMonth;
                if (kind === "合計") next.fromMonth = String(defaults.startMonth);
                next.kind = kind === "賞与" ? "賞与" : "給与";
                if (kind !== "給与") for (const key of DETAILS) delete next[key];
                if (kind === "賞与") {
                  delete next.nonTaxablePay;
                  delete next.residentTax;
                }
                setCells(next);
                setPreview(null);
              }}
            >
              <option value="給与">1 か月の給与</option>
              <option value="合計">給与の合計（数か月分）</option>
              <option value="賞与">賞与</option>
            </Select>
          </FormField>
          {field("paymentDate", true)}
        </div>
        {total ? (
          <div className={grid}>
            <FormField label="最初の月" htmlFor="prior-fromMonth" help={TOTAL_NOTICE}>
              <Select
                id="prior-fromMonth"
                value={String(Number((cells.fromMonth ?? "1").slice(-2).replace("-", "")))}
                onChange={(event) => change("fromMonth", event.target.value)}
              >
                {Array.from({ length: 11 }, (_, i) => (
                  <option key={i} value={i + 1}>
                    {i + 1} 月
                  </option>
                ))}
              </Select>
            </FormField>
          </div>
        ) : null}
        <div className={grid}>
          {field("taxablePay", true)}
          {bonus ? null : field("nonTaxablePay")}
          {field("socialInsurance")}
          {field("employmentInsurance")}
          {field("withheld")}
          {bonus ? null : field("residentTax")}
          <FormField htmlFor="prior-taxColumn" label={PRIOR_LABELS.taxColumn}>
            <Select
              id="prior-taxColumn"
              value={cells.taxColumn ?? "甲"}
              onChange={(event) => change("taxColumn", event.target.value)}
            >
              <option value="甲">甲欄</option>
              <option value="乙">乙欄</option>
            </Select>
          </FormField>
          {cells.taxColumn === "乙" ? null : field("dependents", !total && !bonus)}
        </div>
        {bonus || total ? null : (
          <details open={DETAILS.some((key) => cells[key] && key !== "employmentWages")}>
            <summary className="min-h-11 cursor-pointer content-center font-bold">
              標準報酬月額・勤怠
            </summary>
            <div className={grid}>{DETAILS.map((key) => field(key))}</div>
          </details>
        )}
        {field("memo")}
        {selected ? (
          <FormField label="理由" htmlFor="prior-reason" required>
            <Textarea
              id="prior-reason"
              rows={2}
              value={reason}
              onChange={(event) => {
                setReason(event.target.value);
                setPreview(null);
              }}
            />
          </FormField>
        ) : null}
        {preview ? (
          <div role="alert">
            <Issues rows={preview.rows} />
          </div>
        ) : null}
        {error ? (
          <p role="alert" className="text-danger">
            {error}
          </p>
        ) : null}
        <div className="flex flex-wrap items-center gap-3">
          <Button
            variant="primary"
            disabled={pending || (preview !== null && !preview.ready)}
            onClick={save}
          >
            {selected ? "訂正を保存する" : "登録する"}
          </Button>
          {selected ? (
            <Button
              variant="ghost"
              disabled={pending || !reason.trim()}
              onClick={() => setRemoving(true)}
            >
              削除する
            </Button>
          ) : null}
          <span className="text-muted">仕訳は作成しません</span>
        </div>
      </fieldset>
      <ConfirmDialog
        open={removing}
        title={selected ? `${priorLabel(selected)}を削除しますか` : ""}
        confirmLabel="削除する"
        variant="danger"
        pending={pending}
        onConfirm={remove}
        onCancel={() => setRemoving(false)}
      >
        <p>年末調整・源泉徴収票の集計から外れます</p>
      </ConfirmDialog>
    </div>
  );
}
