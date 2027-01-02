"use client";
import { Segmented } from "@/components/ui/segmented";
import { customerUrl } from "../view";

export function ViewSwitch({ view, assigneeId }: { view: "list" | "stage"; assigneeId: string }) {
  return (
    <Segmented
      label="表示"
      options={(["list", "stage"] as const).map((key) => ({
        label: key === "list" ? "一覧" : "フェーズ別",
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
