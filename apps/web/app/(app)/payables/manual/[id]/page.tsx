import { ManualTradePage } from "../../../_manual-trades/view";

export default async function Page({ params }: PageProps<"/payables/manual/[id]">) {
  return <ManualTradePage id={(await params).id} direction="payable" />;
}
