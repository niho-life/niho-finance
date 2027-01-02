"use client";
import { useState } from "react";
import type { DealTarget, getTargetDeals } from "@niho-finance/db";
import { Button } from "@/components/ui/button";
import { FormField, Select } from "@/components/ui/form";
import { DealOptions } from "@/components/deal-options";
import { PurchaseField } from "@/components/entry-deal";
import { CustomerSheet } from "../fields";
import { attachAction } from "./actions";

type Props = Pick<
  NonNullable<Awaited<ReturnType<typeof getTargetDeals>>>,
  "options" | "orders" | "partnerId"
> & { refTarget: DealTarget; inherited: boolean };
export function AttachDeal({ refTarget, options, orders, partnerId, inherited }: Props) {
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState("");
  const label = inherited ? "案件を変える" : "案件を付ける";

  return (
    <>
      <Button onClick={() => setOpen(true)}>{label}</Button>
      {open && (
        <CustomerSheet
          title={label}
          label={label}
          close={() => {
            setOpen(false);
            setSelected("");
          }}
          save={attachAction}
        >
          <input type="hidden" name="target" value={refTarget.id} />
          <input type="hidden" name={"kind:" + refTarget.id} value={refTarget.kind} />
          <FormField label="案件" htmlFor="dealId" required>
            <Select
              id="dealId"
              name="dealId"
              value={selected}
              required
              onChange={(e) => setSelected(e.currentTarget.value)}
            >
              <option value="">選んでください</option>
              <DealOptions options={options} partnerId={partnerId} />
            </Select>
          </FormField>
          <PurchaseField
            deal={{ orders }}
            partnerId={partnerId}
            dealId={selected}
            name={"purchase:" + refTarget.id}
          />
        </CustomerSheet>
      )}
    </>
  );
}
