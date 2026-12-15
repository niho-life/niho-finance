import { salesListHref } from "@/lib/sales-query";
import { ManualTradePage } from "../../../_manual-trades/view";

export default async function Page({
  params,
  searchParams,
}: PageProps<"/receivables/manual/[id]">) {
  return (
    <ManualTradePage
      id={(await params).id}
      direction="receivable"
      back={salesListHref((await searchParams).list)}
    />
  );
}
