"use client";

import { useRouter } from "next/navigation";
import Link from "next/link";
import { preparePhoto } from "@/lib/documents/prepare-photo";
import { formatYen, parseYenInput } from "@niho-finance/ledger";
import { useId, useState, useTransition } from "react";
import {
  declarationInput,
  type DeclarationDraft,
  type YearEndOptions,
} from "@/app/(app)/payroll/_lib/year-end-draft";
import { InfoButton } from "@/components/ui/info-button";
import { Button, buttonClass } from "@/components/ui/button";
import { Checkbox, FormField, Select } from "@/components/ui/form";
import { MoneyInput } from "@/components/ui/money-input";
import {
  saveOwnYearEndAction,
  requestOwnYearEndReturnAction,
  withdrawOwnYearEndAction,
  uploadYearEndFileAction,
  yearEndInsuranceEstimateAction,
} from "./actions";

const STEPS = [
  "本人と家族",
  "配偶者",
  "扶養する家族",
  "所得と前の勤務先",
  "生命保険料・地震保険料",
  "住宅ローンとその他の控除",
  "確認と提出",
];
const INSURANCE = [
  ["newGeneral", "一般の生命保険料（新）"],
  ["oldGeneral", "一般の生命保険料（旧）"],
  ["medical", "介護医療保険料"],
  ["newPension", "個人年金保険料（新）"],
  ["oldPension", "個人年金保険料（旧）"],
  ["earthquake", "地震保険料"],
  ["oldLongTerm", "旧長期損害保険料"],
] as const;
const FILES: Record<string, string> = {
  life: "生命保険料",
  earthquake: "地震保険料",
  social: "社会保険料",
  mutual: "小規模企業共済等掛金",
  housing: "住宅ローン",
  previous: "前職の源泉徴収票",
};

