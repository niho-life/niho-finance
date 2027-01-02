import {
  canListAllWorkflowRequests,
  listWorkflowForms,
  listWorkflowRequests,
  WORKFLOW_STATUS_LABELS,
  type WorkflowStatus,
} from "@niho-finance/db";
import Link from "next/link";
import { AutoSubmitSelect } from "@/components/ui/auto-submit-select";
import { buttonClass } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { FormField, Input } from "@/components/ui/form";
import { Pagination } from "@/components/ui/pagination";
import { Segmented } from "@/components/ui/segmented";
import { Table, TableHead, TableRow, Td, Th } from "@/components/ui/table";
import { selfServiceIdentity } from "@/lib/authz";
import { db, loadCompanyFeatures } from "@/lib/data";
import { formatAmountDisplay, formatDateTime } from "@/lib/format";
import { SelfServiceHeader } from "../header";
import { StartRequest } from "./start-request";

export const metadata = { title: "申請" };

const SCOPES = { own: "自分", approval: "承認", all: "すべて" } as const;
type Scope = keyof typeof SCOPES;
const COLUMNS = {
  columns: "minmax(0,2.4fr) minmax(0,1.2fr) minmax(0,1fr) minmax(0,1fr) 6rem",
  mobileColumns: "minmax(0,1fr) auto",
};
const DAY = /^\d{4}-\d{2}-\d{2}$/;

export default async function RequestsPage({ searchParams }: PageProps<"/me/requests">) {
  const user = await selfServiceIdentity();
  const prisma = await db();
  const query = await searchParams;
  const text = (key: string) => (typeof query[key] === "string" ? query[key] : "");
  const [all, features, forms] = await Promise.all([
    canListAllWorkflowRequests(prisma, user),
    loadCompanyFeatures(),
    listWorkflowForms(prisma),
  ]);
  const asked = text("scope");
  const scope: Scope = asked === "approval" || (asked === "all" && all) ? asked : "own";
  const formId = forms.some(({ id }) => id === text("form")) ? text("form") : "";
  const status = text("status") in WORKFLOW_STATUS_LABELS ? (text("status") as WorkflowStatus) : "";
  const from = DAY.test(text("from")) ? text("from") : "";
  const to = DAY.test(text("to")) ? text("to") : "";
  const page = Math.max(1, Number.parseInt(text("page"), 10) || 1);
  const filters = scope === "all" ? { formId, status, from, to } : {};
  const { rows, total, pageSize } = await listWorkflowRequests(prisma, user, {
    scope,
    page,
    ...Object.fromEntries(Object.entries(filters).filter(([, value]) => value)),
  });
  const url = (path: string, values: Record<string, string | number>) => {
    const params = new URLSearchParams(
      Object.entries(values)
        .filter(([, value]) => value)
        .map(([key, value]) => [key, String(value)]),
    ).toString();
    return params ? `${path}?${params}` : path;
  };
  const current = { scope: scope === "own" ? "" : scope, form: formId, status, from, to };

  return (
    <>
      <SelfServiceHeader
        title="申請"
        actions={
          features.workflow ? (
            <StartRequest
              forms={forms.filter(({ isActive }) => isActive).map(({ id, name }) => ({ id, name }))}
            />
          ) : null
        }
      />
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <Segmented
          label="申請の範囲"
          options={(Object.keys(SCOPES) as Scope[])
            .filter((key) => key !== "all" || all)
            .map((key) => ({
              label: SCOPES[key],
              href: url("/me/requests", { scope: key === "own" ? "" : key }),
              current: key === scope,
            }))}
        />
        {scope === "all" && formId ? (
          <a
            href={url("/me/requests/export", { form: formId, status, from, to })}
            className={buttonClass({ className: "max-md:min-h-11" })}
          >
            CSV を書き出す
          </a>
        ) : null}
      </div>
      {scope === "all" ? (
        <form
          key={url("", current)}
          method="get"
          className="mb-4 flex flex-wrap items-end gap-3"
          aria-label="絞り込み"
        >
          <input type="hidden" name="scope" value="all" />
          <FormField label="様式" htmlFor="form">
            <AutoSubmitSelect id="form" name="form" defaultValue={formId}>
              <option value="">すべて</option>
              {forms.map(({ id, name }) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </AutoSubmitSelect>
          </FormField>
          <FormField label="状態" htmlFor="status">
            <AutoSubmitSelect id="status" name="status" defaultValue={status}>
              <option value="">すべて</option>
              {Object.entries(WORKFLOW_STATUS_LABELS)
                .filter(([key]) => key !== "draft" && key !== "cancelled")
                .map(([key, label]) => (
                  <option key={key} value={key}>
                    {label}
                  </option>
                ))}
            </AutoSubmitSelect>
          </FormField>
          <FormField label="申請日" htmlFor="from">
            <div className="flex items-center gap-2">
              <Input
                id="from"
                name="from"
                type="date"
                defaultValue={from}
                aria-label="申請日の始まり"
              />
              <span aria-hidden="true">–</span>
              <Input name="to" type="date" defaultValue={to} aria-label="申請日の終わり" />
            </div>
          </FormField>
          <button type="submit" className={buttonClass({ className: "max-md:min-h-11" })}>
            絞り込む
          </button>
        </form>
      ) : null}
      {rows.length ? (
        <>
          <Table label={`申請（${SCOPES[scope]}）`}>
            <TableHead {...COLUMNS}>
              <Th>件名</Th>
              <Th>申請者</Th>
              <Th>申請日</Th>
              <Th align="right">金額（円）</Th>
              <Th>状態</Th>
            </TableHead>
            {rows.map((row) => (
              <TableRow key={row.id} {...COLUMNS}>
                <Td>
                  <Link
                    href={`/me/requests/${row.id}`}
                    className="block break-words py-1 font-semibold hover:underline"
                  >
                    {row.title}
                  </Link>
                  <span className="block text-xs text-muted">
                    {[
                      row.no ? `No. ${row.no}` : null,
                      row.title === row.formName ? null : row.formName,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </Td>
                <Td sm="hide" className="break-words">
                  {row.applicant ?? "申請者"}
                </Td>
                <Td sm="hide" className="num">
                  {row.submittedAt ? formatDateTime(row.submittedAt).slice(0, 10) : "—"}
                </Td>
                <Td sm="hide" align="right">
                  {row.amount === null ? "—" : formatAmountDisplay(row.amount)}
                </Td>
                <Td>{row.statusLabel}</Td>
              </TableRow>
            ))}
          </Table>
          <Pagination
            page={page}
            pageCount={Math.max(1, Math.ceil(total / pageSize))}
            total={total}
            href={(next) => url("/me/requests", { ...current, page: next })}
          />
        </>
      ) : (
        <EmptyState
          title={scope === "approval" ? "承認する申請はありません" : "申請はありません"}
        />
      )}
    </>
  );
}
