"use client";

import type { UserRole } from "@niho-finance/db";
import { EmployeeLinkSheet, type EmployeeLinkChoice } from "./employee-link-sheet";
import { useId, useState, useTransition } from "react";
import { useFormSubmit, type Option } from "@/components/settings/inline";
import { FormError } from "@/components/settings/row-parts";
import { InfoButton } from "@/components/ui/info-button";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Checkbox, FormField, Input, Select } from "@/components/ui/form";
import { PageHeader } from "@/components/ui/page-header";
import { Sheet } from "@/components/ui/sheet";
import { Table, TableHead, TableRow, Td, Th } from "@/components/ui/table";
import { useToast } from "@/components/ui/toast";
import {
  createUserAction,
  setDefaultExpenseApproverAction,
  setUserActiveAction,
  updateUserAction,
} from "./actions";

export interface UserRowView {
  id: string;
  email: string;
  name: string | null;
  role: UserRole;
  customerAccess: boolean;
  payrollAccess: boolean;
  isActive: boolean;
  invited: boolean;
  employeeId: string | null;
  defaultSegmentId: string | null;
  managerId: string | null;
}

interface OrganizationChoice {
  id: string;
  name: string;
  isActive: boolean;
}

const ORGANIZATION_FIELDS = [
  { key: "defaultSegmentId", label: "既定のセグメント" },
  { key: "managerId", label: "承認者" },
] as const;
type OrganizationKey = (typeof ORGANIZATION_FIELDS)[number]["key"];

function organizationOptions(
  choices: readonly OrganizationChoice[],
  current: string | null,
): Option[] {
  return [
    { value: "", label: "未設定" },
    ...choices
      .filter((choice) => choice.id === current || choice.isActive)
      .map((choice) => ({
        value: choice.id,
        label: choice.isActive ? choice.name : `${choice.name}（無効）`,
        disabled: !choice.isActive,
      })),
  ];
}

function userColumns(showSegments: boolean) {
  return {
    columns: [
      "minmax(10rem,1.5fr)",
      "minmax(4.5rem,.65fr)",
      ...(showSegments ? ["minmax(6rem,1fr)"] : []),
      "minmax(6rem,1fr)",
      "minmax(3.5rem,.6fr)",
    ].join(" "),
    mobileColumns: "minmax(0,1fr) minmax(0,1fr)",
  };
}

/** 管理者 / 経理 / 閲覧, strongest first (`USER_ROLES` and `USER_ROLE_LABELS`, given by the page). */
export interface RoleOption {
  value: UserRole;
  label: string;
}

const IAP_NOTICE =
  "本人が画面を開けるように、管理者が Google Cloud の IAP にこのメールアドレスのアクセスを許可してください";

function displayName(user: UserRowView): string {
  return user.name ?? user.email;
}

function userStatus(user: UserRowView): string {
  if (!user.isActive) return "無効";
  return user.invited ? "招待中" : "利用中";
}

