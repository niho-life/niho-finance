import { BooksLink } from "@/components/app-shell/books-context";
import { loadOfficerPay, SettingsError } from "@niho-finance/db";
import { displayDate, formatYen } from "@niho-finance/ledger";
import { OFFICER_REVISION_LABELS, yearMonthLabel } from "@niho-finance/payroll";
import { notFound } from "next/navigation";
import { PayrollHeader } from "../../../_components/payroll-header";
import { requirePageRole, authorize } from "@/lib/authz";
import { db } from "@/lib/data";
import { OfficerForms } from "./forms";

export default async function OfficerPayPage({ params }: { params: Promise<{ id: string }> }) {
  await requirePageRole("payroll");
  await authorize("payroll");
  const { id } = await params;
  const data = await loadOfficerPay(await db(), id).catch((error: unknown) => {
    if (error instanceof SettingsError) notFound();
    throw error;
  });
  return (
    <>
      <PayrollHeader
        section="employees"
        title={`${data.name}の役員報酬`}
        back={{ href: `/payroll/employees/${id}`, label: data.name }}
      />
      <div className="flex min-w-0 flex-col gap-6">
        <p className="text-sm text-muted">
          就任日 {data.hiredOn ? displayDate(data.hiredOn) : "未登録"}
          {data.leftOn ? ` · 退任日 ${displayDate(data.leftOn)}` : ""}
        </p>
        <OfficerForms
          employeeId={data.employeeId}
          basePay={String(data.revisions.at(-1)?.amount ?? data.basePay)}
          hiredOn={data.hiredOn}
          terms={data.terms}
        />
        {data.revisions.length ? (
          <section>
            <h2 className="font-bold">報酬の改定</h2>
            <ul className="divide-y divide-border text-sm">
              {data.revisions.map((revision) => (
                <li key={revision.firstPayMonth} className="py-3">
                  <p className="font-bold">
                    {yearMonthLabel(revision.firstPayMonth)}から {formatYen(revision.amount)} 円
                  </p>
                  <p>
                    決議日 {displayDate(revision.decisionOn)} ·{" "}
                    {OFFICER_REVISION_LABELS[revision.reason]}
                  </p>
                  {revision.review?.warning === "late" ? (
                    <>
                      <p className="font-bold text-warn">
                        月額の差 {formatYen(revision.review.difference)}{" "}
                        円が損金にならない見込みです
                      </p>
                      <details>
                        <summary className="cursor-pointer">判定の根拠</summary>
                        <p>
                          期首から 3 か月後の決議 · 判定日 {displayDate(revision.review.deadline)}
                        </p>
                      </details>
                    </>
                  ) : null}
                </li>
              ))}
            </ul>
          </section>
        ) : null}
        {data.payments.length ? (
          <section>
            <h2 className="font-bold">各月の支給</h2>
            <ul className="divide-y divide-border text-sm">
              {data.payments.map(({ from, through, amount }) => (
                <li key={from} className="py-2">
                  {yearMonthLabel(from)}
                  {through !== from ? `〜${yearMonthLabel(through)}` : ""} {formatYen(amount)} 円
                </li>
              ))}
            </ul>
            {data.variance.length ? (
              <p className="text-sm text-warn">
                報酬が揃わない月{" "}
                {data.variance.map(({ month }) => yearMonthLabel(month)).join("、")}
              </p>
            ) : null}
          </section>
        ) : null}
        {data.deadlines.length ? (
          <section>
            <div className="flex flex-wrap justify-between gap-2">
              <h2 className="font-bold">届出の期限</h2>
              <BooksLink href="/calendar" className="text-sm underline underline-offset-4">
                期限を見る
              </BooksLink>
            </div>
            <ul className="divide-y divide-border text-sm">
              {data.deadlines.map((row) => (
                <li key={row.id} className="py-2">
                  <p>
                    {row.title} · {displayDate(row.dueDate)}
                    {row.completedAt ? "（完了）" : ""}
                  </p>
                  {row.note ? <p className="text-warn">{row.note}</p> : null}
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </div>
    </>
  );
}
