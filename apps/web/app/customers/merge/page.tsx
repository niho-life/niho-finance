import { declaration } from "@/lib/own/declaration";
import { redirect } from "next/navigation";
import { previewCustomerMerge, SettingsError } from "@niho-finance/db";
import { requirePageRole } from "@/lib/authz";
import { PageHeader } from "@/components/ui/page-header";
import { customerData } from "../data";
import type { Query } from "../view";
import { Compare } from "./compare";

export const metadata = { title: "顧客の統合" };
const list = { href: "/customers/duplicates", label: "重複の候補" };
export default async function MergePage({ searchParams }: Query) {
  await requirePageRole("customers");
  const { prisma, context } = await customerData();
  const { a, b, source } = await searchParams;
  if (!a || !b || typeof a !== "string" || typeof b !== "string") redirect(list.href);
  const preview = await previewCustomerMerge(prisma, a, b, declaration.items.customer).catch(
    (error) => {
      if (error instanceof SettingsError) redirect(list.href);
      throw error;
    },
  );
  const back = source === "detail" ? { href: "/customers/" + a, label: preview.a.name } : list;
  return (
    <>
      <PageHeader title={metadata.title} back={back} />
      <Compare fields={declaration.items.customer ?? []} preview={preview} kinds={context.kinds} />
    </>
  );
}
