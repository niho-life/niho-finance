"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { NavIcon, type NavIconName } from "@/components/app-shell/icons";
import { useToast } from "@/components/ui/toast";
import { Uploader, type UploadOutcome } from "../documents/_components/uploader";

export interface HomeActionLink {
  label: string;
  description: string;
  href: string;
  icon: NavIconName;
}

export const HOME_ACTION_LINKS: readonly HomeActionLink[] = [
  {
    label: "経費を記録",
    description: "何で払ったかを選ぶだけ",
    href: "/record?type=expense",
    icon: "expenses",
  },
  {
    label: "請求書を作る",
    description: "見積書・納品書も",
    href: "/invoices/new",
    icon: "invoices",
  },
  {
    label: "売上を記録",
    description: "請求書なしの入金",
    href: "/record?type=income",
    icon: "receivables",
  },
] as const;

export const HOME_ACTION_LABELS = [
  ...HOME_ACTION_LINKS.map((item) => item.label),
  "証憑をドロップ",
] as const;

export function HomeActions() {
  const router = useRouter();
  const toast = useToast();

  function openImportedEvidence(outcome: UploadOutcome) {
    const count = outcome.saved.length + outcome.duplicates.length;
    if (count === 0) return;
    toast(count === 1 ? "証憑を預けました" : `${count} 件の証憑を預けました`);
    router.push("/actions?category=record&source=document");
  }

  return (
    <section
      aria-label="よく使う操作"
      className="mb-3.5 hidden grid-cols-2 gap-2 md:grid lg:grid-cols-4"
    >
      {HOME_ACTION_LINKS.map((item) => (
        <Link
          key={item.href}
          href={item.href}
          className="flex min-h-24 min-w-0 items-center gap-3 rounded-card border border-border bg-surface px-4 py-3 transition-colors hover:border-border-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
        >
          <span className="flex size-10 shrink-0 items-center justify-center rounded-[10px] bg-primary-soft text-primary-ink">
            <NavIcon name={item.icon} className="size-5" />
          </span>
          <span className="min-w-0">
            <span className="block text-[14px] font-extrabold">{item.label}</span>
            <span className="mt-0.5 block text-[12px] text-muted">{item.description}</span>
          </span>
        </Link>
      ))}
      <Uploader home onSaved={openImportedEvidence} />
    </section>
  );
}
