"use client";
import { formatHours } from "@niho-finance/ledger";
import Link from "next/link";
import { useState, type ReactNode } from "react";
import type { DealProfitDetail } from "@niho-finance/db";
import { formatAmountDisplay as yen, formatDate } from "@/lib/format";
import { PageHeader } from "@/components/ui/page-header";
import { Button } from "@/components/ui/button";
import { Table, TableRow } from "@/components/ui/table";
import { FormField, Input, Select, Textarea } from "@/components/ui/form";
import { CustomerSheet, Remove, Revision } from "../fields";
import { day } from "../view";
import {
  orderAction,
  itemAction,
  planAction,
  deleteRecordAction,
  detachAction,
  divideAction,
} from "./actions";
import { Meta, rate, TaxLabel } from "./numbers";
import { Attach } from "./attach";

type Result = DealProfitDetail;
type Row = Result["rows"][number];
type Order = Result["orders"][number];
type Item = Result["items"][number];
type Props = { result: Result; today: string };
const columns = "minmax(0,1fr) 9rem 15rem";
function Field({
  name,
  label,
  value = "",
  type = "text",
  required = false,
  max,
}: {
  name: string;
  label: string;
  value?: string;
  type?: string;
  required?: boolean;
  max?: string;
}) {
  return (
    <FormField label={label} htmlFor={name} required={required}>
      <Input
        name={name}
        id={name}
        type={type}
        required={required}
        max={max}
        defaultValue={value}
        className="min-h-11"
        inputMode={type === "text" && name.toLowerCase().includes("amount") ? "numeric" : undefined}
      />
    </FormField>
  );
}
function OrderEditor({ result, today, order }: Props & { order?: Order }) {
  const [open, setOpen] = useState(false);
  const [quoteId, setQuoteId] = useState("");
  const quote = result.quotes.find((q) => q.id === quoteId);
  const label = order ? "受注を変更" : "受注を追加";
  return (
    <>
      <Button
        className="min-h-11"
        variant={order ? "ghost" : "primary"}
        onClick={() => setOpen(true)}
      >
        {label}
      </Button>
      {open && (
        <CustomerSheet
          title={label}
          close={() => {
            setOpen(false);
            setQuoteId("");
          }}
          save={orderAction}
          label={order ? "保存" : "追加"}
        >
          <input type="hidden" name="dealId" value={result.deal.id} />
          {order ? (
            <>
              <Revision row={order} />
              <input type="hidden" name="quoteId" value={order.quoteId ?? ""} />
            </>
          ) : (
            result.quotes.length > 0 && (
              <FormField label="発行済みの見積書" htmlFor="quoteId">
                <Select
                  name="quoteId"
                  id="quoteId"
                  value={quoteId}
                  onChange={(e) => setQuoteId(e.target.value)}
                >
                  <option value="">手入力</option>
                  {result.quotes.map((q) => (
                    <option key={q.id} value={q.id}>
                      {q.number} {q.title} {yen(q.basis)}
                    </option>
                  ))}
                </Select>
              </FormField>
            )
          )}
          <Field
            name="orderedOn"
            label="受注日"
            type="date"
            value={day(order?.orderedOn ?? null) || today}
            required
          />
          <div key={quoteId} className="grid gap-3">
            <Field
              name="title"
              label="件名"
              value={quote?.title ?? order?.title ?? result.deal.title}
              required
            />
            <Field
              name="amount"
              label="受注額（税抜・円）"
              value={String(
                (quote ? quote.basis - (quote.exempt ? quote.tax : 0n) : undefined) ??
                  order?.amount ??
                  "",
              )}
              required
            />
            <Field
              name="taxAmount"
              label="消費税（円）"
              value={String(quote?.tax ?? order?.taxAmount ?? 0n)}
            />
          </div>
          <Field name="orderNumber" label="注文番号" value={order?.orderNumber ?? ""} />
          <FormField label="メモ・減額の理由" htmlFor="note">
            <Textarea name="note" id="note" defaultValue={order?.note ?? ""} />
          </FormField>
        </CustomerSheet>
      )}
    </>
  );
}
function ItemEditor({
  result,
  today,
  kind,
  item,
}: Props & { kind: "sales" | "cost"; item?: Item }) {
  const [open, setOpen] = useState(false);
  const label = (kind === "sales" ? "売上" : "原価") + (item ? "を変更" : "を手入力");
  return (
    <>
      <Button
        className="min-h-11"
        variant={item ? "ghost" : "secondary"}
        onClick={() => setOpen(true)}
      >
        {label}
      </Button>
      {open && (
        <CustomerSheet title={label} close={() => setOpen(false)} save={itemAction}>
          <input type="hidden" name="dealId" value={result.deal.id} />
          <input type="hidden" name="kind" value={kind} />
          {item && <Revision row={item} />}
          {!item && result.rows.length > 0 && (
            <p className="font-bold">書類・取引の金額と重複しないか確認してください</p>
          )}
          <Field
            name="occurredOn"
            label="日付"
            type="date"
            value={day(item?.occurredOn ?? null) || today}
            required
          />
          <Field name="description" label="内容" value={item?.description ?? ""} required />
          <Field
            name="amount"
            label={result.exempt ? "金額（税込・円）" : "金額（税抜・円）"}
            value={item?.amount.toString()}
            required
          />
        </CustomerSheet>
      )}
    </>
  );
}
function PlanEditor({ result, today, complete }: Props & { complete?: boolean }) {
  const [open, setOpen] = useState(false);
  const { deal, plan } = result;
  const label = complete ? "完了にする" : "予定を変更";
  return (
    <>
      <Button className="min-h-11" onClick={() => setOpen(true)}>
        {label}
      </Button>
      {open && (
        <CustomerSheet
          title={label}
          save={planAction}
          close={() => setOpen(false)}
          label={complete ? label : "保存"}
        >
          <input type="hidden" name="dealId" value={deal.id} />
          <input type="hidden" name="expectedRevision" value={plan?.revision ?? 0} />
          {complete ? (
            <>
              <input type="hidden" name="dueOn" value={deal.due ?? ""} />
              <input type="hidden" name="plannedCost" value={plan?.plannedCost?.toString() ?? ""} />
              <Field
                name="completedOn"
                label="完了日"
                type="date"
                value={today}
                required
                max={today}
              />
              {((deal.outstanding ?? 0n) > 0n || deal.purchase > 0n) && (
                <p className="font-bold">
                  受注残 {yen(deal.outstanding)} 円・発注残 {yen(deal.purchase)}{" "}
                  円を確認してください
                </p>
              )}
            </>
          ) : (
            <>
              <Field name="dueOn" label="納期" type="date" value={deal.due ?? ""} />
              <Field
                name="plannedCost"
                label="予定の原価（円）"
                value={plan?.plannedCost?.toString()}
              />
              {deal.labour && (
                <>
                  <input type="hidden" name="hoursRevision" value={deal.labour.revision} />
                  <Field
                    name="plannedHours"
                    label="予定の工数"
                    value={
                      deal.labour.plannedMinutes === null
                        ? ""
                        : formatHours(deal.labour.plannedMinutes)
                    }
                  />
                  <FormField label="工数の対象" htmlFor="isOpen">
                    <Select
                      className="min-h-11"
                      id="isOpen"
                      name="isOpen"
                      defaultValue={
                        deal.labour.isOpen === null ? "auto" : deal.labour.isOpen ? "yes" : "no"
                      }
                    >
                      <option value="auto">自動</option>
                      <option value="yes">対象にする</option>
                      <option value="no">対象にしない</option>
                    </Select>
                  </FormField>
                </>
              )}
              {deal.completed && (
                <Field
                  name="completedOn"
                  label="完了日"
                  type="date"
                  value={day(plan?.completedOn ?? null)}
                  max={today}
                />
              )}
            </>
          )}
        </CustomerSheet>
      )}
    </>
  );
}
function RecordRemove({
  dealId,
  kind,
  row,
}: {
  dealId: string;
  kind: "item" | "order";
  row: Item | Order;
}) {
  return (
    <Remove
      name={kind === "item" ? "手入力" : "受注"}
      row={row}
      remove={(form) => {
        form.set("dealId", dealId);
        form.set("kind", kind);
        return deleteRecordAction(form);
      }}
    >
      {yen(row.amount)} 円
    </Remove>
  );
}
function LinkActions({ result, row }: { result: Result; row: Row }) {
  const [mode, setMode] = useState<"divide" | "detach" | null>(null);
  if (!row.linkId) return <span className="text-muted">引き継ぎ</span>;
  const label = mode === "divide" ? "額を分ける" : "外す";
  return (
    <>
      {!row.mixed && row.kind !== "recurring" && row.basis > 0n && (
        <Button className="min-h-11" variant="ghost" onClick={() => setMode("divide")}>
          額を分ける
        </Button>
      )}
      <Button className="min-h-11" variant="ghost" onClick={() => setMode("detach")}>
        外す
      </Button>
      {mode && (
        <CustomerSheet
          title={label}
          label={label}
          close={() => setMode(null)}
          save={mode === "divide" ? divideAction : detachAction}
        >
          <input type="hidden" name="dealId" value={result.deal.id} />
          <input type="hidden" name="id" value={row.linkId} />
          <p>
            {row.title} {yen(row.basis)} 円
          </p>
          {mode === "divide" && (
            <>
              <Field
                name="amount"
                label={row.exempt ? "この案件の額（税込・円）" : "この案件の額（税抜・円）"}
                value={row.amount?.toString()}
                required
              />
              <FormField label="分ける案件" htmlFor="otherDealId">
                <Select id="otherDealId" name="otherDealId">
                  <option value="">残りは案件なし</option>
                  {result.others.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.customer.name} {d.title}
                    </option>
                  ))}
                </Select>
              </FormField>
              <Field
                name="otherAmount"
                label={row.exempt ? "分ける額（税込・円）" : "分ける額（税抜・円）"}
              />
            </>
          )}
        </CustomerSheet>
      )}
    </>
  );
}
function Section({
  title,
  actions,
  children,
}: {
  title: string;
  actions: ReactNode;
  children: ReactNode;
}) {
  return (
    <section id={title} className="grid min-w-0 gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-bold">{title}</h2>
        <div className="flex flex-wrap gap-2">{actions}</div>
      </div>
      <Table label={title + "（円）"}>{children}</Table>
    </section>
  );
}
function Line({
  title,
  value,
  children,
}: {
  title: ReactNode;
  value: ReactNode;
  children?: ReactNode;
}) {
  return (
    <TableRow columns={columns} mobileColumns="minmax(0,1fr) auto">
      <div className="min-w-0 [overflow-wrap:anywhere]">{title}</div>
      <div className="num text-right">{value}</div>
      <div className="flex flex-wrap justify-end gap-2 max-md:col-span-2">{children}</div>
    </TableRow>
  );
}
function Actual({ result, today, kind }: Props & { kind: "sales" | "cost" }) {
  const cost = kind === "cost";
  const rows = result.rows.filter((r) => r.mixed || r.purchase === cost);
  const items = result.items.filter((i) => i.kind === kind);
  return (
    <Section
      title={cost ? "原価" : "売上"}
      actions={
        <>
          <Attach result={result} cost={cost} />
          <ItemEditor result={result} today={today} kind={kind} />
        </>
      }
    >
      {cost && result.deal.labour && (
        <Line
          title={
            <>
              <Link
                className="inline-flex items-center min-h-11 text-primary-ink"
                href={"/customers/hours/deals/" + result.deal.id}
              >
                人件費 {formatHours(result.deal.labour.minutes)}
              </Link>
              {result.deal.labour.missing && <p>時間単価がありません</p>}
              <p className="text-muted text-sm">損益計算書の人件費とは合いません</p>
            </>
          }
          value={
            result.deal.labour.missing && result.deal.labour.cost === 0n
              ? "—"
              : yen(result.deal.labour.cost)
          }
        />
      )}
      {rows.map((row) => (
        <Line
          key={row.id}
          title={
            <>
              <span className="font-bold">{row.title}</span>
              <Meta
                items={[formatDate(row.date), row.label, row.number, row.status, row.party?.name]}
              />
              {row.linkId && row.needsReview && (
                <p className="text-danger">金額が変わりました。分け直してください</p>
              )}
              {row.status === "取消済み" && (
                <p className="text-danger">付けた取引が取り消されました</p>
              )}
            </>
          }
          value={
            row.label === "発注書" ? (
              <>発注残 {yen(row.remaining)}</>
            ) : row.kind === "recurring" ||
              row.label === "見積書" ||
              row.label === "納品書" ||
              row.status === "下書き" ||
              row.status === "承認待ち" ? (
              "—"
            ) : (
              yen(cost ? row.cost : row.sales)
            )
          }
        >
          {row.status === "取消済み" && <Attach result={result} cost={cost} replacement />}
          <LinkActions result={result} row={row} />
        </Line>
      ))}
      {items.map((item) => (
        <Line
          key={item.id}
          title={
            <>
              <span className="font-bold">{item.description}</span>
              <Meta items={[formatDate(day(item.occurredOn)), "手入力"]} />
            </>
          }
          value={yen(item.amount)}
        >
          <ItemEditor result={result} today={today} kind={kind} item={item} />
          <RecordRemove dealId={result.deal.id} kind="item" row={item} />
        </Line>
      ))}
      {!items.length && !rows.length && <p className="p-3">記録がありません</p>}
    </Section>
  );
}
export function ProfitDetail({ result, today }: Props) {
  const { deal, orders, plan } = result;
  const late = !deal.completed && deal.due && deal.due < today;
  return (
    <>
      <PageHeader
        title={deal.title}
        back={{ href: "/customers/profit", label: "粗利" }}
        meta={
          <span className="flex flex-wrap items-center gap-x-4">
            <Link
              className="inline-flex min-h-11 items-center text-primary-ink"
              href={"/customers/" + deal.customer.id}
            >
              {deal.customer.name}
            </Link>
            <span>{deal.stage}</span>
            <span>担当 {deal.assignee}</span>
            <span className={late ? "text-danger" : ""}>
              納期 {formatDate(deal.due)} {late && "納期超過"}
            </span>
          </span>
        }
        actions={
          <>
            <OrderEditor result={result} today={today} />
            {!deal.completed && <PlanEditor result={result} today={today} complete />}
          </>
        }
      />
      <TaxLabel result={result} />
      <div className="my-4 grid gap-3">
        {["実績", "見込み"].map((label, i) => (
          <div
            key={label}
            className="grid grid-cols-2 gap-2 border-b border-border pb-2 md:grid-cols-5"
          >
            <h2 className="font-bold max-md:col-span-2">{label}（円）</h2>
            {["受注", "売上", "原価", "予定"].map((key, index) => {
              const sales = i ? deal.forecastSales : deal.sales;
              const gross = i ? deal.forecast : deal.gross;
              const values = [
                i ? deal.outstanding : deal.order,
                sales,
                i ? deal.forecastCost : deal.cost,
                gross,
              ];
              const warning = !!i && index === 3 && gross !== null && gross < 0n;
              return (
                <a className="min-h-11 md:text-right" href={"#" + key} key={key}>
                  <span className="block text-sm text-muted">
                    {[i ? "受注残" : "受注額", "売上", "原価", "粗利"][index]}
                  </span>
                  <span className={warning ? "num text-danger" : "num"}>
                    {yen(values[index])}{" "}
                    {index === 3 && gross !== null && sales !== null && rate(gross, sales)}{" "}
                    {warning && <span className="block">赤字見込み</span>}
                  </span>
                </a>
              );
            })}
          </div>
        ))}
      </div>
      <div className="grid min-w-0 gap-6">
        <Section title="受注" actions={null}>
          {orders.map((o) => (
            <Line
              key={o.id}
              title={
                <>
                  <span className="font-bold">{o.title}</span>
                  <Meta items={[formatDate(day(o.orderedOn)), o.quote, o.orderNumber, o.note]} />
                  {o.revised && <p>新しい見積書から受注を作り直してください</p>}
                </>
              }
              value={yen(o.amount + (result.exempt ? o.taxAmount : 0n))}
            >
              <OrderEditor today={today} result={result} order={o} />
              <RecordRemove dealId={deal.id} kind="order" row={o} />
            </Line>
          ))}
          {!orders.length && (
            <p className="p-3">
              {deal.ordered && formatDate(deal.closedOn)}{" "}
              {!deal.ordered
                ? "受注はまだありません"
                : deal.order === null
                  ? "受注額を入力してください"
                  : yen(deal.order) + " 円"}
            </p>
          )}
        </Section>
        <Actual result={result} today={today} kind="sales" />
        <Actual result={result} today={today} kind="cost" />
        <Section title="予定" actions={<PlanEditor result={result} today={today} />}>
          <Line title="納期" value={formatDate(deal.due)}>
            {deal.completed && "完了 " + formatDate(day(plan?.completedOn ?? null))}
          </Line>
          {deal.labour && (
            <Line
              title="予定の工数"
              value={
                deal.labour.plannedMinutes === null ? "—" : formatHours(deal.labour.plannedMinutes)
              }
            />
          )}
          <Line title="予定の原価" value={yen(plan?.plannedCost)}>
            発注残 {yen(deal.purchase)}
          </Line>
        </Section>
      </div>
    </>
  );
}
