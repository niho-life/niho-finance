"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import type { Feature } from "@/features/types";
import { Button } from "@/components/ui/button";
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
export function CreateDocument({ dealId, customer, options }: Props) {
  const [open, setOpen] = useState(false);
  if (!options.invoicing && !options.payables) return null;
  return (
    <>
      <Button onClick={() => setOpen(true)}>書類を作る</Button>
      {open && (
        <DocumentSheet
          dealId={dealId}
          customer={customer}
          options={options}
          close={() => setOpen(false)}
        />
      )}
    </>
  );
}
export function DocumentSheet({ dealId, customer, options, close }: Props & { close: () => void }) {
  const router = useRouter();
  const { PartnerPicker } = options;
  const [type, setType] = useState(options.invoicing ? "invoice" : "purchase_order");
  const [partners, setPartners] = useState(options.partners);
  const [partnerId, setPartnerId] = useState(
    options.partnerId ??
      partners.find((p) => normalized(p.name) === normalized(customer))?.id ??
      "",
  );
  const purchase = type === "purchase_order";
  return (
    <CustomerSheet
      title="書類を作る"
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
        router.push("/invoices/new?type=" + type + "&deal=" + dealId);
        return false;
      }}
    >
      <input type="hidden" name="dealId" value={dealId} />
      <FormField label="書類" htmlFor="documentType">
        <Select id="documentType" value={type} onChange={(e) => setType(e.currentTarget.value)}>
          {options.invoicing && (
            <>
              <option value="invoice">請求書</option>
              <option value="quote">見積書</option>
            </>
          )}
          {options.payables && <option value="purchase_order">発注書</option>}
        </Select>
      </FormField>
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
