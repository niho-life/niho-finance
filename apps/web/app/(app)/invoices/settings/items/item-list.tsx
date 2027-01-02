"use client";

import type { InvoiceItemValues } from "@niho-finance/db";
import { SALES_TAX_CATEGORY_CHOICES } from "@niho-finance/ledger";
import { useState, useTransition } from "react";
import { Button, buttonClass } from "@/components/ui/button";
import { FormField, Input, Select } from "@/components/ui/form";
import { PageHeader } from "@/components/ui/page-header";
import { Sheet } from "@/components/ui/sheet";
import { useToast } from "@/components/ui/toast";
import { itemPriceLabel } from "@/components/invoice-item-values";
import type { ActionError } from "@/lib/action-types";
import {
  importItemsAction,
  previewItemsAction,
  previousItemsAction,
  registerItemsAction,
  saveItemAction,
  toggleItemAction,
} from "./actions";

type Item = InvoiceItemValues & { id: string };
type Preview = Extract<Awaited<ReturnType<typeof previewItemsAction>>, { ok: true }>["data"];
type Previous = Extract<Awaited<ReturnType<typeof previousItemsAction>>, { ok: true }>["data"];

function details(item: InvoiceItemValues) {
  const tax = SALES_TAX_CATEGORY_CHOICES.find((c) => c.code === item.taxCategoryCode)?.label;
  return [item.code, itemPriceLabel(item), item.unit, tax].filter(Boolean).join(" ・ ");
}

function Fields({ item, errors }: { item: Item | undefined; errors: Record<string, string> }) {
  return (
    <>
      <input type="hidden" name="id" value={item?.id ?? ""} />
      <FormField label="品名" htmlFor="name" required error={errors.name}>
        <Input name="name" id="name" required maxLength={200} defaultValue={item?.name} />
      </FormField>
      <FormField label="コード" htmlFor="code" error={errors.code}>
        <Input name="code" id="code" maxLength={30} defaultValue={item?.code ?? ""} />
      </FormField>
      <FormField label="単価（円）" htmlFor="unitPrice" error={errors.unitPrice}>
        <Input
          name="unitPrice"
          id="unitPrice"
          inputMode="decimal"
          defaultValue={item?.unitPrice ?? ""}
        />
      </FormField>
      <FormField label="単価の税" htmlFor="pricesIncludeTax">
        <Select
          name="pricesIncludeTax"
          id="pricesIncludeTax"
          defaultValue={String(item?.pricesIncludeTax ?? false)}
        >
          <option value="false">税抜</option>
          <option value="true">税込</option>
        </Select>
      </FormField>
      <FormField label="単位" htmlFor="unit" error={errors.unit}>
        <Input name="unit" id="unit" maxLength={20} defaultValue={item?.unit ?? ""} />
      </FormField>
      <FormField label="税区分" htmlFor="taxCategoryCode" required>
        <Select
          name="taxCategoryCode"
          id="taxCategoryCode"
          defaultValue={item?.taxCategoryCode ?? "sales_10"}
        >
          {SALES_TAX_CATEGORY_CHOICES.map(({ code, label }) => (
            <option value={code} key={code}>
              {label}
            </option>
          ))}
        </Select>
      </FormField>
    </>
  );
}

