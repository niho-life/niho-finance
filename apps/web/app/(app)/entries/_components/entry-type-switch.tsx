import Link from "next/link";
import type { ReactNode } from "react";
import { RECORD_GROUPS, type RecordType } from "@/components/app-shell/record-items";

export function EntryTypeSwitch({
  current,
  aside,
  context,
}: {
  current: RecordType;
  aside?: ReactNode;
  context?: string;
}) {
  const carry = (href: string) => (context ? href + "&" + context : href);
  const group = current === "voucher" ? "transfer" : current;
  return (
    <div className="mb-5 space-y-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <nav aria-label="記録の種類">
          <ul className="inline-flex flex-wrap gap-1 rounded-[10px] bg-track p-1">
            {Object.entries(RECORD_GROUPS).map(([key, item]) => (
              <li key={key}>
                <Link
                  href={carry(item.href)}
                  aria-current={key === group ? "true" : undefined}
                  className={`inline-flex min-h-9 items-center rounded-lg px-4 text-[14px] font-bold ${
                    key === group
                      ? "bg-surface text-text shadow-raised"
                      : "text-muted hover:text-text"
                  }`}
                >
                  {item.label}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
        {aside}
      </div>
      {group === "transfer" ? (
        <nav aria-label="振替・伝票の種類" className="flex gap-1">
          {(["transfer", "voucher"] as const).map((type) => (
            <Link
              key={type}
              href={carry(`/record?type=${type}`)}
              aria-current={type === current ? "page" : undefined}
              className={`inline-flex min-h-9 items-center rounded-lg px-3 text-[13px] font-bold ${
                type === current ? "bg-track text-text" : "text-muted hover:text-text"
              }`}
            >
              {type === "transfer" ? "振替" : "伝票"}
            </Link>
          ))}
        </nav>
      ) : null}
    </div>
  );
}
