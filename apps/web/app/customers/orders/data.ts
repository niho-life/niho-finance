import { loadCompanyFeatures } from "@/lib/data";
import { redirect, notFound } from "next/navigation";
import { customerData } from "../data";
import { listOrders } from "@niho-finance/db";

export async function orderData() {
  const { prisma, context } = await customerData();
  if (!context.profit) redirect("/customers/deals");
  return { prisma, context, invoicing: (await loadCompanyFeatures()).invoicing };
}
export async function orderDetail(id: string) {
  const data = await orderData();
  const row = (await listOrders(data.prisma, { id }))[0];
  if (!row) notFound();
  return { ...data, row };
}
