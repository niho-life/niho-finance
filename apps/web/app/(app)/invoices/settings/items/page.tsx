import { listInvoiceItems, exportInvoiceItemsCsv } from "@niho-finance/db";
import { db } from "@/lib/data";
import { ItemList } from "./item-list";

export const metadata = { title: "品目" };

export default async function ItemsPage() {
  const items = await listInvoiceItems(await db());
  return (
    <ItemList
      items={items.map(({ updatedAt: _, createdAt: __, ...item }) => item)}
      csv={exportInvoiceItemsCsv(items)}
    />
  );
}