function EditUserSheet({
  user,
  roleOptions,
  organization,
  organizationFields,
  isSelf,
  canEdit,
  showCustomers,
  showPayroll,
  onClose,
}: {
  user: UserRowView;
  roleOptions: readonly RoleOption[];
  organization: Record<OrganizationKey, Option[]>;
  organizationFields: (typeof ORGANIZATION_FIELDS)[number][];
  isSelf: boolean;
  canEdit: boolean;
  showCustomers: boolean;
  showPayroll: boolean;
  onClose: () => void;
}) {
  const id = useId();
  const toast = useToast();
  const [role, setRole] = useState<UserRole>(user.role);
  const [initialCustomerAccess, setInitialCustomerAccess] = useState(user.customerAccess);
  const [initialAccess, setInitialAccess] = useState(user.payrollAccess);
  const [confirming, setConfirming] = useState(false);
  const [activeError, setActiveError] = useState<string | null>(null);
  const [activePending, startTransition] = useTransition();
  const { onSubmit, pending, error } = useFormSubmit(
    async (data: FormData) => {
      function text(key: string, fallback = ""): string {
        const value = data.get(key);
        return typeof value === "string" ? value : fallback;
      }
      const role = text("role");
      if (isSelf && user.role === "owner" && role !== "owner" && data.get("confirmRole") !== "on") {
        return { ok: false, error: "管理者の役割を外す確認をしてください", fieldErrors: {} };
      }
      return updateUserAction(user.id, {
        name: text("name"),
        role,
        // Keep hidden permissions when a feature is off.
        ...(showCustomers ? { customerAccess: data.get("customerAccess") === "on" } : {}),
        ...(showPayroll ? { payrollAccess: data.get("payrollAccess") === "on" } : {}),
        ...(data.has("defaultSegmentId") ? { defaultSegmentId: text("defaultSegmentId") } : {}),
        managerId: text("managerId", user.managerId ?? ""),
      });
    },
    {
      onSuccess: () => {
        toast("利用者を更新しました");
        onClose();
      },
    },
  );

  function toggleActive() {
    startTransition(async () => {
      const result = await setUserActiveAction(user.id, !user.isActive);
      if (!result.ok) {
        setActiveError(result.error);
        return;
      }
      toast(user.isActive ? "無効にしました" : "有効にしました");
      onClose();
    });
  }

  return (
    <>
      <Sheet
        open
        title={displayName(user)}
        description={`${user.email} · ${userStatus(user)}`}
        onClose={onClose}
        footer={
          <>
            <Button variant="ghost" onClick={onClose}>
              閉じる
            </Button>
            {canEdit ? (
              <Button type="submit" form={id} variant="primary" disabled={pending}>
                保存
              </Button>
            ) : null}
          </>
        }
      >
        {canEdit ? (
          <form id={id} onSubmit={onSubmit} className="flex flex-col gap-4">
            <FormField label="名前" htmlFor={`${id}-name`} error={error?.fieldErrors.name}>
              <Input id={`${id}-name`} name="name" defaultValue={user.name ?? ""} maxLength={40} />
            </FormField>
            <FormField label="役割" htmlFor={`${id}-role`} error={error?.fieldErrors.role}>
              <Select
                id={`${id}-role`}
                name="role"
                value={role}
                onChange={(event) => {
                  setInitialAccess(false);
                  setInitialCustomerAccess(false);
                  setRole(event.target.value as UserRole);
                }}
              >
                {roleOptions.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </Select>
            </FormField>
            {showPayroll ? <PayrollAccess role={role} checked={initialAccess} /> : null}
            {showCustomers && <CustomerAccess role={role} checked={initialCustomerAccess} />}
            {isSelf && user.role === "owner" ? (
              <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" name="confirmRole" />
                自分の管理者の役割を外す場合は、利用者と締めの操作ができなくなることを確認しました
              </label>
            ) : null}
            {organizationFields.map(({ key, label }) => (
              <FormField
                key={key}
                label={label}
                htmlFor={`${id}-${key}`}
                error={error?.fieldErrors[key]}
                info={
                  key === "defaultSegmentId" ? (
                    <InfoButton label={label}>
                      立替精算と給与に使うセグメントの既定値です。変更後に作られる記録に適用します。
                    </InfoButton>
                  ) : null
                }
              >
                <Select id={`${id}-${key}`} name={key} defaultValue={user[key] ?? ""}>
                  {organization[key].map((option) => (
                    <option key={option.value} value={option.value} disabled={option.disabled}>
                      {option.label}
                    </option>
                  ))}
                </Select>
              </FormField>
            ))}
            <p className="text-sm text-muted">承認者 · 新規の申請から適用</p>
            {error ? <FormError error={error} /> : null}
            {!(isSelf && user.isActive) ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="self-start"
                disabled={activePending}
                onClick={() => (user.isActive ? setConfirming(true) : toggleActive())}
              >
                {user.isActive ? "無効にする" : "有効にする"}
              </Button>
            ) : null}
            {activeError && !confirming ? <p role="alert">{activeError}</p> : null}
          </form>
        ) : (
          <dl className="space-y-3 text-sm">
            <div>
              <dt className="text-muted">役割</dt>
              <dd>
                {showPayroll && user.role === "accountant" && user.payrollAccess
                  ? "経理・給与"
                  : roleOptions.find((option) => option.value === user.role)?.label}
                {showCustomers && user.customerAccess && "・顧客"}
              </dd>
            </div>
            {organizationFields.map(({ key, label }) => (
              <div key={key}>
                <dt className="text-muted">{label}</dt>
                <dd>
                  {organization[key].find((option) => option.value === user[key])?.label ??
                    "未設定"}
                </dd>
              </div>
            ))}
          </dl>
        )}
      </Sheet>
      <ConfirmDialog
        open={confirming}
        title={`${displayName(user)} を無効にしますか`}
        confirmLabel="無効にする"
        variant="danger"
        pending={activePending}
        error={activeError}
        onCancel={() => {
          setConfirming(false);
          setActiveError(null);
        }}
        onConfirm={toggleActive}
      >
        <p>次に画面を開いたときから使えなくなります。</p>
      </ConfirmDialog>
    </>
  );
}

