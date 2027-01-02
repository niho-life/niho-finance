"use client";

import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { InfoButton } from "@/components/ui/info-button";
import {
  displayDate,
  formatYenInput,
  isCalendarDate,
  parseYenInput,
  type CalendarDate,
} from "@niho-finance/ledger";
import { useRouter } from "next/navigation";
import { PageHeader } from "@/components/ui/page-header";
import { Section } from "../_components/section";
import { leaveFilingSlots, SHORT_TIME_LABELS } from "@niho-finance/payroll";
import { useEffect, useId, useState, useTransition, type FormEvent, type ReactNode } from "react";
import { Button, ButtonLink } from "@/components/ui/button";
import { describedBy, FormField, Input, Select } from "@/components/ui/form";
import { WageFields } from "./wage-fields";
import { payTypeDefaults, wageDefaults, wageInput, type WageFieldsValue } from "./wage-values";
import { MoneyInput } from "@/components/ui/money-input";
import { Sheet } from "@/components/ui/sheet";
import { useToast } from "@/components/ui/toast";
import { formLevelErrors, type ActionError } from "@/lib/action-types";
import {
  saveEmployeeAction,
  setEmployeeActiveAction,
  standardRemunerationAction,
} from "../actions";
import { TAX_COLUMN_LABELS, WORKER_KIND_LABELS } from "../_lib/labels";
import { amountKey } from "../_lib/preview-key";

type WorkerKind = keyof typeof WORKER_KIND_LABELS;
type TaxColumn = keyof typeof TAX_COLUMN_LABELS;
export type LinkableUser = { id: string; label: string };

/** An employee as the page passes it: amounts as the text the fields show (bigint stays on the server). */
export interface EmployeeRow extends WageFieldsValue {
  id: string;
  name: string;
  kind: WorkerKind;
  birthDate: string;
  hiredOn: CalendarDate | "";
  socialInsured: boolean;
  /** "" when not insured. */
  insuredFrom: string;
  /** "" when not insured. */
  healthSmr: string;
  pensionSmr: string;
  employmentInsured: boolean;
  taxColumn: TaxColumn;
  dependents: number;
  residentTax: string;
  isActive: boolean;
  /** 退職日; "" = 在職. */
  leftOn: CalendarDate | "";
}

/** 「報酬月額から求める」: usable when this month's kenpo and pension tables are registered. */
export type GradeTool = { available: true; basis: string } | { available: false; reason: string };

interface Draft extends WageFieldsValue {
  name: string;
  kind: WorkerKind;
  birthDate: string;
  hiredOn: string;
  socialInsured: boolean;
  insuredFrom: string;
  healthSmr: string;
  pensionSmr: string;
  employmentInsured: boolean;
  taxColumn: TaxColumn;
  dependents: string;
  residentTax: string;
  leftOn: string;
}

/** What saving reported: the warnings and the 退職 deadlines it put on the calendar. */
interface SavedNotice {
  id: string;
  name: string;
  warnings: string[];
  filings: { title: string; dueDate: string; state: string }[];
  /** The 退職日 was cleared: the deadlines already made stay. */
  leftOnCleared: boolean;
}

/** The fields the sheet draws (in the order of 22-payroll §5.1); other errors go above it. */
const FIELDS = new Set([
  "name",
  "linkedUserId",
  "kind",
  "birthDate",
  "hiredOn",
  "payType",
  "unitPay",
  "dailyWorkMinutes",
  "commuteDaily",
  "basePay",
  "commuteAllowance",
  "commuteMethod",
  "commuteFare",
  "commuteKm",
  "commuteParking",
  "commuteToll",
  "socialInsured",
  "shortTime",
  "insuredFrom",
  "healthSmr",
  "pensionSmr",
  "employmentInsured",
  "taxColumn",
  "dependents",
  "residentTax",
  "leftOn",
]);

