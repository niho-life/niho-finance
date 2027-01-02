"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button, ButtonLink } from "@/components/ui/button";
import { MoreMenu } from "@/components/ui/more-menu";
import { Remove } from "../../fields";
import { DocumentSheet, type DocumentOptions } from "../../profit/create-document";
import { deleteRecordAction } from "../../profit/actions";

export function OrderActions({
  order,
  options,
  delivery,
  invoice,
  preferInvoice,
  canDelete,
}: {
  order: { id: string; dealId: string; revision: number; customer: string; amount: string };
  options?: DocumentOptions;
  delivery: boolean;
  invoice: boolean;
  preferInvoice: boolean;
  canDelete: boolean;
}) {
  const router = useRouter();
  const [type, setType] = useState<"delivery" | "invoice" | null>(null);
  return (
    <div className="flex flex-wrap items-center gap-2">
      {options &&
        (["delivery", "invoice"] as const).map((key) => {
          if (!(key === "delivery" ? delivery : invoice)) return null;
          const variant = (key === "invoice") === preferInvoice ? "primary" : "secondary";
          const label = key === "delivery" ? "納品書を作る" : "請求書を作る";
          return options.partnerId ? (
            <ButtonLink
              key={key}
              variant={variant}
              href={"/invoices/new?type=" + key + "&order=" + order.id}
            >
              {label}
            </ButtonLink>
          ) : (
            <Button key={key} variant={variant} onClick={() => setType(key)}>
              {label}
            </Button>
          );
        })}
      <ButtonLink href={"/customers/orders/" + order.id + "/edit"}>編集</ButtonLink>
      {canDelete && (
        <MoreMenu>
          <Remove
            name="受注"
            row={order}
            remove={(form) => {
              form.set("dealId", order.dealId);
              form.set("kind", "order");
              return deleteRecordAction(form);
            }}
            onSuccess={() => router.push("/customers/orders")}
          >
            {order.amount} 円
          </Remove>
        </MoreMenu>
      )}
      {options && type && (
        <DocumentSheet
          type={type}
          orderId={order.id}
          dealId={order.dealId}
          customer={order.customer}
          options={options}
          close={() => setType(null)}
        />
      )}
    </div>
  );
}
