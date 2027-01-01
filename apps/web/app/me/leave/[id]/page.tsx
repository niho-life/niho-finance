import { expenseReportHistory, fromDbDate, getLeaveRequest, todayInJapan } from "@niho-finance/db";
import { redirect } from "next/navigation";
import { selfServiceIdentity } from "@/lib/authz";
import { db, loadCompanyFeatures } from "@/lib/data";
import { formatDateTime } from "@/lib/format";
import { shortDate } from "@/components/attendance/time";
import { SelfServiceHeader } from "../../header";
import { Controls } from "../../attendance/corrections/[id]/controls";
import { reviewLeave } from "../actions";
import { description, period, status } from "../requests";
import { Cancel } from "./cancel";

export const metadata = { title: "休暇申請" };
export default async function LeaveRequestPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams?: Promise<{ from?: string }>;
}) {
  if (!(await loadCompanyFeatures()).paidLeave) redirect("/me");
  const actor = await selfServiceIdentity();
  const { id } = await params;
  const fromActions =
    (await searchParams)?.from === "actions" &&
    (actor.role === "owner" || actor.role === "accountant");
  const row = await getLeaveRequest(await db(), actor, id);
  const own = row.requestedBy === actor.id;
  const review = row.approverId === actor.id;
  const company = actor.role === "owner" || actor.role === "accountant";
  const days = row.dates.map(fromDbDate);
  const title = row.cancelOf ? "休暇取消申請" : "休暇申請";
  return (
    <div className="max-w-xl break-words">
      <SelfServiceHeader
        title={title}
        meta={status[row.status]}
        back={
          fromActions
            ? { href: "/actions?category=payment", label: "要対応" }
            : !company || own
              ? { href: "/me/leave", label: "休暇" }
              : row.status === "pending"
                ? { href: "/leave/requests", label: "承認待ち" }
                : { href: "/leave/" + row.employeeId, label: row.employee.name }
        }
      />
      <dl className="mb-5 grid grid-cols-2 gap-4 text-sm">
        <div>
          <dt className="text-muted">申請者</dt>
          <dd className="break-all">{row.employee.name}</dd>
        </div>
        <div>
          <dt className="text-muted">種類</dt>
          <dd>{description(row)}</dd>
        </div>
        {row.workOn ? (
          <>
            <div>
              <dt className="text-muted">{row.kind === "swap" ? "働く日" : "休日出勤日"}</dt>
              <dd>{shortDate(fromDbDate(row.workOn), true)}</dd>
            </div>
            <div>
              <dt className="text-muted">休む日</dt>
              <dd>
                {shortDate(
                  days.find((d) => d !== fromDbDate(row.workOn!))!,
                  true,
                )}
              </dd>
            </div>
            {row.warning && <p className="col-span-2 text-danger">{row.warning}</p>}
          </>
        ) : (
          <>
            <div className="col-span-2">
              <dt className="text-muted">期間</dt>
              <dd>{period(row)}</dd>
            </div>
            <div className="col-span-2">
              <dt className="text-muted">対象日</dt>
              <dd>{days.map((d) => shortDate(d, true)).join("、")}</dd>
            </div>
          </>
        )}
        {row.reason && (
          <div className="col-span-2">
            <dt className="text-muted">理由</dt>
            <dd className="whitespace-pre-wrap break-words">{row.reason}</dd>
          </div>
        )}
      </dl>
      {row.status === "pending" && (own || review) && (
        <Controls
          fromActions={fromActions}
          id={id}
          revision={row.revision}
          review={review}
          stale={false}
          submit={reviewLeave}
        />
      )}
      {row.cancellations.length > 0 && <p className="text-sm">取消申請中</p>}
      {row.status === "approved" && !row.cancelOf && !row.closed && (
        <Cancel
          id={id}
          revision={row.revision}
          own={own && !row.cancellations.length && row.changesFrom > todayInJapan()}
          company={company}
          period={description(row) + "・" + period(row)}
          label={row.kind === "swap" ? "振替を取り消す" : "取得を取り消す"}
        />
      )}
      <section className="mt-5 text-sm">
        <h2 className="font-bold">履歴</h2>
        <ul className="mt-2 grid gap-2">
          {expenseReportHistory(row.history).map(({ at, action, reason }, index) => (
            <li key={index}>
              {formatDateTime(at)} · {action}
              {reason && " · " + reason}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
