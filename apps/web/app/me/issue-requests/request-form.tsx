"use client";

import type {
  approvalCreationChoices,
  DocumentPresetType,
  InvoiceDraftFormValues,
} from "@niho-finance/db";
import {
  isCalendarDate,
  defaultDueDate,
  offersTaxCategory,
  SALES_TAX_CATEGORY_CHOICES,
  type CalendarDate,
} from "@niho-finance/ledger";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import {
  initialPaymentMethods,
  PaymentMethods,
} from "@/app/(app)/invoices/_components/payment-methods";
import { DeliveryFields } from "@/components/documents/delivery-fields";
import { Button } from "@/components/ui/button";
import { FormField, Input, Select, Textarea } from "@/components/ui/form";
import { useToast } from "@/components/ui/toast";
import { formatYenDisplay } from "@/lib/format";
import { createIssueRequestAction, saveIssueRequestAction } from "./actions";

type Choices = Awaited<ReturnType<typeof approvalCreationChoices>>;
type Line = InvoiceDraftFormValues["lines"][number];
type NumberedLine = Line & { key: number };

function emptyLine(): Line {
  return {
    kind: "amount",
    date: "",
    name: "",
    unitPrice: "",
    quantity: "1",
    unit: "",
    taxCategoryCode: "sales_10",
  };
}

