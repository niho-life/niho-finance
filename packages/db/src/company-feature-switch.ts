import { z } from "zod";
import { appendAuditLog, type Db } from "./audit";
import { cancelChatQueue } from "./chat";
import { COMPANY_FEATURES, featureColumns, type CompanyFeatureKey } from "./company-features";
import { SettingsError } from "./errors";
import { features } from "./features";
import { lockSettings, runInTransaction } from "./transaction";

/** 使う機能: one switch (10 §4.9). Nothing but the company's own row changes. */
export function setCompanyFeature(
  db: Db,
  key: CompanyFeatureKey,
  enabled: boolean,
  options: { actor: string },
) {
  const feature = COMPANY_FEATURES.find((item) => item.key === key);
  if (!feature) throw new SettingsError("機能が見つかりません");
  const value = z.boolean().parse(enabled);
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "company");
    const before = await tx.company.findFirst({
      orderBy: { createdAt: "asc" },
      select: { id: true, ...featureColumns },
    });
    if (!before) throw new SettingsError("会社の情報を登録してください");
    const required =
      "requires" in feature
        ? COMPANY_FEATURES.find((item) => item.key === feature.requires)
        : undefined;
    if (value && required && !before[required.column]) {
      throw new SettingsError("先に経費の申請をオンにしてください");
    }
    if (before[feature.column] === value) return;
    if (key === "chatNotifications" && !value) await cancelChatQueue(tx, before.id);
    await tx.company.update({ where: { id: before.id }, data: { [feature.column]: value } });
    for (const feature of features) {
      if (feature.onSwitch)
        await feature.onSwitch(tx, {
          companyId: before.id,
          key,
          enabled: value,
          actor: options.actor,
        });
    }
    await appendAuditLog(tx, {
      actor: options.actor,
      action: "company.feature",
      entity: "company",
      entityId: before.id,
      before: { [feature.column]: before[feature.column] },
      after: { [feature.column]: value },
    });
  });
}
