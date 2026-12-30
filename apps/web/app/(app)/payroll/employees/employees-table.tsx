"use client";

import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { InfoButton } from "@/components/ui/info-button";
import { ProfileChangeFields } from "@/app/me/profile/change-fields";
import { changeProfileAction, searchEmployeeBankAction } from "./profile-changes/actions";
import {
  displayDate,
  formatYenInput,
  parseYenInput,
  type CalendarDate,
} from "@niho-finance/ledger";
import Link from "next/link";
import { useId, useState, useTransition, type FormEvent } from "react";
import { InactiveToggle } from "@/components/settings/inline";
import { Button, ButtonLink } from "@/components/ui/button";
import { describedBy, FormField, Input, Select } from "@/components/ui/form";
import { WageFields } from "./wage-fields";
import { wageDefaults, wageInput, type WageFieldsValue } from "./wage-values";
import { MoneyInput } from "@/components/ui/money-input";
import { Sheet } from "@/components/ui/sheet";
import { Table, TableHead, TableRow, Td, Th } from "@/components/ui/table";
import { useToast } from "@/components/ui/toast";
import { formLevelErrors, type ActionError } from "@/lib/action-types";
import {
  saveEmployeeAction,
  setEmployeeActiveAction,
  standardRemunerationAction,
} from "../actions";
import { TAX_COLUMN_LABELS, WORKER_KIND_LABELS } from "../_lib/labels";
import { PayrollHeader } from "../_components/payroll-header";
import { amountKey } from "../_lib/preview-key";

type WorkerKind = keyof typeof WORKER_KIND_LABELS;
type TaxColumn = keyof typeof TAX_COLUMN_LABELS;
type LinkableUser = { id: string; label: string };

/** An employee as the page passes it: amounts as the text the fields show (bigint stays on the server). */
export interface EmployeeRow extends WageFieldsValue {
  id: string;
  name: string;
  address: string;
  bank: string;
  kind: WorkerKind;
  birthDate: string;
  hiredOn: CalendarDate | "";
  segment: string;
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
  name: string;
  warnings: string[];
  filings: { title: string; dueDate: string; state: string }[];
  /** The 退職日 was cleared: the deadlines already made stay. */
  leftOnCleared: boolean;
}

const columns = (showSegments: boolean) => ({
  columns: showSegments
    ? "minmax(0,1.3fr) minmax(0,1fr) minmax(0,0.8fr) minmax(0,0.8fr) 64px"
    : "minmax(0,1.3fr) minmax(0,0.8fr) minmax(0,0.8fr) 64px",
  mobileColumns: "minmax(0,1fr) auto",
});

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
  "socialInsured",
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
      dependents: String(employee.dependents),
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

