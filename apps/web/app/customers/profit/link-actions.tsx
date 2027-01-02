"use client";
import { useState } from "react";
import type { DealProfitDetail } from "@niho-finance/db";
import { formatAmountDisplay as yen } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { FormField, Select, Input } from "@/components/ui/form";
import { CustomerSheet } from "../fields";
import { divideAction, detachAction } from "./actions";
type Row = DealProfitDetail["rows"][number];
export function LinkActions({
  dealId,
  others,
  row,
}: {
  dealId: string;
  others: { id: string; title: string; customer: string }[];
  row: Pick<Row, "linkId" | "mixed" | "kind" | "basis" | "title" | "exempt" | "amount">;
}) {
  const [mode, setMode] = useState<"divide" | "detach" | null>(null);
  if (!row.linkId) return <span className="text-muted">引き継ぎ</span>;
  const label = mode === "divide" ? "額を分ける" : "外す";
  return (
    <>
      {!row.mixed && row.kind !== "recurring" && row.basis > 0n && (
        <Button className="min-h-11" variant="ghost" onClick={() => setMode("divide")}>
          額を分ける
        </Button>
      )}
      <Button className="min-h-11" variant="ghost" onClick={() => setMode("detach")}>
        外す
      </Button>
      {mode && (
        <CustomerSheet
          title={label}
          label={label}
          close={() => setMode(null)}
          save={mode === "divide" ? divideAction : detachAction}
        >
          <input type="hidden" name="dealId" value={dealId} />
          <input type="hidden" name="id" value={row.linkId} />
          <p>
            {row.title} {yen(row.basis)} 円
          </p>
          {mode === "divide" && (
            <>
              <FormField
                label={row.exempt ? "この案件の額（税込・円）" : "この案件の額（税抜・円）"}
                htmlFor="amount"
                required
              >
                <Input
                  name="amount"
                  id="amount"
                  defaultValue={row.amount?.toString()}
                  required
                  inputMode="numeric"
                />
              </FormField>
              <FormField label="分ける案件" htmlFor="otherDealId">
                <Select id="otherDealId" name="otherDealId">
                  <option value="">残りは案件なし</option>
                  {others.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.customer} {d.title}
                    </option>
                  ))}
                </Select>
              </FormField>
              <FormField
                label={row.exempt ? "分ける額（税込・円）" : "分ける額（税抜・円）"}
                htmlFor="otherAmount"
              >
                <Input name="otherAmount" id="otherAmount" inputMode="numeric" />
              </FormField>
            </>
          )}
        </CustomerSheet>
      )}
    </>
  );
}
