import { fromDbDateOrNull } from "@niho-finance/db";
import {
  getPayrollSettings,
  loadEmployeeDetail,
  loadEmployeeAnnualPay,
  todayInJapan,
} from "@niho-finance/db";
import { formatYenInput } from "@niho-finance/ledger";
import { SHORT_TIME_LABELS, ABSENCE_LABELS, EMPLOYMENT_LABELS } from "@niho-finance/payroll";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ProfileChangeFields } from "@/app/me/profile/change-fields";
import { ButtonLink } from "@/components/ui/button";
import { Table, TableHead, TableRow, Td, Th } from "@/components/ui/table";
import { authorize, requirePageRole } from "@/lib/authz";
import { db, loadCompanyFeatures } from "@/lib/data";
import { formatAmountDisplay, formatDate, formatDateTime, formatPeriod } from "@/lib/format";
import { Section } from "../../_components/section";
import { TAX_COLUMN_LABELS, WORKER_KIND_LABELS } from "../../_lib/labels";
import { EmployeeEditor, type EmployeeRow } from "../employee-sheet";
import { gradeTool } from "../grade-tool";
import { STATUS } from "../onboarding/status";
import { changeProfileAction, searchEmployeeBankAction } from "../profile-changes/actions";
import { wageDefaults, commuteDisplay } from "../wage-values";

export const metadata = { title: "従業員" };

const columns = { columns: "repeat(3,minmax(0,1fr))", mobileColumns: "minmax(0,1fr) auto" };
const fields = "grid grid-cols-2 gap-3 text-sm lg:grid-cols-3";
const link = "min-h-11";
const joined = (value: boolean) => (value ? "加入" : "未加入");