function draftOf(employee: EmployeeRow | null, firstPerson: boolean): Draft {
  if (employee) {
    return {
      name: employee.name,
      kind: employee.kind,
      birthDate: employee.birthDate,
      hiredOn: employee.hiredOn,
      shortTime: employee.shortTime,
      commuteMethod: employee.commuteMethod,
      commuteFare: employee.commuteFare,
      commuteKm: employee.commuteKm,
      commuteParking: employee.commuteParking,
      commuteToll: employee.commuteToll,
      payType: employee.payType,
      unitPay: employee.unitPay,
      dailyWorkMinutes: employee.dailyWorkMinutes,
      commuteDaily: employee.commuteDaily,
      basePay: employee.basePay,
      commuteAllowance: employee.commuteAllowance,
      socialInsured: employee.socialInsured,
      insuredFrom: employee.insuredFrom,
      healthSmr: employee.healthSmr,
      pensionSmr: employee.pensionSmr,
      employmentInsured: employee.employmentInsured,
      taxColumn: employee.taxColumn,
      dependents: employee.birthDate ? String(employee.dependents) : "",
      residentTax: employee.residentTax,
      leftOn: employee.leftOn,
    };
  }
  // The first person of a one-person company is usually the officer.
  const kind: WorkerKind = firstPerson ? "officer" : "employee";
  return {
    name: "",
    kind,
    birthDate: "",
    hiredOn: "",
    ...wageDefaults(),
    basePay: "",
    commuteAllowance: "",
    socialInsured: true,
    insuredFrom: "",
    healthSmr: "",
    pensionSmr: "",
    employmentInsured: kind === "employee",
    taxColumn: "kou",
    dependents: "",
    residentTax: "",
    leftOn: "",
  };
}

/** What the server receives: hidden fields are sent empty (役員 → 雇用保険なし). */
function valuesOf(draft: Draft) {
  return {
    ...draft,
    ...wageInput(draft),
    employmentInsured: draft.kind === "officer" ? false : draft.employmentInsured,
    insuredFrom: draft.socialInsured ? draft.insuredFrom : "",
    healthSmr: draft.socialInsured ? draft.healthSmr : "",
    pensionSmr: draft.socialInsured ? draft.pensionSmr : "",
  };
}

/** 課税支給 + 通勤手当 (the default 報酬月額). */
function remunerationOf(draft: Draft): string {
  if (draft.payType !== "monthly") return "";
  const total =
    (parseYenInput(draft.basePay) ?? 0n) + (parseYenInput(draft.commuteAllowance) ?? 0n);
  return formatYenInput(total);
}

