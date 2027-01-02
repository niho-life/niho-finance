import { customerLibrary } from "@niho-finance/db";
import { selfServiceIdentity } from "@/lib/authz";
import { db } from "@/lib/data";
import { formatDateTime } from "@/lib/format";
import { CustomerLibrarySection, type CustomerTarget } from "./customer-section";
import { accessLabel } from "./view";

/** 顧客・案件の資料 (40-library §12.4): nothing for one who may not see it. */
export async function CustomerLibrary({ target }: { target: CustomerTarget }) {
  const list = await customerLibrary(await db(), await selfServiceIdentity("library"), target);
  if (!list) return null;
  const { folderId, canAdd, rows, total } = list;
  return (
    <CustomerLibrarySection
      key={JSON.stringify(target)}
      target={target}
      folderId={folderId}
      canAdd={canAdd}
      total={total}
      rows={rows.map((row) => ({
        id: row.id,
        kind: row.kind,
        name: row.name,
        mime: row.mime,
        url: row.url,
        // What every handler sees is the usual here; only a narrower or wider one is worth a mark.
        restricted: row.access.read === "customers" ? null : accessLabel(row.access),
        detail: [
          "customerId" in target ? row.deal : null,
          `${formatDateTime(row.updatedAt)} ${row.updatedBy}`,
        ]
          .filter(Boolean)
          .join(" · "),
        linkId: row.linkId,
      }))}
    />
  );
}
