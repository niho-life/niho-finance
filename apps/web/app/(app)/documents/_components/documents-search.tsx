"use client";

import {
  DOCUMENT_KIND_LABELS,
  type DocumentKind,
  isCalendarDate,
  type DocumentTab,
} from "@niho-finance/ledger";
import Form from "next/form";
import Link from "next/link";
import { useEffect, useId, useRef, useState, type ChangeEvent, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { MoneyInput } from "@/components/ui/money-input";

/** The conditions as the fields show them (what the URL says, even when it did not parse). */
export interface SearchValues {
  tab: DocumentTab;
  from: string;
  to: string;
  amountMin: string;
  amountMax: string;
  partner: string;
  kind: string;
  status: string;
  view: "table" | "gallery";
  q: string;
}

interface SearchProps {
  values: SearchValues;
  statusFilters: ReactNode;
  displayModes: ReactNode;
  /** Active partners' names (the datalist of 取引先). */
  partnerNames: readonly string[];
  /** A condition is set: the phone's 「検索の条件」 starts open and 「条件を消す」 shows. */
  narrowed: boolean;
  /** The list without conditions, on the same tab. */
  clearHref: string;
  /** Why the URL's conditions were not used (shown above the fields). */
  error: string | null;
  kinds: readonly { value: DocumentKind; count: number }[];
}

const LABEL = "text-[12px] font-bold text-muted";

/** A date sends the form once it is a whole date (or empty), after typing pauses. */
const DATE_DELAY_MS = 600;

function SearchForm({
  values,
  statusFilters,
  displayModes,
  listId,
  narrowed,
  clearHref,
  kinds,
}: {
  values: SearchValues;
  statusFilters: ReactNode;
  displayModes: ReactNode;
  listId: string;
  narrowed: boolean;
  clearHref: string;
  kinds: SearchProps["kinds"];
}) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  function submitDate(event: ChangeEvent<HTMLInputElement>) {
    const { form, value } = event.currentTarget;
    if (timer.current) clearTimeout(timer.current);
    // Typing a year goes through 0002, 0020, 0202 … : wait for a real date.
    if (value !== "" && !(isCalendarDate(value) && value >= "1900-01-01")) return;
    timer.current = setTimeout(() => form?.requestSubmit(), DATE_DELAY_MS);
  }

  const [expanded, setExpanded] = useState(
    Boolean(values.amountMin || values.amountMax || values.partner || values.q),
  );
  const conditionsId = useId();
  return (
    <Form action="/books" role="search" aria-label="証憑の検索" className="space-y-3">
      <input type="hidden" name="tab" value="evidence" />
      {values.tab === "voided" ? <input type="hidden" name="state" value="voided" /> : null}
      {values.status ? <input type="hidden" name="status" value={values.status} /> : null}
      {values.view === "gallery" ? <input type="hidden" name="view" value="gallery" /> : null}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {statusFilters}
        <label className="flex min-w-0 items-center gap-2">
          <span className={LABEL}>種類</span>
          <select
            name="kind"
            defaultValue={values.kind}
            onChange={(event) => event.currentTarget.form?.requestSubmit()}
            className="control"
          >
            <option value="">すべて</option>
            {kinds.map(({ value, count }) => (
              <option key={value} value={value}>
                {DOCUMENT_KIND_LABELS[value]}（{count.toLocaleString("ja-JP")}）
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="flex flex-col gap-x-2.5 gap-y-3 md:flex-row md:flex-wrap md:items-end">
        <fieldset className="min-w-0 md:basis-[270px]">
          <legend className={`mb-1 ${LABEL}`}>取引年月日</legend>
          <div className="flex items-center gap-1.5">
            <input
              name="from"
              type="date"
              aria-label="取引年月日の始まり"
              defaultValue={values.from}
              onChange={submitDate}
              className="control min-w-0 flex-1"
            />
            <span aria-hidden="true" className="text-muted">
              〜
            </span>
            <input
              name="to"
              type="date"
              aria-label="取引年月日の終わり"
              defaultValue={values.to}
              onChange={submitDate}
              className="control min-w-0 flex-1"
            />
          </div>
        </fieldset>
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls={conditionsId}
          className="self-start text-[13px] font-bold text-muted underline underline-offset-4 md:hidden"
          onClick={() => setExpanded(!expanded)}
        >
          条件
        </button>
        <div id={conditionsId} className={expanded ? "contents" : "hidden md:contents"}>
          <fieldset className="min-w-0 md:basis-[210px]">
            <legend className={`mb-1 ${LABEL}`}>金額（円）</legend>
            <div className="flex items-center gap-1.5">
              <MoneyInput
                name="amountMin"
                aria-label="金額の下限"
                placeholder="下限"
                defaultValue={values.amountMin}
                className="min-w-0 flex-1"
              />
              <span aria-hidden="true" className="text-muted">
                〜
              </span>
              <MoneyInput
                name="amountMax"
                aria-label="金額の上限"
                placeholder="上限"
                defaultValue={values.amountMax}
                className="min-w-0 flex-1"
              />
            </div>
          </fieldset>
          <label className="flex min-w-0 flex-col gap-1 md:basis-[145px]">
            <span className={LABEL}>取引先</span>
            <input
              name="partner"
              list={listId}
              defaultValue={values.partner}
              placeholder="名前の一部"
              autoComplete="off"
              maxLength={200}
              className="control"
            />
          </label>
          <label className="flex min-w-0 flex-col gap-1 md:basis-[190px]">
            <span className={LABEL}>キーワード</span>
            <input
              name="q"
              type="search"
              defaultValue={values.q}
              placeholder="ファイル名・メモ・取引先"
              maxLength={200}
              className="control"
            />
          </label>
        </div>
        <div className="flex min-h-10 items-center gap-3">
          <Button type="submit" size="sm">
            検索
          </Button>
          {narrowed ? (
            <Link
              href={clearHref}
              className="text-[13px] font-bold whitespace-nowrap text-muted underline underline-offset-4 hover:text-text"
            >
              条件を消す
            </Link>
          ) : null}
        </div>
        <div className="md:ml-auto">{displayModes}</div>
      </div>
    </Form>
  );
}

/**
 * 検索 of the list (13 §3.2): a GET form, so the URL is the truth and a reload or a shared link
 * shows the same rows. The select and the dates send it when they change; 「検索」 sends it too.
 * Phones keep the date range visible and fold the other conditions.
 */
export function DocumentsSearch({
  values,
  statusFilters,
  displayModes,
  partnerNames,
  narrowed,
  clearHref,
  error,
  kinds,
}: SearchProps) {
  const listId = useId();
  return (
    <div className="mb-4">
      {error ? (
        <p
          role="alert"
          className="mb-3 rounded-lg bg-danger-soft px-3 py-2 text-[13px] text-danger"
        >
          {error}（条件を外して一覧を表示しています）
        </p>
      ) : null}
      <datalist id={listId}>
        {partnerNames.map((name) => (
          <option key={name} value={name} />
        ))}
      </datalist>
      <SearchForm
        values={values}
        statusFilters={statusFilters}
        displayModes={displayModes}
        listId={listId}
        narrowed={narrowed}
        clearHref={clearHref}
        kinds={kinds}
      />
    </div>
  );
}
