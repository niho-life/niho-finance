"use client";

import { INVOICE_DOC_TYPE_LABELS } from "@niho-finance/ledger";
import { useState } from "react";
import { Button, ButtonLink } from "@/components/ui/button";
import { Sheet } from "@/components/ui/sheet";
import { newInvoiceHref } from "./list-query";

const TYPES = ["invoice", "advance", "quote", "delivery"] as const;

export function CreateInvoiceMenu({ list }: { list?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="primary" size="sm" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        書類を作る
      </Button>
      <Sheet open={open} title="書類を作る" onClose={() => setOpen(false)}>
        <div className="grid gap-2">
          {TYPES.map((type) => (
            <ButtonLink
              key={type}
              href={newInvoiceHref({ type, list })}
              onClick={() => setOpen(false)}
            >
              {type === "advance" ? "前受金の請求書" : INVOICE_DOC_TYPE_LABELS[type]}を作る
            </ButtonLink>
          ))}
          <ButtonLink href="/sales/receipts/new" onClick={() => setOpen(false)}>
            領収書を作る
          </ButtonLink>
        </div>
      </Sheet>
    </>
  );
}
