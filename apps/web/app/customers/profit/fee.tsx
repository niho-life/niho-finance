"use client";
import type { getDealFee } from "@niho-finance/db";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useRowStatus } from "@/components/settings/inline";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { formatDate, formatDateTime, formatYenDisplay as yen } from "@/lib/format";
import { CustomerSheet, Remove, Revision } from "../fields";
import { day } from "../view";
import { confirmFeeAction, feeAction, feeInvoiceAction, feeResultAction } from "./actions";
import { DocumentSheet, type DocumentOptions } from "./create-document";
import { Field, Line, Section } from "./lines";
import { Meta } from "./numbers";

export type Fee = NonNullable<Awaited<ReturnType<typeof getDealFee>>>;
type Result = Fee["results"][number];
const states: Record<string, string> = {
  unbilled: "未請求",
  draft: "下書き",
  billed: "請求済み",
  cancelled: "取消",
};
const settingFields = ["rate", "baseName", "itemName", "startOn", "endOn"];
const resultFields = ["occurredOn", "baseAmount", "label"];

function dateText(date: Date) {
  return `${date.getUTCFullYear()}年${date.getUTCMonth() + 1}月${date.getUTCDate()}日`;
}

function lastReceived(date: Date) {
  const [, month, day, hour, minute] = formatDateTime(date).split(/[/ :]/);
  return `最後の連携 ${Number(month)}月${Number(day)}日 ${Number(hour)}:${minute}`;
}

export function FeeEditor({
  dealId,
  today,
  fee,
  row,
  setting = !fee,
  close,
}: {
  dealId: string;
  today: string;
  fee?: Fee | null;
  row?: Result;
  setting?: boolean;
  close: () => void;
}) {
  const current = fee?.setting;
  const title = setting
    ? current
      ? "設定を編集"
      : "成果報酬の料率を決める"
    : row
      ? "成果を変更"
      : "成果を追加";
  return (
    <CustomerSheet
      title={title}
      save={setting ? feeAction : feeResultAction}
      close={close}
      label={setting || row ? "保存" : "追加"}
      errorFields={setting ? settingFields : row?.invoiceId ? ["label"] : resultFields}
    >
      {(errors) => (
        <>
          <input type="hidden" name="dealId" value={dealId} />
          {setting ? (
            <>
              <input type="hidden" name="expectedRevision" value={current?.revision ?? 0} />
              <Field
                name="rate"
                label="料率（%）"
                value={current ? String(current.rateBp / 100) : ""}
                required
                error={errors.rate}
              />
              {!!fee?.unbilledCount && <p>料率を変えると未請求の報酬額が変わります</p>}
              <Field
                name="baseName"
                label="もとになる金額の名前"
                value={current?.baseName}
                required
                error={errors.baseName}
              />
              <Field
                name="itemName"
                label="請求書の品名"
                value={current?.itemName ?? "成果報酬"}
                required
                error={errors.itemName}
              />
              <Field
                name="startOn"
                type="date"
                label="始まりの日"
                value={current ? day(current.startOn) : today}
                required
                error={errors.startOn}
              />
              <Field
                name="endOn"
                type="date"
                label="終わりの日"
                value={day(current?.endOn ?? null)}
                error={errors.endOn}
              />
              {current && !fee?.results.length && (
                <Remove
                  name="成果報酬の設定"
                  row={{ id: dealId, revision: current.revision }}
                  remove={(form) => {
                    form.set("dealId", dealId);
                    return feeAction(form);
                  }}
                  onSuccess={close}
                >
                  {current.itemName} {current.rateBp / 100}%
                </Remove>
              )}
            </>
          ) : (
            <>
              {row && <Revision row={row} />}
              {row?.invoiceId ? (
                <>
                  <input type="hidden" name="occurredOn" value={day(row.occurredOn)} />
                  <input type="hidden" name="baseAmount" value={row.baseAmount.toString()} />
                </>
              ) : (
                <>
                  <Field
                    name="occurredOn"
                    type="date"
                    label="成果の日"
                    value={row ? day(row.occurredOn) : today}
                    max={today}
                    required
                    error={errors.occurredOn}
                  />
                  <Field
                    name="baseAmount"
                    label={current?.baseName + "（税抜・円）"}
                    value={row?.baseAmount.toString()}
                    required
                    error={errors.baseAmount}
                  />
                </>
              )}
              <Field name="label" label="目印" value={row?.label ?? ""} error={errors.label} />
            </>
          )}
        </>
      )}
    </CustomerSheet>
  );
}

function ConfirmFee({ row }: { row: Result }) {
  const [open, setOpen] = useState(false);
  const { status, pending, run } = useRowStatus();
  const label = "確認済みにする";
  return (
    <>
      <Button className="min-h-11" onClick={() => setOpen(true)}>
        {label}
      </Button>
      <ConfirmDialog
        open={open}
        title="成果報酬の確認"
        confirmLabel={label}
        buttonClassName="min-h-11"
        pending={pending}
        error={status.state === "error" ? status.message : null}
        onCancel={() => setOpen(false)}
        onConfirm={() => {
          const form = new FormData();
          form.set("dealId", row.dealId);
          form.set("id", row.id);
          form.set("expectedRevision", String(row.revision));
          run(async () => {
            const result = await confirmFeeAction(form);
            if (result.ok) setOpen(false);
            return result;
          }, "確認済みにしました");
        }}
      >
        <p>請求したときの額 {yen(row.billedAmount ?? 0n)} 円</p>
        <p>今の額 {yen(row.amount)} 円</p>
      </ConfirmDialog>
    </>
  );
}

