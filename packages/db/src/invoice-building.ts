import { appendAuditLog, type Db } from "./audit";
import type { ActorOptions } from "./journal";
import { invoiceBuildingNameSchema } from "./schemas/company";
import { requireCompanyRow } from "./settings-read";
import { lockSettings, runInTransaction } from "./transaction";
export async function updateInvoiceBuildingName(
  db: Db,
  input: unknown,
  options: ActorOptions,
): Promise<void> {
  const { buildingName } = invoiceBuildingNameSchema.parse(input);
  await runInTransaction(db, async (tx) => {
    await lockSettings(tx, "company");
    const company = await requireCompanyRow(tx);
    if (company.invoiceBuildingName === buildingName) return;
    await tx.company.update({
      where: { id: company.id },
      data: { invoiceBuildingName: buildingName },
    });
    await appendAuditLog(tx, {
      actor: options.actor,
      action: "company.update",
      entity: "company",
      entityId: company.id,
      before: { invoiceBuildingName: company.invoiceBuildingName },
      after: { invoiceBuildingName: buildingName },
    });
  });
}
