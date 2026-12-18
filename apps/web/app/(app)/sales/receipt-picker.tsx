"use client";

import Link from "next/link";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/form";
import { Sheet } from "@/components/ui/sheet";

type Candidate = {
  href: string;
  number: string;
  title: string | null;
  partner: string;
  payment?: string;
};

export function ReceiptPicker({ invoices, sales }: { invoices: Candidate[]; sales: Candidate[] }) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [source, setSource] = useState<"invoices" | "sales">("invoices");
  const needle = search.trim().toLowerCase();
  const rows = (source === "invoices" ? invoices : sales).filter(({ number, title, partner }) =>
    [number, title, partner].some((value) => value?.toLowerCase().includes(needle)),
  );
  return (
    <>
      <Button size="sm" variant="secondary" onClick={() => setOpen(true)}>
        既存取引から作る
      </Button>
      <Sheet open={open} onClose={() => setOpen(false)} title="既存取引から領収書を作る">
        <div className="space-y-4">
          <div role="group" aria-label="領収書の発行元" className="flex flex-wrap gap-1">
            {(
              [
                ["invoices", "入金済みの請求書"],
                ["sales", "入金済みの売上"],
              ] as const
            ).map(([value, label]) => (
              <Button
                key={value}
                size="sm"
                variant={source === value ? "primary" : "secondary"}
                aria-pressed={source === value}
                onClick={() => setSource(value)}
              >
                {label}
              </Button>
            ))}
          </div>
          <Input
            aria-label="取引先・番号・件名"
            type="search"
            value={search}
            onChange={(event) => setSearch(event.currentTarget.value)}
          />
          {rows.length ? (
            <ul className="divide-y divide-border border-y border-border">
              {rows.map(({ href, number, title, partner, payment }) => (
                <li key={href}>
                  <Link
                    href={href}
                    onClick={() => setOpen(false)}
                    className="block px-2 py-3 text-sm hover:bg-surface-2"
                  >
                    <span className="block break-words font-bold">{partner}</span>
                    <span className="block break-words text-xs text-muted">
                      {number}
                      {title ? ` · ${title}` : ""}
                      {payment ? ` · ${payment}` : ""}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted">
              {source === "invoices" ? "対象の請求書がありません" : "対象の売上がありません"}
            </p>
          )}
        </div>
      </Sheet>
    </>
  );
}
