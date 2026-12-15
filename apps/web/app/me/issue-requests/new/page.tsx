import {
  approvalCreationChoices,
  documentPresetTypes,
  getDocumentApprovalTypes,
  listDocumentPresets,
  todayInJapan,
} from "@niho-finance/db";
import { INVOICE_DOC_TYPE_LABELS } from "@niho-finance/ledger";
import { notFound } from "next/navigation";
import { SelfServiceHeader } from "@/app/me/header";
import { selfServiceIdentity } from "@/lib/authz";
import { db } from "@/lib/data";
import { IssueRequestForm } from "../request-form";

export default async function NewIssueRequestPage({
  searchParams,
}: PageProps<"/me/issue-requests/new">) {
  const applicant = await selfServiceIdentity();
  const { type } = await searchParams;
  const kind = documentPresetTypes.find((value) => value === type);
  const prisma = await db();
  if (!kind || !(await getDocumentApprovalTypes(prisma)).includes(kind)) notFound();
  const [choices, presets] = await Promise.all([
    approvalCreationChoices(prisma, applicant, kind),
    listDocumentPresets(prisma),
  ]);
  return (
    <>
      <SelfServiceHeader
        title={`${kind === "receipt" ? "領収書" : INVOICE_DOC_TYPE_LABELS[kind]}の下書き`}
        back={{ href: "/me/issue-requests", label: "書類の発行申請" }}
      />
      <IssueRequestForm
        type={kind}
        choices={choices}
        today={todayInJapan()}
        note={presets[kind]?.note ?? ""}
      />
    </>
  );
}
