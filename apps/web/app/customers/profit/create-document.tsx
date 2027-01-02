"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import type { Feature } from "@/features/types";
import { FormField, Select } from "@/components/ui/form";
import { CustomerSheet } from "../fields";
import { linkPartnerAction } from "./actions";

export type DocumentOptions = {
  PartnerPicker?: Feature["PartnerPicker"];
  invoicing: boolean;
  payables: boolean;
  partnerId: string | null;
  partners: { id: string; name: string; isActive: boolean }[];
};
type Props = { dealId: string; customer: string; options: DocumentOptions };
function normalized(name: string) {
  return name.normalize("NFKC").replace(/\s+/gu, "").toLowerCase();
}
export const documents = {
  delivery: "納品書",
  quote: "見積書",
  invoice: "請求書",
  purchase_order: "発注書",
} as const;
export function DocumentSheet({
  dealId,
  customer,
  options,
  close,
  type,
  orderId,
}: Props & { orderId?: string } & { close: () => void; type: keyof typeof documents }) {
  const router = useRouter();
  const { PartnerPicker } = options;
  const [partners, setPartners] = useState(options.partners);
  const [partnerId, setPartnerId] = useState(
    options.partnerId ??
      partners.find((p) => normalized(p.name) === normalized(customer))?.id ??
      "",
  );
  const purchase = type === "purchase_order";
  return (
    <CustomerSheet
      title={documents[type] + "を作る"}
      label="作成へ進む"
      close={close}
      save={async (form) => {
        if (purchase || (partnerId && partnerId === options.partnerId))
          return { ok: true, data: null };
        if (!partnerId) return { ok: false, error: "宛先を選んでください", fieldErrors: {} };
        return linkPartnerAction(form);
      }}
      onSuccess={() => {
        close();
        router.push(
          "/invoices/new?type=" + type + (orderId ? "&order=" + orderId : "&deal=" + dealId),
        );
        return false;
      }}
    >
      <input type="hidden" name="dealId" value={dealId} />
      {purchase ? (
        <p>発注先は次の画面で選びます</p>
      ) : (
        <>
          <input type="hidden" name="partnerId" value={partnerId} />
          <FormField
            label="宛先"
            htmlFor="recipient"
            required
            help={partnerId ? undefined : "欄を押して、取引先を選ぶか追加してください"}
          >
            {PartnerPicker ? (
              <PartnerPicker
                id="recipient"
                partners={partners}
                selectedId={partnerId}
                freeName={customer}
                onSelect={setPartnerId}
                onCreated={(partner) => {
                  setPartners([...partners, partner]);
                  setPartnerId(partner.id);
                }}
              />
            ) : (
              <Select
                id="recipient"
                value={partnerId}
                onChange={(event) => setPartnerId(event.currentTarget.value)}
              >
                <option value="">{customer}</option>
                {partners.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </Select>
            )}
          </FormField>
        </>
      )}
    </CustomerSheet>
  );
}
