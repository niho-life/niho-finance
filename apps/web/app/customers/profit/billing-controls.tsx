"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import type { BillingControlsProps } from "@/features/types";
import { Button } from "@/components/ui/button";
import { ActionMenu } from "@/components/ui/more-menu";
import { DocumentSheet, openDocument } from "./create-document";
type Kind = "quote" | "invoice" | "recurring" | "partner";
export function BillingControls({ data, selected, PartnerPicker }: BillingControlsProps) {
  const router = useRouter();
  const [kind, setKind] = useState<Kind | null>(null);
  const { customer, partnerId, partners, deals } = data;
  const partner = partners.find((p) => p.id === partnerId);
  function create(type: Exclude<Kind, "partner">) {
    if (!deals.length && partnerId)
      openDocument(router, type, { dealId: "", customerId: customer.id });
    else setKind(type);
  }
  return (
    <>
      <ActionMenu label="書類を作る" variant="secondary" closeOnSelect>
        <div className="grid gap-1">
          {(["quote", "invoice", "recurring"] as const).map((type, index) => (
            <Button key={type} className="min-h-11" onClick={() => create(type)}>
              {["見積書", "請求書", "定期請求"][index]}を作る
            </Button>
          ))}
        </div>
      </ActionMenu>
      <div className="flex w-full flex-wrap items-center gap-2">
        {partner && <span>請求先 {partner.name}</span>}
        <Button size="sm" onClick={() => setKind("partner")}>
          {partner ? "変更" : "請求先を選ぶ"}
        </Button>
      </div>
      {kind && (
        <DocumentSheet
          type={kind}
          customer={customer.name}
          dealId={selected}
          close={() => setKind(null)}
          options={{
            invoicing: true,
            payables: false,
            partnerId,
            partners,
            PartnerPicker,
            customerRow: customer,
            deals,
          }}
        />
      )}
    </>
  );
}
