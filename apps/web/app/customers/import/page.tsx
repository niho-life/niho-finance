import {
  listCustomerImports,
  customerImportName,
  userDisplayName,
  importFields,
} from "@niho-finance/db";
import { requirePageRole } from "@/lib/authz";
import { PageHeader } from "@/components/ui/page-header";
import { formatDateTime } from "@/lib/format";
import { customerData } from "../data";
import { CustomerImportForm } from "./form";

export const metadata = { title: "顧客の取り込み" };
export default async function ImportPage() {
  await requirePageRole("customers");
  const { prisma, context } = await customerData();
  const history = (await listCustomerImports(prisma)).map((row) => ({
    id: row.id,
    name: customerImportName(row.fileName),
    date: formatDateTime(row.createdAt),
    creator: userDisplayName(row.createdBy),
    added: row.added,
    appended: row.appended,
    undone: row.undoneAt && "取り消し済み" + (row.kept ? `・${row.kept} 件は残しています` : ""),
    canUndo: context.owner || row.createdById === context.userId,
  }));
  return (
    <>
      <PageHeader title="顧客の取り込み" back={{ href: "/customers/list", label: "顧客" }} />
      <CustomerImportForm history={history} context={context} fields={importFields} />
    </>
  );
}