/** 追加 (23 §4): メール・名前・役割 (default 閲覧). */
function AddUserSheet({
  employees,
  roleOptions,
  mailMode,
  appUrl,
  showCustomers,
  showPayroll,
  onClose,
  onAdded,
}: {
  employees: EmployeeLinkChoice[];
  roleOptions: readonly RoleOption[];
  mailMode: "log" | "smtp";
  appUrl: string;
  showCustomers: boolean;
  showPayroll: boolean;
  onClose: () => void;
  onAdded: (email: string) => void;
}) {
  const id = useId();
  const [role, setRole] = useState<UserRole>("viewer");
  const [url, setUrl] = useState(appUrl);
  const [urlInformed, setUrlInformed] = useState(false);
  const [iapAllowed, setIapAllowed] = useState(false);
  function showCurrentUrl() {
    if (!url) setUrl(window.location.origin);
  }
  const { onSubmit, pending, error } = useFormSubmit(
    (formData: FormData) => createUserAction(Object.fromEntries(formData)),
    { onSuccess: (data) => onAdded(data.email) },
  );
  return (
    <Sheet
      open
      onClose={onClose}
      title="利用者の招待"
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={pending}>
            キャンセル
          </Button>
          <Button
            type="submit"
            form={`${id}-form`}
            variant="primary"
            disabled={pending || (mailMode === "log" && (!urlInformed || !iapAllowed))}
          >
            {pending ? "登録中…" : mailMode === "log" ? "登録する" : "招待する"}
          </Button>
        </>
      }
    >
      <form id={`${id}-form`} onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
        {mailMode === "log" ? (
          <div className="rounded-lg bg-surface-2 p-3 text-[13px]">
            <p>
              メールは送らず送信内容をログに記録します。登録後に本人へ画面の URL を案内し、Google
              Cloud の IAP でアクセスを許可してください。
            </p>
            <p className="mt-1 break-all font-mono">
              {url || "画面の URL は現在のブラウザーと同じです"}
            </p>
            {!url ? (
              <Button variant="ghost" size="sm" onClick={showCurrentUrl}>
                接続先 URL を表示
              </Button>
            ) : null}
            <Checkbox
              id={`${id}-url-informed`}
              label="本人への URL 案内を確認"
              checked={urlInformed}
              onChange={(event) => setUrlInformed(event.currentTarget.checked)}
            />
            <Checkbox
              id={`${id}-iap-allowed`}
              label="IAP のアクセス許可を確認"
              checked={iapAllowed}
              onChange={(event) => setIapAllowed(event.currentTarget.checked)}
            />
          </div>
        ) : null}
        <FormField
          label="メール"
          htmlFor={`${id}-email`}
          required
          error={error?.fieldErrors.email}
          help="Google のメール"
        >
          <Input
            id={`${id}-email`}
            name="email"
            type="email"
            autoComplete="off"
            maxLength={254}
            autoFocus
          />
        </FormField>
        <FormField label="名前" htmlFor={`${id}-name`} error={error?.fieldErrors.name}>
          <Input id={`${id}-name`} name="name" maxLength={40} autoComplete="off" />
        </FormField>
        <FormField
          label="役割"
          htmlFor={`${id}-role`}
          required
          error={error?.fieldErrors.role}
          info={
            showCustomers ? undefined : (
              <InfoButton label="役割">
                従業員を本人の画面に招待するには、給与の従業員一覧から「入社の依頼」を出します。
              </InfoButton>
            )
          }
        >
          <Select
            id={`${id}-role`}
            name="role"
            value={role}
            onChange={(event) => setRole(event.target.value as UserRole)}
          >
            {roleOptions.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </Select>
        </FormField>
        {role === "employee" && (
          <FormField
            label="従業員"
            htmlFor={id + "-employee"}
            required
            error={error?.fieldErrors.employeeId}
          >
            <Select name="employeeId" id={id + "-employee"} required>
              <option value="">選択</option>
              {employees.map((employee) => (
                <option key={employee.id} value={employee.id}>
                  {employee.name}
                </option>
              ))}
            </Select>
          </FormField>
        )}
        {showPayroll ? <PayrollAccess role={role} checked={false} /> : null}
        {showCustomers && <CustomerAccess role={role} checked={false} />}
        {error && Object.keys(error.fieldErrors).length === 0 ? <FormError error={error} /> : null}
      </form>
    </Sheet>
  );
}

