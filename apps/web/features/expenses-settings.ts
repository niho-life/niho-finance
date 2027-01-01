import { getPreapprovalSettings } from "@niho-finance/db";
import { formatAmountDisplay } from "@/lib/format";
import { featureSettings } from "@/app/(app)/settings/feature-settings";
import type { Feature } from "./types";
export const expensesSettings: NonNullable<Feature["settings"]> = async (prisma, features) => {
  const [expenseTypes, preapproval] = await Promise.all([
    prisma.expenseItem.count({ where: { isActive: true } }),
    getPreapprovalSettings(prisma),
  ]);
  const visible = featureSettings(features, false);
  return {
    sections: [
      ...(visible.expenseRequests
        ? [
            {
              group: "payments" as const,
              label: "経費の種類",
              href: visible.expenseRequests,
              summary: `${expenseTypes} 種類`,
            },
          ]
        : []),
      ...(visible.preapproval
        ? [
            {
              group: "payments" as const,
              label: "申請",
              href: visible.preapproval,
              summary:
                preapproval.threshold === null
                  ? "事前申請を求める金額は未設定"
                  : `${formatAmountDisplay(preapproval.threshold)} 円以上は事前申請`,
            },
          ]
        : []),
    ],
  };
};
