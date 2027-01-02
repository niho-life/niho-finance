"use client";
import { useState, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import type { orderFormOptions } from "@niho-finance/db";
import { isCalendarDate } from "@niho-finance/ledger";
import { PageHeader } from "@/components/ui/page-header";
import { FormField, Input, Select, Textarea } from "@/components/ui/form";
import { Button } from "@/components/ui/button";
import {
  blankEditorLine,
  InvoiceLinesEditor,
  InvoiceTotalsSummary,
  type EditorLine,
} from "@/components/invoice-lines";
import { draftLineTotals } from "@/components/line-totals";
import { orderAction } from "../profit/actions";
import { Revision } from "../fields";
import type { ActionError } from "@/lib/action-types";

type Props = {
  dealId: string;
  customer: string;
  deal: string;
  title: string;
  orderedOn: string;
  dueOn: string;
  orderNumber: string;
  note: string;
  quoteId?: string;
  quote?: string;
  amount?: string;
  taxAmount?: string;
  pricesIncludeTax: boolean;
  initial: EditorLine[];
  row?: { id: string; revision: number };
  options: Awaited<ReturnType<typeof orderFormOptions>>;
};
export function OrderEditor(props: Props) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<ActionError | null>(null);
  const [lines, setLines] = useState(props.initial);
  const [detailed, setDetailed] = useState(!props.row || lines.length > 0);
  const [orderedOn, setOrdered] = useState(props.orderedOn);
  const [dueOn, setDue] = useState(props.dueOn);
  const [include, setInclude] = useState(props.pricesIncludeTax);
  const date = dueOn || orderedOn;
  const { parsed, totals, ruleProblems } = draftLineTotals(lines, {
    ...props.options,
    pricesIncludeTax: include,
    date: isCalendarDate(date) ? date : null,
  });
  const fieldError = (key: string) => error?.fieldErrors[key];
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const form = new FormData(event.currentTarget);
    if (detailed)
      form.set(
        "lines",
        JSON.stringify(
          lines.map(({ key, ...line }) => ({
            ...line,
            id: key.startsWith("saved-") ? key.slice(6) : undefined,
          })),
        ),
      );
    start(async () => {
      const result = await orderAction(form);
      if (result.ok) router.push("/customers/orders/" + result.data);
      else setError(result);
    });
  }
  return (
    <div className="grid min-w-0 gap-4 break-words">
      <PageHeader
        title={props.row ? "受注の編集" : "受注の追加"}
        back={{
          href: props.row
            ? "/customers/orders/" + props.row.id
            : "/customers/deals/" + props.dealId,
          label: props.row ? "受注" : "案件の収支",
        }}
      />
      <p>
        {props.customer} {props.deal} {props.quote}
      </p>
      <form onSubmit={submit} className="grid min-w-0 gap-4 [&_input]:min-h-11 [&_select]:min-h-11">
        <input type="hidden" name="dealId" value={props.dealId} />
        <input type="hidden" name="quoteId" value={props.quoteId ?? ""} />
        {props.row && <Revision row={props.row} />}
        {error && <p role="alert">{error.error}</p>}
        <FormField label="件名" htmlFor="title" required>
          <Input name="title" id="title" defaultValue={props.title} required />
        </FormField>
        <div className="grid gap-3 md:grid-cols-3">
          <FormField label="受注日" htmlFor="orderedOn" required>
            <Input
              id="orderedOn"
              name="orderedOn"
              type="date"
              value={orderedOn}
              onChange={(e) => setOrdered(e.target.value)}
              required
            />
          </FormField>
          <FormField label="納期" htmlFor="dueOn">
            <Input
              id="dueOn"
              name="dueOn"
              type="date"
              value={dueOn}
              onChange={(e) => setDue(e.target.value)}
            />
          </FormField>
          <FormField label="注文番号" htmlFor="orderNumber">
            <Input id="orderNumber" name="orderNumber" defaultValue={props.orderNumber} />
          </FormField>
        </div>
        {detailed ? (
          <>
            <InvoiceLinesEditor
              order
              idPrefix="order"
              withDate={false}
              allowTextLines
              lines={lines}
              onLinesChange={setLines}
              parsed={parsed}
              taxDate={date}
              items={props.options.items}
              taxRules={props.options.taxRules}
              pricesIncludeTax={include}
              rounding={props.options.rounding}
              taxCategories={props.options.taxCategories}
              fieldError={fieldError}
              ruleProblems={ruleProblems}
              controls={
                <label className="flex flex-wrap items-center gap-1.5 text-[12px] font-bold text-muted">
                  単価の税
                  <Select
                    name="pricesIncludeTax"
                    className="w-auto"
                    value={String(include)}
                    onChange={(e) => setInclude(e.target.value === "true")}
                  >
                    <option value="false">税抜</option>
                    <option value="true">税込</option>
                  </Select>
                </label>
              }
            />
            <InvoiceTotalsSummary
              totals={totals}
              pricesIncludeTax={include}
              hasDate={isCalendarDate(date)}
              noDateText="受注日を入力してください"
            />
          </>
        ) : (
          <>
            <FormField label="受注額" htmlFor="amount" required>
              <Input
                id="amount"
                name="amount"
                inputMode="numeric"
                defaultValue={props.amount}
                required
              />
            </FormField>
            <FormField label="消費税" htmlFor="taxAmount">
              <Input
                id="taxAmount"
                name="taxAmount"
                inputMode="numeric"
                defaultValue={props.taxAmount}
              />
            </FormField>
            <Button
              variant="secondary"
              onClick={() => {
                setDetailed(true);
                setLines([blankEditorLine("first")]);
              }}
            >
              明細を入力
            </Button>
          </>
        )}
        <FormField label="メモ" htmlFor="note">
          <Textarea id="note" name="note" defaultValue={props.note} />
        </FormField>
        <Button
          type="submit"
          variant="primary"
          className="min-h-11 md:justify-self-end"
          disabled={pending}
        >
          {pending ? "保存中" : props.row ? "保存" : "受注を追加"}
        </Button>
      </form>
    </div>
  );
}
