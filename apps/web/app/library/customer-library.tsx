import { customerLibrary } from "@niho-finance/db";
import { selfServiceIdentity } from "@/lib/authz";
import { db } from "@/lib/data";
import { customerRow } from "./customer-row";
import { CustomerLibrarySection, type CustomerTarget } from "./customer-section";

/** 顧客・案件の資料 (40-library §12.4): nothing for one who may not see it. */
export async function CustomerLibrary({ target }: { target: CustomerTarget }) {
  const list = await customerLibrary(await db(), await selfServiceIdentity("library"), target);
  if (!list) return null;
  const { folderId, canAdd, rows, total, nextOffset } = list;
  return (
    <CustomerLibrarySection
      key={JSON.stringify(target)}
      target={target}
      folderId={folderId}
      canAdd={canAdd}
      total={total}
      nextOffset={nextOffset}
      rows={rows.map((row) => customerRow(row, target))}
    />
  );
}
