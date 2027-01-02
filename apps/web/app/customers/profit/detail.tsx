"use client";
import { formatHours } from "@niho-finance/ledger";
import Link from "next/link";
import { useState, type ReactNode } from "react";
import type { DealProfitDetail } from "@niho-finance/db";
import { formatAmountDisplay as yen, formatDate } from "@/lib/format";
import { PageHeader } from "@/components/ui/page-header";
import { referenceOnly, recordSections } from "./record";
import { Button, buttonClass } from "@/components/ui/button";
import { Table, TableRow } from "@/components/ui/table";
import { FormField, Input, Select, Textarea } from "@/components/ui/form";
import { CustomerSheet, Remove, Revision } from "../fields";
import { day } from "../view";
import { orderAction, itemAction, planAction, editAction, deleteRecordAction } from "./actions";
import { Meta } from "./numbers";
import { Attach } from "./attach";
import {
  DocumentSheet,
  type documents as documentNames,
  type DocumentOptions,
} from "./create-document";
import { ActionMenu } from "@/components/ui/more-menu";
import { DealFields, StageSelect } from "../deal-editor";
import { Comparison } from "./comparison";
import type { Context, Stage } from "../data";
import { LinkActions } from "./link-actions";

type Result = DealProfitDetail;
type Order = Result["orders"][number];
type Item = Result["items"][number];
type Props = {
  context: Context;
  stages: Stage[];
  canAttach?: boolean;
  canAttachCost?: boolean;
  result: Result;
  today: string;
  quoteId?: string;
  documents?: DocumentOptions;
};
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
function OrderEditor({
  result,
  today,
  order,
  quoteId: initialQuote,
  onClose,
}: Props & { order?: Order; onClose?: () => void }) {
  const [open, setOpen] = useState((!order && !!initialQuote) || !!onClose);
  const [quoteId, setQuoteId] = useState(order ? "" : (initialQuote ?? ""));
  const quote = result.quotes.find((q) => q.id === quoteId);
  const label = order ? "受注を変更" : "受注を追加";
  return (
    <>
      {!onClose && (
        <Button
          className="min-h-11"
          variant={order ? "ghost" : "primary"}
          onClick={() => setOpen(true)}
        >
          {label}
        </Button>
      )}
      {open && (
        <CustomerSheet
          title={label}
          close={() => {
            setOpen(false);
            setQuoteId("");
            onClose?.();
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
  onClose,
}: Props & { kind: "sales" | "cost"; item?: Item; onClose?: () => void }) {
  const [open, setOpen] = useState(!!onClose);
  const label = (kind === "sales" ? "売上" : "原価") + (item ? "を変更" : "を手入力");
  return (
    <>
      {!onClose && (
        <Button
          className="min-h-11"
          variant={item ? "ghost" : "secondary"}
          onClick={() => setOpen(true)}
        >
          {label}
        </Button>
      )}
      {open && (
        <CustomerSheet
          title={label}
          close={() => {
            setOpen(false);
            onClose?.();
          }}
          save={itemAction}
        >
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
function PlanEditor({
  result,
  today,
  context,
  complete,
  close,
}: Props & { complete?: boolean; close: () => void }) {
  const { deal, plan } = result;
  const label = complete ? "完了にする" : "案件を編集";
  return (
    <CustomerSheet
      title={label}
      save={complete ? planAction : editAction}
      close={close}
      label={complete ? label : "保存"}
    >
      <input type="hidden" name="dealId" value={deal.id} />
      <input type="hidden" name="expectedRevision" value={plan?.revision ?? 0} />
      {complete ? (
        <>
          <input type="hidden" name="dueOn" value={deal.due ?? ""} />
          <input type="hidden" name="plannedCost" value={plan?.plannedCost?.toString() ?? ""} />
          <Field name="completedOn" label="完了日" type="date" value={today} required max={today} />
          {((deal.outstanding ?? 0n) > 0n || deal.purchase > 0n) && (
            <p className="font-bold">
              受注残 {yen(deal.outstanding)} 円・発注残 {yen(deal.purchase)} 円を確認してください
            </p>
          )}
        </>
      ) : (
        <>
          <input type="hidden" name="dealRevision" value={deal.revision} />
          <DealFields
            context={context}
            deal={{
              ...deal,
              assignee: deal.assigneeId
                ? { id: deal.assigneeId, name: deal.assignee, email: "" }
                : null,
            }}
          />
          <Field name="dueOn" label="納期" type="date" value={deal.due ?? ""} />
          <Field
            name="plannedCost"
            label="原価の予算（人件費を除く・円）"
            value={plan?.plannedCost?.toString()}
          />
          {deal.labour && (
            <>
              <input type="hidden" name="hoursRevision" value={deal.labour.revision} />
              <Field
                name="plannedHours"
                label="予定の工数"
                value={
                  deal.labour.plannedMinutes === null ? "" : formatHours(deal.labour.plannedMinutes)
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
function Section({
  title,
  total,
  actions,
  children,
}: {
  title: string;
  total?: bigint | null;
  actions: ReactNode;
  children: ReactNode;
}) {
  return (
    <section id={title} className="grid min-w-0 gap-2 scroll-mt-16">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-bold">
          {title}
          {!!total && <span className="ml-3 num">{yen(total)} 円</span>}
        </h2>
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
    <TableRow columns={columns} mobileColumns="minmax(0,1fr) minmax(0,42%)">
      <div className="min-w-0 [overflow-wrap:anywhere]">{title}</div>
      <div className="min-w-0 num text-right [overflow-wrap:anywhere]">{value}</div>
      <div className="flex flex-wrap justify-end gap-2 max-md:col-span-2">{children}</div>
    </TableRow>
  );
}
type SectionName = keyof ReturnType<typeof recordSections> | "受注";
type Choice =
  keyof typeof documentNames | "order" | "sales" | "cost" | "attachSales" | "attachCost";
function Register({ props, section }: { props: Props; section?: SectionName }) {
  const { documents, result, canAttach = true, canAttachCost = canAttach } = props;
  const [selected, setSelected] = useState<Choice | null>(null);
  const choices: { section: SectionName; key: Choice; label: string }[] = [];
  if (documents?.invoicing)
    choices.push({ section: "見積書", key: "quote", label: "見積書を作る" });
  choices.push({ section: "受注", key: "order", label: "受注を追加" });
  if (documents?.invoicing)
    choices.push({ section: "売上", key: "invoice", label: "請求書を作る" });
  if (canAttach) choices.push({ section: "売上", key: "attachSales", label: "登録済みから選ぶ" });
  choices.push({ section: "売上", key: "sales", label: "売上を手入力" });
  if (documents?.payables)
    choices.push({ section: "発注", key: "purchase_order", label: "発注書を作る" });
  if (canAttachCost)
    choices.push({ section: "仕入・経費", key: "attachCost", label: "登録済みから選ぶ" });
  choices.push({ section: "仕入・経費", key: "cost", label: "原価を手入力" });
  const buttons = choices
    .filter((c) => !section || section === c.section)
    .map((c) => (
      <Button key={c.key} onClick={() => setSelected(c.key)}>
        {!section && c.key.startsWith("attach") ? c.section + "・" : ""}
        {c.label}
      </Button>
    ));
  const close = () => setSelected(null);
  return (
    <>
      {buttons.length > 1 ? (
        <ActionMenu label="登録" variant={section ? "secondary" : "primary"} closeOnSelect>
          {buttons}
        </ActionMenu>
      ) : (
        buttons
      )}
      {selected === "order" && <OrderEditor {...props} onClose={close} />}
      {(selected === "sales" || selected === "cost") && (
        <ItemEditor {...props} kind={selected} onClose={close} />
      )}
      {(selected === "attachCost" || selected === "attachSales") && (
        <Attach result={result} cost={selected === "attachCost"} onClose={close} />
      )}
      {documents &&
        (selected === "invoice" || selected === "quote" || selected === "purchase_order") && (
          <DocumentSheet
            type={selected}
            options={documents}
            dealId={result.deal.id}
            customer={result.deal.customer.name}
            close={close}
          />
        )}
    </>
  );
}

function Records({
  props,
  title,
  rows,
}: {
  props: Props;
  title: keyof ReturnType<typeof recordSections>;
  rows: Result["rows"];
}) {
  const { result, canAttach = true } = props;
  const { deal } = result;
  const cost = title === "仕入・経費";
  const items = result.items.filter((i) =>
    cost ? i.kind === "cost" : title === "売上" && i.kind === "sales",
  );
  const total =
    title === "売上"
      ? deal.sales
      : cost
        ? deal.cost - (deal.labour?.cost ?? 0n)
        : rows.reduce(
            (sum, r) =>
              sum +
              (r.status === "下書き" || r.status === "無効" || r.status === "承認待ち"
                ? 0n
                : r.allocated),
            0n,
          );
  return (
    <Section title={title} total={total} actions={<Register props={props} section={title} />}>
      {rows.map((row) => (
        <Line
          key={row.id}
          title={
            <>
              <Link
                className="inline-flex min-h-11 items-center font-bold text-primary-ink"
                href={
                  (row.kind === "journal"
                    ? "/entries/"
                    : row.kind === "recurring"
                      ? "/invoices/recurring/"
                      : "/invoices/") + row.id
                }
              >
                {row.title}
              </Link>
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
              <>
                {yen(row.allocated)}
                <span className="block">発注残 {yen(row.remaining)}</span>
              </>
            ) : referenceOnly(row) ? (
              yen(row.allocated)
            ) : (
              yen(cost ? row.cost : row.sales)
            )
          }
        >
          {canAttach && row.status === "取消済み" && (
            <Attach result={result} cost={cost} replacement />
          )}
          {title === "見積書" &&
            result.quotes.some((q) => q.id === row.id) &&
            !result.orders.some((o) => o.quoteId === row.id) && (
              <Link
                className={buttonClass() + " min-h-11"}
                href={"?quote=" + encodeURIComponent(row.id)}
              >
                受注にする
              </Link>
            )}
          <LinkActions dealId={result.deal.id} others={result.others} row={row} />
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
          <ItemEditor {...props} kind={cost ? "cost" : "sales"} item={item} />
          <RecordRemove dealId={result.deal.id} kind="item" row={item} />
        </Line>
      ))}
      {!items.length && !rows.length && <p className="p-3">{title}がありません</p>}
    </Section>
  );
}
export function ProfitDetail(props: Props) {
  const { result, today, quoteId, documents, context, stages } = props;
  const { deal, orders, nextTask } = result;
  const [editing, setEditing] = useState<"edit" | "complete" | null>(null);
  const edit = () => setEditing("edit");
  const sections = recordSections(result.rows);
  const late = !deal.completed && deal.due && deal.due < today;
  const customerHref = "/customers/" + deal.customer.id + "?deal=" + encodeURIComponent(deal.id);
  const customer = (
    <Link className="inline-flex min-h-11 items-center text-primary-ink" href={customerHref}>
      {deal.customer.name}
    </Link>
  );
  const info = [
    ["フェーズ", <StageSelect context={context} stages={stages} deal={deal} compact />],
    ["担当", deal.assignee],
    ["見込み金額（円）", yen(deal.amount)],
    [
      deal.ordered ? "受注日" : "受注予定日",
      formatDate(
        deal.ordered ? (orders[0] ? day(orders[0].orderedOn) : deal.closedOn) : deal.expectedOn,
      ),
    ],
    [
      "納期",
      <span className={late ? "text-danger" : ""}>
        {formatDate(deal.due)} {late && "納期超過"}
      </span>,
    ],
    ["完了日", formatDate(deal.completedOn)],
    [
      "次の予定",
      nextTask ? (
        <Link className="inline-flex min-h-11 items-center text-primary-ink" href={customerHref}>
          {formatDate(nextTask.dueOn)} {nextTask.content}
        </Link>
      ) : (
        "予定なし"
      ),
    ],
    ["メモ", deal.memo || "—"],
  ];
  return (
    <>
      <PageHeader
        title={deal.title}
        back={{ href: "/customers/deals", label: "案件" }}
        meta={customer}
        actions={
          <>
            <Register props={props} />
            <Button onClick={edit}>編集</Button>
            <ActionMenu label="その他" closeOnSelect>
              {!deal.completed && (
                <Button onClick={() => setEditing("complete")}>完了にする</Button>
              )}
              <a
                className={buttonClass() + " min-h-11"}
                href={"/customers/deals/" + encodeURIComponent(deal.id) + "/export"}
              >
                CSV を書き出す
              </a>
            </ActionMenu>
          </>
        }
      />
      {editing && (
        <PlanEditor {...props} complete={editing === "complete"} close={() => setEditing(null)} />
      )}
      {quoteId && <OrderEditor {...props} key={quoteId} />}
      <div className="grid min-w-0 gap-6">
        <section id="予定" className="grid min-w-0 gap-3 scroll-mt-16">
          <h2 className="font-bold">基本の情報</h2>
          <dl className="grid grid-cols-2 gap-3 md:grid-cols-4 [overflow-wrap:anywhere]">
            {info.map(([label, value], i) => (
              <div key={i} className={i >= 6 ? "col-span-2 min-w-0" : "min-w-0"}>
                <dt className="text-sm text-muted">{label}</dt>
                <dd className="whitespace-pre-wrap">{value}</dd>
              </div>
            ))}
          </dl>
        </section>
        <Comparison result={result} edit={edit} />
        {(documents?.invoicing || sections.見積書.length > 0) && (
          <Records props={props} title="見積書" rows={sections.見積書} />
        )}
        <Section
          title="受注"
          total={deal.order}
          actions={<Register props={props} section="受注" />}
        >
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
              <OrderEditor {...props} order={o} />
              <RecordRemove dealId={deal.id} kind="order" row={o} />
            </Line>
          ))}
          {!orders.length && (
            <p className="p-3">
              {deal.ordered && formatDate(deal.closedOn)}{" "}
              {!deal.ordered
                ? "受注がありません"
                : deal.order === null
                  ? "受注額を入力してください"
                  : yen(deal.order) + " 円"}
            </p>
          )}
        </Section>
        {sections.納品書.length > 0 && (
          <Records props={props} title="納品書" rows={sections.納品書} />
        )}
        <Records props={props} title="売上" rows={sections.売上} />
        <div id="原価" className="grid gap-6 min-w-0 scroll-mt-16">
          {(documents?.payables || sections.発注.length > 0) && (
            <Records props={props} title="発注" rows={sections.発注} />
          )}
          <Records props={props} title="仕入・経費" rows={sections["仕入・経費"]} />
        </div>
        {deal.labour && (
          <Section title="人件費" total={deal.labour.cost} actions={null}>
            <Line
              title={
                <>
                  <Link
                    className="inline-flex items-center min-h-11 text-primary-ink"
                    href={"/customers/hours/deals/" + deal.id}
                  >
                    {formatHours(deal.labour.minutes)}
                  </Link>
                  {deal.labour.missing && <p>時間単価がありません</p>}
                  <p className="text-sm text-muted">損益計算書の人件費とは合いません</p>
                </>
              }
              value={deal.labour.missing && deal.labour.cost === 0n ? "—" : yen(deal.labour.cost)}
            />
          </Section>
        )}
      </div>
    </>
  );
}
