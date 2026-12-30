"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Sheet } from "@/components/ui/sheet";
import { accountLabel, formatYenDisplay } from "@/lib/format";
import { TaxCategoryOptions } from "../../entries/_components/form-kit";
import {
  accountChoices,
  amountOf,
  bulkTargets,
  taxFits,
  type BulkDirection,
  type ClientStatementRow,
  type StatementOptions,
} from "./model";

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
  rows,
  options,
  onClose,
  onSubmit,
}: {
  rows: ClientStatementRow[];
  options: StatementOptions;
  onClose: () => void;
  onSubmit: (input: BulkRegistration) => void;
}) {
  const [sign, setSign] = useState<BulkDirection | "">("");
  const [accountId, setAccountId] = useState("");
  const [subAccountId, setSubAccountId] = useState("");
  const [taxCategoryCode, setTax] = useState("");
  const [partnerId, setPartnerId] = useState("");
  const [segmentId, setSegmentId] = useState("");
  const { targets, excluded, mixed, direction } = bulkTargets(rows, options.fiscalYears, sign);
  const accounts = direction
    ? accountChoices(direction, options).flatMap((group) => group.accounts)
    : [];
  const account = accounts.find((item) => item.id === accountId);
  const segmentRequired =
    options.showSegments && (account?.kind === "expense" || account?.kind === "revenue");
  const subs = options.subAccounts.filter((sub) => sub.isActive && sub.accountId === accountId);
  const total = targets.reduce((sum, row) => sum + amountOf(row), 0n);
  const count = targets.length;
  const active = (choices: StatementOptions["partners"] | StatementOptions["segments"]) =>
    choices
      .filter((item) => item.isActive)
      .map((item) => (
        <option key={item.id} value={item.id}>
          {item.name}
        </option>
      ));
  const field = "control block w-full min-w-0";
  return (
    <Sheet
      open
      title="科目を付けて登録"
      onClose={onClose}
      footer={
        <Button
          type="submit"
          form="bulk-register"
          disabled={!count || !accountId || !taxCategoryCode || (segmentRequired && !segmentId)}
        >
          {count} 件を登録する
        </Button>
      }
    >
      <form
        id="bulk-register"
        className="space-y-3 text-sm"
        onSubmit={(event) => {
          event.preventDefault();
          if (direction && count && accountId && taxCategoryCode)
            onSubmit({
              rows: targets,
              direction,
              accountId,
              subAccountId,
              taxCategoryCode,
              partnerId,
              segmentId,
            });
        }}
      >
        {mixed ? (
          <label className="block">
            入出金
            <select
              className={field}
              value={sign}
              required
              onChange={(event) => {
                setSign(event.target.value as BulkDirection | "");
                setAccountId("");
                setSubAccountId("");
                setTax("");
                setSegmentId("");
              }}
            >
              <option value="">選択</option>
              <option value="in">入金</option>
              <option value="out">出金</option>
            </select>
          </label>
        ) : null}
        <div aria-live="polite" className="rounded-card border border-border p-3">
          <strong>登録対象 {count} 件</strong>{" "}
          {direction === "in" ? "入金" : direction === "out" ? "出金" : ""}{" "}
          {formatYenDisplay(total < 0n ? -total : total)} 円
          {excluded.size ? (
            <ul className="mt-2 text-muted">
              {[...excluded].map(([reason, n]) => (
                <li key={reason}>
                  除外・{reason} {n} 件
                </li>
              ))}
            </ul>
          ) : null}
        </div>
        <label className="block">
          勘定科目
          <select
            className={field}
            required
            disabled={!count}
            value={accountId}
            onChange={(event) => {
              const account = accounts.find((a) => a.id === event.target.value);
              setAccountId(event.target.value);
              setSubAccountId("");
              setTax(
                direction && taxFits(account?.defaultTaxCategoryCode, direction)
                  ? (account?.defaultTaxCategoryCode ?? "")
                  : "",
              );
              const defaults = new Set(
                targets.map(
                  (row) =>
                    options.wallets.find((wallet) => wallet.id === row.walletId)?.defaultSegmentId,
                ),
              );
              setSegmentId(
                account?.defaultSegmentId ?? (defaults.size === 1 ? ([...defaults][0] ?? "") : ""),
              );
            }}
          >
            <option value="">選択</option>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {accountLabel(a, accounts)}
              </option>
            ))}
          </select>
        </label>
        {subs.length ? (
          <label className="block">
            補助科目
            <select
              className={field}
              value={subAccountId}
              onChange={(event) => setSubAccountId(event.target.value)}
            >
              <option value="">なし</option>
              {subs.map((sub) => (
                <option key={sub.id} value={sub.id}>
                  {sub.name}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <label className="block">
          税区分
          <select
            className={field}
            required
            value={taxCategoryCode}
            onChange={(event) => setTax(event.target.value)}
          >
            <option value="">選択</option>
            <TaxCategoryOptions
              categories={options.taxCategories.filter(
                (c) => c.isActive && direction && taxFits(c.code, direction),
              )}
              first={direction === "in" ? "sales" : "purchase"}
            />
          </select>
        </label>
        <label className="block">
          取引先
          <select
            className={field}
            value={partnerId}
            onChange={(event) => setPartnerId(event.target.value)}
          >
            <option value="">なし</option>
            {active(options.partners)}
          </select>
        </label>
        {options.showSegments ? (
          <label className="block">
            セグメント{segmentRequired ? "（必須）" : ""}
            <select
              required={segmentRequired}
              className={field}
              value={segmentId}
              onChange={(event) => setSegmentId(event.target.value)}
            >
              <option value="">選択</option>
              {active(options.segments)}
            </select>
          </label>
        ) : null}
      </form>
    </Sheet>
  );
}
