import type { customerLibrary } from "@niho-finance/db";
import { formatDateTime } from "@/lib/format";
import type { CustomerTarget } from "./customer-section";
import { accessLabel } from "./view";

type CustomerRow = NonNullable<Awaited<ReturnType<typeof customerLibrary>>>["rows"][number];

export function customerRow(row: CustomerRow, target: CustomerTarget) {
  return {
    id: row.id,
    kind: row.kind,
    name: row.name,
    mime: row.mime,
    url: row.url,
    restricted: row.access.read === "customers" ? null : accessLabel(row.access),
    detail: [
      "customerId" in target ? row.deal : null,
      `${formatDateTime(row.updatedAt)} ${row.updatedBy}`,
    ]
      .filter(Boolean)
      .join(" · "),
    linkId: row.linkId,
  };
}
