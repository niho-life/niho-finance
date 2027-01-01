"use client";

import type { InvoiceFormOptions } from "@niho-finance/db";
import {
  computeInvoiceTotals,
  defaultReceiptProviso,
  isCalendarDate,
  offersTaxCategory,
  parseYenInput,
  receiptStampNote,
  RECEIPT_PROVISO_MAX,
  type SalesTaxCategoryCode,
} from "@niho-finance/ledger";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { ReceiptStampInfo } from "@/components/documents/receipt-stamp-info";
import { Button } from "@/components/ui/button";
import { Checkbox, FormField, Input, Select, Textarea } from "@/components/ui/form";
import { Sheet } from "@/components/ui/sheet";
import { useToast } from "@/components/ui/toast";
import { formLevelErrors, type ActionError } from "@/lib/action-types";
import { formatYenDisplay } from "@/lib/format";
import { recipientAddressee } from "@/lib/recipient-addressee";
import { issueStandaloneReceiptAction } from "../../../invoices/actions";
import { receiptDetailHref } from "../../receipt-links";

type AmountLine = { id: number; amount: string; taxCategoryCode: SalesTaxCategoryCode };
type Values = Record<string, string> & { requestId: string };
type Review = { values: Values; amounts: AmountLine[]; recordSale: boolean };

