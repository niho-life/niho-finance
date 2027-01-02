import { listWorkflowForms } from "@niho-finance/db";
import { notFound } from "next/navigation";
import { ButtonLink } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { requirePageRole } from "@/lib/authz";
import { db, loadCompanyFeatures } from "@/lib/data";
import { RequestFormList } from "./form-list";

export const metadata = { title: "申請の様式" };

export default async function RequestFormsPage() {
  await requirePageRole("owner");
  if (!(await loadCompanyFeatures()).workflow) notFound();
  const forms = await listWorkflowForms(await db());
  const create = (
    <ButtonLink href="/settings/request-forms/new" variant="primary">
      様式を作る
    </ButtonLink>
  );
  return (
    <>
      <PageHeader
        title="申請の様式"
        back={{ href: "/settings", label: "設定" }}
        actions={forms.length ? create : null}
      />
      {forms.length ? (
        <RequestFormList
          key={forms.map(({ id, revision }) => id + revision).join()}
          forms={forms}
        />
      ) : (
        <EmptyState title="様式がありません" action={create} />
      )}
    </>
  );
}
