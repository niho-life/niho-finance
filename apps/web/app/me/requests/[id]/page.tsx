import {
  getWorkflowForm,
  getWorkflowRequest,
  listWorkflowApprovers,
  previewWorkflowRoute,
} from "@niho-finance/db";
import type { WorkflowField } from "@niho-finance/db/workflow-rules";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ButtonLink, buttonClass } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { actorNames } from "@/lib/actor-names";
import { selfServiceIdentity } from "@/lib/authz";
import { db, loadCompanyFeatures } from "@/lib/data";
import { formatDate, formatDateTime, formatYenDisplay } from "@/lib/format";
import { DiscardDraft, RequestDecision } from "../decision";
import { Progress } from "../progress";
import { RequestForm } from "../request-form";

export const metadata: Metadata = { title: "申請の詳細" };

function shown(field: WorkflowField, value: string | boolean | undefined) {
  if (field.kind === "check") return value === true ? "はい" : "いいえ";
  if (typeof value !== "string" || !value) return "—";
  if (field.kind === "amount") return `${formatYenDisplay(BigInt(value))} 円`;
  if (field.kind === "date") return formatDate(value);
  return field.kind === "number" && field.unit ? `${value} ${field.unit}` : value;
}

export default async function RequestPage({
  params,
  searchParams,
}: PageProps<"/me/requests/[id]">) {
  const user = await selfServiceIdentity();
  const prisma = await db();
  const { id } = await params;
  const request = await getWorkflowRequest(prisma, id, user);
  if (!request) notFound();
  const { can, form } = request;
  const company = user.role === "owner" || user.role === "accountant";
  const fromActions = company && (await searchParams).from === "actions";
  const [current, features, approvers, names] = await Promise.all([
    // A draft follows the form as it is now; what was handed in keeps its own.
    can.edit || can.copy ? getWorkflowForm(prisma, request.formId) : null,
    loadCompanyFeatures(),
    can.reassign ? listWorkflowApprovers(prisma) : [],
    actorNames(request.history.map(({ by }) => by)),
  ]);
  const editable = can.edit && current ? current : null;
  const holder = request.steps.find(({ status }) => status === "pending")?.approverId;
  const back = fromActions
    ? { href: "/actions", label: "要対応" }
    : features.expenseRequests && request.applicant.id === user.id
      ? { href: "/me/expenses", label: "申請" }
      : { href: "/me/requests", label: "申請" };
  const returned = [...request.history].reverse().find(({ action }) => action === "差戻し");

  return (
    <>
      <PageHeader
        title={request.title}
        meta={[
          request.no ? `No. ${request.no}` : null,
          request.title === form.name ? null : form.name,
          request.statusLabel,
        ]
          .filter(Boolean)
          .join(" · ")}
        back={back}
        actions={
          <>
            {can.cancel ? (
              <DiscardDraft id={id} revision={request.revision} back={back.href} />
            ) : null}
            {can.copy && current?.isActive && features.workflow ? (
              <ButtonLink
                href={`/me/requests/new?form=${encodeURIComponent(request.formId)}&copy=${encodeURIComponent(id)}`}
              >
                複製
              </ButtonLink>
            ) : null}
            {request.no && request.status !== "draft" && request.status !== "cancelled" ? (
              <a href={`/me/requests/${id}/pdf`} className={buttonClass()}>
                PDF を保存
              </a>
            ) : null}
          </>
        }
      />
      <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_18rem]">
        <div className="min-w-0">
          {editable ? (
            <>
              {request.status === "returned" && returned?.reason ? (
                <div className="mb-4 max-w-xl space-y-1 rounded-lg border border-border px-3 py-2 text-sm">
                  <p className="whitespace-pre-wrap break-words font-semibold">{returned.reason}</p>
                  <p className="break-words text-xs text-muted">
                    差戻し · {names[returned.by] ?? "名前未登録"} · {formatDateTime(returned.at)}
                  </p>
                </div>
              ) : null}
              <RequestForm
                key={request.revision}
                form={{ ...editable, id: request.formId }}
                request={{
                  id,
                  revision: request.revision,
                  attachments: request.attachments,
                }}
                initial={{
                  title: request.title === form.name ? "" : request.title,
                  values: request.values,
                }}
                route={await previewWorkflowRoute(prisma, editable, request.amount, user.id)}
              />
            </>
          ) : (
            <>
              <dl className="grid max-w-xl grid-cols-2 gap-x-6 gap-y-4 text-sm">
                {form.fields.map((field) => (
                  <div
                    key={field.key}
                    className={
                      field.kind === "longText" || field.kind === "text" ? "col-span-full" : ""
                    }
                  >
                    <dt className="text-muted">{field.label}</dt>
                    <dd
                      className={`whitespace-pre-wrap break-words ${field.kind === "amount" ? "num text-2xl font-bold" : ""}`}
                    >
                      {shown(field, request.values[field.key])}
                    </dd>
                  </div>
                ))}
                {request.attachments.length ? (
                  <div className="col-span-full">
                    <dt className="text-muted">添付</dt>
                    {request.attachments.map((file) => (
                      <dd key={file.id}>
                        <a
                          href={`/me/requests/attachments/${file.id}`}
                          className="inline-flex items-center break-all underline max-md:min-h-11"
                        >
                          {file.name}
                        </a>
                      </dd>
                    ))}
                  </div>
                ) : null}
              </dl>
              <div className="mt-6">
                <RequestDecision
                  id={id}
                  revision={request.revision}
                  can={can}
                  approvers={approvers.filter(
                    (row) => row.id !== request.applicant.id && row.id !== holder,
                  )}
                  {...(fromActions ? { done: "/actions" } : {})}
                />
              </div>
            </>
          )}
        </div>
        {request.status === "draft" ? null : (
          <section aria-labelledby="progress" className="min-w-0">
            <h2 id="progress" className="mb-3 font-bold">
              承認の進み方
            </h2>
            <Progress request={request} />
            {request.history.length > request.steps.length + 1 ? (
              <details className="mt-5 text-sm">
                <summary className="cursor-pointer font-semibold max-md:min-h-11">履歴</summary>
                <ul className="mt-2 grid gap-2">
                  {request.history.map(({ action, at, by, reason }, index) => (
                    <li key={`${at}-${index}`} className="break-words">
                      <span className="text-muted">{formatDateTime(at)}</span> ·{" "}
                      {names[by] ?? "名前未登録"} · {action}
                      {reason ? ` · ${reason}` : ""}
                    </li>
                  ))}
                </ul>
              </details>
            ) : null}
          </section>
        )}
      </div>
    </>
  );
}
