import { getPayrollDeliveryPlan, type PayrollDeliveryKind } from "@niho-finance/db";
import { db } from "@/lib/data";
import { DeliveryControls } from "./delivery-controls";

export async function DeliverySection({
  kind,
  sourceId,
}: {
  kind: PayrollDeliveryKind;
  sourceId: string;
}) {
  const plan = await getPayrollDeliveryPlan(await db(), kind, sourceId);
  return plan?.recipients.length ? (
    <DeliveryControls kind={kind} sourceId={sourceId} plan={plan} />
  ) : null;
}