export default async function EmployeePage({ params }: { params: Promise<{ id: string }> }) {
  await requirePageRole("payroll");
  const actor = await authorize("payroll", { registerFirstOwner: false });
  const { id } = await params;
  const prisma = await db();
  const detail = await loadEmployeeDetail(prisma, id, actor);
  if (!detail) {
    const missing = await prisma.employee.findUnique({
      where: { id, payrollReady: false },
      select: { id: true, name: true, kind: true, hiredOn: true, leftOn: true, isActive: true },
    });
    if (!missing) notFound();
    return (
      <EmployeeEditor
        key={id}
        gradeTool={gradeTool((await getPayrollSettings(prisma)).kenpoPrefecture)}
        employee={{
          ...missing,
          hiredOn: fromDbDateOrNull(missing.hiredOn) ?? "",
          leftOn: fromDbDateOrNull(missing.leftOn) ?? "",
          ...wageDefaults(),
          birthDate: "",
          basePay: "",
          commuteAllowance: "",
          socialInsured: true,
          insuredFrom: "",
          healthSmr: "",
          pensionSmr: "",
          employmentInsured: missing.kind === "employee",
          taxColumn: "kou",
          dependents: 0,
          residentTax: "",
        }}
        meta="給与の情報が未登録"
        history={null}
        retirementStatus="—"
        missing
      >
        {null}
      </EmployeeEditor>
    );
  }
  const [settings, features] = await Promise.all([
    getPayrollSettings(prisma),
    loadCompanyFeatures(),
  ]);
  const { employee, profile, notice, revision, absences, onboarding, payments, remuneration } =
    detail;
  const year = features.payroll ? Number(todayInJapan().slice(0, 4)) : null;
  const annual = year ? await loadEmployeeAnnualPay(prisma, id, year) : null;
  const officer = employee.kind === "officer";
  const href = `/payroll/employees/${id}`;
  const employment = EMPLOYMENT_LABELS[profile?.employmentType as keyof typeof EMPLOYMENT_LABELS];
  const meta = [
    WORKER_KIND_LABELS[employee.kind],
    employment,
    `${officer ? "就任日" : "入社日"} ${formatDate(employee.hiredOn)}`,
    employee.leftOn ? `${officer ? "退任日" : "退職日"} ${formatDate(employee.leftOn)}` : "",
    employee.isActive ? "" : "無効",
  ]
    .filter(Boolean)
    .join(" · ");
  const row: EmployeeRow = {
    id,
    name: employee.name,
    kind: employee.kind,
    birthDate: employee.birthDate,
    hiredOn: employee.hiredOn ?? "",
    leftOn: employee.leftOn ?? "",
    isActive: employee.isActive,
    ...wageDefaults(employee),
    basePay: formatYenInput(employee.basePay),
    commuteAllowance: formatYenInput(employee.commuteAllowance),
    socialInsured: employee.socialInsured,
    insuredFrom: employee.insuredFrom ?? "",
    healthSmr: formatYenInput(employee.healthSmr),
    pensionSmr: formatYenInput(employee.pensionSmr),
    employmentInsured: employee.employmentInsured,
    taxColumn: employee.taxColumn,
    dependents: employee.dependents,
    residentTax: formatYenInput(employee.residentTax),
  };
  const commute = commuteDisplay(row);
  const insured = employee.socialInsured;
  const health = remuneration ? remuneration.health : employee.healthSmr;
  const pension = remuneration ? remuneration.pension : employee.pensionSmr;
  const pay = employee.payType === "monthly" ? employee.basePay : employee.unitPay;
  const payLabel = { monthly: "月給", daily: "日給", hourly: "時給" }[employee.payType];
  const history = (
    <Section
      title="支給の履歴"
      action={
        <ButtonLink className={link} href="/payroll/history">
          支給の履歴を開く
        </ButtonLink>
      }
    >
      {payments.length ? (
        <Table label="支給の履歴">
          <TableHead {...columns}>
            <Th>支給月</Th>
            <Th align="right" sm="hide">
              総支給（円）
            </Th>
            <Th align="right">差引支給（円）</Th>
          </TableHead>
          {payments.map(({ id: runId, month, grossPay, netPay }) => (
            <TableRow key={runId} {...columns}>
              <Td>
                <Link
                  className="inline-flex min-h-11 items-center font-bold underline underline-offset-4"
                  href={`/payroll/runs/${runId}/payslips/${id}`}
                >
                  {formatDate(month)}
                </Link>
                <span className="block text-xs text-muted md:hidden">
                  総支給 {formatAmountDisplay(grossPay)} 円
                </span>
              </Td>
              <Td sm="hide" align="right">
                {formatAmountDisplay(grossPay)}
              </Td>
              <Td align="right" label="差引支給">
                {formatAmountDisplay(netPay)}
              </Td>
            </TableRow>
          ))}
        </Table>
      ) : (
        <p className="text-sm">—</p>
      )}
    </Section>
  );
  return (
    <EmployeeEditor
      key={id}
      employee={row}
      gradeTool={gradeTool(settings.kenpoPrefecture)}
      meta={meta}
      history={history}
      retirementStatus={detail.retirement ? "支給済み" : employee.leftOn ? "未支給" : "—"}
    >
      <Section title="給与の条件">
        <dl className={fields}>
          <div>
            <dt className="text-muted">{payLabel}（円）</dt>
            <dd className="num">{formatAmountDisplay(pay)}</dd>
          </div>
          <div>
            <dt className="text-muted">
              通勤手当{employee.commuteDaily ? "（日額・円）" : "（月額・円）"}
            </dt>
            <dd className="num">{formatAmountDisplay(employee.commuteAllowance)}</dd>
            {commute && (
              <dd className={`text-sm break-words ${commute.warning ? "text-danger" : ""}`}>
                {commute.text}
              </dd>
            )}
          </div>
          <div>
            <dt className="text-muted">源泉徴収</dt>
            <dd>
              {TAX_COLUMN_LABELS[employee.taxColumn]} · 扶養親族等 {employee.dependents} 人
            </dd>
          </div>
          <div>
            <dt className="text-muted">住民税（月額・円）</dt>
            <dd className="num">{formatAmountDisplay(employee.residentTax)}</dd>
          </div>
          {(["payment", "deduction"] as const).map((kind) => {
            const items = detail.allowances.filter(({ allowance }) => allowance.kind === kind);
            return (
              <div key={kind} className="min-w-0 break-words">
                <dt className="text-muted">{kind === "payment" ? "固定手当" : "固定控除"}（円）</dt>
                <dd>
                  {items.length
                    ? items.map(({ allowance, amount }) => (
                        <div key={allowance.name}>
                          {allowance.name}{" "}
                          <span className="num">{formatAmountDisplay(amount)}</span>
                        </div>
                      ))
                    : "—"}
                </dd>
              </div>
            );
          })}
        </dl>
      </Section>
      {annual && (
        <Section
          title={`${year} 年の支給`}
          action={
            <ButtonLink href={`/payroll/settings/prior-pay?employee=${encodeURIComponent(id)}`}>
              導入前の給与を開く
            </ButtonLink>
          }
        >
          <dl className={fields}>
            {(
              [
                ["課税支給", annual.pay],
                ["賞与", annual.bonus],
                ["社会保険料等", annual.socialInsurance],
                ["源泉所得税", annual.withheld],
              ] as const
            ).map(([label, value]) => (
              <div key={label}>
                <dt>{label}（円）</dt>
                <dd className="num break-all">{formatAmountDisplay(value)}</dd>
              </div>
            ))}
          </dl>
          {annual.runs.some((row) => row.prior) ? (
            <p className="mt-2 text-sm text-muted">導入前の給与を含む</p>
          ) : null}
        </Section>
      )}
      <Section title="社会保険・雇用保険">
        <dl className={fields}>
          <div>
            <dt className="text-muted">社会保険</dt>
            <dd>{joined(insured)}</dd>
          </div>
          {insured && employee.shortTime !== "regular" && (
            <div>
              <dt className="text-muted">短時間の区分</dt>
              <dd>{SHORT_TIME_LABELS[employee.shortTime]}</dd>
            </div>
          )}
          <div>
            <dt className="text-muted">資格取得日</dt>
            <dd>{formatDate(employee.insuredFrom)}</dd>
          </div>
          <div>
            <dt className="text-muted">雇用保険</dt>
            <dd>{joined(employee.employmentInsured)}</dd>
          </div>
          <div>
            <dt className="text-muted">標準報酬月額・健康保険（円）</dt>
            <dd className="num">{formatAmountDisplay(insured ? health : null)}</dd>
          </div>
          <div>
            <dt className="text-muted">標準報酬月額・厚生年金（円）</dt>
            <dd className="num">{formatAmountDisplay(insured ? pension : null)}</dd>
          </div>
          <div>
            <dt className="text-muted">適用月</dt>
            <dd>{formatDate(insured ? remuneration?.effectiveMonth : null)}</dd>
          </div>
        </dl>
      </Section>
      <Section
        title="本人の情報"
        action={
          <ProfileChangeFields
            save={changeProfileAction.bind(null, id)}
            searchBank={searchEmployeeBankAction}
          />
        }
      >
        <dl className={fields + " break-words"}>
          <div>
            <dt className="text-muted">住所（市区町村）</dt>
            <dd>{profile?.addressMunicipality || "—"}</dd>
          </div>
          <div>
            <dt className="text-muted">振込口座</dt>
            <dd>{profile?.bankMasked || "—"}</dd>
          </div>
          {features.segments ? (
            <div>
              <dt className="text-muted">セグメント</dt>
              <dd>{profile?.defaultSegment?.name || "—"}</dd>
            </div>
          ) : null}
        </dl>
      </Section>
      {officer ? (
        <Section
          title="報酬の改定"
          action={
            <ButtonLink className={link} href={`${href}/officer`}>
              報酬の改定を開く
            </ButtonLink>
          }
        >
          <dl className={fields}>
            <div>
              <dt className="text-muted">報酬月額（円）</dt>
              <dd className="num">{formatAmountDisplay(revision?.amount ?? employee.basePay)}</dd>
            </div>
            <div>
              <dt className="text-muted">適用月</dt>
              <dd>{formatDate(revision?.firstPayMonth)}</dd>
            </div>
          </dl>
        </Section>
      ) : (
        <Section
          title="労働条件"
          action={
            <ButtonLink className={link} href={`${href}/terms`}>
              労働条件を開く
            </ButtonLink>
          }
        >
          <dl className={fields}>
            <div>
              <dt className="text-muted">通知書の発行日</dt>
              <dd>{notice ? formatDateTime(notice.issuedAt).slice(0, 10) : "—"}</dd>
            </div>
            <div>
              <dt className="text-muted">交付方法</dt>
              <dd>{notice ? (notice.consentAt ? "電子交付" : "紙交付") : "—"}</dd>
            </div>
          </dl>
        </Section>
      )}
      <Section
        title="休業"
        action={
          <ButtonLink className={link} href={`${href}/leave`}>
            休業を開く
          </ButtonLink>
        }
      >
        <ul className="space-y-2 text-sm">
          {absences.length ? (
            absences.map(({ id: absenceId, kind, from, through, endedOn }) => (
              <li key={absenceId}>
                {ABSENCE_LABELS[kind]} · {formatPeriod(from, through)}
                {endedOn ? "" : "（予定）"}
              </li>
            ))
          ) : (
            <li>なし</li>
          )}
        </ul>
      </Section>
      <Section
        title="入社・退社の手続き"
        action={
          <ButtonLink
            className={link}
            href={`/payroll/employees/onboarding?employee=${encodeURIComponent(id)}`}
          >
            手続きを開く
          </ButtonLink>
        }
      >
        <p className="text-sm">{onboarding ? STATUS[onboarding] : "—"}</p>
      </Section>
    </EmployeeEditor>
  );
}
