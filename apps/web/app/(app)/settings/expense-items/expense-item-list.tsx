"use client";

import { BOOK_ONLY_REASONS, tenthsText } from "@niho-finance/ledger";
import { useId, useState, useTransition } from "react";
import { useFormSubmit } from "@/components/settings/inline";
import { FormError } from "@/components/settings/row-parts";
import { Button } from "@/components/ui/button";
import { FormField, Input, Select } from "@/components/ui/form";
import { PageHeader } from "@/components/ui/page-header";
import { Sheet } from "@/components/ui/sheet";
import { moveExpenseItemAction, saveExpenseItemAction } from "./actions";

interface Item {
  id: string;
  name: string;
  description: string | null;
  accountId: string;
  taxCategoryCode: string;
  accountName: string;
  taxName: string;
  isActive: boolean;
  transportDefault: boolean;
  unitPriceTenths: number | null;
  bookOnlyReason: string | null;
  problem: string | null;
}
interface Choice {
  id: string;
  name: string;
  isActive: boolean;
}

export function ExpenseItemList({
  items,
  accounts,
  taxes,
}: {
  items: Item[];
  accounts: Choice[];
  taxes: Choice[];
}) {
  const [selected, setSelected] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const current = items.find((item) => item.id === selected);
  const inactive = items.filter((item) => !item.isActive);
  const active = items.filter((item) => item.isActive);
  const shown = expanded ? [...active, ...inactive] : active;
  return (
    <>
      <PageHeader
        title="経費の種類"
        meta={`${active.length} 種類`}
        back={{ href: "/settings", label: "設定" }}
        actions={
          <Button variant="primary" size="sm" onClick={() => setSelected("")}>
            種類を追加
          </Button>
        }
      />
      <p className="mb-3 text-sm text-muted">承認時の勘定科目・税区分</p>
      <div className="divide-y divide-border border-y border-border">
        <div className="hidden gap-3 px-2 py-2 text-sm text-muted md:grid md:grid-cols-3">
          <span>経費の種類</span>
          <span>勘定科目</span>
          <span>税区分</span>
        </div>
        {shown.map((item) => (
          <button
            key={item.id}
            type="button"
            className="grid w-full gap-1 px-2 py-3 text-left hover:bg-surface-2 md:grid-cols-3 md:gap-3"
            onClick={() => setSelected(item.id)}
          >
            <span className="min-w-0 break-words font-semibold">
              {item.name}
              {!item.isActive ? <span className="ml-2 text-xs text-muted">無効</span> : null}
              {item.transportDefault ? (
                <span className="ml-2 text-xs text-muted">交通費の既定</span>
              ) : null}
            </span>
            <span className="text-sm text-muted">
              <span className="md:hidden">勘定科目 </span>
              {item.accountName}
            </span>
            <span className="text-sm text-muted">
              <span className="md:hidden">税区分 </span>
              {item.taxName}
            </span>
            {item.problem ? (
              <span className="text-sm text-danger md:col-span-3">{item.problem}</span>
            ) : null}
          </button>
        ))}
      </div>
      {inactive.length ? (
        <Button variant="ghost" onClick={() => setExpanded(!expanded)} aria-expanded={expanded}>
          {expanded ? "無効の種類を畳む" : `無効 ${inactive.length} 件を表示`}
        </Button>
      ) : null}
      {selected !== null ? (
        <ItemEditor
          key={selected}
          item={current}
          accounts={accounts}
          taxes={taxes}
          close={() => setSelected(null)}
        />
      ) : null}
    </>
  );
}

