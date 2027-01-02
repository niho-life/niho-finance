import { wageDefaults } from "../wage-values";
import {
  fromDbDate,
  EMPLOYEE_FILING_LABELS,
  getOnboardingReview,
  LABOR_INSURANCE_FILING_PATH,
  loadInitialLaborFilings,
  listEmployeeProfileSummaries,
  listEmployees,
  listOnboardingRequests,
  listSegments,
} from "@niho-finance/db";
import {
  EMPLOYMENT_LABELS,
  hireFilingSlots,
  leaveFilingSlots,
  yearMonthLabel,
  parseYearMonth,
} from "@niho-finance/payroll";
import { type CalendarDate, displayDate, formatYenInput } from "@niho-finance/ledger";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ButtonLink } from "@/components/ui/button";
import { MaskedValue } from "@/components/ui/masked-value";
import { PayrollHeader } from "../../_components/payroll-header";
import { requirePageRole, authorize } from "@/lib/authz";
import { db, loadCompanyFeatures } from "@/lib/data";
import { revealEmployeeDataAction } from "./actions";
import { Checklist, RequestForm, ReviewActions } from "./forms";
import { InvitationUrl } from "@/components/settings/invitation-url";
import { entrance, signInMethods } from "@/lib/sign-in/config";
import { mailSource } from "@/lib/mail";
import { appEnv } from "@/lib/env";

import { STATUS } from "./status";

