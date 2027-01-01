"use client";

import { useToast } from "@/components/ui/toast";
import { useSettingsForm } from "@/components/settings/settings-form";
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
  const toast = useToast();
  const { props, pending, error, dirty } = useSettingsForm(saveLaborInsuranceAction, {
    onSuccess: () => toast("保存しました"),
  });
  return (
    <form {...props} className="grid max-w-xl gap-3">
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
      {error && (
        <p role="alert" className="text-sm text-danger">
          {error.error}
        </p>
      )}
      <Button type="submit" variant="secondary" className="w-fit" disabled={pending || !dirty}>
        保存
      </Button>
    </form>
  );
}
