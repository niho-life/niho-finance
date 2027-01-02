"use client";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { MoreMenu } from "@/components/ui/more-menu";
import { useRowStatus, SaveStatus } from "@/components/settings/inline";
import { formatDateTime } from "@/lib/format";
import type { listCustomerHistory } from "@niho-finance/db";
import { historyAction, recordAction } from "../actions";
import { Remove } from "../fields";
import type { Customer } from "../customer-editor";
import type { Context } from "../data";
import { handlerName } from "../view";
import { UndoMerge } from "./merge";
import { EditRecord } from "./record";

export type HistoryData = Awaited<ReturnType<typeof listCustomerHistory>>;
export type HistoryKind = "all" | "record" | "change";
export function History({
  history,
  kind,
  filter,
  context,
  customer,
  only,
  showAll,
}: {
  history: HistoryData;
  kind: HistoryKind;
  filter: (kind: HistoryKind) => void;
  context: Context;
  customer: Customer;
  /** The deal the history is narrowed to. */
  only?: { id: string; title: string };
  showAll: () => void;
}) {
  const [pages, setPages] = useState<HistoryData[]>([]);
  const { track, pending, status } = useRowStatus();
  const cursor = pages.at(-1)?.nextCursor ?? (pages.length === 0 ? history.nextCursor : null);
  const rows = [history, ...pages].flatMap((p) => p.rows);
  async function more() {
    if (!cursor) return;
    const form = new FormData();
    form.set("customerId", customer.id);
    form.set("kind", kind);
    form.set("dealId", only?.id ?? "");
    form.set("at", cursor.at.toISOString());
    form.set("id", cursor.id);
    const result = await track(() => historyAction(form));
    if (result.ok) setPages((old) => [...old, result.data]);
  }
  return (
    <section className="min-w-0">
      <h2 className="mb-3 font-bold">対応履歴</h2>
      <div className="flex flex-wrap gap-2">
        {(
          [
            ["all", "すべて"],
            ["record", "対応"],
            ["change", "変化"],
          ] as const
        ).map(([value, label]) => (
          <Button
            key={value}
            size="sm"
            className="aria-pressed:border-primary aria-pressed:text-primary-ink"
            aria-pressed={kind === value}
            onClick={() => filter(value)}
          >
            {label}
          </Button>
        ))}
        {only && (
          <Button
            size="sm"
            className="max-w-full border-primary text-primary-ink"
            aria-label={only.title + "の絞り込みを外す"}
            onClick={showAll}
          >
            <span className="truncate">{only.title}</span>
            <span aria-hidden="true">×</span>
          </Button>
        )}
      </div>
      {rows.map((item) => (
        <article key={item.id} className="grid min-w-0 gap-2 border-b border-border py-3">
          <div className="flex flex-wrap gap-x-3 text-sm text-muted">
            <time>{formatDateTime(item.at)}</time>
            {item.kind !== "merge" && <span>{item.row.deal?.title}</span>}
          </div>
          {item.kind === "merge" ? (
            <div className="flex flex-wrap items-center gap-2">
              「{item.row.name}」と統合
              {item.row.canUndo && <UndoMerge id={item.id} name={item.row.name} />}
            </div>
          ) : item.kind === "record" ? (
            <>
              <div className="flex flex-wrap gap-2 text-sm">
                <strong>{context.records[item.row.kind]}</strong>
                {item.row.contact?.name}{" "}
                {item.row.createdBy ? handlerName(item.row.createdBy) : item.row.integration?.name}
              </div>
              <p className="whitespace-pre-wrap">{item.row.content}</p>
              {item.row.versions.length > 0 && (
                <details>
                  <summary className="cursor-pointer py-3 text-sm font-bold">編集済み</summary>
                  {item.row.versions.map((version) => (
                    <div key={version.id} className="border-t border-border py-2 text-sm">
                      <p>
                        {formatDateTime(version.editedAt)}{" "}
                        {version.editedBy
                          ? handlerName(version.editedBy)
                          : version.integration?.name}
                      </p>
                      <p>
                        {formatDateTime(version.occurredAt)} {context.records[version.kind]}
                      </p>
                      <p className="whitespace-pre-wrap">{version.content}</p>
                    </div>
                  ))}
                </details>
              )}
              {(context.owner || item.row.createdById === context.userId) && (
                <div className="flex justify-end">
                  <MoreMenu>
                    <EditRecord context={context} customer={customer} record={item.row} />
                    <Remove
                      name="対応"
                      remove={recordAction}
                      row={item.row}
                      onSuccess={() => setPages([])}
                    />
                  </MoreMenu>
                </div>
              )}
            </>
          ) : item.kind === "stage" ? (
            <p>
              {item.row.fromStage ? item.row.fromStage.name + " → " : "案件を追加 "}
              {item.row.toStage.name}{" "}
              <span className="text-sm text-muted">
                {item.row.changedBy ? handlerName(item.row.changedBy) : item.row.integration?.name}
              </span>
            </p>
          ) : (
            <p>
              完了 {item.row.content}{" "}
              <span className="text-sm text-muted">
                {item.row.doneBy ? handlerName(item.row.doneBy) : item.row.integration?.name}
              </span>
            </p>
          )}
        </article>
      ))}
      {cursor && (
        <Button disabled={pending} onClick={() => void more()}>
          さらに表示
        </Button>
      )}
      {status.state === "error" && <SaveStatus asCell={false} status={status} />}
    </section>
  );
}
