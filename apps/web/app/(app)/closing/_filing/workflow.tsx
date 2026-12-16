import type { loadFilingWorkflow } from "@niho-finance/db";
import { FILING_TASK_GROUPS, type FilingTaskKey } from "@niho-finance/reports";
import type { ReactNode } from "react";
import { InfoButton } from "@/components/ui/info-button";
import { displayActor, formatAmountDisplay, formatDateTime } from "@/lib/format";
import { statementExportHref } from "../statements/_lib/links";
import { FilingReceiptUpload, FilingStatusButton } from "./workflow-controls";

type Workflow = NonNullable<Awaited<ReturnType<typeof loadFilingWorkflow>>>;

function Row({
  label,
  state,
  children,
}: {
  label: ReactNode;
  state: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 border-b border-border px-3 py-2 last:border-b-0">
      <div className="min-w-0 text-sm">
        <div className="font-bold">{label}</div>
        <div className="text-xs text-muted">{state}</div>
      </div>
      {children ? <div className="flex flex-wrap justify-end gap-2">{children}</div> : null}
    </div>
  );
}

function stepsLinks(no: number): Partial<Record<FilingTaskKey, { name: string; href: string }>> {
  return {
    "corporate-financials": { name: "財務諸表 CSV", href: statementExportHref(no, "etax", "zip") },
    "corporate-schedules": { name: "別表の値", href: "#schedule-1" },
    "corporate-breakdown": {
      name: "内訳明細 CSV",
      href: statementExportHref(no, "account-details", "csv"),
    },
    "corporate-overview": { name: "概況説明書の値", href: "#business-overview" },
    "corporate-benefits": { name: "適用額の値", href: "#benefits" },
    "corporate-send": { name: "e-Tax を開く", href: "https://www.e-tax.nta.go.jp/hojin.html" },
    "local-prefecture": { name: "道府県の値", href: "#prefecture" },
    "local-municipality": { name: "市町村の値", href: "#municipality" },
    "local-send": { name: "PCdesk を開く", href: "https://www.eltax.lta.go.jp/documents/00059/" },
    "consumption-return": { name: "消費税の値", href: "#consumption-first" },
    "consumption-send": { name: "e-Tax を開く", href: "https://www.e-tax.nta.go.jp/hojin.html" },
  };
}

function OpenLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a className="my-auto text-sm font-semibold text-primary underline" href={href}>
      {children}
    </a>
  );
}

