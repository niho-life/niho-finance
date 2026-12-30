"use client";

import {
  attendanceClock,
  attendanceMinutes,
  KENPO_BRANCHES,
  EMPLOYMENT_INSURANCE_LABELS,
  EMPLOYMENT_INSURANCE_BUSINESSES,
  findKenpoTable,
  findEmploymentInsuranceTable,
  formatRational,
  mul,
  ratio,
  PayrollTableMissingError,
  type EmploymentInsuranceBusiness,
  type Rational,
  type YearMonth,
  yearMonthLabel,
  PRORATION_LABELS,
  PRORATION_MODES,
  type ProrationMode,
} from "@niho-finance/payroll";
import { useRouter } from "next/navigation";
import { useId, useState, useTransition, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox, FormField, Input, Select } from "@/components/ui/form";
import { MoneyInput } from "@/components/ui/money-input";
import { useToast } from "@/components/ui/toast";
import { saveAllowanceAction, savePayrollSettingsAction } from "../actions";

type EmployeeOption = { id: string; name: string };
type AllowanceSettings = {
  id: string;
  name: string;
  kind: "payment" | "deduction";
  fixed: boolean;
  attendanceTreatment: string;
  taxable: boolean;
  socialInsurance: boolean;
  employmentInsurance: boolean;
  isActive: boolean;
  employeeAllowances: { employeeId: string; amount: string }[];
};

const WEEKDAYS = ["日", "月", "火", "水", "木", "金", "土"];

function AllowanceForm({
  entry,
  employees,
}: {
  entry?: AllowanceSettings;
  employees: EmployeeOption[];
}) {
  const id = useId();
  const router = useRouter();
  const toast = useToast();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [nameError, setNameError] = useState<string | undefined>();
  const [saved, setSaved] = useState(false);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const form = new FormData(event.currentTarget);
    const values = {
      id: entry?.id,
      name: form.get("name"),
      kind: form.get("kind"),
      fixed: form.get("timing") === "fixed",
      attendanceTreatment:
        form.get("timing") === "fixed" && form.get("kind") === "payment"
          ? form.get("attendanceTreatment")
          : "none",
      taxable: form.has("taxable"),
      socialInsurance: form.has("socialInsurance"),
      employmentInsurance: form.has("employmentInsurance"),
      isActive: form.has("isActive"),
      employeeAllowances: employees.map(({ id: employeeId }) => ({
        employeeId,
        amount: form.get(employeeId),
      })),
    };
    start(async () => {
      const result = await saveAllowanceAction(values);
      setError(result.ok ? null : result.error);
      setNameError(result.ok ? undefined : result.fieldErrors.name);
      if (result.ok) {
        toast("手当・控除を保存しました");
        if (!entry) setSaved(true);
        router.refresh();
      }
    });
  }

  return (
    <details className="border-b border-border py-3">
      <summary className="cursor-pointer font-bold">
        {entry ? `${entry.name}${entry.isActive ? "" : "（無効）"}` : "手当・控除を追加"}
      </summary>
      {saved ? (
        <Button size="sm" onClick={() => setSaved(false)} className="mt-3">
          続けて追加
        </Button>
      ) : (
        <form onSubmit={submit} className="mt-4 flex min-w-0 flex-col gap-4">
          {error ? (
            <p role="alert" className="text-sm text-danger">
              {error}
            </p>
          ) : null}
          <div className="grid gap-3 sm:grid-cols-3">
            <FormField label="項目名" htmlFor={`${id}-name`} error={nameError} required>
              <Input
                id={`${id}-name`}
                name="name"
                defaultValue={entry?.name}
                maxLength={60}
                required
              />
            </FormField>
            <FormField label="支給・控除" htmlFor={`${id}-kind`}>
              <Select id={`${id}-kind`} name="kind" defaultValue={entry?.kind ?? "payment"}>
                <option value="payment">支給</option>
                <option value="deduction">控除</option>
              </Select>
            </FormField>
            <FormField label="金額の区分" htmlFor={`${id}-timing`}>
              <Select
                id={`${id}-timing`}
                name="timing"
                defaultValue={entry?.fixed === false ? "variable" : "fixed"}
              >
                <option value="fixed">固定</option>
                <option value="variable">変動</option>
              </Select>
            </FormField>
          </div>
          <FormField
            label="割増賃金での扱い"
            htmlFor={`${id}-attendance`}
            help="固定の支給項目に適用します"
          >
            <Select
              id={`${id}-attendance`}
              name="attendanceTreatment"
              defaultValue={entry?.attendanceTreatment ?? "none"}
            >
              <option value="none">含めない</option>
              <option value="basis">割増の基礎に含める</option>
              <option value="fixed_overtime">固定残業代にする</option>
            </Select>
          </FormField>
          <fieldset className="flex flex-wrap gap-x-5 gap-y-2">
            <legend className="mb-2 text-sm font-bold">計算の対象</legend>
            <Checkbox
              id={`${id}-tax`}
              name="taxable"
              label="源泉所得税"
              defaultChecked={entry?.taxable ?? true}
            />
            <Checkbox
              id={`${id}-social`}
              name="socialInsurance"
              label="社会保険"
              defaultChecked={entry?.socialInsurance ?? true}
            />
            <Checkbox
              id={`${id}-employment`}
              name="employmentInsurance"
              label="雇用保険"
              defaultChecked={entry?.employmentInsurance ?? true}
            />
          </fieldset>
          {employees.length ? (
            <fieldset className="grid gap-3 sm:grid-cols-3">
              <legend className="mb-2 text-sm font-bold">従業員ごとの既定額（円）</legend>
              {employees.map(({ id: employeeId, name }) => (
                <FormField key={employeeId} label={name} htmlFor={`${id}-${employeeId}`}>
                  <MoneyInput
                    id={`${id}-${employeeId}`}
                    name={employeeId}
                    className="w-full"
                    defaultValue={
                      entry?.employeeAllowances.find((row) => row.employeeId === employeeId)
                        ?.amount ?? ""
                    }
                    placeholder="0"
                  />
                </FormField>
              ))}
            </fieldset>
          ) : null}
          <Checkbox
            id={`${id}-active`}
            name="isActive"
            label="給与の計算で使う"
            defaultChecked={entry?.isActive ?? true}
          />
          <Button
            type="submit"
            variant="primary"
            aria-disabled={pending}
            className="self-start min-h-11"
          >
            保存
          </Button>
        </form>
      )}
    </details>
  );
}

