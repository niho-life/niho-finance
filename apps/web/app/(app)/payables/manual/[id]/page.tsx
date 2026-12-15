import { payablesListHref } from "../../_lib/view";
import { ManualTradePage } from "../../../_manual-trades/view";

export default async function Page({ params, searchParams }: PageProps<"/payables/manual/[id]">) {
  const [route, query] = await Promise.all([params, searchParams]);
  return <ManualTradePage id={route.id} direction="payable" back={payablesListHref(query.list)} />;
}
