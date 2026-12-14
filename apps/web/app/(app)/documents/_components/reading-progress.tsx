"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { Band } from "./band";

/** Refresh the detail while automatic reading is queued or running, then unmount on completion. */
export function ReadingProgress({ state }: { state: "queued" | "reading" }) {
  const router = useRouter();

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const refresh = () => {
      if (document.visibilityState === "visible") router.refresh();
      timer = setTimeout(refresh, 3_000);
    };
    timer = setTimeout(refresh, 3_000);
    return () => clearTimeout(timer);
  }, [router]);

  return (
    <div className="mb-4">
      <Band>
        {state === "queued" ? "自動読み取りを待っています" : "証憑を読み取り中です"}
        。原本は保存済みです。
      </Band>
    </div>
  );
}
