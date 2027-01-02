import { listWorkflowApprovers, WORKFLOW_TEMPLATES } from "@niho-finance/db";
import Link from "next/link";
import { notFound } from "next/navigation";
import { PageHeader } from "@/components/ui/page-header";
import { requirePageRole } from "@/lib/authz";
import { db, loadCompanyFeatures } from "@/lib/data";
import { FormEditor } from "../editor";

export const metadata = { title: "様式を作る" };

const BLANK = {
  name: "",
  description: "",
  fields: [],
  steps: [{ approver: "manager" as const, userId: null, minAmount: null }],
  attachment: "optional" as const,
  accountantVisible: false,
};

export default async function NewRequestFormPage({
  searchParams,
}: PageProps<"/settings/request-forms/new">) {
  await requirePageRole("owner");
  if (!(await loadCompanyFeatures()).workflow) notFound();
  const { from } = await searchParams;
  const back = { href: "/settings/request-forms", label: "申請の様式" };
  if (typeof from === "string") {
    const template = WORKFLOW_TEMPLATES.find(({ key }) => key === from);
    if (!template && from !== "blank") notFound();
    return (
      <>
        <PageHeader title="様式を作る" back={{ ...back, href: "/settings/request-forms/new" }} />
        <FormEditor
          initial={template?.input ?? BLANK}
          approvers={await listWorkflowApprovers(await db())}
        />
      </>
    );
  }
  const row = "block break-words px-1 py-3 hover:bg-surface-2";
  return (
    <>
      <PageHeader title="様式を作る" back={back} />
      <ul className="max-w-xl divide-y divide-border border-y border-border">
        {WORKFLOW_TEMPLATES.map(({ key, input }) => (
          <li key={key}>
            <Link href={`/settings/request-forms/new?from=${key}`} className={row}>
              <span className="block font-semibold">{input.name}</span>
              <span className="text-xs text-muted">
                {input.fields.map(({ label }) => label).join("・")}
              </span>
            </Link>
          </li>
        ))}
        <li>
          <Link href="/settings/request-forms/new?from=blank" className={`${row} font-semibold`}>
            白紙から作る
          </Link>
        </li>
      </ul>
    </>
  );
}