export function YearEndWizard({
  id,
  year,
  revision,
  step,
  returnStep,
  reason,
  inherited,
  askPrevious,
  initial,
  initialFiles,
  options,
  readOnly = false,
  accepted = false,
  returnRequested = false,
  canRequestReturn = false,
}: {
  id: string;
  year: number;
  revision: number;
  step: number;
  returnStep: number | null;
  reason: string | null;
  inherited: boolean;
  askPrevious: boolean;
  initial: DeclarationDraft;
  initialFiles: { id: string; category: string }[];
  options: YearEndOptions;
  readOnly?: boolean;
  accepted?: boolean;
  returnRequested?: boolean;
  canRequestReturn?: boolean;
}) {
  const router = useRouter();
  const fieldId = useId();
  const [position, setPosition] = useState(step);
  const [version, setVersion] = useState(revision);
  const [draft, setDraft] = useState(initial);
  const [files, setFiles] = useState(initialFiles);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const [changed, setChanged] = useState<boolean | null>(null);
  const [done, setDone] = useState(false);
  const [estimate, setEstimate] = useState<string | null>(null);
  const [ocrField, selectOcrField] = useState<string>("newGeneral");
  const [allowOCR, setAllowOCR] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [returnPending, setReturnPending] = useState(returnRequested);

  function save(value: DeclarationDraft, requested = position, back = false, submit = false) {
    start(async () => {
      const result = await saveOwnYearEndAction({
        id,
        revision: version,
        step: requested,
        back,
        submit,
        declaration: declarationInput(value),
      });
      setError(result.ok ? null : result.error);
      if (!result.ok) return;
      setVersion(result.data.revision);
      setPosition(result.data.step);
      if (result.data.status === "submitted") {
        setDone(true);
        router.refresh();
      }
    });
  }
  function numberField(
    name: string,
    title: string,
    amount: string,
    change: (value: string) => void,
  ) {
    const id = `${fieldId}-${name}`;
    return (
      <FormField label={`${title}（円）`} htmlFor={id} key={name}>
        <MoneyInput id={id} value={amount} className="w-full" onValueChange={change} />
      </FormField>
    );
  }
  function select(
    name: string,
    title: string,
    value: string,
    values: { value: string; label: string }[],
    change: (value: string) => void,
  ) {
    const id = `${fieldId}-${name}`;
    return (
      <FormField label={title} htmlFor={id}>
        <Select id={id} value={value} onChange={(event) => change(event.currentTarget.value)}>
          {values.map(({ value, label }) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </Select>
      </FormField>
    );
  }
  function attach(category: string, file: File) {
    const form = new FormData();
    form.set("id", id);
    form.set("file", file);
    form.set("category", category);
    if (allowOCR && position === 4) {
      form.set("read", "yes");
      form.set("readField", ocrField);
    }
    start(async () => {
      form.set("file", await preparePhoto(file));
      const result = await uploadYearEndFileAction(form);
      setError(result.ok ? null : result.error);
      if (!result.ok) return;
      setFiles((existing) => [...existing, result.data]);
      const picked = INSURANCE.find(([name]) => name === result.data.field)?.[0];
      if (result.data.yen !== null && picked) {
        const amount = result.data.yen.toString();
        setDraft((draft) => ({ ...draft, insurance: { ...draft.insurance, [picked]: amount } }));
        setNotice("証明書の金額を読み取り済み · 原本と照合");
      } else if (allowOCR && position === 4) {
        setNotice("証明書を添付済み · 申告額は未入力");
      } else setNotice("証明書を添付済み");
    });
  }
  function fileControl(category: string, camera: boolean) {
    const id = `${fieldId}-${category}-${camera ? "camera" : "file"}`;
    return (
      <label
        key={id}
        className={buttonClass({ size: "sm", className: "cursor-pointer focus-within:outline" })}
        htmlFor={id}
      >
        {camera ? "撮影する" : `${FILES[category]}の資料を添付`}
        <input
          className="sr-only"
          id={id}
          type="file"
          accept={camera ? "image/jpeg,image/png" : "image/jpeg,image/png,application/pdf"}
          capture={camera ? "environment" : undefined}
          disabled={pending}
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            if (file) attach(category, file);
          }}
        />
      </label>
    );
  }
  function estimateInsurance() {
    start(async () => {
      const insurance = Object.fromEntries(
        INSURANCE.map(([key]) => [key, (parseYenInput(draft.insurance[key]) ?? 0n).toString()]),
      );
      const result = await yearEndInsuranceEstimateAction(
        id,
        {
          ...insurance,
          under23Dependent:
            draft.dependents.some(
              (row) => row.category === "specific" || row.category === "minor" || row.under23,
            ) || draft.insurance.under23Dependent,
        },
        year,
      );
      setError(result.ok ? null : result.error);
      if (result.ok) setEstimate(result.data);
    });
  }

  if (done) return <p role="status">提出済み · 経理の確認待ち</p>;
  const certificateCategory =
    ocrField === "earthquake" || ocrField === "oldLongTerm" ? "earthquake" : "life";

  return (
    <div className="space-y-4">
      {readOnly ? (
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <p>{accepted ? "経理 確認済み" : "提出済み · 経理の確認待ち"}</p>
          {accepted ? (
            returnPending ? (
              <p role="status" className="font-medium text-muted">
                差戻しを依頼済み · 経理の確認待ち
              </p>
            ) : canRequestReturn ? (
              <Button
                size="sm"
                disabled={pending}
                onClick={() =>
                  start(async () => {
                    const result = await requestOwnYearEndReturnAction(id, version);
                    if (!result.ok) setError(result.error);
                    else {
                      setReturnPending(true);
                      router.refresh();
                    }
                  })
                }
              >
                経理に差戻しを頼む
              </Button>
            ) : (
              <p className="text-muted">年末調整の確定後は変更できません。経理に相談してください</p>
            )
          ) : (
            <Button
              size="sm"
              disabled={pending}
              onClick={() =>
                start(async () => {
                  const result = await withdrawOwnYearEndAction(id, revision);
                  if (result.ok) router.refresh();
                  else setError(result.error);
                })
              }
            >
              取り下げて直す
            </Button>
          )}
        </div>
      ) : null}
      <div className="space-y-2">
        <h2 className="font-bold">
          {position + 1} / {STEPS.length} · {STEPS[position]}
          {!readOnly ? (
            <InfoButton label="年末調整">
              {inherited
                ? "昨年の入力や登録情報を引き継いでいます。変わった項目を直してください。"
                : null}
              次へ進むと、そのページまでの入力が保存されます。
            </InfoButton>
          ) : null}
        </h2>
        <progress
          className="block h-2 w-full accent-primary"
          value={position + 1}
          max={STEPS.length}
          aria-label="入力の進み具合"
        />
      </div>
      {reason && returnStep === position ? (
        <p role="status" className="rounded-lg bg-warn-soft p-3 text-sm">
          {reason}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="break-words text-sm text-danger">
          {error}
        </p>
      ) : null}
      <fieldset disabled={readOnly} className="grid min-w-0 gap-3">
        {position === 0 ? (
          <>
            {inherited ? (
              <>
                <p className="text-sm">
                  記録から配偶者 {draft.hasSpouse ? "あり" : "なし"}・扶養する家族 引継ぎ済み{" "}
                  {draft.dependents.length} 人
                </p>
                <p className="text-sm font-bold">去年や登録時から変わりはありますか</p>
                <div className="flex gap-2">
                  <Button
                    variant={changed === false ? "primary" : "secondary"}
                    onClick={() => setChanged(false)}
                  >
                    いいえ
                  </Button>
                  <Button
                    variant={changed === true ? "primary" : "secondary"}
                    onClick={() => setChanged(true)}
                  >
                    はい
                  </Button>
                </div>
              </>
            ) : null}
            {select(
              "self",
              "本人の障害の区分",
              draft.self.disability,
              options.selfDisabilities,
              (disability) => setDraft({ ...draft, self: { ...draft.self, disability } }),
            )}
            {select(
              "widow",
              "寡婦・ひとり親",
              draft.self.widowStatus,
              options.widowStatuses,
              (widowStatus) => setDraft({ ...draft, self: { ...draft.self, widowStatus } }),
            )}
            <Checkbox
              id={`${fieldId}-student`}
              label="勤労学生に該当する"
              checked={draft.self.workingStudent}
              onChange={(event) =>
                setDraft({
                  ...draft,
                  self: { ...draft.self, workingStudent: event.currentTarget.checked },
                })
              }
            />
          </>
        ) : null}
        {position === 1 ? (
          <>
            <Checkbox
              id={`${fieldId}-spouse`}
              label="配偶者を申告する"
              checked={draft.hasSpouse}
              onChange={(event) => setDraft({ ...draft, hasSpouse: event.currentTarget.checked })}
            />
            {draft.hasSpouse ? (
              <>
                {numberField(
                  "spouse-income",
                  "配偶者の合計所得の見込み",
                  draft.spouse.totalIncome,
                  (totalIncome) => setDraft({ ...draft, spouse: { ...draft.spouse, totalIncome } }),
                )}
                <Checkbox
                  id={`${fieldId}-elderly`}
                  label="老人控除対象配偶者に該当する"
                  checked={draft.spouse.elderly}
                  onChange={(event) =>
                    setDraft({
                      ...draft,
                      spouse: { ...draft.spouse, elderly: event.currentTarget.checked },
                    })
                  }
                />
                {select(
                  "spouse-disability",
                  "配偶者の障害の区分",
                  draft.spouse.disability,
                  options.disabilities,
                  (disability) => setDraft({ ...draft, spouse: { ...draft.spouse, disability } }),
                )}
              </>
            ) : null}
          </>
        ) : null}
        {position === 2 ? (
          <>
            {draft.dependents.map((row, index) => {
              function replace(next: typeof row) {
                setDraft({
                  ...draft,
                  dependents: draft.dependents.map((value, i) => (i === index ? next : value)),
                });
              }
              return (
                <fieldset key={index} className="space-y-2 rounded-card border border-border p-3">
                  <legend className="text-sm font-bold">扶養する家族 {index + 1} 人目</legend>
                  {select(
                    `family-${index}`,
                    "扶養の区分",
                    row.category,
                    options.categories,
                    (category) => replace({ ...row, category }),
                  )}
                  {select(
                    `disability-${index}`,
                    "障害の区分",
                    row.disability,
                    options.disabilities,
                    (disability) => replace({ ...row, disability }),
                  )}
                  {row.category === "general" ? (
                    <Checkbox
                      id={`${fieldId}-under-${index}`}
                      label="23 歳未満"
                      checked={row.under23}
                      onChange={(event) =>
                        replace({ ...row, under23: event.currentTarget.checked })
                      }
                    />
                  ) : null}
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() =>
                      setDraft({
                        ...draft,
                        dependents: draft.dependents.filter((_, i) => i !== index),
                      })
                    }
                  >
                    この人を外す
                  </Button>
                </fieldset>
              );
            })}
            <Button
              className="w-fit"
              size="sm"
              onClick={() =>
                setDraft({
                  ...draft,
                  dependents: [
                    ...draft.dependents,
                    { category: "general", disability: "none", under23: false },
                  ],
                })
              }
            >
              扶養する家族を追加
            </Button>
            {draft.specificRelatives.map((row, index) => (
              <div key={index}>
                {numberField(
                  `relative-${index}`,
                  `特定親族 ${index + 1} 人目の合計所得の見込み`,
                  row.totalIncome,
                  (totalIncome) =>
                    setDraft({
                      ...draft,
                      specificRelatives: draft.specificRelatives.map((value, i) =>
                        i === index ? { totalIncome } : value,
                      ),
                    }),
                )}
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() =>
                    setDraft({
                      ...draft,
                      specificRelatives: draft.specificRelatives.filter((_, i) => i !== index),
                    })
                  }
                >
                  この人を外す
                </Button>
              </div>
            ))}
            <Button
              className="w-fit"
              size="sm"
              onClick={() =>
                setDraft({
                  ...draft,
                  specificRelatives: [...draft.specificRelatives, { totalIncome: "" }],
                })
              }
            >
              特定親族を追加
            </Button>
          </>
        ) : null}
        {position === 3 ? (
          <>
            {numberField("income", "給与以外の所得の見込み", draft.otherIncome, (otherIncome) =>
              setDraft({ ...draft, otherIncome }),
            )}
            {askPrevious ? (
              <>
                <Checkbox
                  id={`${fieldId}-previous`}
                  label="今年の前の勤務先の給与がある"
                  checked={draft.hasPreviousEmployer}
                  onChange={(event) =>
                    setDraft({ ...draft, hasPreviousEmployer: event.currentTarget.checked })
                  }
                />
                {draft.hasPreviousEmployer ? (
                  <>
                    {(["paid", "socialInsurance", "withheld"] as const).map((key, index) =>
                      numberField(
                        key,
                        ["支払金額", "社会保険料", "源泉徴収税額"][index]!,
                        draft.previousEmployer[key],
                        (value) =>
                          setDraft({
                            ...draft,
                            previousEmployer: { ...draft.previousEmployer, [key]: value },
                          }),
                      ),
                    )}
                    <div className="flex flex-wrap gap-2">
                      {fileControl("previous", true)}
                      {fileControl("previous", false)}
                    </div>
                  </>
                ) : null}
              </>
            ) : draft.hasPreviousEmployer ? (
              <p className="text-sm">前職の金額 · 入社時の登録から引継ぎ済み</p>
            ) : null}
          </>
        ) : null}
        {position === 4 ? (
          <>
            {select(
              "ocr-class",
              "撮影する証明書の種類",
              ocrField,
              INSURANCE.map(([value, label]) => ({ value, label })),
              selectOcrField,
            )}
            <Checkbox
              id={`${fieldId}-ocr`}
              label="証明書画像を読取サービス（Anthropic）に送って申告額を読み取る"
              checked={allowOCR}
              onChange={(event) => setAllowOCR(event.currentTarget.checked)}
            />
            <div className="flex flex-wrap gap-2">
              {fileControl(certificateCategory, true)}
              {fileControl(certificateCategory, false)}
            </div>
            {INSURANCE.map(([key, label]) =>
              numberField(key, label, draft.insurance[key], (value) => {
                setDraft({ ...draft, insurance: { ...draft.insurance, [key]: value } });
                setEstimate(null);
              }),
            )}
            <Button size="sm" disabled={pending} className="w-fit" onClick={estimateInsurance}>
              控除の見込みを確認
            </Button>
            {estimate !== null ? (
              <p className="text-sm font-bold">控除の見込み {formatYen(BigInt(estimate))} 円</p>
            ) : null}
          </>
        ) : null}
        {position === 5 ? (
          <>
            {numberField(
              "housing",
              "住宅ローン控除額",
              draft.housingLoanCredit,
              (housingLoanCredit) => setDraft({ ...draft, housingLoanCredit }),
            )}
            <div className="flex flex-wrap gap-2">
              {fileControl("housing", true)}
              {fileControl("housing", false)}
            </div>
            {numberField(
              "social",
              "申告する社会保険料",
              draft.insurance.socialInsurance,
              (socialInsurance) =>
                setDraft({ ...draft, insurance: { ...draft.insurance, socialInsurance } }),
            )}
            <div>{fileControl("social", false)}</div>
            {numberField(
              "mutual",
              "小規模企業共済等掛金",
              draft.insurance.smallBusinessMutualAid,
              (smallBusinessMutualAid) =>
                setDraft({ ...draft, insurance: { ...draft.insurance, smallBusinessMutualAid } }),
            )}
            <div>{fileControl("mutual", false)}</div>
            <Checkbox
              id={`${fieldId}-adjustment`}
              label="所得金額調整控除の申告がある"
              checked={draft.incomeAdjustment}
              onChange={(event) =>
                setDraft({ ...draft, incomeAdjustment: event.currentTarget.checked })
              }
            />
          </>
        ) : null}
        {position === 6 ? (
          <div className="space-y-2 text-sm">
            <p>
              配偶者 {draft.hasSpouse ? "あり" : "なし"} · 扶養する家族 {draft.dependents.length} 人
            </p>
            <p>
              給与以外の所得 {draft.otherIncome || "0"} 円 · 住宅ローン控除{" "}
              {draft.housingLoanCredit || "0"} 円
            </p>
            <p>証明書 {files.length} 件</p>
          </div>
        ) : null}
      </fieldset>
      {notice && position >= 3 && position < 6 ? (
        <p role="status" className="text-sm">
          {notice}
        </p>
      ) : null}
      {readOnly && files.length > 0 ? (
        <ul className="space-y-1 text-sm">
          {files.map(({ id: fileId, category }) => (
            <li key={fileId}>
              <Link className="underline" href={`/me/year-end/${year}/files/${fileId}`}>
                {FILES[category] ?? "証明書"}を開く
              </Link>
            </li>
          ))}
        </ul>
      ) : null}
      {!readOnly && files.length > 0 && position >= 3 ? (
        <p className="text-sm text-muted">
          添付済み · {files.map(({ category }) => FILES[category]).join("、")}
        </p>
      ) : null}
      <div className="flex items-center gap-3">
        {position > 0 ? (
          <Button
            variant="secondary"
            size="sm"
            disabled={pending}
            onClick={() =>
              readOnly
                ? setPosition(position - 1)
                : save(draft, inherited && changed !== true && position === 3 ? 1 : position, true)
            }
          >
            戻る
          </Button>
        ) : null}
        <Button
          className="ml-auto"
          variant="primary"
          disabled={
            pending || (readOnly ? position >= 6 : position === 0 && inherited && changed === null)
          }
          onClick={() =>
            readOnly
              ? setPosition(position + 1)
              : save(
                  draft,
                  position === 0 && inherited && changed === false ? 2 : position,
                  false,
                  position === 6,
                )
          }
        >
          {position === 6 && !readOnly ? "申告を出す" : "次へ"}
        </Button>
      </div>
    </div>
  );
}
