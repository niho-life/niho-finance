"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { FormField, Select } from "@/components/ui/form";
import { CustomerSheet } from "../fields";

export function AddOrder({ deals }: { deals: { id: string; label: string }[] }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="primary" className="min-h-11" onClick={() => setOpen(true)}>
        受注を追加
      </Button>
      {open && (
        <CustomerSheet
          title="受注の追加"
          label="入力へ進む"
          close={() => setOpen(false)}
          save={(form) => {
            const id = form.get("dealId");
            return Promise.resolve({ ok: true, data: typeof id === "string" ? id : "" });
          }}
          onSuccess={(id) => {
            setOpen(false);
            router.push("/customers/deals/" + id + "/orders/new");
            return false;
          }}
        >
          <FormField
            label="案件"
            htmlFor="order-deal"
            required
            help={deals.length ? undefined : "先に案件を追加してください"}
          >
            <Select id="order-deal" name="dealId" required className="min-h-11">
              <option value="">選択</option>
              {deals.map((deal) => (
                <option key={deal.id} value={deal.id}>
                  {deal.label}
                </option>
              ))}
            </Select>
          </FormField>
        </CustomerSheet>
      )}
    </>
  );
}