function rateHelp(select: () => { rate: Rational; effectiveTo: YearMonth | null }) {
  try {
    const { rate, effectiveTo } = select();
    const percent = formatRational(mul(rate, ratio(100n)), 2);
    return effectiveTo ? `${percent}%・${yearMonthLabel(effectiveTo)}分まで` : `${percent}%`;
  } catch (error) {
    if (!(error instanceof PayrollTableMissingError)) throw error;
    return "今月の料率は未登録";
  }
}

export function PayrollSettingsForm({
  month,
  settings,
  employees,
  allowances,
}: {
  month: YearMonth;
  settings: {
    kenpoPrefecture: string | null;
    employmentInsuranceBusiness: EmploymentInsuranceBusiness | null;
    proration: ProrationMode;
    weekdays: number[];
    averageWorkMinutes: number | null;
    retiredPaperOnly: boolean;
    residentTaxSpecialDue: boolean | null;
    withholdingSpecialDue: boolean | null;
  };
  employees: EmployeeOption[];
  allowances: AllowanceSettings[];
}) {
  const id = useId();
  const toast = useToast();
  const [pending, start] = useTransition();
  const router = useRouter();
  const [prefecture, setPrefecture] = useState(settings.kenpoPrefecture ?? "");
  const [business, setBusiness] = useState<EmploymentInsuranceBusiness | "">(
    settings.employmentInsuranceBusiness ?? "",
  );
  const healthHelp =
    prefecture &&
    rateHelp(() => {
      const table = findKenpoTable(month, prefecture);
      return { rate: table.rates.health, effectiveTo: table.effectiveTo };
    });
  const employmentHelp =
    business &&
    rateHelp(() => {
      const table = findEmploymentInsuranceTable(month, business);
      return { rate: table.rates.total, effectiveTo: table.effectiveTo };
    }) +
      (business === "agriculture_sake"
        ? "。園芸サービス・牛馬の育成・酪農・養鶏・養豚・内水面養殖は一般の事業"
        : "");
  const [proration, setProration] = useState(settings.proration);
  const [average, setAverage] = useState(
    settings.averageWorkMinutes ? attendanceClock(settings.averageWorkMinutes) : "",
  );
  const [weekdays, setWeekdays] = useState(settings.weekdays);
  const [retiredPaperOnly, setRetiredPaperOnly] = useState(settings.retiredPaperOnly);
  const [withholdingSpecial, setWithholdingSpecial] = useState(
    settings.withholdingSpecialDue ?? false,
  );
  const [special, setSpecial] = useState(settings.residentTaxSpecialDue ?? false);
  const [error, setError] = useState<string | null>(null);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    start(async () => {
      const averageWorkMinutes = average.trim() ? attendanceMinutes(average) : null;
      if (average.trim() && (!/^\d+:[0-5]\d$/.test(average.trim()) || !averageWorkMinutes)) {
        setError("月平均所定労働時間は 160:00 の形で入力してください");
        return;
      }
      const result = await savePayrollSettingsAction({
        averageWorkMinutes,
        kenpoPrefecture: prefecture || null,
        employmentInsuranceBusiness: business || null,
        proration,
        weekdays,
        retiredPaperOnly,
        residentTaxSpecialDue: special,
        withholdingSpecialDue: withholdingSpecial,
      });
      setError(result.ok ? null : result.error);
      if (result.ok) {
        toast("給与の設定を保存しました");
        router.refresh();
      }
    });
  }

  return (
    <div className="flex min-w-0 flex-col gap-8">
      <form onSubmit={submit} className="flex min-w-0 flex-col gap-4">
        {error ? (
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
        ) : null}
        <div className="grid gap-3 sm:grid-cols-2">
          <FormField label="健康保険の支部" htmlFor={`${id}-prefecture`} help={healthHelp}>
            <Select
              id={`${id}-prefecture`}
              value={prefecture}
              onChange={(event) => setPrefecture(event.currentTarget.value)}
            >
              <option value="">未選択</option>
              {KENPO_BRANCHES.map((branch) => (
                <option key={branch.prefecture} value={branch.prefecture}>
                  {branch.name}支部
                </option>
              ))}
            </Select>
          </FormField>
          <FormField label="雇用保険の業種" htmlFor={`${id}-business`} help={employmentHelp}>
            <Select
              id={`${id}-business`}
              value={business}
              onChange={(event) =>
                setBusiness(event.currentTarget.value as EmploymentInsuranceBusiness | "")
              }
            >
              <option value="">未選択</option>
              {EMPLOYMENT_INSURANCE_BUSINESSES.map((type) => (
                <option key={type} value={type}>
                  {EMPLOYMENT_INSURANCE_LABELS[type]}
                </option>
              ))}
            </Select>
          </FormField>
        </div>
        <FormField label="月平均所定労働時間" htmlFor={`${id}-average`} help="例 160:00">
          <Input
            id={`${id}-average`}
            value={average}
            onChange={(event) => setAverage(event.currentTarget.value)}
            aria-describedby={`${id}-average-help`}
            disabled={pending}
          />
        </FormField>
        <FormField label="日割りの方式" htmlFor={`${id}-proration`}>
          <Select
            id={`${id}-proration`}
            value={proration}
            onChange={(event) => setProration(event.currentTarget.value as ProrationMode)}
          >
            {PRORATION_MODES.map((mode) => (
              <option key={mode} value={mode}>
                {PRORATION_LABELS[mode]}
              </option>
            ))}
          </Select>
        </FormField>
        {proration === "workdays" ? (
          <fieldset className="flex flex-wrap gap-3">
            <legend className="mb-2 text-sm font-bold">所定の勤務曜日</legend>
            {WEEKDAYS.map((day, index) => (
              <Checkbox
                key={day}
                id={`${id}-${index}`}
                label={day}
                checked={weekdays.includes(index)}
                onChange={(event) =>
                  setWeekdays(
                    event.currentTarget.checked
                      ? [...weekdays, index]
                      : weekdays.filter((value) => value !== index),
                  )
                }
              />
            ))}
          </fieldset>
        ) : null}
        <Checkbox
          id={`${id}-retired-paper`}
          label="退職した人には PDF で渡す"
          checked={retiredPaperOnly}
          onChange={(event) => setRetiredPaperOnly(event.currentTarget.checked)}
        />
        <Checkbox
          id={`${id}-withholding-special`}
          label="源泉所得税の納期の特例の承認あり"
          checked={withholdingSpecial}
          onChange={(event) => setWithholdingSpecial(event.currentTarget.checked)}
        />
        <Checkbox
          id={`${id}-resident-special`}
          label="住民税の納期の特例の承認を受けている"
          checked={special}
          onChange={(event) => setSpecial(event.currentTarget.checked)}
        />
        <Button
          type="submit"
          aria-disabled={pending}
          disabled={weekdays.length === 0}
          className="self-start min-h-11"
        >
          給与の設定を保存
        </Button>
      </form>
      <section>
        <h2 className="text-base font-extrabold">手当・控除</h2>
        {allowances.map((entry) => (
          <AllowanceForm key={entry.id} entry={entry} employees={employees} />
        ))}
        <AllowanceForm employees={employees} />
      </section>
    </div>
  );
}
