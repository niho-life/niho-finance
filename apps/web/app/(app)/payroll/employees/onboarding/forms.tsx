"use client";

import { ONBOARDING_CHECKS, ONBOARDING_STEPS } from "@niho-finance/payroll";
import { useRouter } from "next/navigation";
import { useId, useState, useTransition, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { MoneyInput } from "@/components/ui/money-input";
import { Sheet } from "@/components/ui/sheet";
import { useToast } from "@/components/ui/toast";
import { FormField, Input, Select, Checkbox } from "@/components/ui/form";
import {
  importOnboardingAction,
  requestOnboardingAction,
  returnOnboardingAction,
  toggleEmployeeChecklistAction,
} from "./actions";

type Staff = {
  id: string;
  name: string;
  kind: "employee" | "officer";
  hiredOn: string;
  signedIn: boolean;
};

export function RequestForm({
  employees,
  initialId = "",
  startRequest = false,
}: {
  employees: Staff[];
  initialId?: string;
  startRequest?: boolean;
}) {
  const id = useId();
  const router = useRouter();
  const toast = useToast();
  const [open, setOpen] = useState(startRequest || Boolean(initialId));
  const [employeeId, setEmployeeId] = useState(initialId);
  const initial = employees.find((row) => row.id === initialId);
  const [name, setName] = useState(initial?.name ?? "");
  const [hiredOn, setHiredOn] = useState(initial?.hiredOn ?? "");
  const [kind, setKind] = useState(initial?.kind ?? "employee");
  const [pending, start] = useTransition();
  const [error, setError] = useState("");

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    start(async () => {
      const result = await requestOnboardingAction({
        name,
        hiredOn,
        workerKind: kind,
        employeeId: employeeId || null,
        email: data.get("email"),
      });
      if (!result.ok) return setError(result.error);
      toast("入社の依頼を送りました");
      setOpen(false);
      router.push(`/payroll/employees/onboarding?id=${result.data.id}`);
    });
  }

  return (
    <>
      <Button variant="primary" size="sm" onClick={() => setOpen(true)}>
        入社の依頼
      </Button>
      <Sheet
        title={initialId ? "本人の画面に招待" : "入社の依頼"}
        open={open}
        onClose={() => {
          if (!pending) setOpen(false);
        }}
        footer={
          <Button type="submit" form={id} variant="primary" disabled={pending}>
            {pending ? "送信中…" : "依頼を送る"}
          </Button>
        }
      >
        <form id={id} onSubmit={submit} className="flex min-w-0 flex-col gap-3">
          {error ? (
            <p role="alert" className="text-sm text-danger">
              {error}
            </p>
          ) : null}
          {employees.length ? (
            <FormField label="従業員台帳" htmlFor={`${id}-staff`}>
              <Select
                id={`${id}-staff`}
                value={employeeId}
                onChange={(event) => {
                  const selected = employees.find(({ id }) => id === event.currentTarget.value);
                  setEmployeeId(selected?.id ?? "");
                  setName(selected?.name ?? "");
                  setHiredOn(selected?.hiredOn ?? "");
                  setKind(selected?.kind ?? "employee");
                }}
              >
                <option value="">新しく登録</option>
                {employees.map((employee) => (
                  <option key={employee.id} value={employee.id}>
                    {employee.name}
                  </option>
                ))}
              </Select>
            </FormField>
          ) : null}
          <FormField label="名前" htmlFor={`${id}-name`} required>
            <Input
              id={`${id}-name`}
              value={name}
              onChange={(event) => setName(event.currentTarget.value)}
              required
            />
          </FormField>
          <FormField label="メール" htmlFor={`${id}-email`} required>
            <Input id={`${id}-email`} name="email" type="email" required />
          </FormField>
          <FormField label="区分" htmlFor={`${id}-kind`}>
            <Select
              id={`${id}-kind`}
              value={kind}
              onChange={(event) => setKind(event.currentTarget.value as Staff["kind"])}
            >
              <option value="employee">従業員</option>
              <option value="officer">役員</option>
            </Select>
          </FormField>
          <FormField
            label={kind === "officer" ? "就任日" : "入社日"}
            htmlFor={`${id}-date`}
            required
          >
            <Input
              id={`${id}-date`}
              type="date"
              value={hiredOn}
              onChange={(event) => setHiredOn(event.currentTarget.value)}
              required
            />
          </FormField>
        </form>
      </Sheet>
    </>
  );
}

export interface PayrollDefaults {
  basePay: string;
  defaultSegmentId: string;
  insuredFrom: string;
  socialInsured: boolean;
  healthSmr: string;
  pensionSmr: string;
  employmentInsured: boolean;
  dependents: number;
}