export function EmployeeSheet({
  retirement = false,
  employee,
  firstPerson,
  gradeTool,
  linkableUsers,
  onSaved,
  onClose,
}: {
  /** `null`: a new employee. */
  employee: EmployeeRow | null;
  firstPerson: boolean;
  retirement?: boolean;
  gradeTool: GradeTool;
  linkableUsers: LinkableUser[] | null;
  onSaved: (notice: SavedNotice) => void;
  onClose: () => void;
}) {
  const id = useId();
  const toast = useToast();
  const router = useRouter();
  const [linkedUserId, setLinkedUserId] = useState("");
  const [standardMonth, setStandardMonth] = useState(() =>
    new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" }).slice(0, 7),
  );
  const [draft, setDraft] = useState<Draft>(() => draftOf(employee, firstPerson));
  /** `null`: follows 課税支給 + 通勤手当. */
  const [remuneration, setRemuneration] = useState<string | null>(null);
  const [grade, setGrade] = useState<{ text: string } | { error: string } | null>(null);
  const [error, setError] = useState<ActionError | null>(null);
  const [confirmDisable, setConfirmDisable] = useState(false);
  const [recordRetirement, setRecordRetirement] = useState(retirement);
  const [toggleError, setToggleError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [grading, startGrade] = useTransition();
  const [toggling, startToggle] = useTransition();

  const change = (patch: Partial<Draft>) => setDraft({ ...draft, ...patch });
  const fieldError = (field: string) => error?.fieldErrors[field];
  const alerts = formLevelErrors(error, (field) => FIELDS.has(field));
  const remunerationText = remuneration ?? remunerationOf(draft);
  const officer = draft.kind === "officer";

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || toggling) return;
    startTransition(async () => {
      const result = await saveEmployeeAction(employee?.id ?? null, {
        ...valuesOf(draft),
        standardRemunerationMonth: standardMonth,
        ...(!employee && linkedUserId ? { linkedUserId } : {}),
      });
      if (!result.ok) {
        setError(result);
        return;
      }
      toast(
        employee
          ? `「${result.data.name}」を保存しました`
          : `「${result.data.name}」を追加しました`,
      );
      const saved = {
        id: result.data.id,
        name: result.data.name,
        warnings: result.data.warnings,
        filings: result.data.leaveFilings,
        leftOnCleared: employee !== null && employee.leftOn !== "" && draft.leftOn === "",
      };
      if (!employee) {
        addedNotice = hasNotice(saved) ? saved : null;
        router.push(`/payroll/employees/${saved.id}`);
      }
      onSaved(saved);
    });
  }

  function findGrades() {
    if (grading) return;
    startGrade(async () => {
      const result = await standardRemunerationAction(remunerationText);
      if (!result.ok) {
        setGrade({ error: result.error });
        return;
      }
      const { health, pension, basis } = result.data;
      setDraft((current) => ({ ...current, healthSmr: health.smr, pensionSmr: pension.smr }));
      setGrade({
        text: `健康保険 ${health.grade} 級・厚生年金 ${pension.grade} 級を入れました（${basis}）`,
      });
    });
  }

  function toggleActive() {
    if (!employee || toggling || pending) return;
    startToggle(async () => {
      const result = await setEmployeeActiveAction(employee.id, !employee.isActive);
      if (!result.ok) {
        setToggleError(result.error);
        return;
      }
      toast(
        employee.isActive
          ? `「${employee.name}」を無効にしました`
          : `「${employee.name}」を有効にしました`,
      );
      onClose();
    });
  }

  const deadlines = isCalendarDate(draft.leftOn)
    ? leaveFilingSlots({
        employeeId: employee?.id ?? "new",
        name: draft.name,
        leftOn: draft.leftOn,
        socialInsured: draft.socialInsured,
        employmentInsured: !officer && draft.employmentInsured,
        residentTax: parseYenInput(draft.residentTax) ?? 0n,
      })
    : [];

  const formId = `${id}-form`;
  const field = (name: string) => `${id}-${name}`;

  return (
    <Sheet
      open
      onClose={() => {
        if (!pending && !toggling) onClose();
      }}
      title={employee ? employee.name : "従業員を追加"}
      description={
        employee
          ? `${WORKER_KIND_LABELS[employee.kind]}${employee.isActive ? "" : " · 無効"}`
          : undefined
      }
      footer={
        <>
          {employee?.birthDate ? (
            <Button
              variant="ghost"
              className="mr-auto min-h-11"
              onClick={() => {
                if (pending || toggling) return;
                if (employee.isActive && !employee.leftOn) setConfirmDisable(true);
                else toggleActive();
              }}
              aria-disabled={toggling || pending}
            >
              {toggling ? "処理中…" : employee.isActive ? "無効にする" : "有効にする"}
            </Button>
          ) : null}
          <Button
            className="min-h-11"
            variant="ghost"
            onClick={() => {
              if (!pending && !toggling) onClose();
            }}
          >
            キャンセル
          </Button>
          <Button
            className="min-h-11"
            type="submit"
            form={formId}
            variant="primary"
            aria-disabled={pending || toggling}
          >
            {pending ? "保存中…" : employee ? "保存" : "追加"}
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={submit} className="flex flex-col gap-4" noValidate>
        {alerts.length > 0 ? (
          <div role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-[13px] text-danger">
            {alerts.map((message) => (
              <p key={message}>{message}</p>
            ))}
          </div>
        ) : null}
        <FormField label="名前" htmlFor={field("name")} required error={fieldError("name")}>
          <Input
            id={field("name")}
            value={draft.name}
            maxLength={100}
            autoComplete="off"
            onChange={(event) => change({ name: event.currentTarget.value })}
            {...describedBy(field("name"), { error: fieldError("name") })}
          />
        </FormField>
        {!employee && linkableUsers ? (
          <FormField
            label="この人の利用者"
            htmlFor={field("linked-user")}
            error={fieldError("linkedUserId")}
          >
            <Select
              id={field("linked-user")}
              value={linkedUserId}
              onChange={(event) => setLinkedUserId(event.currentTarget.value)}
              {...describedBy(field("linked-user"), { error: fieldError("linkedUserId") })}
            >
              <option value="">紐づけない</option>
              {linkableUsers.map((user) => (
                <option key={user.id} value={user.id}>
                  {user.label}
                </option>
              ))}
            </Select>
          </FormField>
        ) : null}
        <FormField label="区分" htmlFor={field("kind")} error={fieldError("kind")}>
          <Select
            id={field("kind")}
            value={draft.kind}
            onChange={(event) => {
              const kind = event.currentTarget.value as WorkerKind;
              change({
                kind,
                employmentInsured: kind !== "officer",
                ...(kind === "officer" && draft.payType !== "monthly"
                  ? { ...payTypeDefaults(), basePay: "", commuteAllowance: "" }
                  : {}),
              });
            }}
            {...describedBy(field("kind"), { error: fieldError("kind") })}
          >
            <option value="officer">{WORKER_KIND_LABELS.officer}</option>
            <option value="employee">{WORKER_KIND_LABELS.employee}</option>
          </Select>
        </FormField>
        <FormField
          label="生年月日"
          htmlFor={field("birth")}
          required
          error={fieldError("birthDate")}
        >
          <Input
            id={field("birth")}
            type="date"
            value={draft.birthDate}
            onChange={(event) => change({ birthDate: event.currentTarget.value })}
            {...describedBy(field("birth"), { error: fieldError("birthDate") })}
          />
        </FormField>
        <div className="grid gap-3 sm:grid-cols-2">
          <FormField
            label={draft.kind === "officer" ? "就任日" : "入社日"}
            htmlFor={field("hired")}
            error={fieldError("hiredOn")}
          >
            <Input
              id={field("hired")}
              type="date"
              value={draft.hiredOn}
              onChange={(event) => change({ hiredOn: event.currentTarget.value })}
              {...describedBy(field("hired"), { error: fieldError("hiredOn") })}
            />
          </FormField>
          <WageFields value={draft} change={change} officer={officer} error={fieldError} />
        </div>

        <FormField
          label="社会保険（健康保険・厚生年金）"
          htmlFor={field("social")}
          error={fieldError("socialInsured")}
        >
          <Select
            id={field("social")}
            value={draft.socialInsured ? "true" : "false"}
            onChange={(event) => change({ socialInsured: event.currentTarget.value === "true" })}
          >
            <option value="true">あり</option>
            <option value="false">なし</option>
          </Select>
        </FormField>
        {draft.socialInsured ? (
          <>
            <FormField
              label="資格取得日"
              htmlFor={field("insured-from")}
              required
              error={fieldError("insuredFrom")}
            >
              <Input
                id={field("insured-from")}
                type="date"
                value={draft.insuredFrom}
                onChange={(event) => change({ insuredFrom: event.currentTarget.value })}
                {...describedBy(field("insured-from"), { error: fieldError("insuredFrom") })}
              />
            </FormField>
            <FormField
              label="短時間の区分"
              htmlFor={field("short-time")}
              error={fieldError("shortTime")}
            >
              <Select
                id={field("short-time")}
                value={draft.shortTime}
                onChange={(event) =>
                  change({ shortTime: event.currentTarget.value as Draft["shortTime"] })
                }
              >
                {Object.entries(SHORT_TIME_LABELS).map(([key, label]) => (
                  <option key={key} value={key}>
                    {label}
                  </option>
                ))}
              </Select>
            </FormField>
            <fieldset className="flex flex-col gap-3 rounded-lg border border-border p-3">
              <legend className="px-1 text-[12px] font-bold text-muted">標準報酬月額</legend>
              <div className="flex flex-wrap items-end gap-2">
                <FormField
                  label="報酬月額（円）"
                  htmlFor={field("remuneration")}
                  className="min-w-28 flex-1"
                  error={grade && "error" in grade ? grade.error : undefined}
                >
                  <MoneyInput
                    id={field("remuneration")}
                    value={remunerationText}
                    disabled={!gradeTool.available}
                    onValueChange={(text) => {
                      // The default reformatted on blur keeps following 課税支給 + 通勤手当.
                      const same = amountKey(text) === amountKey(remunerationOf(draft));
                      setRemuneration(same ? null : text);
                      setGrade(null);
                    }}
                  />
                </FormField>
                <Button
                  onClick={findGrades}
                  disabled={!gradeTool.available}
                  aria-disabled={grading}
                  aria-describedby={field("grade-help")}
                >
                  {grading ? "計算中…" : "報酬月額から求める"}
                </Button>
              </div>
              <p id={field("grade-help")} className="text-[12px] text-muted">
                {gradeTool.available
                  ? grade && "text" in grade
                    ? grade.text
                    : `等級表 · ${gradeTool.basis}`
                  : gradeTool.reason}
              </p>
              <FormField label="何月分から" htmlFor={field("standard-month")}>
                <Input
                  id={field("standard-month")}
                  type="month"
                  value={standardMonth}
                  onChange={(event) => setStandardMonth(event.currentTarget.value)}
                />
              </FormField>
              <div className="grid gap-3 sm:grid-cols-2">
                <FormField
                  label="健康保険（円）"
                  htmlFor={field("health")}
                  required
                  error={fieldError("healthSmr")}
                >
                  <MoneyInput
                    id={field("health")}
                    value={draft.healthSmr}
                    onValueChange={(healthSmr) => change({ healthSmr })}
                    {...describedBy(field("health"), { error: fieldError("healthSmr") })}
                  />
                </FormField>
                <FormField
                  label="厚生年金（円）"
                  htmlFor={field("pension")}
                  required
                  error={fieldError("pensionSmr")}
                >
                  <MoneyInput
                    id={field("pension")}
                    value={draft.pensionSmr}
                    onValueChange={(pensionSmr) => change({ pensionSmr })}
                    {...describedBy(field("pension"), { error: fieldError("pensionSmr") })}
                  />
                </FormField>
              </div>
            </fieldset>
          </>
        ) : null}
        {officer ? null : (
          <FormField
            label="雇用保険"
            htmlFor={field("employment")}
            error={fieldError("employmentInsured")}
          >
            <Select
              id={field("employment")}
              value={draft.employmentInsured ? "true" : "false"}
              onChange={(event) =>
                change({ employmentInsured: event.currentTarget.value === "true" })
              }
            >
              <option value="true">あり</option>
              <option value="false">なし</option>
            </Select>
          </FormField>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <FormField
            label="源泉徴収の区分"
            info={
              <InfoButton label="源泉徴収の区分">
                扶養控除等申告書をこの勤務先に出している人は甲欄を選びます。
              </InfoButton>
            }
            htmlFor={field("column")}
            error={fieldError("taxColumn")}
          >
            <Select
              id={field("column")}
              value={draft.taxColumn}
              onChange={(event) => change({ taxColumn: event.currentTarget.value as TaxColumn })}
              {...describedBy(field("column"), { error: fieldError("taxColumn") })}
            >
              <option value="kou">{TAX_COLUMN_LABELS.kou}</option>
              <option value="otsu">{TAX_COLUMN_LABELS.otsu}</option>
            </Select>
          </FormField>
          <FormField
            label="扶養親族等の数"
            info={
              <InfoButton label="扶養親族等の数">
                本人が提出した扶養控除等申告書で源泉徴収に使う数を確かめてください。
              </InfoButton>
            }
            htmlFor={field("dependents")}
            required
            error={fieldError("dependents")}
          >
            <Input
              id={field("dependents")}
              inputMode="numeric"
              autoComplete="off"
              className="num text-right"
              required
              value={draft.dependents}
              maxLength={2}
              onChange={(event) => change({ dependents: event.currentTarget.value })}
              {...describedBy(field("dependents"), { error: fieldError("dependents") })}
            />
          </FormField>
        </div>
        <FormField
          label="住民税（円）"
          htmlFor={field("resident")}
          error={fieldError("residentTax")}
        >
          <MoneyInput
            id={field("resident")}
            value={draft.residentTax}
            onValueChange={(residentTax) => change({ residentTax })}
            {...describedBy(field("resident"), { error: fieldError("residentTax") })}
          />
        </FormField>
        {recordRetirement || draft.leftOn ? (
          <FormField
            label={officer ? "退任日" : "退職日"}
            htmlFor={field("left-on")}
            error={fieldError("leftOn")}
          >
            <Input
              id={field("left-on")}
              type="date"
              data-autofocus={retirement || undefined}
              value={draft.leftOn}
              onChange={(event) => change({ leftOn: event.currentTarget.value })}
              {...describedBy(field("left-on"), { error: fieldError("leftOn") })}
            />
          </FormField>
        ) : null}
        {deadlines.length ? (
          <div className="space-y-2 break-words text-sm">
            <p>最後の支給月 {draft.leftOn.slice(0, 7).replace("-", "/")}</p>
            <h3 className="font-bold">届出・交付の期限</h3>
            <ul>
              {deadlines.map(({ type, title, dueDate }) => (
                <li key={type}>
                  {title} · {displayDate(dueDate)}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        <ConfirmDialog
          open={confirmDisable}
          title="在職中の従業員を無効にしますか"
          confirmLabel="無効にする"
          variant="danger"
          pending={toggling}
          keepFocusWhilePending
          onCancel={() => setConfirmDisable(false)}
          onConfirm={toggleActive}
        >
          <p className="mb-2">支給対象から除外</p>
          <Button
            size="sm"
            className="min-h-11"
            onClick={() => {
              if (toggling) return;
              setConfirmDisable(false);
              setRecordRetirement(true);
            }}
          >
            退職を記録
          </Button>
        </ConfirmDialog>
        {toggleError ? (
          <p role="alert" className="text-[12px] font-bold text-danger">
            {toggleError}
          </p>
        ) : null}
      </form>
    </Sheet>
  );
}

// Keep personal notices out of the URL and browser storage.
let addedNotice: SavedNotice | null = null;

export function EmployeeEditor({
  employee,
  gradeTool,
  meta,
  children,
  history,
  retirementStatus,
  missing = false,
}: {
  employee: EmployeeRow;
  gradeTool: GradeTool;
  meta: string;
  children: ReactNode;
  history: ReactNode;
  retirementStatus: string;
  missing?: boolean;
}) {
  const [open, setOpen] = useState<"edit" | "retirement" | null>(missing ? "edit" : null);
  const [notice, setNotice] = useState(() =>
    addedNotice?.id === employee.id ? addedNotice : null,
  );
  useEffect(() => {
    if (addedNotice?.id === employee.id) addedNotice = null;
  }, [employee.id]);
  const officer = employee.kind === "officer";
  return (
    <>
      <PageHeader
        title={employee.name}
        back={{ href: "/payroll/employees", label: "従業員" }}
        actions={
          <Button className="min-h-11" onClick={() => setOpen("edit")}>
            {missing ? "給与の情報を登録する" : "編集"}
          </Button>
        }
      />
      <p className="mb-5 break-words text-sm text-muted">{meta}</p>
      {open ? (
        <EmployeeSheet
          employee={employee}
          gradeTool={gradeTool}
          firstPerson={false}
          linkableUsers={null}
          retirement={open === "retirement"}
          onClose={() => setOpen(null)}
          onSaved={(saved) => {
            setOpen(null);
            setNotice(hasNotice(saved) ? saved : null);
          }}
        />
      ) : null}
      {!missing && (
        <>
          {notice ? (
            <div
              role="status"
              className="mb-3 flex items-start gap-3 rounded-lg border border-border px-3.5 py-2.5 text-[13px]"
            >
              <div className="min-w-0 flex-1 break-words">
                {notice.warnings.length > 0 ? (
                  <>
                    <p className="font-bold">「{notice.name}」の確認事項</p>
                    <ul className="mt-1 list-disc pl-5">
                      {notice.warnings.map((warning) => (
                        <li key={warning}>{warning}</li>
                      ))}
                    </ul>
                  </>
                ) : null}
                {notice.filings.length > 0 ? (
                  <>
                    <p className="mt-1 font-bold">「{notice.name}」の退職・交付の期限</p>
                    <ul className="mt-1 list-disc pl-5">
                      {notice.filings.map((filing) => (
                        <li key={filing.title}>
                          {filing.title}: <span className="num">{filing.dueDate}</span> まで
                          {filing.state === "completed" ? "（完了済み）" : ""}
                        </li>
                      ))}
                    </ul>
                  </>
                ) : null}
                {notice.leftOnCleared ? (
                  <p className="mt-1">退職日を解除 · 期限は登録済み</p>
                ) : null}
              </div>
              <button
                type="button"
                onClick={() => setNotice(null)}
                className="size-11 shrink-0 font-bold"
                aria-label="お知らせを閉じる"
              >
                ×
              </button>
            </div>
          ) : null}

          <div className="flex min-w-0 flex-col gap-8">
            {children}
            <Section
              title="退職"
              action={
                employee.leftOn ? (
                  <ButtonLink
                    className="min-h-11"
                    href={`/payroll/employees/${employee.id}/retirement`}
                  >
                    退職金を開く
                  </ButtonLink>
                ) : employee.isActive ? (
                  <Button className="min-h-11" onClick={() => setOpen("retirement")}>
                    退職を記録
                  </Button>
                ) : null
              }
            >
              <dl className="grid grid-cols-2 gap-3 text-sm">
                <div>
                  <dt className="text-muted">{officer ? "退任日" : "退職日"}</dt>
                  <dd>{employee.leftOn ? displayDate(employee.leftOn) : "—"}</dd>
                </div>
                <div>
                  <dt className="text-muted">退職金</dt>
                  <dd>{retirementStatus}</dd>
                </div>
              </dl>
            </Section>
            {history}
          </div>
        </>
      )}
    </>
  );
}

function hasNotice(saved: SavedNotice) {
  return saved.warnings.length > 0 || saved.filings.length > 0 || saved.leftOnCleared;
}
