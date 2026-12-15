"use client";

import type { previewRetirement } from "@niho-finance/db";
import { useId, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox, FormField, Input, Select, Textarea } from "@/components/ui/form";
import { Sheet } from "@/components/ui/sheet";
import { formatYenDisplay } from "@/lib/format";
import { postRetirementAction, previewRetirementAction } from "./actions";

type Preview = Awaited<ReturnType<typeof previewRetirement>>;
export function RetirementEditor({
  id,
  hiredOn,
  leftOn,
  today,
  wallets,
  specialDue,
}: {
  id: string;
  hiredOn: string;
  leftOn: string;
  today: string;
  wallets: { id: string; name: string }[];
  specialDue: boolean;
}) {
  const key = useId();
  const [open, setOpen] = useState(false);
  const [reviewed, setReviewed] = useState(false);
  const [estimate, setEstimate] = useState<Preview | null>(null);
  const [error, setError] = useState("");
  const [pending, startTransition] = useTransition();
  return (
    <>
      <Button size="sm" onClick={() => setOpen(true)}>
        退職手当を払う
      </Button>
      <Sheet open={open} onClose={() => setOpen(false)} title="退職手当を払う">
        <form
          className="grid gap-3"
          onChange={() => setEstimate(null)}
          onSubmit={(event) => {
            event.preventDefault();
            const form = new FormData(event.currentTarget);
            const confirm =
              (event.nativeEvent as SubmitEvent).submitter?.getAttribute("value") === "post";
            startTransition(async () => {
              if (confirm && estimate) {
                const result = await postRetirementAction(id, form);
                if (result.ok) setOpen(false);
                else setError(result.error);
              } else {
                const result = await previewRetirementAction(id, form);
                if (result.ok) {
                  setEstimate(result.data);
                  setError("");
                } else setError(result.error);
              }
            });
          }}
        >
          <fieldset className="grid gap-3" disabled={pending}>
            {(
              [
                ["from", "勤続期間の開始日", "date", hiredOn],
                ["through", "勤続期間の終了日", "date", leftOn],
                ["paidOn", "支給日", "date", today],
                ["amount", "支給額（円）", "text", ""],
                ["address", "現住所", "text", ""],
                ["januaryAddress", "1月1日の住所", "text", ""],
                ["municipality", "住民税の納入先", "text", ""],
              ] as const
            ).map(([name, label, type, value]) => (
              <FormField key={name} label={label} htmlFor={key + name} required>
                <Input
                  id={key + name}
                  type={type}
                  name={name}
                  defaultValue={value}
                  required
                  inputMode={name === "amount" ? "numeric" : undefined}
                />
              </FormField>
            ))}
            <FormField label="出金口座" htmlFor={key + "wallet"} required>
              <Select id={key + "wallet"} name="walletId" defaultValue="" required>
                <option value="" disabled>
                  口座を選ぶ
                </option>
                {wallets.map((wallet) => (
                  <option key={wallet.id} value={wallet.id}>
                    {wallet.name}
                  </option>
                ))}
              </Select>
            </FormField>
            <Checkbox name="declared" label="退職所得の受給に関する申告書あり" defaultChecked />
            <Checkbox name="disability" label="障害者になったため退職" />
            <Checkbox
              name="specialDue"
              label="所得税の納期の特例を適用"
              defaultChecked={specialDue}
            />
            <Checkbox
              name="reviewed"
              label="他の退職手当・iDeCo等の受給又は複数区分あり"
              checked={reviewed}
              onChange={(event) => setReviewed(event.currentTarget.checked)}
            />
            {reviewed ? (
              <>
                <FormField
                  label="受給した日・金額・勤続期間・区分と、計算の確認内容"
                  htmlFor={key + "history"}
                  required
                >
                  <Textarea id={key + "history"} name="history" required rows={3} />
                </FormField>
                {(
                  [
                    ["deduction", "退職所得控除額"],
                    ["taxable", "課税退職所得"],
                    ["incomeTax", "源泉所得税（申告書がある場合）"],
                    ["municipalTax", "市町村民税"],
                    ["prefecturalTax", "都道府県民税"],
                  ] as const
                ).map(([name, label]) => (
                  <FormField key={name} label={label} htmlFor={key + name}>
                    <Input id={key + name} name={name} inputMode="numeric" />
                  </FormField>
                ))}
              </>
            ) : null}
          </fieldset>
          {estimate ? (
            <dl className="grid grid-cols-2 gap-2 rounded-card border border-border p-3 text-sm">
              {(
                [
                  ["勤続年数", `${estimate.years} 年`],
                  ["控除額", formatYenDisplay(estimate.tax.deduction)],
                  ["課税退職所得", formatYenDisplay(estimate.tax.taxable)],
                  ["源泉所得税", formatYenDisplay(estimate.tax.incomeTax)],
                  [
                    "住民税",
                    formatYenDisplay(estimate.tax.municipalTax + estimate.tax.prefecturalTax),
                  ],
                  ["差引支給", formatYenDisplay(estimate.net)],
                ] as const
              ).map(([label, value]) => (
                <div key={label}>
                  <dt className="text-muted">{label}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
            </dl>
          ) : null}
          {error ? (
            <p role="alert" className="text-sm text-danger">
              {error}
            </p>
          ) : null}
          <Button type="submit" disabled={pending} value={estimate ? "post" : "preview"}>
            {pending ? "処理中…" : estimate ? "支給を登録する" : "支給を試算する"}
          </Button>
        </form>
      </Sheet>
    </>
  );
}
