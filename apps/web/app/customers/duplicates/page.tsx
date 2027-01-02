import { listDuplicateCustomers } from "@niho-finance/db";
import { requirePageRole } from "@/lib/authz";
import { PageHeader } from "@/components/ui/page-header";
import { customerData } from "../data";
import { DuplicateList } from "./list";

export const metadata = { title: "重複の候補" };
export default async function DuplicatesPage() {
  await requirePageRole("customers");
  const { prisma } = await customerData();
  return (
    <>
      <PageHeader title={metadata.title} back={{ href: "/customers/list", label: "顧客" }} />
      <DuplicateList rows={await listDuplicateCustomers(prisma)} />
    </>
  );
}