export function ReviewActions({
  id: requestId,
  revision,
  kind,
  defaults,
  segments,
  showSegments,
}: {
  id: string;
  revision: number;
  kind: Staff["kind"];
  defaults: PayrollDefaults;
  segments: { id: string; name: string }[];
  showSegments: boolean;
}) {
  const id = useId();
  const router = useRouter();
  const [error, setError] = useState("");
  const [pending, start] = useTransition();
  const [insured, setInsured] = useState(defaults.socialInsured);

  const toast = useToast();

  function importValues(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    start(async () => {
      const result = await importOnboardingAction({
        id: requestId,
        revision,
        defaultSegmentId: form.get("segment") || null,
        payroll: {
          basePay: form.get("basePay"),
          socialInsured: insured,
          insuredFrom: form.get("insuredFrom"),
          healthSmr: form.get("healthSmr"),
          pensionSmr: form.get("pensionSmr"),
          employmentInsured: form.has("employmentInsured"),
          dependents: form.get("dependents"),
        },
      });
      if (!result.ok) return setError(result.error);
      toast("台帳に取り込みました");
      router.refresh();
    });
  }

  function returnValues(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    start(async () => {
      const result = await returnOnboardingAction({
        id: requestId,
        revision,
        step: Number(form.get("step")),
        reason: form.get("reason"),
      });
      if (!result.ok) return setError(result.error);
      toast("差し戻しました");
      router.refresh();
    });
  }

  return (
    <div className="flex flex-col gap-5">
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
      <form onSubmit={importValues} className="flex min-w-0 flex-col gap-3">
        <FormField
          label={kind === "officer" ? "役員報酬（円）" : "基本給（円）"}
          htmlFor={`${id}-base`}
          required
        >
          <MoneyInput id={`${id}-base`} name="basePay" defaultValue={defaults.basePay} required />
        </FormField>
        {showSegments ? (
          <FormField label="既定のセグメント" htmlFor={`${id}-segment`}>
            <Select id={`${id}-segment`} name="segment" defaultValue={defaults.defaultSegmentId}>
              <option value="">指定なし</option>
              {segments.map(({ id, name }) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </Select>
          </FormField>
        ) : (
          <input type="hidden" name="segment" value={defaults.defaultSegmentId} />
        )}
        <FormField
          label="源泉徴収の扶養親族等の数"
          htmlFor={`${id}-dependents`}
          required
          help={`本人が届けた扶養家族 ${defaults.dependents} 人`}
        >
          <Input
            id={`${id}-dependents`}
            name="dependents"
            type="number"
            min="0"
            max="99"
            required
          />
        </FormField>
        <Checkbox
          id={`${id}-insured`}
          label="健康保険・厚生年金に加入"
          checked={insured}
          onChange={(event) => setInsured(event.currentTarget.checked)}
        />
        {insured ? (
          <div className="grid gap-3 sm:grid-cols-3">
            <FormField label="資格取得日" htmlFor={`${id}-insured-from`} required>
              <Input
                id={`${id}-insured-from`}
                type="date"
                name="insuredFrom"
                defaultValue={defaults.insuredFrom}
                required
              />
            </FormField>
            <FormField label="標準報酬月額（健康保険・円）" htmlFor={`${id}-health`} required>
              <Input
                id={`${id}-health`}
                name="healthSmr"
                inputMode="numeric"
                defaultValue={defaults.healthSmr}
                required
              />
            </FormField>
            <FormField label="標準報酬月額（厚生年金・円）" htmlFor={`${id}-pension`} required>
              <Input
                id={`${id}-pension`}
                name="pensionSmr"
                inputMode="numeric"
                defaultValue={defaults.pensionSmr}
                required
              />
            </FormField>
          </div>
        ) : null}
        {kind === "employee" ? (
          <Checkbox
            id={`${id}-employment`}
            name="employmentInsured"
            label="雇用保険に加入"
            defaultChecked={defaults.employmentInsured}
          />
        ) : null}
        <Button type="submit" variant="primary" disabled={pending} className="self-start">
          台帳に取り込む
        </Button>
      </form>
      <details className="border-y border-border py-3">
        <summary className="cursor-pointer font-bold">差し戻す</summary>
        <form onSubmit={returnValues} className="mt-3 flex flex-col gap-3">
          <FormField label="直してほしい段" htmlFor={`${id}-step`}>
            <Select id={`${id}-step`} name="step">
              {ONBOARDING_STEPS.map((title, index) => (
                <option key={title} value={index}>
                  {title}
                </option>
              ))}
            </Select>
          </FormField>
          <FormField label="理由" htmlFor={`${id}-reason`} required>
            <Input id={`${id}-reason`} name="reason" maxLength={500} required />
          </FormField>
          <Button type="submit" variant="secondary" disabled={pending} className="self-start">
            差し戻す
          </Button>
        </form>
      </details>
    </div>
  );
}

export function Checklist({
  employeeId,
  checks,
}: {
  employeeId: string;
  checks: Record<string, boolean>;
}) {
  const id = useId();
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState("");
  return (
    <fieldset className="flex flex-col gap-2 border-y border-border py-3">
      <legend className="text-sm font-bold">入社後の確認</legend>
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
      {ONBOARDING_CHECKS.map(({ key, name }) => (
        <Checkbox
          key={key}
          id={`${id}-${key}`}
          checked={Boolean(checks[key])}
          label={name}
          disabled={pending}
          onChange={(event) => {
            const done = event.currentTarget.checked;
            start(async () => {
              const result = await toggleEmployeeChecklistAction(employeeId, key, done);
              if (!result.ok) return setError(result.error);
              setError("");
              router.refresh();
            });
          }}
        />
      ))}
    </fieldset>
  );
}
