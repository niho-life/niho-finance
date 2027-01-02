"use client";
import { useState } from "react";
import type { DealTarget, getTargetDeals } from "@niho-finance/db";
import { Button } from "@/components/ui/button";
import { FormField, Select } from "@/components/ui/form";
import { DealOptions } from "@/components/deal-options";
import { formatAmountDisplay as yen } from "@/lib/format";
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
  const matching = orders.filter((o) => o.dealIds.includes(selected));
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
          {matching.length > 0 && (
            <FormField label="発注書" htmlFor="order">
              <Select
                key={selected}
                id="order"
                name={"purchase:" + refTarget.id}
                defaultValue={matching[0]!.id}
              >
                <option value="">なし</option>
                {matching.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.title} 残り {yen(o.remaining)} 円
                  </option>
                ))}
              </Select>
            </FormField>
          )}
        </CustomerSheet>
      )}
    </>
  );
}