export default async function OnboardingManagementPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requirePageRole("payroll");
  const user = await authorize("payroll");
  const params = await searchParams;
  const startRequest = params.request === "1";
  const prisma = await db();
  const [employees, requests, profiles, segments, labor, features] = await Promise.all([
    listEmployees(prisma),
    listOnboardingRequests(prisma),
    listEmployeeProfileSummaries(prisma),
    listSegments(prisma),
    loadInitialLaborFilings(prisma),
    loadCompanyFeatures(),
  ]);
  const id = typeof params.id === "string" ? params.id : null;
  const selected = typeof params.employee === "string" ? params.employee : undefined;
  const review = id ? await getOnboardingReview(prisma, id, { actor: user }) : null;
  if (id && !review) notFound();
  const staff = employees.find((person) => person.id === (review?.employeeId ?? selected));
  const profile = profiles.find((row) => row.employeeId === staff?.id);
  const form = review?.profile;
  const env = appEnv();
  const mailMode = (await mailSource("internal", { db: prisma })).mode === "log" ? "log" : "smtp";
  const gateway = entrance(signInMethods(env));
  const appUrl = env.NIHO_FINANCE_APP_URL ?? "";
  const filings = staff
    ? Object.entries(EMPLOYEE_FILING_LABELS)
        .filter(
          ([key]) =>
            (staff.socialInsured && key === "social-acquire") ||
            (staff.employmentInsured && key === "employment-acquire") ||
            (staff.leftOn &&
              (key === "resident-change" ||
                (staff.socialInsured && key === "social-loss") ||
                (staff.employmentInsured && (key === "employment-loss" || key === "separation")))),
        )
        .sort(([a], [b]) => Number(a.endsWith("acquire")) - Number(b.endsWith("acquire")))
    : [];
  const hire = staff?.hiredOn
    ? hireFilingSlots({ ...staff, employeeId: staff.id, hiredOn: staff.hiredOn })
    : [];
  const leave = staff?.leftOn
    ? leaveFilingSlots({ ...staff, employeeId: staff.id, leftOn: staff.leftOn })
    : [];
  const slots = new Map<string, { ruleKey: string; dueDate: CalendarDate } | undefined>([
    ["social-acquire", hire.find((slot) => slot.ruleKey.endsWith(".social_insurance"))],
    ["employment-acquire", hire.find((slot) => slot.ruleKey.endsWith(".employment_insurance"))],
    ["social-loss", leave.find((slot) => slot.type === "social_insurance_loss")],
    ["employment-loss", leave.find((slot) => slot.type === "employment_insurance_loss")],
    ["resident-change", leave.find((slot) => slot.type === "resident_tax_change")],
  ] as const);
  const separation = staff ? `payroll.labor.${staff.id}.separation` : "";
  const deadlines = staff
    ? await prisma.calendarItem.findMany({
        where: {
          ruleKey: { in: [...hire, ...leave].map((slot) => slot.ruleKey).concat(separation) },
        },
        select: { ruleKey: true, completedAt: true, dueDate: true },
      })
    : [];
  const available = employees.filter(
    ({ id, isActive }) => isActive && !requests.some((row) => row.employeeId === id),
  );
  const active = requests.filter((row) => row.status !== "imported").length;

  return (
    <>
      <PayrollHeader
        section="employees"
        title="入社・退社の手続き"
        back={{
          href: id ? "/payroll/employees/onboarding" : "/payroll/employees",
          label: id ? "入社・退社の手続き" : "従業員",
        }}
        actions={
          !review ? (
            <RequestForm
              key={`${startRequest ? "request" : "staff"}-${selected ?? ""}`}
              initialId={available.some(({ id }) => id === selected) ? selected : undefined}
              startRequest={startRequest}
              mailMode={mailMode}
              appUrl={appUrl}
              entrance={gateway}
              employees={available.map(({ id, name, kind, hiredOn }) => ({
                id,
                name,
                kind,
                hiredOn: hiredOn ?? "",
                signedIn: false,
              }))}
            />
          ) : null
        }
      />
      <div className="flex min-w-0 flex-col gap-6">
        {labor?.filings.some((filing) => filing.dueDate && !filing.completed) ? (
          <ButtonLink href={LABOR_INSURANCE_FILING_PATH} size="sm" className="w-fit">
            最初の入社の労働保険の届出を開く
          </ButtonLink>
        ) : null}
        {review ? (
          <section className="flex flex-col gap-4">
            <h2 className="text-lg font-bold">{review.name}</h2>
            <p className="text-sm">
              {review.kind === "officer" ? "就任日" : "入社日"} {displayDate(review.hiredOn)} ·{" "}
              {STATUS[review.status]}
            </p>
            {mailMode === "log" && ["requested", "draft", "returned"].includes(review.status) && (
              <InvitationUrl name={review.name} appUrl={appUrl} entrance={gateway} />
            )}
            {form ? (
              <>
                <dl className="grid gap-3 border-y border-border py-3 text-sm sm:grid-cols-3">
                  <div>
                    <dt>住所</dt>
                    <dd>{form.municipality}</dd>
                  </div>
                  <div>
                    <dt>扶養家族</dt>
                    <dd>{form.dependents} 人</dd>
                  </div>
                  <div>
                    <dt>振込先</dt>
                    <dd className="break-words">{form.bankMasked ?? "未入力"}</dd>
                  </div>
                  <div>
                    <dt>通勤</dt>
                    <dd>
                      {form.commuteRoute || "未入力"}{" "}
                      {form.commuteAllowance ? `· 月額 ${form.commuteAllowance} 円` : ""}
                    </dd>
                  </div>
                  {form.residentStart ? (
                    <div>
                      <dt>住民税</dt>
                      <dd>
                        {yearMonthLabel(parseYearMonth(form.residentStart))} · {form.residentAmount}{" "}
                        円
                      </dd>
                    </div>
                  ) : null}
                </dl>
                {review.attachments.length ? (
                  <ul className="flex flex-wrap gap-3 text-sm">
                    {review.attachments.map((kind) => (
                      <li key={kind}>
                        <Link
                          href={`/payroll/employees/onboarding/attachments/${review.id}/${kind}`}
                          className="underline underline-offset-4"
                        >
                          {kind === "tax" ? "扶養控除等申告書" : "前職の源泉徴収票"}を開く
                        </Link>
                      </li>
                    ))}
                  </ul>
                ) : null}
                <ReviewActions
                  id={review.id}
                  revision={review.revision}
                  kind={review.kind}
                  segments={segments
                    .filter(({ isActive }) => isActive)
                    .map(({ id, name }) => ({ id, name }))}
                  showSegments={features.segments}
                  defaults={{
                    ...wageDefaults(staff ?? undefined),
                    // The person states a monthly amount: a daily one stays as registered.
                    commuteAllowance: staff?.commuteDaily
                      ? formatYenInput(staff.commuteAllowance)
                      : form.commuteAllowance,
                    basePay: staff ? formatYenInput(staff.basePay) : "",
                    defaultSegmentId: profile?.defaultSegmentId ?? "",
                    socialInsured: staff?.socialInsured ?? false,
                    insuredFrom: staff?.insuredFrom ?? review.hiredOn,
                    healthSmr: staff?.healthSmr ? formatYenInput(staff.healthSmr) : "",
                    pensionSmr: staff?.pensionSmr ? formatYenInput(staff.pensionSmr) : "",
                    employmentInsured: staff?.employmentInsured ?? false,
                    withholdingCandidate: form.withholdingCandidate,
                  }}
                />
              </>
            ) : null}
          </section>
        ) : (
          <section>
            <h2 className="font-bold">手続き中 {active} 件</h2>
            <ul className="mt-3 divide-y divide-border border-y border-border">
              {requests.map((row) => (
                <li
                  key={row.id}
                  className="flex flex-wrap items-baseline justify-between gap-2 py-3 text-sm"
                >
                  <Link
                    href={`/payroll/employees/onboarding?id=${row.id}`}
                    className="font-bold underline underline-offset-4"
                  >
                    {row.name}
                  </Link>
                  <span>
                    {displayDate(row.hiredOn)} · {STATUS[row.status]}
                  </span>
                </li>
              ))}
            </ul>
            {employees.length > 0 ? (
              <details className="mt-3 text-sm">
                <summary className="cursor-pointer font-bold">従業員を選ぶ</summary>
                <ul className="space-y-3 py-3">
                  {employees.map((employee) => (
                    <li key={employee.id}>
                      <Link
                        className="underline underline-offset-4"
                        href={`/payroll/employees/onboarding?employee=${employee.id}`}
                      >
                        {employee.name}
                      </Link>
                    </li>
                  ))}
                </ul>
              </details>
            ) : null}
          </section>
        )}
        {staff ? (
          <section className="flex flex-col gap-4">
            <h2 className="font-bold">{staff.name}の登録情報</h2>
            {profile ? (
              <>
                <p className="text-sm">
                  {Object.hasOwn(EMPLOYMENT_LABELS, profile.employmentType) &&
                    EMPLOYMENT_LABELS[profile.employmentType as keyof typeof EMPLOYMENT_LABELS]}
                </p>
                {profile.addressMunicipality ? (
                  <MaskedValue
                    masked={profile.addressMunicipality}
                    reveal={revealEmployeeDataAction.bind(null, staff.id, "address")}
                  />
                ) : null}
                {profile.bankMasked ? (
                  <MaskedValue
                    masked={profile.bankMasked}
                    reveal={revealEmployeeDataAction.bind(null, staff.id, "bank")}
                  />
                ) : null}
                {profile.checklist &&
                typeof profile.checklist === "object" &&
                !Array.isArray(profile.checklist) ? (
                  <Checklist
                    employeeId={staff.id}
                    checks={profile.checklist as Record<string, boolean>}
                  />
                ) : null}
              </>
            ) : null}
            {filings.length ? (
              <>
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <h3 className="font-bold">届出の元データ</h3>
                  {features.books ? (
                    <ButtonLink href="/calendar" size="sm">
                      期限を見る
                    </ButtonLink>
                  ) : null}
                </div>
                <ul className="divide-y divide-border text-sm">
                  {filings.map(([key, label]) => {
                    const slot = slots.get(key);
                    const item = deadlines.find(
                      (row) => row.ruleKey === (key === "separation" ? separation : slot?.ruleKey),
                    );
                    const due = slot?.dueDate ?? (item && fromDbDate(item.dueDate));
                    return (
                      <li key={key} className="flex flex-wrap justify-between gap-3 py-3">
                        <span>
                          {label}
                          {due && ` · 期限 ${displayDate(due)}`}
                          {item?.completedAt && " · 完了"}
                        </span>
                        <span className="flex gap-3">
                          <Link
                            href={`/payroll/employees/onboarding/filings/${staff.id}/${key}?format=csv`}
                            className="underline underline-offset-4"
                          >
                            CSV
                          </Link>
                          <Link
                            href={`/payroll/employees/onboarding/filings/${staff.id}/${key}?format=pdf`}
                            className="underline underline-offset-4"
                          >
                            PDF
                          </Link>
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </>
            ) : null}
          </section>
        ) : null}
      </div>
    </>
  );
}