/**
 * The list of 23 §4: 名前・メール・役割・操作, 管理者 → 経理 → 閲覧, the inactive ones folded. 管理者
 * edits in place; 経理 reads.
 */
export function UsersTable({
  users,
  segments,
  showSegments,
  showCustomers,
  showPayroll,
  employees,
  defaultApprover,
  effectiveApprover,
  roleOptions,
  currentEmail,
  canEdit,
  mailMode,
  appUrl,
}: {
  users: UserRowView[];
  segments: OrganizationChoice[];
  showSegments: boolean;
  showCustomers: boolean;
  showPayroll: boolean;
  employees: EmployeeLinkChoice[];
  defaultApprover: { id: string; name: string } | null;
  effectiveApprover: { id: string; name: string } | null;
  roleOptions: readonly RoleOption[];
  currentEmail: string;
  canEdit: boolean;
  mailMode: "log" | "smtp";
  appUrl: string;
}) {
  const toast = useToast();
  const [adding, setAdding] = useState(false);
  const [editDefault, setEditDefault] = useState(false);
  const [notice, setNotice] = useState(false);
  const [showInactive, setShowInactive] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [linking, setLinking] = useState<string | null>(null);
  const active = users.filter((user) => user.isActive);
  const inactive = users.filter((user) => !user.isActive);
  const shown = showInactive ? [...active, ...inactive] : active;
  const selected = users.find((user) => user.id === editing);
  const linkingUser = users.find((user) => user.id === linking);
  const employeeById = new Map(employees.map((employee) => [employee.id, employee]));
  const availableEmployees = employees.filter((employee) => employee.isActive && !employee.user);
  const columns = userColumns(showSegments);
  const organizationFields = ORGANIZATION_FIELDS.filter(
    ({ key }) => showSegments || key !== "defaultSegmentId",
  );
  const managers = users.map((user) => ({
    id: user.id,
    name: displayName(user),
    isActive: user.isActive && user.role !== "viewer",
  }));

  function optionsFor(user: UserRowView) {
    return {
      defaultSegmentId: organizationOptions(segments, user.defaultSegmentId),
      managerId: organizationOptions(
        managers.filter((option) => option.id !== user.id),
        user.managerId,
      ),
    };
  }

  return (
    <>
      <PageHeader
        title="利用者"
        meta={`${active.length} 人`}
        back={{ href: "/settings", label: "設定" }}
        actions={
          canEdit ? (
            <Button variant="primary" size="sm" onClick={() => setAdding(true)}>
              利用者を招待
            </Button>
          ) : null
        }
      />
      {canEdit ? null : (
        <p className="mb-3 rounded-lg bg-surface-2 px-3.5 py-2.5 text-[13px] text-muted">
          利用者の追加と役割の変更は管理者だけができます
        </p>
      )}
      {notice ? (
        <div
          role="status"
          className="mb-3 flex items-start gap-3 rounded-lg bg-primary-soft px-3.5 py-2.5 text-[13px] text-primary-ink"
        >
          <p className="min-w-0 flex-1">{IAP_NOTICE}</p>
          <button
            type="button"
            onClick={() => setNotice(false)}
            aria-label="案内を閉じる"
            className="font-bold"
          >
            ×
          </button>
        </div>
      ) : null}
      <div className="mb-4 flex flex-wrap items-center gap-2 border-b border-border pb-3">
        <p className="text-sm">
          <span className="text-muted">既定の承認者</span>
          <InfoButton label="既定の承認者">
            承認者がいない人や、承認者が申請者本人になる場合の申請を受け取ります。
          </InfoButton>{" "}
          {defaultApprover ? <strong>{defaultApprover.name}（管理者）</strong> : "未設定"}
        </p>
        {canEdit ? (
          <Button size="sm" variant="ghost" onClick={() => setEditDefault(true)}>
            変更
          </Button>
        ) : null}
      </div>
      {editDefault ? (
        <DefaultApproverSheet
          selected={defaultApprover?.id ?? ""}
          users={users.filter((user) => user.role === "owner" && user.isActive)}
          close={() => setEditDefault(false)}
        />
      ) : null}
      <Table label="利用者">
        <TableHead {...columns}>
          <Th>名前</Th>
          <Th>役割</Th>
          {organizationFields.map(({ key, label }) => (
            <Th key={key} sm="hide">
              {label}
            </Th>
          ))}
          <Th sm="hide">状態</Th>
        </TableHead>
        {shown.map((user) => {
          const options = optionsFor(user);
          const employee = user.employeeId ? employeeById.get(user.employeeId) : null;
          const employeeLabel = employee ? employee.name : "従業員でない";
          const canLink =
            canEdit &&
            (user.role === "owner" || user.role === "accountant") &&
            (user.isActive || Boolean(employee));
          return (
            <TableRow key={user.id} {...columns} muted={!user.isActive}>
              <Td>
                <button
                  type="button"
                  className="max-w-full break-words text-left font-semibold hover:underline"
                  onClick={() => setEditing(user.id)}
                >
                  {displayName(user)}
                </button>
                {user.name ? (
                  <span className="hidden break-all text-xs text-muted md:block">{user.email}</span>
                ) : null}
                <span className="block text-xs text-muted md:hidden">{userStatus(user)}</span>
                {canLink ? (
                  <button
                    type="button"
                    onClick={() => setLinking(user.id)}
                    aria-label={`${displayName(user)}の従業員台帳の紐づけ（${employeeLabel}）`}
                    className="block max-w-full break-words text-left text-xs text-muted underline underline-offset-2"
                  >
                    {employeeLabel}
                  </button>
                ) : (
                  <span className="block break-words text-xs text-muted">{employeeLabel}</span>
                )}
              </Td>
              <Td>
                {showPayroll && user.role === "accountant" && user.payrollAccess
                  ? "経理・給与"
                  : roleOptions.find((option) => option.value === user.role)?.label}
                {showCustomers && user.customerAccess && "・顧客"}
              </Td>
              {organizationFields.map(({ key, label }) => (
                <Td key={key} label={label} sm="hide">
                  {options[key].find((option) => option.value === user[key])?.label ?? (
                    <span className="text-muted">
                      {key === "managerId" && effectiveApprover && effectiveApprover.id !== user.id
                        ? `既定（${effectiveApprover.name}）`
                        : "未設定"}
                    </span>
                  )}
                </Td>
              ))}
              <Td sm="hide">
                <span className="text-sm text-muted">{userStatus(user)}</span>
              </Td>
            </TableRow>
          );
        })}
      </Table>
      {linkingUser ? (
        <EmployeeLinkSheet
          key={linkingUser.id}
          userId={linkingUser.id}
          userName={displayName(linkingUser)}
          employee={linkingUser.employeeId ? employeeById.get(linkingUser.employeeId) : undefined}
          choices={availableEmployees}
          close={() => setLinking(null)}
        />
      ) : null}
      {selected ? (
        <EditUserSheet
          key={selected.id}
          user={selected}
          organization={optionsFor(selected)}
          organizationFields={organizationFields}
          roleOptions={roleOptions}
          isSelf={selected.email === currentEmail}
          showCustomers={showCustomers}
          showPayroll={showPayroll}
          canEdit={canEdit}
          onClose={() => setEditing(null)}
        />
      ) : null}
      {inactive.length > 0 ? (
        <button
          type="button"
          onClick={() => setShowInactive(!showInactive)}
          aria-expanded={showInactive}
          className="mt-2 inline-flex min-h-8 items-center gap-1 rounded-lg px-2 text-[13px] font-bold text-muted hover:bg-black/5 hover:text-text"
        >
          <span aria-hidden="true">{showInactive ? "▾" : "▸"}</span>
          {showInactive ? `無効 ${inactive.length} 人を畳む` : `無効 ${inactive.length} 人を表示`}
        </button>
      ) : null}
      {adding ? (
        <AddUserSheet
          employees={availableEmployees}
          roleOptions={roleOptions.filter(
            (option) =>
              option.value === "accountant" ||
              option.value === "viewer" ||
              (showCustomers && option.value === "employee"),
          )}
          mailMode={mailMode}
          appUrl={appUrl}
          showCustomers={showCustomers}
          showPayroll={showPayroll}
          onClose={() => setAdding(false)}
          onAdded={(email) => {
            setAdding(false);
            setNotice(true);
            toast(
              mailMode === "log"
                ? `${email} を登録しました。本人への URL 案内と IAP 許可を確認してください`
                : `${email} に招待を登録しました`,
            );
          }}
        />
      ) : null}
    </>
  );
}