function ItemEditor({
  item,
  accounts,
  taxes,
  close,
}: {
  item?: Item;
  accounts: Choice[];
  taxes: Choice[];
  close: () => void;
}) {
  const id = useId();
  const [distance, setDistance] = useState(!!item?.unitPriceTenths);
  const [moveError, setMoveError] = useState<string | null>(null);
  const [moving, startTransition] = useTransition();
  const { onSubmit, pending, error } = useFormSubmit(saveExpenseItemAction, { onSuccess: close });
  function move(direction: "up" | "down") {
    if (!item) return;
    startTransition(async () => {
      const result = await moveExpenseItemAction(item.id, direction);
      setMoveError(result.ok ? null : result.error);
    });
  }
  return (
    <Sheet
      open
      title={item?.name ?? "種類の追加"}
      onClose={close}
      footer={
        <>
          <Button variant="ghost" onClick={close}>
            閉じる
          </Button>
          <Button variant="primary" type="submit" form={id} disabled={pending}>
            保存
          </Button>
        </>
      }
    >
      <form id={id} onSubmit={onSubmit} className="flex flex-col gap-4">
        {item ? <input type="hidden" name="id" value={item.id} /> : null}
        <FormField label="名前" htmlFor={`${id}-name`} required>
          <Input id={`${id}-name`} name="name" defaultValue={item?.name} maxLength={40} required />
        </FormField>
        <FormField label="申請する人への説明" htmlFor={`${id}-description`}>
          <Input
            id={`${id}-description`}
            name="description"
            defaultValue={item?.description ?? ""}
            maxLength={120}
          />
        </FormField>
        {(
          [
            { label: "勘定科目", name: "accountId", options: accounts },
            { label: "税区分", name: "taxCategoryCode", options: taxes },
          ] as const
        ).map(({ label, name, options }) => (
          <FormField key={name} label={label} htmlFor={`${id}-${name}`} required>
            <Select id={`${id}-${name}`} name={name} defaultValue={item?.[name] ?? ""} required>
              <option value="">選ぶ</option>
              {options
                .filter((option) => option.isActive || option.id === item?.[name])
                .map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.name}
                    {option.isActive ? "" : "（無効）"}
                  </option>
                ))}
              {item && !options.some((option) => option.id === item[name]) ? (
                <option value={item[name]}>設定済み（選び直してください）</option>
              ) : null}
            </Select>
          </FormField>
        ))}
        <FormField label="計算のしかた" htmlFor={id + "-calculation"}>
          <Select
            id={id + "-calculation"}
            name="calculation"
            value={distance ? "distance" : "amount"}
            onChange={(event) => setDistance(event.target.value === "distance")}
          >
            <option value="amount">金額を入れる</option>
            <option value="distance">距離 × 単価</option>
          </Select>
        </FormField>
        {distance ? (
          <FormField label="単価（円/km）" htmlFor={id + "-price"} required>
            <Input
              name="unitPrice"
              id={id + "-price"}
              inputMode="decimal"
              pattern="[0-9]+([.][0-9])?"
              required
              defaultValue={item?.unitPriceTenths ? tenthsText(item.unitPriceTenths) : ""}
            />
          </FormField>
        ) : null}
        <FormField label="登録番号が不要な特例" htmlFor={id + "-exception"}>
          <Select
            id={id + "-exception"}
            name="bookOnlyReason"
            defaultValue={item?.bookOnlyReason ?? ""}
          >
            <option value="">なし</option>
            {BOOK_ONLY_REASONS.filter(
              (reason) => !distance || reason.key !== "public_transport",
            ).map((reason) => (
              <option key={reason.key} value={reason.key}>
                {reason.label}
              </option>
            ))}
          </Select>
        </FormField>
        <label className="flex gap-2">
          <input name="isActive" type="checkbox" defaultChecked={item?.isActive ?? true} />
          有効にする
        </label>
        <label className="flex gap-2">
          <input
            name="transportDefault"
            type="checkbox"
            disabled={distance}
            defaultChecked={item?.transportDefault}
          />
          交通費の既定にする
        </label>
        {error ? <FormError error={error} /> : null}
        {item?.isActive ? (
          <div className="flex gap-2">
            <Button size="sm" variant="ghost" onClick={() => move("up")} disabled={moving}>
              上へ
            </Button>
            <Button size="sm" variant="ghost" onClick={() => move("down")} disabled={moving}>
              下へ
            </Button>
          </div>
        ) : null}
        {moveError ? <p role="alert">{moveError}</p> : null}
      </form>
    </Sheet>
  );
}
