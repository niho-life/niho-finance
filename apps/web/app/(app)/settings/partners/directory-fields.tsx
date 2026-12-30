"use client";

import { BillingFields } from "../../invoices/settings/billing-settings-form";
import type { getPartnerDirectory } from "@niho-finance/db";
import { FEE_WITHHOLDING_KINDS, FEE_WITHHOLDING_LABELS } from "@niho-finance/ledger";
import { cloneElement, useId, useState, useTransition, type ReactElement } from "react";
import { useFormSubmit } from "@/components/settings/inline";
import { FormError } from "@/components/settings/row-parts";
import { Button } from "@/components/ui/button";
import { MaskedValue } from "@/components/ui/masked-value";
import { useToast } from "@/components/ui/toast";
import {
  savePayerNameAction,
  revealPartnerBankAction,
  savePartnerContactAction,
  savePartnerPaymentAction,
  searchPartnerBankAction,
} from "./actions";

type Directory = NonNullable<Awaited<ReturnType<typeof getPartnerDirectory>>>;
type Option = { code: string; name: string };

function Field({
  label,
  children,
  help,
}: {
  label: string;
  children: ReactElement<{ id?: string; "aria-describedby"?: string }>;
  help?: string;
}) {
  const id = useId();
  const helpId = help ? `${id}-help` : undefined;
  return (
    <div className="grid min-w-0 gap-1 text-sm">
      <label htmlFor={id} className="font-bold">
        {label}
      </label>
      {cloneElement(children, { id, "aria-describedby": helpId })}
      {help ? (
        <span id={helpId} className="text-xs text-muted">
          {help}
        </span>
      ) : null}
    </div>
  );
}

function ContactFields({ id, data }: { id: string; data: Directory }) {
  const toast = useToast();
  const form = useFormSubmit((input) => savePartnerContactAction(id, input), {
    reset: false,
    onSuccess: () => toast("請求書の宛先を保存しました"),
  });
  return (
    <section
      aria-labelledby="partner-invoice-recipient"
      className="mb-7 border-t border-border pt-4"
    >
      <h2 id="partner-invoice-recipient" className="mb-3 font-bold">
        請求書の宛先
      </h2>
      <form onSubmit={form.onSubmit} className="grid gap-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="正式な名前" help="請求書の宛名に入ります">
            <input
              name="legalName"
              className="control w-full"
              maxLength={200}
              defaultValue={data.legalName ?? ""}
            />
          </Field>
          <Field label="敬称">
            <select
              name="recipientHonorific"
              className="control w-full"
              defaultValue={data.recipientHonorific ?? ""}
            >
              <option value="">自動（御中・様）</option>
              <option value="company">御中</option>
              <option value="individual">様</option>
              <option value="none">なし</option>
            </select>
          </Field>
          <Field label="担当者">
            <input
              name="contactName"
              className="control w-full"
              maxLength={120}
              defaultValue={data.contactName ?? ""}
            />
          </Field>
          <Field label="法人・個人">
            <select
              name="isIndividual"
              className="control w-full"
              defaultValue={
                data.isIndividual === null ? "" : data.isIndividual ? "individual" : "company"
              }
            >
              <option value="">未確認</option>
              <option value="company">法人</option>
              <option value="individual">個人</option>
            </select>
          </Field>
          <Field label="住所">
            <input
              name="address"
              className="control w-full"
              maxLength={500}
              defaultValue={data.address ?? ""}
            />
          </Field>
          <Field label="書類送付の既定 CC" help="カンマ・空白区切りで 5 件まで">
            <input
              name="invoiceCc"
              className="control w-full"
              maxLength={1280}
              defaultValue={data.invoiceCc.join(", ")}
            />
          </Field>
          <Field label="メール" help="請求書の送付先になります">
            <input
              type="email"
              name="email"
              className="control w-full"
              defaultValue={data.email ?? ""}
            />
          </Field>
        </div>
        <FormError error={form.error} />
        <div>
          <Button type="submit" disabled={form.pending}>
            宛先を保存する
          </Button>
        </div>
      </form>
    </section>
  );
}

