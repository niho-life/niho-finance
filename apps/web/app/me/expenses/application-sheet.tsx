"use client";

import { useRouter } from "next/navigation";
import type { ReactNode } from "react";
import { Sheet } from "@/components/ui/sheet";

export function ApplicationSheet({ title, children }: { title: string; children: ReactNode }) {
  const router = useRouter();
  return (
    <Sheet
      open
      wide
      title={title}
      onClose={() => router.replace("/me/expenses", { scroll: false })}
    >
      {children}
    </Sheet>
  );
}
