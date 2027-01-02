"use client";
import type { Feature } from "@/features/types";
import { MoreMenu } from "@/components/ui/more-menu";
import { EraseButton } from "../erase";
import { MergeSearch } from "./merge";
import { ProfitLink } from "../profit-link";
import { useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { formatDate, formatYenDisplay } from "@/lib/format";
import { CustomerEditor, ContactEditor, type Customer } from "../customer-editor";
import { DealEditor, StageSelect } from "../deal-editor";
import { TaskControls, TaskEditor, type TaskTarget } from "../task";
import { Remove, Restore } from "../fields";
import {
  deleteCustomerAction,
  deleteDealAction,
  restoreDealAction,
  taskAction,
  contactAction,
} from "../actions";
import type { Context, Stage } from "../data";
import { customerUrl, day, handlerName, dueColor, MENU_ITEM } from "../view";
import { RecordForm } from "./record";
import { History, type HistoryData, type HistoryKind } from "./history";

function ContactLinks({
  row,
}: {
  row: { phone: string | null; email: string | null; mobile: string | null };
}) {
  return (
    <div className="flex flex-wrap gap-x-3 text-sm">
      {[row.phone, row.mobile].map(
        (phone, index) =>
          phone && (
            <a
              key={index}
              className="inline-flex min-h-11 items-center text-primary-ink underline"
              href={"tel:" + phone}
            >
              {phone}
            </a>
          ),
      )}
      {row.email && (
        <a
          className="inline-flex min-h-11 items-center text-primary-ink underline"
          href={"mailto:" + row.email}
        >
          {row.email}
        </a>
      )}
    </div>
  );
}
export function Detail({
  context,
  billing,
  customer,
  selected,
  only,
  ownCustomer,
  ownDeal,
  task,
  stages,
  history,
  kind,
  removed,
}: {
  context: Context;
  billing?: Awaited<ReturnType<NonNullable<Feature["customerBilling"]>>>;
  customer: Customer;
  selected: string;
  only?: { id: string; title: string };
  ownCustomer: ReactNode;
  ownDeal: ReactNode;
  task?: Customer["tasks"][number];
  stages: Stage[];
  history: HistoryData;
  kind: HistoryKind;
  removed: { id: string; title: string; revision: number }[];
}) {
  const router = useRouter();
  const [editing, setEditing] = useState<Customer["tasks"][number] | "new" | null>(null);
  const [next, setNext] = useState<TaskTarget | null>(null);
  const [deleted, setDeleted] = useState(false);
  const [saved, setSaved] = useState(0);
  const [chosen, setChosen] = useState(selected);
  const [completed, setCompleted] = useState<string>();
  const activeTask = task?.id === completed ? undefined : task;
  const current = customer.deals.find((d) => d.id === chosen);
  const edit = editing === "new" ? undefined : (editing ?? undefined);
  /** Which history to show. The form keeps the deal chosen in it. */
  function show(deal: string | undefined, filter: HistoryKind, taskId = activeTask?.id) {
    router.replace(
      customerUrl("/customers/" + customer.id, {
        deal,
        kind: filter === "all" ? undefined : filter,
        task: taskId,
      }),
      { scroll: false },
    );
  }
  const openCount = customer.deals.filter((d) => d.stage.kind === "open").length;
  return (
    <>
      <PageHeader
        actions={
          <MoreMenu>
            <MergeSearch id={customer.id} />
            {context.owner && (
              <>
                <Remove
                  row={customer}
                  name="顧客"
                  remove={deleteCustomerAction}
                  onSuccess={() => router.push("/customers/list")}
                >
                  進行中の案件 {openCount} 件<br />
                  未完了の予定 {customer.tasks.length} 件
                </Remove>
                <EraseButton id={customer.id} className={MENU_ITEM} />
              </>
            )}
          </MoreMenu>
        }
        title={customer.name}
        meta={
          <span className="inline-flex flex-wrap items-center gap-x-3">
            {context.kinds[customer.kind] + "・担当 " + handlerName(customer.assignee)}
            {billing?.headline}
          </span>
        }
        back={{ href: "/customers/list", label: "顧客" }}
      />
      <ContactLinks row={customer} />
      {customer.memo && <p className="mb-4 whitespace-pre-wrap">{customer.memo}</p>}
      <div className="grid min-w-0 items-start gap-6 md:grid-rows-[auto_1fr] md:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
        <RecordForm
          key={saved}
          context={context}
          customer={customer}
          selected={chosen}
          task={activeTask}
          stages={stages}
          select={setChosen}
          onSaved={() => {
            setCompleted(task?.id);
            setSaved(saved + 1);
            show(only?.id === chosen ? chosen : undefined, "all", "");
          }}
        />
        {/* One column of its own: a long list of deals must not push the history down. */}
        <div className="contents md:row-span-2 md:grid md:min-w-0 md:gap-6">
          <div className="grid min-w-0 gap-6">
            <section>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-bold">次の予定</h2>
                <Button size="sm" onClick={() => setEditing("new")}>
                  予定を追加
                </Button>
              </div>
              {customer.tasks.map((t) => (
                <div key={t.id} className="grid gap-1 border-b border-border py-2">
                  <span className={dueColor(day(t.dueOn), context.today)}>
                    {formatDate(day(t.dueOn))} {t.content}
                  </span>
                  <span className="text-sm text-muted">
                    {t.deal?.title} {handlerName(t.assignee)}
                  </span>
                  <TaskControls task={t} addNext={setNext}>
                    <Button size="sm" onClick={() => setEditing(t)}>
                      変更
                    </Button>
                    <Remove name="予定" row={t} remove={taskAction} />
                  </TaskControls>
                </div>
              ))}
              {editing && (
                <TaskEditor
                  context={context}
                  target={{
                    customerId: customer.id,
                    dealId: edit ? edit.dealId : chosen || null,
                    assignee: edit?.assignee ?? current?.assignee ?? customer.assignee,
                  }}
                  deals={customer.deals}
                  task={edit}
                  close={() => setEditing(null)}
                />
              )}
              {next && (
                <TaskEditor
                  context={context}
                  target={next}
                  deals={customer.deals}
                  close={() => setNext(null)}
                />
              )}
            </section>
            <section>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-bold">案件</h2>
                <DealEditor context={context} stages={stages} customerId={customer.id} />
              </div>
              {customer.deals.map((d) => (
                <article
                  key={d.id}
                  className="grid min-w-0 gap-2 border-b border-border py-3 *:mt-0"
                >
                  <button
                    className="min-h-11 text-left font-bold hover:text-primary-ink aria-pressed:text-primary-ink aria-pressed:underline"
                    type="button"
                    aria-pressed={only?.id === d.id}
                    onClick={() => {
                      if (only?.id !== d.id) setChosen(d.id);
                      show(only?.id === d.id ? undefined : d.id, kind);
                    }}
                  >
                    {d.title}
                  </button>
                  <div className="text-sm">
                    {d.amount === null ? "未定" : formatYenDisplay(d.amount)}{" "}
                    {handlerName(d.assignee)}
                  </div>
                  {d.expectedOn && (
                    <div className="text-sm">受注予定日 {formatDate(day(d.expectedOn))}</div>
                  )}
                  {d.closedOn && (
                    <div className="text-sm">
                      決まった日 {formatDate(day(d.closedOn))}{" "}
                      {d.lossReason && context.reasons[d.lossReason]} {d.lossNote}
                    </div>
                  )}
                  {d.memo && <p className="whitespace-pre-wrap text-sm">{d.memo}</p>}
                  <StageSelect context={context} stages={stages} deal={d} />
                  <div className="flex flex-wrap gap-2">
                    <ProfitLink context={context} id={d.id} />
                    <DealEditor context={context} deal={d} stages={stages} />
                    {context.owner && (
                      <Remove
                        name="案件"
                        remove={deleteDealAction}
                        row={d}
                        onSuccess={() => {
                          if (d.id === chosen) setChosen("");
                          if (d.id === only?.id) show(undefined, kind);
                        }}
                      />
                    )}
                  </div>
                  {only?.id === d.id && ownDeal}
                </article>
              ))}
              {context.owner && removed.length > 0 && (
                <>
                  <Button onClick={() => setDeleted(!deleted)} aria-expanded={deleted}>
                    削除済み
                  </Button>
                  {deleted &&
                    removed.map((d) => (
                      <div key={d.id} className="flex flex-wrap items-center justify-between gap-2">
                        {d.title}
                        <Restore row={d} restore={restoreDealAction} />
                      </div>
                    ))}
                </>
              )}
            </section>
            {billing && (
              <billing.Section
                data={billing.data}
                Controls={billing.Controls}
                selected={chosen}
                PartnerPicker={billing.PartnerPicker}
              />
            )}
          </div>
          <div className="order-last grid min-w-0 gap-6 *:mt-0 md:order-none">
            <section>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-bold">連絡先</h2>
                <ContactEditor customerId={customer.id} />
              </div>
              {customer.contacts.map((c) => (
                <div key={c.id} className="border-b border-border py-3">
                  <strong>{c.name}</strong> {c.nameKana} {c.role}
                  <ContactLinks row={c} />
                  <div className="flex gap-2">
                    <ContactEditor customerId={customer.id} contact={c} />
                    <Remove name="連絡先" customerId={customer.id} row={c} remove={contactAction} />
                  </div>
                </div>
              ))}
            </section>
            <section>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-bold">基本の情報</h2>
                <CustomerEditor context={context} customer={customer} />
              </div>
              <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-2 py-3 text-sm">
                {(
                  [
                    ["ふりがな", customer.nameKana],
                    ["住所", customer.address],
                    ["きっかけ", customer.source],
                  ] as const
                ).map(([label, value]) => (
                  <div key={label} className="contents">
                    <dt className="text-muted">{label}</dt>
                    <dd>{value || "—"}</dd>
                  </div>
                ))}
              </dl>
            </section>
            {ownCustomer}
          </div>
        </div>
        <History
          key={(only?.id ?? "") + kind + saved + history.rows[0]?.id}
          history={history}
          context={context}
          customer={customer}
          only={only}
          kind={kind}
          filter={(value) => show(only?.id, value)}
          showAll={() => show(undefined, kind)}
        />
      </div>
    </>
  );
}