function CodeSearch({
  label,
  bankCode,
  chosen,
  select,
}: {
  label: string;
  bankCode?: string;
  chosen: Option | null;
  select: (value: Option | null) => void;
}) {
  const [text, setText] = useState("");
  const [results, setResults] = useState<Option[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  function search() {
    setError(null);
    start(async () => {
      const result = await searchPartnerBankAction(text, bankCode);
      if (result.ok) setResults(result.data);
      else setError(result.error);
    });
  }
  return (
    <div className="min-w-0">
      <div className="flex items-end gap-2">
        <div className="min-w-0 flex-1">
          <Field label={label}>
            <input
              className="control w-full"
              value={chosen?.name ?? text}
              maxLength={60}
              onChange={(event) => {
                select(null);
                setText(event.currentTarget.value);
                setResults(null);
              }}
              onKeyDown={(event) => {
                if (event.key !== "Enter") return;
                event.preventDefault();
                if (!pending) search();
              }}
            />
          </Field>
        </div>
        <Button type="button" variant="secondary" size="sm" onClick={search} disabled={pending}>
          検索
        </Button>
      </div>
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
      {results ? (
        <Field label={`検索結果から${label}を選ぶ`}>
          <select
            className="control w-full"
            value={chosen?.code ?? ""}
            onChange={(event) => {
              select(results.find((row) => row.code === event.currentTarget.value) ?? null);
              setResults(null);
            }}
          >
            <option value="">{results.length ? "選ぶ" : "見つかりませんでした"}</option>
            {results.map((row) => (
              <option key={row.code} value={row.code}>
                {row.name}
              </option>
            ))}
          </select>
        </Field>
      ) : null}
    </div>
  );
}

function BankEditor() {
  const [bank, setBank] = useState<Option | null>(null);
  const [branch, setBranch] = useState<Option | null>(null);
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <CodeSearch
        label="金融機関"
        chosen={bank}
        select={(value) => {
          setBank(value);
          setBranch(null);
        }}
      />
      {bank ? (
        <CodeSearch
          key={bank.code}
          label="支店"
          bankCode={bank.code}
          chosen={branch}
          select={setBranch}
        />
      ) : null}
      <input type="hidden" name="bankCode" value={bank?.code ?? ""} />
      <input type="hidden" name="branchCode" value={branch?.code ?? ""} />
      <Field label="種目">
        <select name="accountType" className="control w-full" defaultValue="ordinary">
          <option value="ordinary">普通</option>
          <option value="checking">当座</option>
          <option value="savings">貯蓄</option>
        </select>
      </Field>
      <Field label="口座番号">
        <input
          name="accountNumber"
          className="control w-full"
          inputMode="numeric"
          maxLength={7}
          required
          autoComplete="off"
        />
      </Field>
      <Field label="口座名義（カナ）" help="保存時に全銀形式の文字へそろえます">
        <input
          name="holderKana"
          className="control w-full"
          maxLength={120}
          required
          autoComplete="off"
        />
      </Field>
    </div>
  );
}

