import {
  COMPANY_FEATURES,
  countOpenFeatureWork,
  type CompanyFeatureKey,
  type PrismaClient,
} from "@niho-finance/db";
import { loadCompanyFeatures } from "@/lib/data";
import type { FeatureRow } from "./feature-list";

/** In the words of the screens each switch hides or shows. */
export const FEATURE_TEXT: Readonly<
  Record<CompanyFeatureKey, { label: string; contents: string }>
> = {
  invoicing: { label: "請求書・見積書", contents: "見積書・納品書・請求書・領収書、入金待ち" },
  payables: {
    label: "支払予定・振込",
    contents: "受領した請求書、発注書・支払通知書、業務委託の契約",
  },
  expenseRequests: { label: "経費の申請", contents: "従業員の立替精算・支払依頼と承認" },
  preapproval: { label: "事前申請", contents: "購入の前の承認" },
  paidLeave: { label: "有給休暇", contents: "付与・取得・残日数・管理簿" },
  attendance: { label: "勤怠", contents: "出勤・退勤の打刻、勤務の修正と承認" },
  payroll: { label: "給与", contents: "給与計算・明細の公開・年末調整・労働保険" },
  chatNotifications: { label: "チャットへの通知", contents: "承認の依頼・期限・入金・処理の失敗" },
  monthlyAdjustments: { label: "月次の決算整理", contents: "月次確認の減価償却・棚卸" },
  externalApi: { label: "外部連携", contents: "自社のシステムからの読み取り・登録（API）" },
  planning: { label: "資金計画・予算", contents: "資金繰りの計画、予算と実績の差" },
};

export async function loadFeatureRows(prisma: PrismaClient): Promise<FeatureRow[]> {
  const [features, open] = await Promise.all([loadCompanyFeatures(), countOpenFeatureWork(prisma)]);
  return COMPANY_FEATURES.map((feature) => ({
    key: feature.key,
    ...FEATURE_TEXT[feature.key],
    enabled: features[feature.key],
    blockedBy:
      "requires" in feature && !features[feature.requires]
        ? FEATURE_TEXT[feature.requires].label
        : null,
    openCount: open[feature.key],
  }));
}