export function ItemList({ items, csv }: { items: Item[]; csv: string }) {
  const [query, setQuery] = useState("");
  const [panel, setPanel] = useState<"edit" | "previous" | "csv" | null>(null);
  const [item, setItem] = useState<Item>();
  const [previous, setPrevious] = useState<Previous>([]);
  const [preview, setPreview] = useState<Preview>();
  const [error, setError] = useState<ActionError>();
  const [all, setAll] = useState(false);
  const toast = useToast();
  const [pending, start] = useTransition();
  const term = query.normalize("NFKC").trim().toLowerCase();
  const shown = items.filter(
    (row) =>
      row.name.normalize("NFKC").toLowerCase().includes(term) ||
      row.code?.toLowerCase().includes(term),
  );
  function open(next: typeof panel, selected?: Item) {
    setError(undefined);
    setAll(false);
    setItem(selected);
    setPreview(undefined);
    setPanel(next);
  }
  function save(action: () => ReturnType<typeof saveItemAction>) {
    start(async () => {
      const result = await action();
      if (result.ok) {
        open(null);
        toast("保存しました");
      } else setError(result);
    });
  }
  function choosePrevious() {
    start(async () => {
      const result = await previousItemsAction();
      if (result.ok) {
        setPrevious(result.data);
        open("previous");
      } else setError(result);
    });
  }
  function inspect(form: FormData) {
    start(async () => {
      setError(undefined);
      const result = await previewItemsAction(form);
      if (result.ok) setPreview(result.data);
      else setError(result);
    });
  }
  return (
    <div className="grid min-w-0 grid-cols-1 gap-3 break-words [&_button]:min-h-11 [&_input]:min-h-11 [&_select]:min-h-11">
      <PageHeader
        title="品目"
        back={{ href: "/invoices/settings", label: "書類" }}
        actions={
          <Button variant="primary" disabled={pending} onClick={() => open("edit")}>
            品目を追加
          </Button>
        }
      />
      <div className="flex flex-wrap gap-2">
        <Button disabled={pending} onClick={choosePrevious}>
          前の書類から選ぶ
        </Button>
        <a
          className={buttonClass({ className: "min-h-11" })}
          href={"data:text/csv;charset=utf-8," + encodeURIComponent(csv)}
          download="品目.csv"
        >
          CSV を書き出す
        </a>
        <Button disabled={pending} onClick={() => open("csv")}>
          CSV を取り込む
        </Button>
      </div>
      {!panel && error && (
        <p role="alert" className="text-sm text-danger">
          {error.error}
        </p>
      )}
      <Input
        type="search"
        aria-label="品名・コード"
        placeholder="品名・コードで探す"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      <div className="divide-y divide-border border-y border-border">
        {shown.map((row) => (
          <button
            key={row.id}
            type="button"
            disabled={pending}
            className="grid w-full min-w-0 grid-cols-1 gap-1 px-2 py-3 text-left hover:bg-surface-2 md:grid-cols-[minmax(0,1fr)_minmax(0,2fr)_auto]"
            onClick={() => open("edit", row)}
          >
            <span className="font-semibold">{row.name}</span>
            <span className="text-sm text-muted">{details(row)}</span>
            <span className="text-sm">{row.isActive ? "" : "停止中"}</span>
          </button>
        ))}
        {!shown.length && <p className="py-3 text-sm text-muted">品目がありません</p>}
      </div>
      <Sheet
        open={panel !== null}
        onClose={() => {
          if (!pending) open(null);
        }}
        title={
          panel === "csv"
            ? "CSV の取り込み"
            : panel === "previous"
              ? "前の書類から選ぶ"
              : item
                ? "品目の編集"
                : "品目の追加"
        }
      >
        <form
          className="grid min-w-0 grid-cols-1 gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (pending) return;
            const form = new FormData(event.currentTarget);
            if (panel === "csv" && !preview) inspect(form);
            else
              save(() =>
                panel === "csv"
                  ? importItemsAction(form)
                  : panel === "previous"
                    ? registerItemsAction(form)
                    : saveItemAction(form),
              );
          }}
        >
          {panel === "edit" && <Fields item={item} errors={error?.fieldErrors ?? {}} />}
          {panel === "previous" && previous.length > 1 && (
            <label className="flex min-h-11 items-center gap-3 border-b border-border font-bold">
              <input
                type="checkbox"
                checked={all}
                className="size-5 shrink-0"
                onChange={(event) => {
                  const { checked, form } = event.currentTarget;
                  setAll(checked);
                  form
                    ?.querySelectorAll<HTMLInputElement>('input[name="name"]')
                    .forEach((box) => (box.checked = checked));
                }}
              />
              すべて選ぶ
            </label>
          )}
          {panel === "previous" &&
            (previous.length ? (
              previous.map((row) => (
                <label className="flex min-h-11 items-center gap-3 py-2" key={row.name}>
                  <input type="checkbox" name="name" value={row.name} className="size-5 shrink-0" />
                  <span className="min-w-0">
                    {row.name}（{row.count} 回）
                    <span className="block text-sm text-muted">{details(row)}</span>
                  </span>
                </label>
              ))
            ) : (
              <p>候補がありません</p>
            ))}
          {panel === "csv" && (
            <>
              <Input
                className="max-w-full"
                disabled={pending}
                type="file"
                name="file"
                accept=".csv"
                aria-label="CSV"
                required
                onChange={() => {
                  setPreview(undefined);
                  setError(undefined);
                }}
              />
              {preview && (
                <>
                  <p>
                    追加 {preview.add} 件・変更 {preview.update} 件・変更なし {preview.unchanged} 件
                  </p>
                  <input type="hidden" name="token" value={preview.token} />
                  {preview.errors.map(({ row, message }) => (
                    <p key={row} role="alert" className="text-sm text-danger">
                      {row} 行目 {message}
                    </p>
                  ))}
                </>
              )}
            </>
          )}
          {error && !Object.keys(error.fieldErrors).length && (
            <p role="alert" className="text-sm text-danger">
              {error.error}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button
              variant="primary"
              type="submit"
              disabled={
                pending ||
                (panel === "previous" && !previous.length) ||
                (!!preview && (!!preview.errors.length || !(preview.add + preview.update)))
              }
            >
              {panel === "csv" && !preview ? "内容を確かめる" : item ? "保存" : "登録"}
            </Button>
            {item && (
              <Button
                disabled={pending}
                onClick={() => save(() => toggleItemAction(item.id, !item.isActive))}
              >
                {item.isActive ? "停止する" : "使用中に戻す"}
              </Button>
            )}
          </div>
        </form>
      </Sheet>
    </div>
  );
}
