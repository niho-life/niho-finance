import { z } from "zod";
import { ensureFiscalYears } from "./settings";
import { todayInJapan } from "./dates";
import { appendAuditLog, type Db } from "./audit";
import { cancelChatQueue } from "./chat";
import {
  COMPANY_FEATURES,
  enabledFeatures,
  featureColumns,
  requiredFeature,
  type CompanyFeatureKey,
} from "./company-features";
import { SettingsError } from "./errors";
import { features } from "./features";
import { lockSettings, runInTransaction } from "./transaction";

/** 使う機能 (10 §4.9). */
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
    const required = requiredFeature(feature);
    if (value && required && !enabledFeatures(before)[required.key]) {
      throw new SettingsError(`先に${required.label}をオンにしてください`);
    }
    if (before[feature.column] === value) return;
    if (key === "books" && !value) {
      const counts = {
        締めた月: await tx.fiscalYear.count({
          where: {
            OR: [{ lockedThrough: { not: null } }, { status: { in: ["closed", "closing"] } }],
          },
        }),
        明細取込: await tx.importBatch.count(),
        明細: await tx.walletTransaction.count(),
        仕訳取込: await tx.journalImport.count(),
        固定資産: await tx.fixedAsset.count(),
        繰延資産: await tx.carriedDeferredAsset.count(),
        開始残高: await tx.journalEntry.count({ where: { kind: "opening" } }),
        明細の開始残高: await tx.wallet.count({ where: { openingBalance: { not: null } } }),
        "決算・月次整理": await tx.journalEntry.count({
          where: { kind: { in: ["adjusting", "closing"] } },
        }),
        手入力の取引: await tx.manualOpenTrade.count({
          where: { journalEntry: { saleReceipts: { none: {} } } },
        }),
        伝票: await tx.journalEntry.count({
          where: {
            sourceKind: "manual",
            kind: { not: "reversal" },
            payables: { none: {} },
            saleReceipts: { none: {} },
            documentLinks: { none: {} },
            paymentRequests: { none: {} },
            payableWithholding: null,
            feeWithholdingPayment: null,
            expensePostings: { none: {} },
            manualOpenTrade: null,
            manualTradeSettlement: null,
          },
        }),
        仕訳テンプレート: await tx.entryTemplate.count(),
        自動登録ルール: await tx.rule.count(),
        定期取引: await tx.recurringItem.count(),
        "資金計画・予算": await tx.cashPlan.count(),
        残高確認: await tx.monthlyWalletBalance.count(),
        月次確認: await tx.reviewCheck.count(),
        銀行連携: await tx.wallet.count({ where: { bankApiStatus: { not: null } } }),
        Stripe連携: await tx.stripeAccountLink.count(),
        NIHO連携: await tx.nihoAppWalletLink.count(),
      };
      const blockers = Object.entries(counts)
        .filter(([, count]) => count > 0)
        .map(([name, count]) => `${name} ${count} 件`);
      if (blockers.length)
        throw new SettingsError(`帳簿をオフにできません（${blockers.join("、")}）`);
    }
    if (key === "chatNotifications" && !value) await cancelChatQueue(tx, before.id);
    await tx.company.update({ where: { id: before.id }, data: { [feature.column]: value } });
    if (key === "books" && !value) await ensureFiscalYears(tx, todayInJapan());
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
