"use client";

import { offersTaxCategory, taxCategoryCodeOn } from "@niho-finance/ledger";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { FormField, Input, Select } from "@/components/ui/form";
import { MoneyInput } from "@/components/ui/money-input";
import { useToast } from "@/components/ui/toast";
import { detailHref } from "../../../../invoices/_components/list-query";
import { postSupplierOrderPayableAction } from "../../../_components/supplier-document-actions";

export function PurchasePayableForm({
  id,
  list,
  partnerId,
  partnerName,
  title,
  today,
  due,
  amount,
  accountId,
  taxCode,
  accounts,
  taxes,
  segments,
  segmentId,
}: {
  id: string;
  list: string;
  partnerId: string;
  partnerName: string;
  title: string;
  today: string;
  due: string;
  amount: string;
  accountId: string;
  taxCode: string;
  accounts: { id: string; code: string; name: string }[];
  taxes: { code: string; name: string }[];
  segments: { id: string; name: string }[];
  segmentId: string;
}) {
  const key = useRef<string | null>(null);
  const [pending, start] = useTransition();
  const [money, setMoney] = useState(amount);
  const [date, setDate] = useState(today);
  const [chosenAccount, setChosenAccount] = useState(accountId);
  /** 税区分 picked by hand; until then the partner's, on the date (02 §3). */
  const [chosenTax, setChosenTax] = useState<string | null>(null);
  const tax =
    chosenTax ??
    taxCategoryCodeOn(taxCode, {
      date,
      origin: "default",
      accountCode: accounts.find((account) => account.id === chosenAccount)?.code,
    });
  const [error, setError] = useState("");
  const router = useRouter();
  const toast = useToast();
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const requestKey = key.current ?? (key.current = crypto.randomUUID());
    setError("");
    start(async () => {
      const result = await postSupplierOrderPayableAction(id, requestKey, {
        type: "expense",
        timing: "later",
        counterpart: "",
        partnerId,
        amount: money,
        entryDate: data.get("date"),
        description: data.get("title"),
        dueDate: data.get("due"),
        accountId: data.get("account"),
        taxCategoryCode: data.get("tax"),
        segmentId: data.get("segment"),
        memoTagIds: [],
        documentId: "",
      });
      if (!result.ok) return setError(result.error);
      toast("支払予定を登録しました");
      router.push(detailHref(id, list));
    });
  }
  return (
    <form onSubmit={submit} className="max-w-xl space-y-4">
      <p className="text-sm">
        取引先 <b>{partnerName}</b>
      </p>
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
      <FormField label="件名" htmlFor="order-pay-title" required>
        <Input id="order-pay-title" name="title" defaultValue={title} required />
      </FormField>
      <FormField label="金額（円）" htmlFor="order-pay-amount" required>
        <MoneyInput id="order-pay-amount" value={money} onValueChange={setMoney} required />
      </FormField>
      <div className="grid gap-3 sm:grid-cols-2">
        <FormField label="発生日" htmlFor="order-pay-date" required>
          <Input
            id="order-pay-date"
            name="date"
            type="date"
            value={date}
            onChange={(event) => setDate(event.currentTarget.value)}
            required
          />
        </FormField>
        <FormField label="支払予定日" htmlFor="order-pay-due" required>
          <Input id="order-pay-due" name="due" type="date" defaultValue={due} required />
        </FormField>
      </div>
      <FormField label="科目" htmlFor="order-pay-account" required>
        <Select
          id="order-pay-account"
          name="account"
          value={chosenAccount}
          onChange={(event) => setChosenAccount(event.currentTarget.value)}
          required
        >
          <option value="">科目を選ぶ</option>
          {accounts.map(({ id, name }) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </Select>
      </FormField>
      <FormField label="税区分" htmlFor="order-pay-tax" required>
        <Select
          id="order-pay-tax"
          name="tax"
          value={tax}
          onChange={(event) => setChosenTax(event.currentTarget.value)}
          required
        >
          <option value="">税区分を選ぶ</option>
          {taxes
            .filter(({ code }) => offersTaxCategory(code, date, tax))
            .map(({ code, name }) => (
              <option key={code} value={code}>
                {name}
              </option>
            ))}
        </Select>
      </FormField>
      {segments.length ? (
        <FormField label="セグメント" htmlFor="order-pay-segment" required>
          <Select id="order-pay-segment" name="segment" defaultValue={segmentId} required>
            <option value="">セグメントを選ぶ</option>
            {segments.map(({ id, name }) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </Select>
        </FormField>
      ) : null}
      <Button variant="primary" type="submit" disabled={pending}>
        支払予定を登録
      </Button>
    </form>
  );
}
