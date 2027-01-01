import Link from "next/link";
import { PageHeader } from "@/components/ui/page-header";
import { navigation } from "@/features/destinations";
import type { ReactNode } from "react";
import type { Context } from "./data";
import { CustomerEditor } from "./customer-editor";

export function CustomerHeader({
  current,
  context,
  actions,
}: {
  current: "tasks" | "list" | "deals";
  context: Context;
  actions?: ReactNode;
}) {
  const tabs = [
    ["tasks", "予定"],
    ["list", "顧客"],
    ["deals", "案件"],
  ] as const;
  return (
    <>
      <PageHeader title="顧客・案件" actions={actions ?? <CustomerEditor context={context} />} />
      <nav aria-label="予定・顧客・案件" className="mb-5 flex items-center border-b border-border">
        {tabs.map(([key, label]) => (
          <Link
            key={key}
            href={navigation.customers[key]}
            aria-current={current === key ? "page" : undefined}
            className="relative -mb-px border-b-2 border-transparent min-h-11 min-w-11 px-1 min-[390px]:px-2.5 py-2.5 text-center whitespace-nowrap sm:px-4 text-sm font-bold text-muted hover:text-text aria-[current=page]:border-primary aria-[current=page]:text-primary-ink"
          >
            {label}
          </Link>
        ))}
      </nav>
    </>
  );
}
