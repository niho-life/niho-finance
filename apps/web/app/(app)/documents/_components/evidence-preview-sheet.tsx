"use client";

import { useRouter } from "next/navigation";
import type { ReactNode } from "react";
import { Sheet } from "@/components/ui/sheet";

export function EvidencePreviewSheet({
  title,
  description,
  closeHref,
  footer,
  children,
}: {
  title: string;
  description: string;
  closeHref: string;
  footer: ReactNode;
  children: ReactNode;
}) {
  const router = useRouter();
  return (
    <Sheet
      open
      title={title}
      description={description}
      onClose={() => router.replace(closeHref, { scroll: false })}
      footer={footer}
    >
      {children}
    </Sheet>
  );
}
