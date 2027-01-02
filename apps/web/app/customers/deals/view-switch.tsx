"use client";
import Link from "next/link";
import { customerUrl } from "../view";

export function ViewSwitch({ view, assigneeId }: { view: "list" | "stage"; assigneeId: string }) {
  return (
    <nav aria-label="表示" className="inline-flex rounded-lg border border-border p-0.5">
      {(["list", "stage"] as const).map((key) => (
        <Link
          key={key}
          href={customerUrl("/customers/deals", { view: key, assigneeId })}
          aria-current={view === key ? "page" : undefined}
          className="flex min-h-11 items-center rounded-md px-3 font-bold text-sm aria-[current=page]:bg-primary aria-[current=page]:text-white"
          onClick={() => {
            document.cookie =
              "dealView=" + key + "; Path=/customers/deals; Max-Age=31536000; SameSite=Lax";
          }}
        >
          {key === "list" ? "一覧" : "フェーズ別"}
        </Link>
      ))}
    </nav>
  );
}
