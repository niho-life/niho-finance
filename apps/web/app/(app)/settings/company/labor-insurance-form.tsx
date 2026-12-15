"use client";

import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { FormField, Input, Select } from "@/components/ui/form";
import { saveLaborInsuranceAction } from "./labor-insurance-action";

export function LaborInsuranceForm({
  initial,
  industries,
}: {
  initial: {
    laborInsuranceNumber: string | null;
    employmentOfficeNumber: string | null;
    workersCompensationIndustry: string | null;
  };
  industries: { code: string; label: string }[];
}) {
  const [pending, start] = useTransition();
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  return (
    <form
      className="grid max-w-xl gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        start(async () => {
          const result = await saveLaborInsuranceAction(form);
          setMessage(
            result.ok ? { ok: true, text: "保存しました" } : { ok: false, text: result.error },
          );
        });
      }}
    >
      <h2 className="text-base font-bold">労働保険・雇用保険</h2>
      <FormField label="労働保険番号" htmlFor="labor-number" help="14 桁">
        <Input
          id="labor-number"
          name="laborInsuranceNumber"
          inputMode="numeric"
          defaultValue={initial.laborInsuranceNumber ?? ""}
        />
      </FormField>
      <FormField label="雇用保険の事業所番号" htmlFor="employment-office" help="11 桁">
        <Input
          id="employment-office"
          name="employmentOfficeNumber"
          inputMode="numeric"
          defaultValue={initial.employmentOfficeNumber ?? ""}
        />
      </FormField>
      <FormField label="労災保険の事業の種類" htmlFor="workers-industry">
        <Select
          id="workers-industry"
          name="workersCompensationIndustry"
          defaultValue={initial.workersCompensationIndustry ?? ""}
        >
          <option value="">未設定</option>
          {industries.map(({ code, label }) => (
            <option key={code} value={code}>
              {code} {label}
            </option>
          ))}
        </Select>
      </FormField>
      {message ? (
        <p
          role={message.ok ? "status" : "alert"}
          className={message.ok ? "text-sm" : "text-sm text-danger"}
        >
          {message.text}
        </p>
      ) : null}
      <Button type="submit" variant="primary" className="w-fit" disabled={pending}>
        保存する
      </Button>
    </form>
  );
}