function DefaultApproverSheet({
  users,
  selected,
  close,
}: {
  users: UserRowView[];
  selected: string;
  close: () => void;
}) {
  const id = useId();
  const { onSubmit, pending, error } = useFormSubmit(
    (form: FormData) => setDefaultExpenseApproverAction(form.get("approver")),
    { onSuccess: close },
  );
  return (
    <Sheet
      open
      title="既定の承認者"
      onClose={close}
      footer={
        <>
          <Button variant="ghost" onClick={close}>
            閉じる
          </Button>
          <Button type="submit" form={id} variant="primary" disabled={pending}>
            保存
          </Button>
        </>
      }
    >
      <form id={id} onSubmit={onSubmit} className="flex flex-col gap-3">
        <FormField label="承認者" htmlFor={`${id}-approver`}>
          <Select id={`${id}-approver`} name="approver" defaultValue={selected}>
            <option value="">未設定</option>
            {users.map((user) => (
              <option key={user.id} value={user.id}>
                {displayName(user)}
              </option>
            ))}
          </Select>
        </FormField>
        <p className="text-sm text-muted">承認者の指定がない新規申請</p>
        {error ? <FormError error={error} /> : null}
      </form>
    </Sheet>
  );
}

function CustomerAccess({ role, checked }: { role: UserRole; checked: boolean }) {
  if (role !== "employee" && role !== "accountant") return null;
  return (
    <Checkbox
      className="min-h-11"
      name="customerAccess"
      defaultChecked={checked}
      label="顧客を扱う"
    />
  );
}

function PayrollAccess({ role, checked }: { role: UserRole; checked: boolean }) {
  if (role === "owner") return <p>管理者は給与を扱えます</p>;
  if (role !== "accountant") return null;
  return (
    <div>
      <label>
        <input type="checkbox" name="payrollAccess" defaultChecked={checked} /> 給与を扱う
      </label>
      <p className="text-sm text-muted">
        オフの場合、給与の画面と個人の支給額は見えません。会社全体の合計と、口座の明細に載る振込先の名前は見えます。手で書いた摘要はそのまま見えます
      </p>
    </div>
  );
}
