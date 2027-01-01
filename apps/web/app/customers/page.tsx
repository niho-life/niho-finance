import { listCustomerTasks } from "@niho-finance/db";
import { requirePageRole } from "@/lib/authz";
import { Button } from "@/components/ui/button";
import { customerData } from "./data";
import { CustomerHeader } from "./header";
import { HandlerField } from "./fields";
import { Planned } from "./planned";
import { pageNumber, type Query } from "./view";

export const metadata = { title: "顧客・案件" };
export default async function TasksPage({ searchParams }: Query) {
  await requirePageRole("customers");
  const { prisma, context } = await customerData();
  const query = await searchParams;
  const assigneeId = query.assigneeId ?? context.userId;
  const limit = Math.max(50, pageNumber(query.limit));
  const groups = await listCustomerTasks(prisma, assigneeId || undefined, context.today);
  return (
    <>
      <CustomerHeader current="tasks" context={context} />
      <form key={assigneeId} className="mb-4 flex flex-wrap items-end gap-2" method="get">
        <HandlerField context={context} filter={assigneeId} />
        <Button type="submit" size="sm">
          絞り込む
        </Button>
      </form>
      <Planned
        more={groups.later.length > limit}
        context={context}
        groups={{ ...groups, later: groups.later.slice(0, limit) }}
        limit={limit}
        assigneeId={assigneeId}
      />
    </>
  );
}