function EmployeeSheet({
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
  gradeTool: GradeTool;
  linkableUsers: LinkableUser[] | null;
  onSaved: (notice: SavedNotice) => void;
  onClose: () => void;
}) {
  const id = useId();
  const toast = useToast();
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
  const [recordRetirement, setRecordRetirement] = useState(false);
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
      onSaved({
        name: result.data.name,
        warnings: result.data.warnings,
        filings: result.data.leaveFilings,
        leftOnCleared: employee !== null && employee.leftOn !== "" && draft.leftOn === "",
      });
    });
  }

  function findGrades() {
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
    if (!employee) return;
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

  const formId = `${id}-form`;
  const field = (name: string) => `${id}-${name}`;

  return (
    <Sheet
      open
      onClose={onClose}
      title={employee ? employee.name : "従業員を追加"}
      description={
        employee
          ? `${WORKER_KIND_LABELS[employee.kind]}${employee.isActive ? "" : " · 無効"}`
          : undefined
      }
      footer={
        <>
          {employee ? (
            <ProfileChangeFields
              save={changeProfileAction.bind(null, employee.id)}
              searchBank={searchEmployeeBankAction}
            />
          ) : null}
          {employee ? (
            <Button
              variant="ghost"
              className="mr-auto"
              onClick={() =>
                employee.isActive && !employee.leftOn ? setConfirmDisable(true) : toggleActive()
              }
              disabled={toggling}
            >
              {toggling ? "処理中…" : employee.isActive ? "無効にする" : "有効にする"}
            </Button>
          ) : null}
          <Button variant="ghost" onClick={onClose}>
            キャンセル
          </Button>
          <Button type="submit" form={formId} variant="primary" disabled={pending}>
            {pending ? "保存中…" : employee ? "保存" : "追加"}
          </Button>
        </>
      }
    >
      {employee ? (
        <Link
          className="mb-4 block border-b border-border pb-3 text-sm font-semibold underline underline-offset-4"
          href={`/payroll/employees/${employee.id}/leave`}
        >
          休業
        </Link>
      ) : null}
      {employee?.kind === "employee" ? (
        <Link
          className="mb-4 block border-b border-border pb-3 text-sm font-semibold underline underline-offset-4"
          href={`/payroll/employees/${employee.id}/terms`}
        >
          労働条件通知書
        </Link>
      ) : null}
      {employee?.leftOn ? (
        <Link
          className="mb-4 block border-b border-border pb-3 text-sm font-semibold underline underline-offset-4"
          href={`/payroll/employees/${employee.id}/retirement`}
        >
          退職手当
        </Link>
      ) : null}
      {employee ? (
        <section aria-label="登録情報" className="mb-4 border-b border-border pb-3 text-sm">
          <h2 className="mb-2 font-bold">登録情報</h2>
          <dl className="grid gap-1">
            <div className="grid grid-cols-[10em_minmax(0,1fr)] gap-2">
              <dt className="text-muted">住所（市区町村）</dt>
              <dd className="break-words">{employee.address || "未登録"}</dd>
            </div>
            <div className="grid grid-cols-[10em_minmax(0,1fr)] gap-2">
              <dt className="text-muted">振込先</dt>
              <dd className="break-words">{employee.bank || "未登録"}</dd>
            </div>
          </dl>
        </section>
      ) : null}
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
                  ? { ...wageDefaults(), basePay: "", commuteAllowance: "" }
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
        <div className="grid grid-cols-2 gap-3">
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
            <fieldset className="flex flex-col gap-3 rounded-lg border border-border p-3">
              <legend className="px-1 text-[12px] font-bold text-muted">標準報酬月額</legend>
              <div className="flex items-end gap-2">
                <FormField
                  label="報酬月額（円）"
                  htmlFor={field("remuneration")}
                  className="flex-1"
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
                  disabled={!gradeTool.available || grading}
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
              <div className="grid grid-cols-2 gap-3">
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
        <div className="grid grid-cols-2 gap-3">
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
        {employee && !draft.leftOn && !recordRetirement ? (
          <Button
            size="sm"
            variant="secondary"
            className="self-start"
            onClick={() => setRecordRetirement(true)}
          >
            退職を記録する
          </Button>
        ) : null}
        {recordRetirement || draft.leftOn ? (
          <FormField label="退職日" htmlFor={field("left-on")} error={fieldError("leftOn")}>
            <Input
              id={field("left-on")}
              type="date"
              value={draft.leftOn}
              onChange={(event) => change({ leftOn: event.currentTarget.value })}
              {...describedBy(field("left-on"), { error: fieldError("leftOn") })}
            />
          </FormField>
        ) : null}
        {draft.leftOn ? (
          <p className="text-sm">
            最後の支給月 {draft.leftOn.slice(0, 7).replace("-", "/")}
            。退職の届出と交付の期限は保存後に表示します。
          </p>
        ) : null}
        <ConfirmDialog
          open={confirmDisable}
          title="在職中の従業員を無効にしますか"
          confirmLabel="無効にする"
          variant="danger"
          pending={toggling}
          onCancel={() => setConfirmDisable(false)}
          onConfirm={toggleActive}
        >
          <p className="mb-2">
            退職のときは、退職日を保存すると届出の期限と最後の支給を確認できます。
          </p>
          <Button
            size="sm"
            onClick={() => {
              setConfirmDisable(false);
              setRecordRetirement(true);
            }}
          >
            退職を記録する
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

/** 従業員 (22-payroll §6.2): the list, a sheet per person, the warnings after saving. */
export function EmployeesTable({
  showSegments,
  employees,
  pendingRequests,
  gradeTool,
  linkableUsers,
  startAdding,
  openEmployeeId,
}: {
  showSegments: boolean;
  employees: EmployeeRow[];
  pendingRequests: { id: string; name: string; workerKind: WorkerKind; hiredOn: CalendarDate }[];
  gradeTool: GradeTool;
  linkableUsers: LinkableUser[] | null;
  /** Open the add sheet at once (「従業員を追加」 of 給与). */
  startAdding: boolean;
  openEmployeeId: string | null;
}) {
  const [showInactive, setShowInactive] = useState(false);
  /** `"new"`, an employee id, or `null` when the sheet is closed. */
  const [editing, setEditing] = useState<string | null>(
    startAdding ? "new" : (openEmployeeId ?? null),
  );
  const [notice, setNotice] = useState<SavedNotice | null>(null);
  const [filter, setFilter] = useState<"all" | WorkerKind>("all");
  const matches = (kind: WorkerKind) => filter === "all" || filter === kind;
  const shown = employees.filter(
    ({ kind, isActive }) => matches(kind) && (isActive || showInactive),
  );
  const pending = pendingRequests.filter(({ workerKind }) => matches(workerKind));
  const inactiveCount = employees.filter((employee) => !employee.isActive).length;
  const edited = employees.find((employee) => employee.id === editing) ?? null;
  const tableColumns = columns(showSegments);

  return (
    <>
      <PayrollHeader
        title="給与"
        section="employees"
        actions={
          <ButtonLink href="/payroll/employees/onboarding?request=1" variant="primary" size="sm">
            入社の依頼
          </ButtonLink>
        }
      />
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="従業員の絞り込み">
          {(
            [
              ["all", "すべて"],
              ["officer", "役員"],
              ["employee", "従業員"],
            ] as const
          ).map(([key, label]) => (
            <Button
              key={key}
              variant={filter === key ? "primary" : "secondary"}
              size="sm"
              aria-pressed={filter === key}
              className="rounded-full"
              onClick={() => setFilter(key)}
            >
              {label}
            </Button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <ButtonLink href="/payroll/employees/onboarding" variant="ghost" size="sm">
            入社・退社の手続き
          </ButtonLink>
          <Button
            size="sm"
            onClick={() => {
              setNotice(null);
              setEditing("new");
            }}
          >
            従業員を追加
          </Button>
        </div>
      </div>
      {notice ? (
        <div
          role="status"
          className="mb-3 flex items-start gap-3 rounded-lg border border-border px-3.5 py-2.5 text-[13px]"
        >
          <div className="min-w-0 flex-1">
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
            {notice.leftOnCleared ? <p className="mt-1">退職日を解除 · 期限は登録済み</p> : null}
          </div>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="shrink-0 font-bold"
            aria-label="お知らせを閉じる"
          >
            ×
          </button>
        </div>
      ) : null}
      {shown.length > 0 || pending.length > 0 ? (
        <Table label="従業員">
          <TableHead {...tableColumns}>
            <Th>名前</Th>
            {showSegments ? <Th sm="hide">セグメント</Th> : null}
            <Th sm="hide">区分</Th>
            <Th sm="hide">入社・就任日</Th>
            <Th />
          </TableHead>
          {shown.map((employee) => (
            <TableRow key={employee.id} {...tableColumns} muted={!employee.isActive}>
              <Td className="min-w-0 break-words font-bold">
                <Link
                  href={
                    employee.kind === "officer"
                      ? `/payroll/employees/${employee.id}/officer`
                      : `/payroll/employees/onboarding?employee=${employee.id}`
                  }
                  className="underline-offset-4 hover:underline"
                >
                  {employee.name}
                </Link>
                {employee.payType !== "monthly" && (
                  <span className="block text-xs font-normal text-muted">
                    {employee.payType === "hourly" ? "時給" : "日給"} {employee.unitPay} 円
                  </span>
                )}
                {employee.leftOn || !employee.isActive ? (
                  <span className="block text-xs font-normal text-muted">
                    {employee.leftOn
                      ? `${displayDate(employee.leftOn)} ${employee.kind === "officer" ? "退任" : "退職"}`
                      : "無効"}
                  </span>
                ) : null}
                <span className="block text-xs font-normal text-muted md:hidden">
                  {[
                    WORKER_KIND_LABELS[employee.kind],
                    showSegments ? employee.segment : "",
                    employee.hiredOn && displayDate(employee.hiredOn),
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              </Td>
              {showSegments ? (
                <Td sm="hide" className="break-words text-sm">
                  {employee.segment || "—"}
                </Td>
              ) : null}
              <Td sm="hide" className="text-sm">
                {WORKER_KIND_LABELS[employee.kind]}
              </Td>
              <Td sm="hide" className="num text-sm">
                {employee.hiredOn ? displayDate(employee.hiredOn) : "—"}
              </Td>
              <Td>
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={`${employee.name} を編集`}
                  onClick={() => setEditing(employee.id)}
                >
                  編集
                </Button>
              </Td>
            </TableRow>
          ))}
          {pending.map(({ id, name, workerKind, hiredOn }) => (
            <TableRow key={id} {...tableColumns}>
              <Td className="min-w-0 break-words font-bold">
                <Link
                  href={`/payroll/employees/onboarding?id=${id}`}
                  className="underline-offset-4 hover:underline"
                >
                  {name}
                </Link>
                <span className="block text-xs font-normal text-muted">入社の手続き中</span>
              </Td>
              {showSegments ? <Td sm="hide">—</Td> : null}
              <Td sm="hide" className="text-sm">
                {WORKER_KIND_LABELS[workerKind]}
              </Td>
              <Td sm="hide" className="num text-sm">
                {displayDate(hiredOn)}
              </Td>
              <Td />
            </TableRow>
          ))}
        </Table>
      ) : (
        <p className="text-sm text-muted">
          {filter === "all" ? "従業員がいません" : "この区分の従業員がいません"}
        </p>
      )}
      <InactiveToggle
        count={inactiveCount}
        open={showInactive}
        onToggle={() => setShowInactive(!showInactive)}
      />
      {editing ? (
        <EmployeeSheet
          key={editing}
          employee={edited}
          firstPerson={employees.length === 0}
          gradeTool={gradeTool}
          linkableUsers={linkableUsers}
          onSaved={(saved) => {
            setEditing(null);
            setNotice(
              saved.warnings.length > 0 || saved.filings.length > 0 || saved.leftOnCleared
                ? saved
                : null,
            );
          }}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </>
  );
}
