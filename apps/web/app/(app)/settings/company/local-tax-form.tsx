"use client";

import {
  formatYenInput,
  isTokyoWard,
  STANDARD_LOCAL_TAX,
  TOKYO_WARDS,
  TOKYO_WARD_TAX,
  type LocalTaxSetting,
} from "@niho-finance/ledger";
import { useState } from "react";
import { useSettingsForm } from "@/components/settings/settings-form";
import { Button } from "@/components/ui/button";
import { FormField, Input } from "@/components/ui/form";
import { MoneyInput } from "@/components/ui/money-input";
import { useToast } from "@/components/ui/toast";
import { saveLocalTaxAction } from "../actions";

export function LocalTaxForm({ initial }: { initial: LocalTaxSetting }) {
  const toast = useToast();
  const [local, setLocal] = useState(initial);
  const tokyo = isTokyoWard(local);
  const { props, pending, error, dirty } = useSettingsForm(saveLocalTaxAction, {
    onSuccess: () => toast("地方税を保存しました"),
  });
  function nameChange(key: keyof LocalTaxSetting, name: string) {
    const next = { ...local, [key]: { ...local[key], name: name.trim() } };
    if (isTokyoWard(next) !== tokyo) {
      next.prefecture = {
        ...next.prefecture,
        ...(tokyo ? STANDARD_LOCAL_TAX.prefecture : TOKYO_WARD_TAX),
        name: next.prefecture.name,
      };
      next.municipality = { ...STANDARD_LOCAL_TAX.municipality, name: next.municipality.name };
    }
    setLocal(next);
  }
  return (
    <section className="mt-5 rounded-card border border-border bg-surface p-5">
      <h2 className="text-base font-extrabold">地方税</h2>
      <p className="mt-1 text-sm text-muted">自治体の申告書か納付書にある額と税率を入れます</p>
      {local.prefecture.name === "東京都" && (
        <datalist id="tokyo-wards">
          {TOKYO_WARDS.map((name) => (
            <option key={name} value={name} />
          ))}
        </datalist>
      )}
      <form {...props} className="mt-3 grid gap-4">
        {(["prefecture", "municipality"] as const).map((key) => {
          const authority = local[key];
          const label = key === "prefecture" ? "都道府県" : "市区町村";
          return (
            <div key={key} className="grid gap-3 md:grid-cols-3">
              <FormField label={label} htmlFor={key + "Name"}>
                <Input
                  list={
                    key === "municipality" && local.prefecture.name === "東京都"
                      ? "tokyo-wards"
                      : undefined
                  }
                  id={key + "Name"}
                  name={key + "Name"}
                  defaultValue={authority.name}
                  onChange={(event) => nameChange(key, event.currentTarget.value)}
                />
              </FormField>
              {key === "municipality" && tokyo ? (
                <>
                  <input type="hidden" name="municipalityAnnual" value="0" />
                  <input type="hidden" name="municipalityRate" value="0" />
                </>
              ) : (
                <div key={String(tokyo)} className="grid gap-3 sm:grid-cols-2 md:col-span-2">
                  <FormField label="均等割（年額・円）" htmlFor={key + "Annual"}>
                    <MoneyInput
                      id={key + "Annual"}
                      name={key + "Annual"}
                      defaultValue={formatYenInput(authority.perCapitaAnnual)}
                      required
                    />
                  </FormField>
                  <FormField label="法人税割（%）" htmlFor={key + "Rate"}>
                    <Input
                      id={key + "Rate"}
                      name={key + "Rate"}
                      inputMode="decimal"
                      pattern="[0-9]+([.][0-9])?"
                      defaultValue={String(authority.corporateTaxRateBp / 100)}
                      required
                    />
                  </FormField>
                </div>
              )}
            </div>
          );
        })}
        {error && (
          <p role="alert" className="text-sm text-danger">
            {error.error}
          </p>
        )}
        <div>
          <Button type="submit" variant="secondary" disabled={pending || !dirty}>
            {pending ? "保存中…" : "保存"}
          </Button>
        </div>
      </form>
    </section>
  );
}