export function StandaloneReceiptForm({
  requestId,
  list,
  today,
  options,
  note,
}: {
  requestId: string;
  list: string;
  today: string;
  options: InvoiceFormOptions;
  note: string;
}) {
  const router = useRouter();
  const toast = useToast();
  const [error, setError] = useState<ActionError | null>(null);
  const [pending, startTransition] = useTransition();
  const [review, setReview] = useState<Review | null>(null);
  const [recordSale, setRecordSale] = useState(false);
  const [transactionDate, setTransactionDate] = useState(today);
  const [receivedOn, setReceivedOn] = useState(today);
  const [partnerId, setPartnerId] = useState("");
  const [recipientName, setRecipientName] = useState("");
  const [recipientContactName, setRecipientContactName] = useState("");
  const [recipientAddress, setRecipientAddress] = useState("");
  const [recipientEmail, setRecipientEmail] = useState("");
  const [accountId, setAccountId] = useState("");
  const [segmentId, setSegmentId] = useState("");
  const [amounts, setAmounts] = useState<AmountLine[]>([
    { id: 0, amount: "", taxCategoryCode: "sales_10" },
  ]);
  const [nextLineId, setNextLineId] = useState(1);

  const taxes = options.taxCategories.filter(({ isActive }) => isActive);
  const selectedPartner = options.partners.find(({ id }) => id === partnerId);
  const needsPartner = recordSale && transactionDate !== receivedOn && !selectedPartner;
  function choosePartner(id: string) {
    const partner = options.partners.find((item) => item.id === id);
    setPartnerId(id);
    setRecipientName(partner?.name ?? "");
    setRecipientContactName(partner?.contactName ?? "");
    setRecipientAddress(partner?.address ?? "");
    setRecipientEmail(partner?.email ?? "");
    setAccountId(partner?.defaultAccountId ?? "");
    setSegmentId(partner?.defaultSegmentId ?? "");
  }

  let totals: ReturnType<typeof computeInvoiceTotals> | null = null;
  try {
    const parsed = amounts.map(({ amount, taxCategoryCode }) => ({
      quantity: 100n,
      unitPrice: parseYenInput(amount) ?? 0n,
      taxCategoryCode,
    }));
    if (isCalendarDate(transactionDate) && parsed.every(({ unitPrice }) => unitPrice > 0n))
      totals = computeInvoiceTotals(parsed, {
        pricesIncludeTax: true,
        issueDate: transactionDate,
        taxRules: options.taxRules,
      });
  } catch {
    // A missing tax rule is displayed before confirmation.
  }
  function updateLine(id: number, patch: Partial<AmountLine>) {
    setAmounts((rows) => rows.map((row) => (row.id === id ? { ...row, ...patch } : row)));
  }
  function issue() {
    if (!review) return;
    startTransition(async () => {
      const result = await issueStandaloneReceiptAction({
        ...review.values,
        amounts: review.amounts.map(({ amount, taxCategoryCode }) => ({ amount, taxCategoryCode })),
        recordSale: review.recordSale,
      });
      if (!result.ok) {
        setError(result);
        setReview(null);
        return;
      }
      toast(
        result.data.pdfDocumentId
          ? `領収書 ${result.data.number} を発行しました`
          : `領収書 ${result.data.number} を発行しました。PDF は証憑に保存できませんでした`,
      );
      router.replace(receiptDetailHref(result.data.id, list));
    });
  }

  const previewName = review?.values.recipientName?.trim() || selectedPartner?.name || "上様";
  const previewRecipient = recipientAddressee(
    previewName,
    review?.values.recipientContactName?.trim() || null,
    "様",
    previewName === "上様" ? "none" : (selectedPartner?.recipientHonorific ?? "individual"),
  );

  return (
    <>
      <form
        className="max-w-3xl space-y-5"
        onSubmit={(event) => {
          event.preventDefault();
          if (!totals) return;
          const values = {
            ...Object.fromEntries(new FormData(event.currentTarget)),
            requestId,
          } as Values;
          setError(null);
          setReview({ values, amounts, recordSale });
        }}
      >
        {formLevelErrors(error, () => false).map((message) => (
          <p key={message} role="alert" className="text-sm text-danger">
            {message}
          </p>
        ))}
        <section className="grid gap-3 rounded-card border border-border bg-surface p-4 sm:p-5">
          <h2 className="font-bold">宛先</h2>
          <FormField label="取引先（任意）" htmlFor="recipientPartnerId">
            <Select
              id="recipientPartnerId"
              name="recipientPartnerId"
              value={partnerId}
              onChange={(event) => choosePartner(event.currentTarget.value)}
            >
              <option value="">直接入力</option>
              {options.partners.map((partner) => (
                <option key={partner.id} value={partner.id}>
                  {partner.name}
                </option>
              ))}
            </Select>
          </FormField>
          <FormField label="宛名" htmlFor="recipientName">
            <Input
              id="recipientName"
              name="recipientName"
              value={recipientName}
              maxLength={160}
              placeholder="空欄なら上様"
              onChange={(event) => setRecipientName(event.currentTarget.value)}
            />
          </FormField>
          <div className="grid gap-3 sm:grid-cols-2">
            <FormField label="担当者名（任意）" htmlFor="recipientContactName">
              <Input
                id="recipientContactName"
                name="recipientContactName"
                value={recipientContactName}
                maxLength={100}
                onChange={(event) => setRecipientContactName(event.currentTarget.value)}
              />
            </FormField>
            <FormField label="メールアドレス（任意）" htmlFor="recipientEmail">
              <Input
                id="recipientEmail"
                name="recipientEmail"
                type="email"
                value={recipientEmail}
                maxLength={254}
                onChange={(event) => setRecipientEmail(event.currentTarget.value)}
              />
            </FormField>
          </div>
          <FormField label="住所（任意）" htmlFor="recipientAddress">
            <Textarea
              id="recipientAddress"
              name="recipientAddress"
              value={recipientAddress}
              maxLength={300}
              rows={2}
              onChange={(event) => setRecipientAddress(event.currentTarget.value)}
            />
          </FormField>
        </section>
        <section className="grid gap-3 rounded-card border border-border bg-surface p-4 sm:p-5">
          <h2 className="font-bold">領収内容</h2>
          <FormField label="件名（任意）" htmlFor="title">
            <Input id="title" name="title" maxLength={200} />
          </FormField>
          <div className="grid gap-3 sm:grid-cols-3">
            <FormField label="取引日" htmlFor="transactionDate" required>
              <Input
                id="transactionDate"
                name="transactionDate"
                type="date"
                value={transactionDate}
                max={receivedOn}
                required
                onChange={(event) => setTransactionDate(event.currentTarget.value)}
              />
            </FormField>
            <FormField label="入金日" htmlFor="receivedOn" required>
              <Input
                id="receivedOn"
                name="receivedOn"
                type="date"
                value={receivedOn}
                min={transactionDate}
                max={today}
                required
                onChange={(event) => setReceivedOn(event.currentTarget.value)}
              />
            </FormField>
            <FormField label="発行日" htmlFor="issueDate" required>
              <Input
                id="issueDate"
                name="issueDate"
                type="date"
                defaultValue={today}
                min={receivedOn}
                max={today}
                required
              />
            </FormField>
          </div>
          <div className="space-y-2">
            {amounts.map((line, index) => (
              <div
                key={line.id}
                className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-end gap-2"
              >
                <FormField
                  label={index === 0 ? "税込金額（円）" : "税込金額"}
                  htmlFor={`amount-${line.id}`}
                  required
                >
                  <Input
                    id={`amount-${line.id}`}
                    inputMode="numeric"
                    value={line.amount}
                    required
                    onChange={(event) => updateLine(line.id, { amount: event.currentTarget.value })}
                  />
                </FormField>
                <FormField label="税区分" htmlFor={`tax-${line.id}`}>
                  <Select
                    id={`tax-${line.id}`}
                    value={line.taxCategoryCode}
                    onChange={(event) =>
                      updateLine(line.id, {
                        taxCategoryCode: event.currentTarget.value as SalesTaxCategoryCode,
                      })
                    }
                  >
                    {taxes
                      .filter(({ code }) =>
                        offersTaxCategory(code, transactionDate, line.taxCategoryCode),
                      )
                      .map((tax) => (
                        <option key={tax.code} value={tax.code}>
                          {tax.name}
                        </option>
                      ))}
                  </Select>
                </FormField>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={amounts.length === 1}
                  aria-label={`内訳 ${index + 1} を削除`}
                  onClick={() => setAmounts((rows) => rows.filter(({ id }) => id !== line.id))}
                >
                  削除
                </Button>
              </div>
            ))}
            <Button
              type="button"
              size="sm"
              disabled={amounts.length >= 20}
              onClick={() => {
                setAmounts((rows) => [
                  ...rows,
                  { id: nextLineId, amount: "", taxCategoryCode: "sales_10" },
                ]);
                setNextLineId((id) => id + 1);
              }}
            >
              内訳を追加
            </Button>
          </div>
          <div className="space-y-2 rounded-lg bg-surface-2 p-3 text-sm">
            <div className="flex justify-between font-bold">
              <span>領収金額</span>
              <span className="tabular-nums">{totals ? formatYenDisplay(totals.total) : "—"}</span>
            </div>
            {totals?.rates.map((rate) => (
              <div key={rate.taxCategoryCode} className="flex justify-between gap-2 text-muted">
                <span>{taxes.find(({ code }) => code === rate.taxCategoryCode)?.name}</span>
                <span className="text-right tabular-nums">
                  {formatYenDisplay(rate.amountInclusive)}（税額 {formatYenDisplay(rate.taxAmount)}
                  ）
                </span>
              </div>
            ))}
            {amounts.every(({ amount }) => amount.trim()) && !totals ? (
              <p className="text-danger">金額と取引日の税区分を確認してください。</p>
            ) : null}
          </div>
          <FormField label="但し書き" htmlFor="proviso">
            <Input
              id="proviso"
              name="proviso"
              maxLength={RECEIPT_PROVISO_MAX}
              placeholder="空欄なら件名から自動入力"
            />
          </FormField>
          <FormField label="備考（任意）" htmlFor="note">
            <Textarea id="note" name="note" defaultValue={note} maxLength={1000} rows={2} />
          </FormField>
        </section>
        <section className="grid gap-3 rounded-card border border-border bg-surface p-4 sm:p-5">
          <h2 className="font-bold">帳簿</h2>
          <Checkbox
            id="recordSale"
            label="売上も記録する"
            checked={recordSale}
            onChange={(event) => setRecordSale(event.currentTarget.checked)}
          />
          <p className="text-sm text-muted">
            {recordSale
              ? "入力した金額で入金済み売上を登録します。既存の入金済み取引がある場合は、後から紐づけてください。"
              : "領収書のみ発行します。取引は後から紐づけられます。"}
          </p>
          {recordSale ? (
            <div className="grid gap-3 sm:grid-cols-3">
              <FormField label="入金先" htmlFor="walletId" required>
                <Select id="walletId" name="walletId" required>
                  <option value="">選択してください</option>
                  {options.wallets.map((wallet) => (
                    <option key={wallet.id} value={wallet.id}>
                      {wallet.name}
                    </option>
                  ))}
                </Select>
              </FormField>
              <FormField label="売上科目" htmlFor="accountId" required>
                <Select
                  id="accountId"
                  name="accountId"
                  value={accountId}
                  onChange={(event) => {
                    setAccountId(event.currentTarget.value);
                    setSegmentId(
                      options.revenueAccounts.find(({ id }) => id === event.currentTarget.value)
                        ?.defaultSegmentId ?? "",
                    );
                  }}
                  required
                >
                  <option value="">選択してください</option>
                  {options.revenueAccounts
                    .filter(({ isActive }) => isActive)
                    .map((account) => (
                      <option key={account.id} value={account.id}>
                        {account.name}
                      </option>
                    ))}
                </Select>
              </FormField>
              <FormField label="セグメント" htmlFor="segmentId">
                <Select
                  id="segmentId"
                  name="segmentId"
                  value={segmentId}
                  onChange={(event) => setSegmentId(event.currentTarget.value)}
                >
                  <option value="">既定値</option>
                  {options.segments
                    .filter(({ isActive }) => isActive)
                    .map((segment) => (
                      <option key={segment.id} value={segment.id}>
                        {segment.name}
                      </option>
                    ))}
                </Select>
              </FormField>
              {needsPartner ? (
                <p className="text-sm text-danger sm:col-span-3">
                  売上と入金の日が異なる場合は取引先を選んでください。
                </p>
              ) : null}
            </div>
          ) : null}
          {!options.issuer ? (
            <p role="alert" className="text-sm text-danger">
              書類の設定で発行者を登録してください。
            </p>
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="submit"
              variant="primary"
              disabled={!totals || !options.issuer || pending || needsPartner}
            >
              発行内容を確認
            </Button>
            {totals && receiptStampNote(totals.rates) ? <ReceiptStampInfo /> : null}
          </div>
        </section>
      </form>
      <Sheet
        open={review !== null}
        title="発行内容の確認"
        onClose={() => {
          if (!pending) setReview(null);
        }}
      >
        {review && totals ? (
          <div className="space-y-4">
            <div className="grid gap-3 rounded-card border border-border bg-surface p-4">
              <h2 className="text-center text-lg font-bold">領収書</h2>
              <p className="font-bold">{previewRecipient.name}</p>
              {previewRecipient.contactLine ? <p>{previewRecipient.contactLine}</p> : null}
              {review.values.recipientAddress ? (
                <p className="whitespace-pre-wrap text-sm">{review.values.recipientAddress}</p>
              ) : null}
              {review.values.title ? <p>{review.values.title}</p> : null}
              <div className="text-sm text-muted">
                <p>取引日 {review.values.transactionDate}</p>
                <p>入金日 {review.values.receivedOn}</p>
                <p>発行日 {review.values.issueDate}</p>
              </div>
              <div className="border-b border-border py-2 font-bold">
                領収金額{" "}
                <span className="float-right text-xl tabular-nums">
                  {formatYenDisplay(totals.total)}
                </span>
              </div>
              <p>
                但し {review.values.proviso?.trim() || defaultReceiptProviso(review.values.title)}
              </p>
              {totals.rates.map((rate) => (
                <p
                  key={rate.taxCategoryCode}
                  className="flex justify-between gap-2 text-sm text-muted"
                >
                  <span>{taxes.find(({ code }) => code === rate.taxCategoryCode)?.name}</span>
                  <span>
                    {formatYenDisplay(rate.amountInclusive)}（税額{" "}
                    {formatYenDisplay(rate.taxAmount)}）
                  </span>
                </p>
              ))}
              {review.values.note ? (
                <p className="whitespace-pre-wrap text-sm">{review.values.note}</p>
              ) : null}
              <p className="text-right text-sm">{options.issuer?.name}</p>
            </div>
            <p className="text-sm">
              {review.recordSale
                ? "領収書を発行し、入金済み売上を登録します。"
                : "領収書のみ発行します。"}
            </p>
            <div className="flex gap-2">
              <Button type="button" disabled={pending} onClick={() => setReview(null)}>
                戻る
              </Button>
              <Button type="button" variant="primary" disabled={pending} onClick={issue}>
                {pending ? "発行中…" : "発行する"}
              </Button>
            </div>
          </div>
        ) : null}
      </Sheet>
    </>
  );
}
