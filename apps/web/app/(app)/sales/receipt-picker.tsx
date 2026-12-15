"use client";

import Link from "next/link";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/form";
import { Sheet } from "@/components/ui/sheet";

export function ReceiptPicker({
  candidates,
}: {
  candidates: { href: string; number: string; title: string | null; partner: string }[];
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const needle = search.trim().toLowerCase();
  const rows = candidates.filter(({ number, title, partner }) =>
    [number, title, partner].some((value) => value?.toLowerCase().includes(needle)),
  );
  return (
    <>
      <Button size="sm" variant="primary" onClick={() => setOpen(true)}>
        領収書を作る
      </Button>
      <Sheet open={open} onClose={() => setOpen(false)} title="領収書を作る">
        <div className="space-y-4">
          <h3 className="text-sm font-bold">入金済みの請求書</h3>
          <Input
            aria-label="取引先・番号・件名"
            type="search"
            value={search}
            onChange={(event) => setSearch(event.currentTarget.value)}
          />
          {rows.length ? (
            <ul className="divide-y divide-border border-y border-border">
              {rows.map(({ href, number, title, partner }) => (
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
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted">対象の請求書がありません</p>
          )}
        </div>
      </Sheet>
    </>
  );
}
