import { getWorkflowForm, listWorkflowApprovers } from "@niho-finance/db";
import { notFound } from "next/navigation";
import { PageHeader } from "@/components/ui/page-header";
import { requirePageRole } from "@/lib/authz";
import { db, loadCompanyFeatures } from "@/lib/data";
import { FormEditor } from "../editor";

export const metadata = { title: "申請の様式" };

export default async function RequestFormPage({
  params,
}: PageProps<"/settings/request-forms/[id]">) {
  await requirePageRole("owner");
  if (!(await loadCompanyFeatures()).workflow) notFound();
  const prisma = await db();
  const { id } = await params;
  const [form, approvers] = await Promise.all([
    getWorkflowForm(prisma, id),
    listWorkflowApprovers(prisma),
  ]);
  if (!form) notFound();
  return (
    <>
      <PageHeader
        title={form.name}
        {...(form.isActive ? {} : { meta: "使っていません" })}
        back={{ href: "/settings/request-forms", label: "申請の様式" }}
      />
      <FormEditor key={form.revision} form={form} initial={form} approvers={approvers} />
    </>
  );
}