export function IssueRequestForm({
  id,
  type,
  choices,
  today,
  note,
  values,
  receiptDraft,
}: {
  id?: string;
  type: DocumentPresetType;
  choices: Choices;
  today: CalendarDate;
  note?: string;
  values?: InvoiceDraftFormValues | null;
  receiptDraft?: {
    issueDate: CalendarDate;
    proviso?: string | null;
    note?: string | null;
    recipientName?: string | null;
  } | null;
}) {
  const toast = useToast();
  const [partnerId, setPartnerId] = useState(values?.partnerId ?? "");
  const [issueDate, setIssueDate] = useState(receiptDraft?.issueDate ?? values?.issueDate ?? today);
  const [revenueDate, setRevenueDate] = useState(values?.revenueDate ?? "");
  const [manualDue, setManualDue] = useState<string | null>(values?.dueDate ?? null);
  const date = revenueDate || issueDate;
  const partner = choices.partners.find((p) => p.id === partnerId);
  const dueDate =
    manualDue ??
    (type !== "receipt" && isCalendarDate(date)
      ? (defaultDueDate(type, date, partner?.terms) ?? "")
      : "");
  const router = useRouter();
  const [error, setError] = useState("");
  const cardAvailable = "cardPaymentAvailable" in choices && !!choices.cardPaymentAvailable;
  const [paymentMethods, setPaymentMethods] = useState(() =>
    initialPaymentMethods(
      values ?? {},
      {
        cardPaymentAvailable: cardAvailable,
        paymentMethods: "paymentMethods" in choices ? choices.paymentMethods : undefined,
      },
      !!id,
    ),
  );
  const [pending, startTransition] = useTransition();
  const [lines, setLines] = useState<NumberedLine[]>(() =>
    (values?.lines ?? [emptyLine()]).map((line, key) => ({ ...line, key })),
  );
  const [lineKey, setLineKey] = useState(lines.length);
  const [advance, setAdvance] = useState(values?.advance ?? false);
  const sourced = type === "receipt" || type === "payment_notice";
  const editNotice = type === "payment_notice" && values;
  const hasSource = Boolean(id) || !sourced || choices.sources.length > 0;

  function patch(key: number, value: Partial<Line>) {
    setLines((current) => current.map((line) => (line.key === key ? { ...line, ...value } : line)));
  }

  return (
    <form
      className="max-w-3xl space-y-4 rounded-card border border-border bg-surface p-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (type === "invoice" && !advance && !paymentMethods.length) return;
        const data = Object.fromEntries(new FormData(event.currentTarget));
        const source = typeof data.source === "string" ? data.source.split(":") : [];
        const input =
          type === "receipt"
            ? data
            : editNotice
              ? {
                  ...values,
                  ...data,
                  pricesIncludeTax: values.pricesIncludeTax,
                  lines: values.lines,
                }
              : {
                  ...values,
                  ...data,
                  advance,
                  ...(type === "invoice" && !advance ? { paymentMethods } : {}),
                  pricesIncludeTax: advance || data.pricesIncludeTax === "on",
                  lines: lines.map(({ key: _key, ...line }) => line),
                };
        setError("");
        startTransition(async () => {
          const result = id
            ? await saveIssueRequestAction(id, input)
            : await createIssueRequestAction({
                type,
                values: input,
                source: source[1] ? { kind: source[0], id: source[1] } : undefined,
              });
          if (!result.ok) {
            setError(Object.values(result.fieldErrors).flat().join(" / ") || result.error);
            return;
          }
          toast("下書きを保存しました");
          if (result.data) router.push(`/me/issue-requests/${result.data.id}`);
          router.refresh();
        });
      }}
    >
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
      {sourced && !id ? (
        choices.sources.length ? (
          <FormField
            label={type === "receipt" ? "入金済みの書類・売上" : "支払予定"}
            htmlFor="request-source"
          >
            <Select id="request-source" name="source" defaultValue="" required>
              <option value="" disabled>
                選んでください
              </option>
              {choices.sources.map((source) => (
                <option key={source.key} value={source.key}>
                  {source.title} {source.partner} · {formatYenDisplay(BigInt(source.amount))}
                </option>
              ))}
            </Select>
          </FormField>
        ) : (
          <p className="text-sm text-muted">
            {type === "receipt"
              ? "発行できる本人の入金済み売上がありません"
              : "対象の本人の支払予定がありません"}
          </p>
        )
      ) : null}
      {!sourced ? (
        <>
          <FormField label="取引先" htmlFor="request-partner">
            <Select
              id="request-partner"
              name="partnerId"
              onChange={(e) => setPartnerId(e.currentTarget.value)}
              required
              defaultValue={values?.partnerId ?? ""}
            >
              <option value="" disabled>
                取引先を選ぶ
              </option>
              {choices.partners.map((partner) => (
                <option key={partner.id} value={partner.id}>
                  {partner.name}
                </option>
              ))}
            </Select>
          </FormField>
          <div className="grid gap-3 sm:grid-cols-2">
            <FormField label="件名" htmlFor="request-title">
              <Input
                id="request-title"
                name="title"
                defaultValue={values?.title ?? ""}
                maxLength={200}
              />
            </FormField>
            <FormField label="担当者" htmlFor="request-contact">
              <Input
                id="request-contact"
                name="recipientContactName"
                defaultValue={values?.recipientContactName ?? ""}
              />
            </FormField>
          </div>
        </>
      ) : null}
      {hasSource && (type !== "payment_notice" || editNotice) ? (
        <div className="grid gap-3 sm:grid-cols-2">
          <FormField label="発行日" htmlFor="request-date">
            <Input
              id="request-date"
              name="issueDate"
              type="date"
              value={issueDate}
              onChange={(e) => setIssueDate(e.currentTarget.value)}
              required
            />
          </FormField>
          {type === "invoice" && !advance ? (
            <FormField label="売上の計上日" htmlFor="request-revenue">
              <Input
                id="request-revenue"
                name="revenueDate"
                type="date"
                className={revenueDate ? "" : "text-muted"}
                value={date}
                onChange={(e) =>
                  setRevenueDate(e.currentTarget.value === issueDate ? "" : e.currentTarget.value)
                }
              />
            </FormField>
          ) : null}
          {!sourced && type !== "delivery" ? (
            <FormField label={type === "quote" ? "有効期限" : "支払期限"} htmlFor="request-due">
              <Input
                id="request-due"
                name="dueDate"
                type="date"
                value={dueDate}
                onChange={(e) => setManualDue(e.currentTarget.value)}
              />
            </FormField>
          ) : null}
          {type === "invoice" && !advance ? (
            <PaymentMethods
              value={paymentMethods}
              onChange={setPaymentMethods}
              cardAvailable={cardAvailable}
            />
          ) : null}
          {!advance && type !== "receipt" && (type !== "payment_notice" || editNotice) ? (
            <DeliveryFields
              type={type}
              values={{
                ...values,
                issueDate: values?.issueDate ?? today,
                paymentMethod: values?.paymentMethod ?? "",
              }}
            />
          ) : null}
        </div>
      ) : null}
      {type === "receipt" && hasSource ? (
        <>
          <FormField label="宛名（取引先がない場合）" htmlFor="request-recipient">
            <Input
              id="request-recipient"
              name="recipientName"
              defaultValue={receiptDraft?.recipientName ?? ""}
              placeholder="空欄なら上様"
              maxLength={160}
            />
          </FormField>
          <FormField label="但し書き" htmlFor="request-proviso">
            <Input id="request-proviso" name="proviso" defaultValue={receiptDraft?.proviso ?? ""} />
          </FormField>
        </>
      ) : null}
      {!sourced ? (
        <section aria-label="明細" className="space-y-3">
          <h2 className="font-bold">明細</h2>
          {type === "invoice" && !id && (
            <label className="flex min-h-11 items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={advance}
                onChange={(event) => {
                  const checked = event.target.checked;
                  setAdvance(checked);
                  setLines([
                    {
                      ...emptyLine(),
                      name: checked ? "着手金" : "",
                      taxCategoryCode: checked ? "sales_out" : "sales_10",
                      key: lineKey,
                    },
                  ]);
                  setLineKey(lineKey + 1);
                  setRevenueDate("");
                }}
              />
              前受金の請求書
            </label>
          )}
          {!advance && (
            <label className="flex gap-2 text-sm">
              <input
                type="checkbox"
                name="pricesIncludeTax"
                defaultChecked={values?.pricesIncludeTax}
              />
              単価は税込
            </label>
          )}
          {lines.map((line, index) => (
            <fieldset
              className="grid min-w-0 gap-2 rounded-lg border border-border p-3 sm:grid-cols-2"
              key={line.key}
            >
              <legend className="px-1 text-sm">明細 {index + 1}</legend>
              <FormField label={advance ? "内容" : "品名"} htmlFor={`line-${line.key}-name`}>
                <Input
                  id={`line-${line.key}-name`}
                  value={line.name}
                  onChange={(event) => patch(line.key, { name: event.target.value })}
                  required
                />
              </FormField>
              <FormField
                label={advance ? "金額（税込）" : "単価（円）"}
                htmlFor={`line-${line.key}-price`}
              >
                <Input
                  id={`line-${line.key}-price`}
                  inputMode="text"
                  value={line.unitPrice}
                  onChange={(event) => patch(line.key, { unitPrice: event.target.value })}
                  required
                />
              </FormField>
              {!advance && (
                <>
                  <FormField label="数量" htmlFor={`line-${line.key}-qty`}>
                    <Input
                      id={`line-${line.key}-qty`}
                      inputMode="decimal"
                      value={line.quantity}
                      onChange={(event) => patch(line.key, { quantity: event.target.value })}
                      required
                    />
                  </FormField>
                  <FormField label="税区分" htmlFor={`line-${line.key}-tax`}>
                    <Select
                      id={`line-${line.key}-tax`}
                      value={line.taxCategoryCode}
                      onChange={(event) => patch(line.key, { taxCategoryCode: event.target.value })}
                    >
                      {SALES_TAX_CATEGORY_CHOICES.filter(({ code }) =>
                        offersTaxCategory(code, date, line.taxCategoryCode),
                      ).map(({ code, label }) => (
                        <option key={code} value={code}>
                          {label}
                        </option>
                      ))}
                    </Select>
                  </FormField>
                </>
              )}
              {lines.length > 1 ? (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() =>
                    setLines((current) => current.filter(({ key }) => key !== line.key))
                  }
                >
                  明細を外す
                </Button>
              ) : null}
            </fieldset>
          ))}
          {!advance && (
            <Button
              size="sm"
              disabled={lines.length >= 100}
              onClick={() => {
                setLines([...lines, { ...emptyLine(), key: lineKey }]);
                setLineKey(lineKey + 1);
              }}
            >
              明細を追加
            </Button>
          )}
        </section>
      ) : null}
      {hasSource && (type !== "payment_notice" || editNotice) ? (
        <FormField label="備考" htmlFor="request-note">
          <Textarea
            id="request-note"
            name="note"
            defaultValue={values?.note ?? receiptDraft?.note ?? note ?? ""}
            maxLength={1000}
            rows={3}
          />
        </FormField>
      ) : null}
      {hasSource ? (
        <Button type="submit" variant="primary" disabled={pending}>
          {pending ? "保存中…" : "下書きを保存"}
        </Button>
      ) : null}
    </form>
  );
}