function PaymentFields({ id, data }: { id: string; data: Directory }) {
  const toast = useToast();
  const [bankChange, setBankChange] = useState<"keep" | "replace" | "deactivate">("keep");
  const [withhold, setWithhold] = useState(!!data.withholdingKind);
  const form = useFormSubmit((input) => savePartnerPaymentAction(id, input), {
    reset: false,
    onSuccess: () => {
      setBankChange("keep");
      toast("支払の設定を保存しました");
    },
  });
  return (
    <section
      id="payment"
      aria-labelledby="partner-payment"
      className="mb-7 border-t border-border pt-4"
    >
      <h2 id="partner-payment" className="mb-3 font-bold">
        支払
      </h2>
      <form onSubmit={form.onSubmit} className="grid gap-3">
        <BillingFields initial={data} partner />
        <fieldset className="grid gap-2">
          <legend className="mb-2 text-sm font-bold">仕入の支払条件</legend>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {(
              [
                ["closingDay", "締め日", data.paymentClosingDay, 1, 31],
                ["dueMonths", "何か月後", data.paymentDueMonths, 0, 3],
                ["dueDay", "支払日", data.paymentDueDay, 1, 31],
              ] as const
            ).map(([name, label, value, min, max]) => (
              <Field key={name} label={label}>
                <input
                  type="number"
                  name={name}
                  min={min}
                  max={max}
                  step={1}
                  className="control w-full"
                  defaultValue={value ?? ""}
                />
              </Field>
            ))}
          </div>
          <p className="text-xs text-muted">31：末日</p>
        </fieldset>
        <fieldset className="grid gap-2">
          <legend className="mb-2 text-sm font-bold">振込先</legend>
          {data.maskedBankAccount && bankChange === "keep" ? (
            <MaskedValue
              key={data.maskedBankAccount}
              masked={data.maskedBankAccount}
              reveal={() => revealPartnerBankAction(id)}
            />
          ) : null}
          <Field label="振込先の操作" help="口座番号は取引先一覧に表示しません">
            <select
              className="control w-full"
              name="bankChange"
              value={bankChange}
              onChange={(event) => setBankChange(event.currentTarget.value as typeof bankChange)}
            >
              <option value="keep">
                {data.maskedBankAccount ? "登録済みの振込先を使う" : "未登録"}
              </option>
              <option value="replace">
                {data.maskedBankAccount ? "振込先を変更する" : "振込先を登録する"}
              </option>
              {data.maskedBankAccount ? (
                <option value="deactivate">振込先を無効にする</option>
              ) : null}
            </select>
          </Field>
          {bankChange === "replace" ? <BankEditor /> : null}
        </fieldset>
        {data.isIndividual === true ? (
          <>
            <Field label="源泉徴収" help="税額は報酬の種類と支払額から計算します">
              <select
                className="control w-full"
                value={withhold ? "yes" : "no"}
                onChange={(event) => setWithhold(event.currentTarget.value === "yes")}
              >
                <option value="no">しない</option>
                <option value="yes">する</option>
              </select>
            </Field>
            {withhold ? (
              <Field label="報酬の種類">
                <select
                  className="control w-full"
                  name="withholdingKind"
                  defaultValue={data.withholdingKind ?? ""}
                  required
                >
                  <option value="">選ぶ</option>
                  {FEE_WITHHOLDING_KINDS.map((kind) => (
                    <option key={kind} value={kind}>
                      {FEE_WITHHOLDING_LABELS[kind]}
                    </option>
                  ))}
                </select>
              </Field>
            ) : null}
          </>
        ) : null}
        <FormError error={form.error} />
        <div>
          <Button type="submit" disabled={form.pending}>
            支払の設定を保存する
          </Button>
        </div>
      </form>
    </section>
  );
}

function PayerNames({ id, data }: { id: string; data: Directory }) {
  const form = useFormSubmit((input) => savePayerNameAction(id, input));
  return (
    <section className="mb-7 border-t border-border pt-4">
      <h2 className="mb-3 font-bold">振込名義</h2>
      {data.payerNames.map((row) => (
        <form
          key={row.matchKey}
          onSubmit={form.onSubmit}
          className="flex items-center justify-between gap-3 py-2"
        >
          <span className="min-w-0 break-words">{row.name}</span>
          <input type="hidden" name="remove" value={row.matchKey} />
          <Button size="sm" className="max-md:min-h-11" type="submit" disabled={form.pending}>
            削除
          </Button>
        </form>
      ))}
      <form onSubmit={form.onSubmit} className="flex flex-wrap items-end gap-2">
        <Field label="名義">
          <input name="name" required maxLength={200} className="control w-full min-w-0" />
        </Field>
        <Button type="submit" disabled={form.pending}>
          名義を追加
        </Button>
      </form>
      <FormError error={form.error} />
    </section>
  );
}

export function PartnerDirectoryFields({ id, data }: { id: string; data: Directory }) {
  return (
    <>
      <ContactFields id={id} data={data} />
      <PayerNames id={id} data={data} />
      <PaymentFields id={id} data={data} />
    </>
  );
}
