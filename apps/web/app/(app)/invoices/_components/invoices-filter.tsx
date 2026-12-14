"use client";

import type { InvoiceStatusFilter, InvoiceTypeFilter } from "@niho-finance/db";
import Form from "next/form";
import Link from "next/link";
import { AutoSubmitSelect } from "@/components/ui/auto-submit-select";
import { Button } from "@/components/ui/button";
import { invoicesQuery } from "./list-query";

export interface InvoiceFilterValues {
  type: InvoiceTypeFilter;
  status: InvoiceStatusFilter;
  partner: string;
  q: string;
}

const TYPE_CHOICES: readonly { value: InvoiceTypeFilter; label: string }[] = [
  { value: "all", label: "すべての書類" },
  { value: "quote", label: "見積書" },
  { value: "invoice", label: "請求書" },
  { value: "delivery", label: "納品書" },
];

const COMMON_STATES: readonly { value: InvoiceStatusFilter; label: string }[] = [
  { value: "active", label: "有効な書類" },
  { value: "draft", label: "下書き" },
  { value: "unsent", label: "未送付" },
  { value: "sent", label: "送付済み" },
  { value: "paid", label: "入金済み" },
];
const OTHER_STATES: readonly { value: InvoiceStatusFilter; label: string }[] = [
  { value: "void", label: "無効" },
  { value: "open", label: "未完了" },
  { value: "issued", label: "発行済み（送付済みを含む）" },
  { value: "all", label: "すべての状態" },
];

/**
 * 絞り込み of the list (18 §7): a GET form, so the URL is the truth. The selects send the form when
 * they change; 「絞り込む」 sends the search (and everything without JS).
 */
export function InvoicesFilter({
  values,
  partners,
  filtered,
}: {
  values: InvoiceFilterValues;
  partners: readonly { value: string; label: string }[];
  /** Something other than the default is chosen: offer to clear it. */
  filtered: boolean;
}) {
  const label = "flex min-w-0 flex-col gap-1";
  const caption = "text-[12px] font-bold text-muted";
  const otherState = OTHER_STATES.find((choice) => choice.value === values.status);
  function stateLink(choice: { value: InvoiceStatusFilter; label: string }) {
    const query = invoicesQuery({ ...values, status: choice.value });
    const active = values.status === choice.value;
    return (
      <Link
        key={choice.value}
        href={query ? `/invoices?${query}` : "/invoices"}
        aria-current={active ? "page" : undefined}
        className={`inline-flex min-h-9 items-center rounded-lg px-2.5 text-[13px] ${active ? "bg-primary-soft font-bold text-primary-ink" : "text-muted hover:bg-surface-2 hover:text-text"}`}
      >
        {choice.label}
      </Link>
    );
  }
  return (
    <>
      <nav aria-label="書類の種別" className="mb-3 flex flex-wrap gap-x-4 border-b border-border">
        {TYPE_CHOICES.map((choice) => {
          const query = invoicesQuery({ ...values, type: choice.value });
          const active = values.type === choice.value;
          return (
            <Link
              key={choice.value}
              href={query ? `/invoices?${query}` : "/invoices"}
              aria-current={active ? "page" : undefined}
              className={`inline-flex min-h-10 items-center border-b-2 px-1 text-[14px] font-bold ${active ? "border-primary text-primary-ink" : "border-transparent text-muted hover:text-text"}`}
            >
              {choice.label}
            </Link>
          );
        })}
      </nav>
      <nav aria-label="書類の状態" className="mb-3 flex flex-wrap items-start gap-1.5">
        {COMMON_STATES.map(stateLink)}
        <details className="relative min-w-0">
          <summary className="min-h-9 cursor-pointer content-center rounded-lg px-2.5 text-[13px] text-muted hover:bg-surface-2">
            {otherState?.label ?? "その他の状態"}
          </summary>
          <div className="z-20 grid w-max max-w-[calc(100vw-2rem)] rounded-lg border border-border bg-surface p-1 shadow-float sm:absolute sm:left-0">
            {OTHER_STATES.map(stateLink)}
          </div>
        </details>
      </nav>
      <Form action="/invoices" role="search" aria-label="請求・見積の絞り込み" className="mb-4">
        <input name="type" type="hidden" value={values.type} />
        <input name="status" type="hidden" value={values.status} />
        <div className="grid grid-cols-2 gap-3">
          <label className={label}>
            <span className={caption}>取引先</span>
            <AutoSubmitSelect name="partner" defaultValue={values.partner}>
              <option value="">すべての取引先</option>
              {partners.map((partner) => (
                <option key={partner.value} value={partner.value}>
                  {partner.label}
                </option>
              ))}
            </AutoSubmitSelect>
          </label>
          <label className={label}>
            <span className={caption}>検索</span>
            <input
              name="q"
              type="search"
              defaultValue={values.q}
              maxLength={100}
              placeholder="番号・件名"
              className="control"
            />
          </label>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <Button type="submit" size="sm">
            絞り込む
          </Button>
          {filtered ? (
            <Link
              href="/invoices"
              className="text-[13px] font-bold text-muted underline underline-offset-4 hover:text-text"
            >
              絞り込みを外す
            </Link>
          ) : null}
        </div>
      </Form>
    </>
  );
}
