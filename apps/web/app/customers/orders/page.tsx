import { authorize, requirePageRole } from "@/lib/authz";
import Link from "next/link";
import { listOrders, listDealProfit } from "@niho-finance/db";
import { formatAmountDisplay as yen, formatDate } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Input, FormField, Select } from "@/components/ui/form";
import { Pagination } from "@/components/ui/pagination";
import { CustomerHeader } from "../header";
import { HandlerField } from "../fields";
import { customerUrl, day, pageNumber } from "../view";
import { StatusLinks } from "../profit/list";
import { orderData } from "./data";
import { OrderTable } from "./table";
import { redirect } from "next/navigation";

export const metadata = { title: "受注" };
const shows = { undelivered: "未納品", unbilled: "未請求", billed: "請求済み", all: "すべて" };
export default async function Orders({ searchParams }: PageProps<"/customers/orders">) {
  await requirePageRole("dealProfit");
  const { context, prisma, invoicing } = await orderData();
  const query = await searchParams;
  const q = typeof query.q === "string" ? query.q : "";
  const customerId = typeof query.customer === "string" ? query.customer : undefined;
  const assigneeId = typeof query.assigneeId === "string" ? query.assigneeId : "";
  const show = !invoicing
    ? "all"
    : query.show === "undelivered" || query.show === "billed" || query.show === "all"
      ? query.show
      : "unbilled";
  const [rows, deals] = await Promise.all([
    listOrders(prisma, { q, assigneeId, customerId }),
    listDealProfit(prisma, { show: "all", userId: context.userId }),
  ]);
  const groups = {
    all: rows,
    undelivered: rows.filter(
      (r) => !r.completed && r.lines.length && r.progress.deliveryStatus !== "納品済み",
    ),
    unbilled: rows.filter(
      (r) => !r.completed && r.lines.length && r.progress.billingStatus !== "請求済み",
    ),
    billed: rows.filter((r) => r.progress.billingStatus === "請求済み"),
  };
  const visible = groups[show];
  const pages = Math.max(1, Math.ceil(visible.length / 50));
  const page = Math.min(pages, pageNumber(typeof query.page === "string" ? query.page : undefined));
  const href = (key: string, page?: number) =>
    customerUrl("/customers/orders", { show: key, q, assigneeId, page, customer: customerId });
  return (
    <>
      <CustomerHeader
        current="orders"
        context={context}
        actions={
          <form
            className="flex flex-wrap gap-2 min-w-0"
            action={async (form) => {
              "use server";
              await authorize("dealProfit");
              await orderData();
              const id = form.get("deal");
              if (typeof id === "string" && id)
                redirect("/customers/deals/" + encodeURIComponent(id) + "/orders/new");
            }}
          >
            <Select aria-label="案件" name="deal" required className="min-h-11 max-w-full">
              <option value="">案件</option>
              {deals.deals.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.customer.name} {d.title}
                </option>
              ))}
            </Select>
            <Button type="submit" className="min-h-11">
              受注を追加
            </Button>
          </form>
        }
      />
      <div
        className={
          invoicing ? "grid min-w-0 gap-4 min-[1280px]:grid-cols-[9rem_minmax(0,1fr)]" : "min-w-0"
        }
      >
        {invoicing && (
          <StatusLinks
            shows={shows}
            show={show}
            counts={{
              all: rows.length,
              undelivered: groups.undelivered.length,
              unbilled: groups.unbilled.length,
              billed: groups.billed.length,
            }}
            href={href}
          />
        )}
        <div className="min-w-0">
          <form method="get" className="mb-4 flex flex-wrap items-end gap-3">
            {customerId && <input type="hidden" name="customer" value={customerId} />}
            <input type="hidden" name="show" value={show} />
            <HandlerField context={context} filter={assigneeId} />
            <FormField label="件名・顧客名・注文番号" htmlFor="q">
              <Input id="q" name="q" defaultValue={q} className="min-h-11" />
            </FormField>
            <Button type="submit" className="min-h-11">
              絞り込む
            </Button>
          </form>
          {!visible.length ? (
            <p>受注がありません</p>
          ) : (
            <OrderTable
              labels={[
                "受注",
                "受注日",
                "納期",
                "受注額（円）",
                "納品",
                "請求",
                "請求の残り（円）",
              ]}
              numeric={[3, 6]}
              rows={visible
                .slice((page - 1) * 50, page * 50)
                .map(({ order, progress, lines, balance, exempt }) => {
                  const late =
                    !!order.dueOn &&
                    day(order.dueOn) < context.today &&
                    !!lines.length &&
                    progress.deliveryStatus !== "納品済み";
                  return {
                    id: order.id,
                    cells: [
                      <Link
                        className="flex min-h-11 flex-col font-bold"
                        href={"/customers/orders/" + order.id}
                      >
                        {order.title}
                        <span className="text-muted font-normal">
                          {order.deal.customer.name} {order.deal.title}
                        </span>
                      </Link>,
                      formatDate(day(order.orderedOn)),
                      <span className={late ? "text-danger" : ""}>
                        {formatDate(day(order.dueOn))}
                        {late && " 納期超過"}
                      </span>,
                      yen(order.amount + (exempt ? order.taxAmount : 0n)),
                      progress.deliveryStatus,
                      progress.billingStatus,
                      lines.length ? yen(balance) : "—",
                    ],
                  };
                })}
            />
          )}
          <Pagination
            page={page}
            pageCount={pages}
            total={visible.length}
            href={(page) => href(show, page)}
          />
        </div>
      </div>
    </>
  );
}
