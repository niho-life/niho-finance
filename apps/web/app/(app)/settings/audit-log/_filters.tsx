"use client";

import type { AuditLogFilter, AuditLogView } from "@niho-finance/db";
import {
  AUDIT_ENTITIES,
  AUDIT_ENTITY_LABELS,
  AUDIT_OPERATIONS,
  AUDIT_OPERATION_LABELS,
} from "@niho-finance/ledger";
import Form from "next/form";
import { useId, useState } from "react";
import { AutoSubmitSelect } from "@/components/ui/auto-submit-select";
import { Button, ButtonLink } from "@/components/ui/button";
import { displayActor } from "@/lib/format";

const ROOT = "/settings/audit-log";
const FIELD = "flex min-w-0 flex-col gap-1 text-[12px] font-bold text-muted";

export function AuditFilters({
  view,
  filters,
  actors,
  actorNames,
  narrowed,
}: {
  view: AuditLogView;
  filters: AuditLogFilter;
  actorNames: Readonly<Record<string, string>>;
  actors: readonly string[];
  narrowed: boolean;
}) {
  const [expanded, setExpanded] = useState(
    Boolean(filters.entity || filters.actor || filters.operation),
  );
  const id = useId();
  return (
    <Form
      action={ROOT}
      role="search"
      aria-label="監査ログの絞り込み"
      className="mb-4 flex flex-wrap items-end gap-3"
    >
      <input name="view" type="hidden" value={view} />
      <div className="flex w-full min-w-0 gap-2 sm:w-auto">
        <label className={`${FIELD} flex-1`}>
          開始
          <input
            name="from"
            type="date"
            defaultValue={filters.from ?? ""}
            className="control min-w-0 w-full"
          />
        </label>
        <label className={`${FIELD} flex-1`}>
          終了
          <input
            name="to"
            type="date"
            defaultValue={filters.to ?? ""}
            className="control min-w-0 w-full"
          />
        </label>
      </div>
      <label className={`${FIELD} grow basis-44`}>
        キーワード
        <input
          name="q"
          type="search"
          maxLength={100}
          defaultValue={filters.q ?? ""}
          className="control min-w-0"
        />
      </label>
      <Button type="submit" size="sm">
        検索する
      </Button>
      {view === "operations" ? (
        <>
          <button
            type="button"
            className="text-[13px] font-bold text-muted underline md:hidden"
            aria-expanded={expanded}
            aria-controls={id}
            onClick={() => setExpanded(!expanded)}
          >
            条件
          </button>
          <div id={id} className={expanded ? "contents" : "hidden md:contents"}>
            <label className={`${FIELD} grow basis-40`}>
              対象
              <AutoSubmitSelect name="entity" defaultValue={filters.entity ?? ""}>
                <option value="">すべて</option>
                {AUDIT_ENTITIES.filter((entity) => entity !== "notification").map((entity) => (
                  <option key={entity} value={entity}>
                    {AUDIT_ENTITY_LABELS[entity]}
                  </option>
                ))}
              </AutoSubmitSelect>
            </label>
            <label className={`${FIELD} grow basis-40`}>
              実行者
              <AutoSubmitSelect name="actor" defaultValue={filters.actor ?? ""}>
                <option value="">すべて</option>
                {actors.map((actor) => (
                  <option key={actor} value={actor}>
                    {actorNames[actor] ?? displayActor(actor)}
                  </option>
                ))}
              </AutoSubmitSelect>
            </label>
            <label className={`${FIELD} grow basis-40`}>
              操作
              <AutoSubmitSelect name="operation" defaultValue={filters.operation ?? ""}>
                <option value="">すべて</option>
                {AUDIT_OPERATIONS.map((kind) => (
                  <option key={kind} value={kind}>
                    {AUDIT_OPERATION_LABELS[kind]}
                  </option>
                ))}
              </AutoSubmitSelect>
            </label>
          </div>
        </>
      ) : null}
      {narrowed ? (
        <ButtonLink href={`${ROOT}?view=${view}`} size="sm" variant="ghost">
          条件を消す
        </ButtonLink>
      ) : null}
    </Form>
  );
}