function MakeInvoice({
  fee,
  documents,
  customer,
  row,
}: {
  fee: Fee;
  documents: DocumentOptions;
  customer: string;
  row?: Result;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const { pending, status, run } = useRowStatus();
  const resultId = row?.id ?? "all";
  const dealId = fee.setting.dealId;
  return (
    <>
      <Button
        variant={row ? "secondary" : "primary"}
        className="min-h-11 max-w-full whitespace-normal! [overflow-wrap:anywhere]"
        disabled={pending}
        onClick={() => {
          if (!documents.partnerId) {
            setOpen(true);
            return;
          }
          const form = new FormData();
          form.set("dealId", dealId);
          form.set("resultId", resultId);
          run(async () => {
            const result = await feeInvoiceAction(form);
            if (result.ok) router.push("/invoices/" + result.data + "/edit");
            return result;
          });
        }}
      >
        {pending
          ? "作成中…"
          : "請求書を作る" + (row ? "" : `（${fee.unbilledCount}件 ${yen(fee.unbilledTotal)}円）`)}
      </Button>
      {status.state === "error" && (
        <p role="alert" className="text-danger [overflow-wrap:anywhere]">
          {status.message}
        </p>
      )}
      {open && (
        <DocumentSheet
          type="invoice"
          options={documents}
          customer={customer}
          dealId={dealId}
          feeResultId={resultId}
          close={() => setOpen(false)}
        />
      )}
    </>
  );
}

export function FeeSection({
  fee,
  today,
  documents,
  customer,
}: {
  fee: Fee;
  today: string;
  documents?: DocumentOptions | undefined;
  customer: string;
}) {
  const [limit, setLimit] = useState(20);
  const [editing, setEditing] = useState<"setting" | "add" | Result | null>(null);
  const { setting, results, receivedAt } = fee;
  const { dealId, rateBp, baseName, itemName, startOn, endOn } = setting;
  const period = dateText(startOn) + "から" + (endOn ? dateText(endOn) + "まで" : "");
  const invoice = documents?.invoicing && fee.unbilledCount > 0;
  return (
    <Section
      title="成果報酬"
      total={fee.total}
      actions={
        <>
          {invoice && <MakeInvoice fee={fee} documents={documents} customer={customer} />}
          <Button className="min-h-11" onClick={() => setEditing("add")}>
            成果を追加
          </Button>
          <Button className="min-h-11" onClick={() => setEditing("setting")}>
            設定を編集
          </Button>
        </>
      }
      summary={
        <div className="flex flex-wrap gap-x-3 text-sm text-muted [overflow-wrap:anywhere]">
          <span>
            {rateBp / 100}%・{baseName}・{period}
          </span>
          {receivedAt && <span>{lastReceived(receivedAt)}</span>}
        </div>
      }
    >
      {results.slice(0, limit).map((row) => (
        <Line
          key={row.id}
          title={
            <>
              <span className="font-bold">
                {itemName} {row.label}
              </span>
              <Meta
                items={[
                  formatDate(day(row.occurredOn)),
                  yen(row.baseAmount) + " 円",
                  documents?.invoicing && row.state === "draft" ? null : states[row.state],
                ]}
              />
              {documents?.invoicing && row.invoice && (
                <Link
                  className="inline-flex min-h-11 min-w-11 max-w-full items-center text-primary-ink"
                  href={"/invoices/" + row.invoice.id}
                >
                  {row.invoice.number}
                </Link>
              )}
              {row.reviewReason && <p className="text-danger">{row.reviewReason}</p>}
            </>
          }
          value={row.state === "cancelled" ? null : yen(row.amount)}
        >
          {invoice && fee.unbilledCount > 1 && row.state === "unbilled" && (
            <MakeInvoice fee={fee} documents={documents} customer={customer} row={row} />
          )}
          {row.reviewReason && <ConfirmFee row={row} />}
          {!row.externalId && (
            <>
              <Button className="min-h-11" variant="ghost" onClick={() => setEditing(row)}>
                変更
              </Button>
              <Remove
                name="成果"
                row={row}
                remove={(form) => {
                  form.set("dealId", dealId);
                  return feeResultAction(form);
                }}
              >
                {day(row.occurredOn)} {row.label} {yen(row.amount)} 円
              </Remove>
            </>
          )}
        </Line>
      ))}
      {!results.length && <p className="p-3">成果がありません</p>}
      {limit < results.length && (
        <Button className="min-h-11" onClick={() => setLimit(limit + 20)}>
          さらに表示
        </Button>
      )}
      {editing && (
        <FeeEditor
          dealId={dealId}
          fee={fee}
          today={today}
          setting={editing === "setting"}
          row={typeof editing === "object" ? editing : undefined}
          close={() => setEditing(null)}
        />
      )}
    </Section>
  );
}