export function FilingWorkflow({
  workflow,
  anchor = true,
}: {
  workflow: Workflow;
  anchor?: boolean;
}) {
  const year = workflow.statements.fiscalYear;
  const { preparation, progress, checks, ready, comparisons, receipts, hasConsumption, revision } =
    workflow;
  const links = stepsLinks(year.no);
  const prepared = preparation.items.every((item) => item.completedAt !== null);
  const blocked = !prepared
    ? "電子申告の準備を済ませてください"
    : !ready
      ? "転記前の検算を確かめてください"
      : !workflow.closed
        ? "会計期間を締めてから申告手順に進んでください"
        : undefined;
  const canProceed = !blocked;
  const status = { mismatch: "合わない", pending: "入力待ち", match: "一致" };
  const selectedGroups = FILING_TASK_GROUPS.filter(
    (group) => group.key !== "consumption" || hasConsumption,
  );
  const done = (key: FilingTaskKey) => progress.steps[key]?.revision === revision;
  return (
    <section className="grid gap-3" id={anchor ? "filing-procedure" : undefined}>
      <h2 className="flex items-center gap-1 text-lg font-bold">
        申告の手順
        <InfoButton label="申告の手順">
          検算のあと、上から進めます。提出は e-Tax ソフトと PCdesk で行い、受信通知を保存します。
        </InfoButton>
      </h2>
      {prepared ? null : (
        <section className="overflow-hidden rounded-card border border-border bg-surface">
          <h3 className="border-b border-border px-3 py-2 font-bold">電子申告の準備</h3>
          {preparation.items.map((item) => (
            <Row
              key={item.key}
              label={item.label}
              state={item.completedAt ? `済み · ${formatDateTime(item.completedAt)}` : "未完了"}
            >
              <OpenLink href={item.url}>手順を開く</OpenLink>
              <FilingStatusButton
                yearId={year.id}
                input={{ kind: "preparation", key: item.key }}
                checked={item.completedAt !== null}
              />
            </Row>
          ))}
        </section>
      )}
      <section
        className="overflow-hidden rounded-card border border-border bg-surface"
        id="filing-checks"
      >
        <h3 className="border-b border-border px-3 py-2 font-bold">転記前の検算</h3>
        {checks.map((check) => (
          <Row
            key={check.key}
            label={check.label}
            state={
              <>
                <span
                  className={
                    check.status === "match"
                      ? "font-semibold text-primary"
                      : "font-semibold text-warn"
                  }
                >
                  {status[check.status]}
                </span>
                {check.values.map(({ name, value }) => (
                  <span key={name} className="ml-2 inline-block">
                    {name}{" "}
                    {value === null
                      ? "入力待ち"
                      : `${formatAmountDisplay(value)}${check.key === "local-months" ? "か月" : "円"}`}
                  </span>
                ))}
              </>
            }
          >
            <OpenLink href={check.href}>出どころを開く</OpenLink>
          </Row>
        ))}
        {comparisons.length ? (
          <details className="px-3 py-2 text-sm">
            <summary className="cursor-pointer font-bold">前期から変わった値</summary>
            <ul className="mt-2 space-y-1">
              {comparisons.map((row) => (
                <li key={row.label}>
                  {row.label} {formatAmountDisplay(row.previous)}円 →{" "}
                  {formatAmountDisplay(row.current)}円
                </li>
              ))}
            </ul>
          </details>
        ) : null}
      </section>
      {workflow.closed ? null : (
        <p className="rounded-lg bg-surface-2 px-3 py-2 text-sm">
          申告の完了・受信通知・納付の記録は、会計期間を締めた後に行えます。
        </p>
      )}
      <h3 className="font-bold">入力順</h3>
      {selectedGroups.map((group) => (
        <section
          key={group.key}
          className="overflow-hidden rounded-card border border-border bg-surface"
        >
          <h4 className="border-b border-border px-3 py-2 font-bold">{group.label}</h4>
          {group.tasks.map((task, index) => {
            const current = done(task.key);
            const record = progress.steps[task.key];
            const waiting = group.tasks.slice(0, index).some((prior) => !done(prior.key));
            const link = links[task.key];
            return (
              <Row
                key={task.key}
                label={task.label}
                state={
                  current && record
                    ? `済み · ${displayActor(record.by)} · ${formatDateTime(new Date(record.at))}`
                    : record
                      ? "見直し"
                      : "未完了"
                }
              >
                {link ? <OpenLink href={link.href}>{link.name}</OpenLink> : null}
                {!workflow.approvalDate && task.key.endsWith("-send") ? (
                  <OpenLink href={`/closing/statements?fy=${year.no}#settings`}>
                    承認日を記録
                  </OpenLink>
                ) : null}
                <FilingStatusButton
                  yearId={year.id}
                  input={{ kind: "task", key: task.key }}
                  checked={current}
                  disabledReason={
                    current
                      ? undefined
                      : task.key.endsWith("-send") && !workflow.approvalDate
                        ? "計算書類の承認日を記録してください"
                        : (blocked ?? (waiting ? "上の手順を先に済ませてください" : undefined))
                  }
                />
              </Row>
            );
          })}
          {receipts
            .filter((item) => item.group === group.key)
            .map((receipt) => (
              <Row
                key={receipt.key}
                label={receipt.label}
                state={
                  receipt.document && receipt.recorded ? (
                    <>
                      保存済み · {formatDateTime(new Date(receipt.recorded.at))} ·{" "}
                      <OpenLink href={`/documents/${receipt.document.id}`}>証憑を開く</OpenLink>
                    </>
                  ) : (
                    "未保存"
                  )
                }
              >
                <FilingReceiptUpload
                  yearId={year.id}
                  scope={receipt.key}
                  saved={receipt.document !== null}
                  disabled={!canProceed || !group.tasks.every((task) => done(task.key))}
                />
              </Row>
            ))}
        </section>
      ))}
      <section className="overflow-hidden rounded-card border border-border bg-surface">
        <Row
          label="納付の確認"
          state={progress.paid ? `済み · ${formatDateTime(new Date(progress.paid.at))}` : "未確認"}
        >
          <FilingStatusButton
            yearId={year.id}
            input={{ kind: "paid" }}
            checked={Boolean(progress.paid)}
            disabledReason={
              progress.paid
                ? undefined
                : (blocked ??
                  (!workflow.completeReceipts ? "受信通知をすべて保存してください" : undefined))
            }
            label="納付を記録"
          />
        </Row>
      </section>
    </section>
  );
}
