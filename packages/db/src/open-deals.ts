// Requires features: customers
import type { Db } from "./audit";
export function isHourTarget(isOpen: boolean | null, ordered: boolean, completed: boolean) {
  return isOpen ?? (ordered && !completed);
}
export async function hourDeals(db: Db) {
  const rows = await db.deal.findMany({
    where: { deletedAt: null, customer: { deletedAt: null } },
    select: {
      id: true,
      title: true,
      customer: { select: { name: true, erasedAt: true } },
      stage: { select: { kind: true } },
      assigneeId: true,
      dealOrders: { where: { deletedAt: null }, select: { id: true }, take: 1 },
      dealPlan: { select: { completedOn: true, deletedAt: true } },
      dealHours: {
        select: { isOpen: true, plannedMinutes: true, revision: true, deletedAt: true },
      },
    },
    orderBy: { title: "asc" },
  });
  return rows.map((d) => {
    const plan = d.dealHours?.deletedAt ? null : d.dealHours;
    const isOpen = plan?.isOpen ?? null;
    return {
      id: d.id,
      title: d.title,
      customerName: d.customer.name,
      assigneeId: d.assigneeId,
      isOpen,
      plannedMinutes: plan?.plannedMinutes ?? null,
      revision: d.dealHours?.revision ?? 0,
      erased: !!d.customer.erasedAt,
      open:
        !d.customer.erasedAt &&
        isHourTarget(
          isOpen,
          d.stage.kind === "won" || d.dealOrders.length > 0,
          !!d.dealPlan?.completedOn && !d.dealPlan.deletedAt,
        ),
    };
  });
}
