"use client";
import { Segmented } from "@/components/ui/segmented";
import { customerUrl } from "../view";

const labels = { list: "一覧", stage: "フェーズ別", month: "月ごと" };
export function ViewSwitch({
  view,
  assigneeId,
  hasList = true,
}: {
  view: keyof typeof labels;
  assigneeId: string;
  hasList?: boolean;
}) {
  const views = hasList ? (["list", "stage", "month"] as const) : (["stage", "month"] as const);
  return (
    <Segmented
      label="表示"
      options={views.map((key) => ({
        label: labels[key],
        href: customerUrl("/customers/deals", { view: key, assigneeId }),
        current: view === key,
        onClick: () => {
          document.cookie =
            "dealView=" + key + "; Path=/customers/deals; Max-Age=31536000; SameSite=Lax";
        },
      }))}
    />
  );
}
