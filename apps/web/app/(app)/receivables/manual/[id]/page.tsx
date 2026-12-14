import { ManualTradePage } from "../../../_manual-trades/view";

export default async function Page({ params }: PageProps<"/receivables/manual/[id]">) {
  return <ManualTradePage id={(await params).id} direction="receivable" />;
}
