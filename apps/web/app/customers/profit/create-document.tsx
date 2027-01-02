"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import type { Feature } from "@/features/types";
import { FormField, Select } from "@/components/ui/form";
import { CustomerSheet, Revision } from "../fields";
import { customerPartnerAction, feeInvoiceAction, linkPartnerAction } from "./actions";

export type DocumentOptions = {
  PartnerPicker?: Feature["PartnerPicker"];
  invoicing: boolean;
  payables: boolean;
  partnerId: string | null;
  partners: { id: string; name: string; isActive: boolean; linkedCustomer?: string }[];
  customerRow?: { id: string; revision: number };
  deals?: { id: string; title: string }[];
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
type DocumentType = keyof typeof documents | "recurring";
export function openDocument(
  router: { push: (href: string) => void },
  type: DocumentType,
  from: { dealId: string; customerId?: string; orderId?: string },
) {
  const { dealId, customerId, orderId } = from;
  const query = new URLSearchParams();
  if (type !== "recurring") query.set("type", type);
  if (orderId) query.set("order", orderId);
  else if (dealId) query.set("deal", dealId);
  else if (customerId) query.set("customer", customerId);
  if (type === "recurring") router.push("/invoices/recurring/new?" + query.toString());
  else router.push("/invoices/new?" + query.toString());
}
export function DocumentSheet({
  dealId,
  customer,
  options,
  close,
  type,
  orderId,
  feeResultId,
}: Props & { orderId?: string; feeResultId?: string } & {
  close: () => void;
  type: DocumentType | "partner";
}) {
  const router = useRouter();
  const { PartnerPicker, customerRow, deals } = options;
  const [selected, setSelected] = useState(
    !deals || deals.some((d) => d.id === dealId) ? dealId : "",
  );
  const [unlink, setUnlink] = useState(false);
  const [partners, setPartners] = useState(options.partners);
  const [partnerId, setPartnerId] = useState(
    options.partnerId ??
      partners.find((p) => p.isActive && normalized(p.name) === normalized(customer))?.id ??
      "",
  );
  const purchase = type === "purchase_order";
  return (
    <CustomerSheet<string | null>
      title={
        type === "partner"
          ? "請求先"
          : (type === "recurring" ? "定期請求" : documents[type]) + "を作る"
      }
      label={
        type === "partner"
          ? unlink
            ? "請求先を外す"
            : "請求先を保存"
          : feeResultId
            ? "請求書を作る"
            : "作成へ進む"
      }
      errorFields={["partnerId"]}
      close={close}
      save={async (form) => {
        if (unlink) return customerPartnerAction(form);
        if (purchase || (!feeResultId && partnerId && partnerId === options.partnerId))
          return { ok: true, data: null };
        if (!partnerId) {
          const error = "宛先を選んでください";
          return { ok: false, error, fieldErrors: { partnerId: error } };
        }
        if (feeResultId) {
          form.set("resultId", feeResultId);
          return feeInvoiceAction(form);
        }
        return customerRow ? customerPartnerAction(form) : linkPartnerAction(form);
      }}
      onSuccess={(id) => {
        if (type === "partner") return;
        close();
        if (id) router.push("/invoices/" + id + "/edit");
        else openDocument(router, type, { dealId: selected, customerId: customerRow?.id, orderId });
        return false;
      }}
    >
      <input type="hidden" name="dealId" value={selected} />
      {customerRow && <Revision row={customerRow} />}
      {type !== "partner" && deals?.length ? (
        <FormField label="案件" htmlFor="billing-deal">
          <Select
            id="billing-deal"
            value={selected}
            onChange={(event) => setSelected(event.currentTarget.value)}
          >
            <option value="">案件なし</option>
            {deals.map((d) => (
              <option key={d.id} value={d.id}>
                {d.title}
              </option>
            ))}
          </Select>
        </FormField>
      ) : null}
      {purchase ? (
        <p>発注先は次の画面で選びます</p>
      ) : (
        <>
          <input type="hidden" name="partnerId" value={partnerId} />
          <FormField
            label={type === "partner" ? "請求先" : "宛先"}
            htmlFor="recipient"
            required={!unlink}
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
                  <option key={p.id} value={p.id} disabled={!p.isActive}>
                    {p.name}
                  </option>
                ))}
              </Select>
            )}
          </FormField>
          {type === "partner" && options.partnerId && (
            <label className="flex min-h-11 items-center gap-2">
              <input
                type="checkbox"
                name="unlink"
                value="true"
                checked={unlink}
                onChange={(event) => setUnlink(event.currentTarget.checked)}
              />
              請求先を外す
            </label>
          )}
        </>
      )}
    </CustomerSheet>
  );
}
