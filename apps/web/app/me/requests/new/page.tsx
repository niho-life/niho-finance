import {
  getWorkflowForm,
  getWorkflowRequest,
  listWorkflowForms,
  previewWorkflowRoute,
} from "@niho-finance/db";
import Link from "next/link";
import { notFound } from "next/navigation";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { selfServiceIdentity } from "@/lib/authz";
import { db, loadCompanyFeatures } from "@/lib/data";
import { RequestForm } from "../request-form";

export const metadata = { title: "申請を作る" };

export default async function NewRequestPage({ searchParams }: PageProps<"/me/requests/new">) {
  const user = await selfServiceIdentity();
  if (!(await loadCompanyFeatures()).workflow) notFound();
  const prisma = await db();
  const query = await searchParams;
  const back = { href: "/me/requests", label: "申請" };

  if (typeof query.form !== "string") {
    const forms = await listWorkflowForms(prisma, { activeOnly: true });
    return (
      <>
        <PageHeader title="申請を作る" back={back} />
        {forms.length ? (
          <ul className="max-w-xl divide-y divide-border border-y border-border">
            {forms.map(({ id, name, description }) => (
              <li key={id}>
                <Link
                  href={`/me/requests/new?form=${encodeURIComponent(id)}`}
                  className="block break-words px-1 py-3 hover:bg-surface-2"
                >
                  <span className="block font-semibold">{name}</span>
                  {description ? <span className="text-xs text-muted">{description}</span> : null}
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState title="使える様式がありません" />
        )}
      </>
    );
  }

  const form = await getWorkflowForm(prisma, query.form);
  if (!form?.isActive) notFound();
  const source =
    typeof query.copy === "string" ? await getWorkflowRequest(prisma, query.copy, user) : null;
  // Only the applicant's own request, and only into the form it was made with.
  const copy = source?.can.copy && source.formId === form.id ? source : null;
  return (
    <>
      <PageHeader
        title={form.name}
        {...(form.description ? { meta: form.description } : {})}
        back={back}
      />
      <RequestForm
        form={form}
        route={await previewWorkflowRoute(prisma, form, copy?.amount ?? null, user.id)}
        {...(copy
          ? {
              initial: {
                title: copy.title === copy.form.name ? "" : copy.title,
                values: copy.values,
              },
            }
          : {})}
      />
    </>
  );
}
