"use client";
import Link from "next/link";
import { useId } from "react";
import type { DocumentDeal } from "@niho-finance/db";
import { FormField, Select } from "@/components/ui/form";
import { DealOptions } from "@/components/deal-options";

export function DealField({
  deal,
  partnerId,
  value,
  onChange,
  copy,
  delivery,
}: {
  deal: (DocumentDeal & { prefix?: string }) | null;
  partnerId: string;
  value: string;
  onChange: (value: string) => void;
  copy?: boolean;
  delivery?: boolean;
}) {
  const id = useId();
  if (!deal) return null;
  const inherited = deal.inherited
    ? `${deal.inherited.deals.join("、")}（${deal.inherited.source} から引き継ぐ）`
    : null;
  if (delivery)
    return inherited ? (
      <p className="text-[14px] break-words sm:col-span-2">
        <span className="font-bold">案件</span> {inherited}
      </p>
    ) : null;
  if (deal.split)
    return (
      <div className="text-[14px] break-words sm:col-span-2">
        <p className="font-bold">案件</p>
        <ul>
          {deal.split.map((d) => (
            <li key={d.id}>
              {copy ? (
                `${d.customer} ${d.title}`
              ) : (
                <Link
                  href={deal.prefix + d.id}
                  className="inline-flex min-h-11 items-center underline underline-offset-4"
                >
                  {d.customer} {d.title}
                </Link>
              )}
            </li>
          ))}
        </ul>
        <p className="text-muted">
          {copy
            ? "元の書類と同じ割合で付けます"
            : "額を分けています。変えるときは案件の収支を開いてください"}
        </p>
      </div>
    );
  return (
    <FormField label="案件" htmlFor={id} className="sm:col-span-2">
      <Select id={id} value={value} onChange={(e) => onChange(e.currentTarget.value)}>
        <option value="">{inherited ?? "なし"}</option>
        <DealOptions options={deal.options} partnerId={partnerId} />
      </Select>
    </FormField>
  );
}
