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
  current: "tasks" | "list" | "deals" | "hours" | "orders";
  context: Context;
  actions?: ReactNode;
}) {
  const tabs = [
    ["tasks", "予定"],
    ["list", "顧客"],
    ["deals", "案件"],
  ] as const;
  const links = tabs.map(([key, label]) => ({ key, label, href: navigation.customers[key] }));
  const visible = [...links, ...context.tabs];
  return (
    <>
      <PageHeader
        title="顧客・案件"
        actions={
          current === "hours" || current === "orders"
            ? actions
            : (actions ?? <CustomerEditor context={context} />)
        }
      />
      <nav
        aria-label="顧客・案件"
        className="mb-5 flex flex-wrap items-center border-b border-border"
      >
        {visible.map(({ key, label, href }) => (
          <Link
            key={key}
            href={href}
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
