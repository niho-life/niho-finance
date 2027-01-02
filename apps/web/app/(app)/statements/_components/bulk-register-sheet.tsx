"use client";

import { DealField } from "@/components/entry-deal";
import type { DocumentDeal } from "@niho-finance/db";
import { ACCOUNT_KIND_LABELS } from "@niho-finance/ledger";
import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { FormField, Select } from "@/components/ui/form";
import { Sheet } from "@/components/ui/sheet";
import { accountLabel, formatYenDisplay } from "@/lib/format";
import { TaxCategoryOptions } from "../../entries/_components/form-kit";
import {
  accountChoices,
  accountTaxOn,
  amountOf,
  bulkTargets,
  taxFits,
  type BulkDirection,
  type ClientStatementRow,
  type StatementOptions,
} from "./model";

const DIRECTION_LABELS: Record<BulkDirection, string> = { in: "入金", out: "出金" };

export interface BulkRegistration {
  rows: ClientStatementRow[];
  direction: BulkDirection;
  accountId: string;
  subAccountId: string;
  taxCategoryCode: string;
  partnerId: string;
  segmentId: string;
}

export function BulkRegisterSheet({
  deal,
  rows,
  options,
  onClose,
  onSubmit,
}: {
  deal?: DocumentDeal | null;
  rows: ClientStatementRow[];
  options: StatementOptions;
  onClose: () => void;
  onSubmit: (input: BulkRegistration, dealId?: string) => void;
}) {
  const [dealId, setDealId] = useState("");
  const id = useId();
  const [sign, setSign] = useState<BulkDirection | "">("");
  const [accountId, setAccountId] = useState("");
  const [subAccountId, setSubAccountId] = useState("");
  const [taxCategoryCode, setTax] = useState("");
  const [partnerId, setPartnerId] = useState("");
  const [segmentId, setSegmentId] = useState("");
  const { targets, excluded, counts, direction } = bulkTargets(rows, options.fiscalYears, sign);
  const groups = accountChoices(direction, options);
  const account = groups.flatMap((group) => group.accounts).find((item) => item.id === accountId);
  const segmentRequired =
    options.showSegments && (account?.kind === "expense" || account?.kind === "revenue");
  const subs = options.subAccounts.filter((sub) => sub.isActive && sub.accountId === accountId);
  const total = targets.reduce((sum, row) => sum + amountOf(row), 0n);
  const count = targets.length;
  const firstDate = targets.map((row) => row.txnDate).sort()[0];
  const active = (choices: StatementOptions["partners"] | StatementOptions["segments"]) =>
    choices
      .filter((item) => item.isActive)
      .map((item) => (
        <option key={item.id} value={item.id}>
          {item.name}
        </option>
      ));

  function chooseDirection(next: BulkDirection) {
    setSign(next);
    setAccountId("");
    setSubAccountId("");
    setTax("");
    setSegmentId("");
  }

  function chooseAccount(next: string) {
    const chosen = groups.flatMap((group) => group.accounts).find((item) => item.id === next);
    setAccountId(next);
    setSubAccountId("");
    // Lines on both sides of a change of rate leave it to the person.
    const taxes = new Set(targets.map((row) => accountTaxOn(chosen, direction, row.txnDate)));
    setTax(taxes.size === 1 ? ([...taxes][0] ?? "") : "");
    const defaults = new Set(
      targets.map(
        (row) => options.wallets.find((wallet) => wallet.id === row.walletId)?.defaultSegmentId,
      ),
    );
    setSegmentId(chosen?.defaultSegmentId ?? (defaults.size === 1 ? ([...defaults][0] ?? "") : ""));
  }

  return (
    <Sheet
      open
      title="科目を付けて登録"
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            キャンセル
          </Button>
          <Button
            type="submit"
            form={`${id}-form`}
            variant="primary"
            disabled={!count || !accountId || !taxCategoryCode || (segmentRequired && !segmentId)}
          >
            {count} 件を登録する
          </Button>
        </>
      }
    >
      <form
        id={`${id}-form`}
        className="grid gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (count && accountId && taxCategoryCode) {
            const input = {
              rows: targets,
              direction,
              accountId,
              subAccountId,
              taxCategoryCode,
              partnerId,
              segmentId,
            };
            if (dealId) onSubmit(input, dealId);
            else onSubmit(input);
          }
        }}
      >
        {counts.in && counts.out ? (
          <div role="radiogroup" aria-label="入出金" className="flex flex-wrap gap-1.5">
            {(["out", "in"] as const).map((value) => (
              <label
                key={value}
                className={`inline-flex min-h-11 cursor-pointer items-center gap-1.5 rounded-full border px-3 text-[13px] font-bold ${
                  direction === value ? "border-text text-text" : "border-border text-muted"
                }`}
              >
                <input
                  type="radio"
                  name={`${id}-direction`}
                  value={value}
                  checked={direction === value}
                  onChange={() => chooseDirection(value)}
                  className="size-3.5 accent-[var(--primary)]"
                />
                {DIRECTION_LABELS[value]} {counts[value]} 件
              </label>
            ))}
          </div>
        ) : null}
        <div aria-live="polite" className="text-sm">
          <p>
            <b>
              {DIRECTION_LABELS[direction]} <span className="num">{count}</span> 件
            </b>{" "}
            · 合計 <span className="num">{formatYenDisplay(total < 0n ? -total : total)}</span> 円
          </p>
          {excluded.size ? (
            <p className="mt-1 text-[13px] text-muted">
              対象外: {[...excluded].map(([reason, n]) => `${reason} ${n} 件`).join("、")}
            </p>
          ) : null}
        </div>
        <FormField label="科目" htmlFor={`${id}-account`} required>
          <Select
            id={`${id}-account`}
            required
            disabled={!count}
            value={accountId}
            onChange={(event) => chooseAccount(event.currentTarget.value)}
          >
            <option value="">選んでください</option>
            {groups.map((group) => (
              <optgroup key={group.kind} label={ACCOUNT_KIND_LABELS[group.kind]}>
                {group.accounts.map((item) => (
                  <option key={item.id} value={item.id}>
                    {accountLabel(item, group.accounts)}
                  </option>
                ))}
              </optgroup>
            ))}
          </Select>
        </FormField>
        {subs.length ? (
          <FormField label="補助科目" htmlFor={`${id}-sub`}>
            <Select
              id={`${id}-sub`}
              value={subAccountId}
              onChange={(event) => setSubAccountId(event.currentTarget.value)}
            >
              <option value="">なし</option>
              {subs.map((sub) => (
                <option key={sub.id} value={sub.id}>
                  {sub.name}
                </option>
              ))}
            </Select>
          </FormField>
        ) : null}
        <FormField label="税区分" htmlFor={`${id}-tax`} required>
          <Select
            id={`${id}-tax`}
            required
            value={taxCategoryCode}
            onChange={(event) => setTax(event.currentTarget.value)}
          >
            <option value="">選んでください</option>
            <TaxCategoryOptions
              categories={options.taxCategories.filter(
                (category) => category.isActive && taxFits(category.code, direction),
              )}
              first={direction === "in" ? "sales" : "purchase"}
              date={firstDate}
              selected={taxCategoryCode}
            />
          </Select>
        </FormField>
        <FormField label="取引先" htmlFor={`${id}-partner`}>
          <Select
            id={`${id}-partner`}
            value={partnerId}
            onChange={(event) => setPartnerId(event.currentTarget.value)}
          >
            <option value="">なし</option>
            {active(options.partners)}
          </Select>
        </FormField>
        <DealField deal={deal} partnerId={partnerId} value={dealId} onChange={setDealId} />
        {options.showSegments ? (
          <FormField label="セグメント" htmlFor={`${id}-segment`} required={segmentRequired}>
            <Select
              id={`${id}-segment`}
              required={segmentRequired}
              value={segmentId}
              onChange={(event) => setSegmentId(event.currentTarget.value)}
            >
              <option value="">{segmentRequired ? "選んでください" : "なし"}</option>
              {active(options.segments)}
            </Select>
          </FormField>
        ) : null}
      </form>
    </Sheet>
  );
}
