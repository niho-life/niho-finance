"use client";

import type { OnboardingProfileInput } from "@niho-finance/db";
import { EMPLOYMENT_LABELS, ONBOARDING_STEPS } from "@niho-finance/payroll";
import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox, FormField, Input, Select } from "@/components/ui/form";
import { type ActionError } from "@/lib/action-types";
import { attachOnboardingFileAction, findOnboardingAddressAction, saveStepAction } from "./actions";

type Draft = OnboardingProfileInput;
type StringKey = { [Key in keyof Draft]-?: Draft[Key] extends string ? Key : never }[keyof Draft];
type FlagKey = { [Key in keyof Draft]-?: Draft[Key] extends boolean ? Key : never }[keyof Draft];

export function OnboardingForm({
  initial,
}: {
  initial: {
    name: string;
    kind: "employee" | "officer";
    hiredOn: string;
    step: number;
    revision: number;
    profile: Draft;
    returnStep: number | null;
    feedback: string | null;
    attachments: string[];
  };
}) {
  const router = useRouter();
  const id = useId();
  const [profile, setProfile] = useState(initial.profile);
  const [step, setStep] = useState(initial.step);
  const [revision, setRevision] = useState(initial.revision);
  const [error, setError] = useState<ActionError | null>(null);
  const [pending, start] = useTransition();
  const [attachments, setAttachments] = useState(initial.attachments);
  const [addresses, setAddresses] = useState<{ municipality: string; street: string }[]>([]);
  const [postalMessage, setPostalMessage] = useState<string | null>(null);
  const last = step === ONBOARDING_STEPS.length - 1;
  const change = (patch: Partial<Draft>) => setProfile((before) => ({ ...before, ...patch }));

  function next() {
    start(async () => {
      const result = await saveStepAction({ step, revision, fields: profile, submit: last });
      if (!result.ok) return setError(result);
      setError(null);
      setRevision(result.data.revision);
      if (last) router.refresh();
      else setStep((value) => value + 1);
    });
  }

  function lookupAddress() {
    start(async () => {
      const result = await findOnboardingAddressAction(profile.postalCode);
      setAddresses(result.ok ? result.data : []);
      setPostalMessage(
        result.ok
          ? result.data.length
            ? null
            : "郵便番号に対応する住所が見つかりません"
          : result.error,
      );
      if (result.ok && result.data.length === 1) change(result.data[0]!);
    });
  }

  function attach(kind: "tax" | "previous", file: File) {
    const form = new FormData();
    form.set("kind", kind);
    form.set("attachment", file);
    start(async () => {
      const result = await attachOnboardingFileAction(form);
      if (!result.ok) return setError(result);
      setError(null);
      setAttachments((before) => (before.includes(kind) ? before : [...before, kind]));
      if (kind === "tax") change({ taxDeclaration: true });
      if (kind === "previous") change({ previousCertified: true });
    });
  }

  function field(
    name: StringKey,
    label: string,
    options: { type?: string; numeric?: boolean; required?: boolean } = {},
  ) {
    return (
      <FormField
        label={label}
        htmlFor={`${id}-${name}`}
        required={options.required}
        error={error?.fieldErrors[name]}
      >
        <Input
          id={`${id}-${name}`}
          value={profile[name]}
          type={options.type ?? "text"}
          inputMode={options.numeric ? "numeric" : undefined}
          className="min-w-0 w-full"
          onChange={(event) => change({ [name]: event.currentTarget.value })}
        />
      </FormField>
    );
  }
  function check(name: FlagKey, label: string) {
    return (
      <Checkbox
        id={`${id}-${name}`}
        label={label}
        checked={profile[name]}
        onChange={(event) => change({ [name]: event.currentTarget.checked })}
      />
    );
  }
  function fileField(kind: "tax" | "previous", label: string) {
    return (
      <FormField
        label={label}
        htmlFor={`${id}-file-${kind}`}
        help={attachments.includes(kind) ? "添付済み" : "画像または PDF · 3 MB 以下"}
      >
        <Input
          id={`${id}-file-${kind}`}
          type="file"
          accept="image/jpeg,image/png,application/pdf"
          className="w-full min-w-0"
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            if (file) attach(kind, file);
          }}
        />
      </FormField>
    );
  }

  return (
    <form
      className="mx-auto flex min-w-0 max-w-xl flex-col gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        next();
      }}
    >
      <div className="flex items-center justify-between gap-2">
        {step > 0 ? (
          <Button
            variant="ghost"
            onClick={() => {
              setStep((value) => value - 1);
              setError(null);
            }}
            disabled={pending}
          >
            前へ
          </Button>
        ) : null}
        <span className="ml-auto text-sm text-muted">入社の入力</span>
      </div>
      <div>
        <p className="text-sm font-bold">
          {step + 1} / {ONBOARDING_STEPS.length} · {ONBOARDING_STEPS[step]}
        </p>
        <progress
          value={step + 1}
          max={ONBOARDING_STEPS.length}
          className="w-full"
          aria-label="入社入力の進み具合"
        />
      </div>
      {initial.feedback && initial.returnStep === step ? (
        <p role="status" className="break-words rounded-lg bg-warn-soft p-3 text-sm">
          差戻しの理由 {initial.feedback}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error.error}
        </p>
      ) : null}

      {step === 0 ? (
        <>
          {field("legalName", "氏名", { required: true })}
          {field("kana", "氏名のフリガナ")}
          {field("birthDate", "生年月日", { type: "date", required: true })}
          {initial.kind === "employee" ? (
            <FormField label="雇用形態" htmlFor={`${id}-employment`}>
              <Select
                id={`${id}-employment`}
                value={profile.employmentType}
                onChange={(event) =>
                  change({ employmentType: event.currentTarget.value as Draft["employmentType"] })
                }
              >
                {Object.entries(EMPLOYMENT_LABELS)
                  .filter(([key]) => key !== "officer")
                  .map(([key, label]) => (
                    <option key={key} value={key}>
                      {label}
                    </option>
                  ))}
              </Select>
            </FormField>
          ) : null}
          {field("postalCode", "郵便番号", { numeric: true, required: true })}
          <Button
            variant="secondary"
            className="self-start"
            disabled={pending}
            onClick={lookupAddress}
          >
            住所を補う
          </Button>
          {postalMessage ? (
            <p role="status" className="text-sm text-muted">
              {postalMessage}
            </p>
          ) : null}
          {addresses.length > 1 ? (
            <div className="flex flex-col items-start gap-2">
              {addresses.map((address) => (
                <Button
                  key={address.municipality + address.street}
                  variant="secondary"
                  onClick={() => {
                    change(address);
                    setAddresses([]);
                  }}
                >
                  {address.municipality}
                  {address.street}
                </Button>
              ))}
            </div>
          ) : null}
          {field("municipality", "都道府県・市区町村", { required: true })}
          {field("street", "町域・番地・建物名", { required: true })}
          {check("januarySame", "1 月 1 日時点も同じ住所")}
          {!profile.januarySame ? (
            <>
              {field("januaryMunicipality", "1 月 1 日の都道府県・市区町村")}
              {field("januaryStreet", "1 月 1 日の町域・番地・建物名")}
            </>
          ) : null}
          {fileField("tax", "扶養控除等申告書")}
          {check("taxDeclaration", "扶養控除等申告書を渡しました")}
        </>
      ) : null}

      {step === 1 ? (
        <>
          {profile.dependents.map((person, index) => (
            <fieldset key={index} className="flex flex-col gap-2 border-b border-border pb-3">
              <legend className="text-sm font-bold">扶養家族 {index + 1}</legend>
              {(["name", "relation", "birthDate"] as const).map((key) => (
                <FormField
                  key={key}
                  label={key === "name" ? "氏名" : key === "relation" ? "続柄" : "生年月日"}
                  htmlFor={`${id}-family-${index}-${key}`}
                >
                  <Input
                    id={`${id}-family-${index}-${key}`}
                    type={key === "birthDate" ? "date" : "text"}
                    value={person[key]}
                    onChange={(event) =>
                      change({
                        dependents: profile.dependents.map((row, at) =>
                          index === at ? { ...row, [key]: event.currentTarget.value } : row,
                        ),
                      })
                    }
                  />
                </FormField>
              ))}
              <Button
                variant="ghost"
                className="self-start"
                onClick={() =>
                  change({ dependents: profile.dependents.filter((_, at) => index !== at) })
                }
              >
                この家族を外す
              </Button>
            </fieldset>
          ))}
          {profile.dependents.length < 15 ? (
            <Button
              variant="secondary"
              className="self-start"
              onClick={() =>
                change({
                  dependents: [...profile.dependents, { name: "", relation: "", birthDate: "" }],
                })
              }
            >
              扶養家族を追加
            </Button>
          ) : null}
          {field("emergencyName", "緊急連絡先の氏名")}
          {field("emergencyPhone", "緊急連絡先の電話番号", { type: "tel" })}
        </>
      ) : null}

      {step === 2 ? (
        <>
          {check("pensionUnknown", "基礎年金番号が分からない")}
          {!profile.pensionUnknown
            ? field("pensionNumber", "基礎年金番号", { numeric: true })
            : null}
          {initial.kind === "employee" ? (
            <>
              {check("employmentUnknown", "雇用保険の番号が分からない")}
              {!profile.employmentUnknown
                ? field("employmentNumber", "雇用保険の被保険者番号", { numeric: true })
                : null}
            </>
          ) : null}
        </>
      ) : null}

      {step === 3 ? (
        <>
          {field("commuteRoute", "通勤経路")}
          {field("commuteAllowance", "通勤手当の月額（円）", { numeric: true })}
          {field("bankName", "銀行名")}
          {field("bankBranch", "支店名")}
          <FormField label="預金の種類" htmlFor={`${id}-type`}>
            <Select
              id={`${id}-type`}
              value={profile.bankType}
              onChange={(event) =>
                change({ bankType: event.currentTarget.value as Draft["bankType"] })
              }
            >
              <option value="ordinary">普通</option>
              <option value="current">当座</option>
            </Select>
          </FormField>
          {field("bankNumber", "口座番号", { numeric: true })}
          {field("bankHolder", "口座名義")}
        </>
      ) : null}

      {step === 4 ? (
        <>
          {check("hasPrevious", "今年、ほかの勤務先から給与を受け取った")}
          {profile.hasPrevious ? (
            <>
              {fileField("previous", "前職の源泉徴収票")}
              {check("previousCertified", "前職の源泉徴収票を渡しました")}
              {field("previousName", "前の勤務先")}
              {field("previousPay", "支払金額（円）", { numeric: true })}
              {field("previousInsurance", "社会保険料等（円）", { numeric: true })}
              {field("previousTax", "源泉徴収税額（円）", { numeric: true })}
            </>
          ) : null}
          <FormField label="住民税の切替" htmlFor={`${id}-resident`}>
            <Select
              id={`${id}-resident`}
              value={profile.residentTransfer}
              onChange={(event) =>
                change({ residentTransfer: event.currentTarget.value as Draft["residentTransfer"] })
              }
            >
              <option value="none">該当なし・分からない</option>
              <option value="continue">前の会社の特別徴収を続ける</option>
              <option value="change">普通徴収から特別徴収へ切り替える</option>
            </Select>
          </FormField>
          {profile.residentTransfer !== "none" ? (
            <>
              {field("residentStart", "特別徴収の開始月", { type: "month" })}
              {field("residentAmount", "通知の月額（円）", { numeric: true })}
            </>
          ) : null}
        </>
      ) : null}

      {last ? (
        <>
          <dl className="grid gap-x-4 gap-y-2 border-y border-border py-3 text-sm sm:grid-cols-[8rem_1fr]">
            <dt>氏名</dt>
            <dd className="break-words">{profile.legalName}</dd>
            <dt>住所</dt>
            <dd className="break-words">
              {profile.municipality}
              {profile.street}
            </dd>
            <dt>振込先</dt>
            <dd className="break-words">
              {profile.bankNumber
                ? `${profile.bankName} ${profile.bankBranch} ••••${profile.bankNumber.slice(-4)}`
                : "未入力"}
            </dd>
          </dl>
          <p className="text-sm text-muted">
            給与・賞与の明細と源泉徴収票を本人の画面に PDF で掲載し、メールで公開をお知らせします。
          </p>
          {check("electronicPayslipConsent", "給与明細等を電子で受け取ることに同意する")}
          <p className="text-sm text-muted">提出した内容は経理が確認します。</p>
        </>
      ) : null}

      <Button type="submit" variant="primary" disabled={pending} className="w-full">
        {last ? "提出する" : "次へ"}
      </Button>
    </form>
  );
}
