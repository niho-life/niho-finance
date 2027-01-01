import { leaveAmount } from "@niho-finance/payroll";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Metrics } from "@/components/attendance/summary";
import { shortDate } from "@/components/attendance/time";
import { InfoButton } from "@/components/ui/info-button";
import { Table, TableHead, TableRow, Td, Th } from "@/components/ui/table";
import { formatDate, formatPeriod } from "@/lib/format";
import { EmployeeSettings } from "../../attendance/settings/employee-settings";
import { WorkforceHeader } from "@/components/attendance/workforce-header";
import { leaveData, type Person } from "../data";
import { PersonActions, Cancel } from "../person-actions";
import { balanceMetrics, nextGrant } from "../summary";

export const metadata = { title: "有給休暇" };
const columns = {
  columns: "minmax(0,2fr) repeat(3,minmax(0,1fr)) minmax(0,1.4fr)",
  mobileColumns: "repeat(3,minmax(0,1fr))",
};
const grants = {
  ...columns,
  columns: "minmax(0,1.5fr) repeat(2,minmax(0,1fr)) minmax(0,1.5fr) 5rem",
};
const uses = { ...columns, columns: "minmax(0,1.5fr) minmax(0,1fr) minmax(0,2fr) 5rem" };

function Periods({ person }: { person: Person }) {
  return (
    <section className="grid gap-2">
      <h2 className="flex items-center gap-1 font-bold [&_[data-info-trigger]]:size-11">
        年 5 日
        {person.periods.some((p) => p.check) && (
          <InfoButton label="年 5 日">
            入社日が未登録のため、付与の合計が 10 日以上のときを対象にしています
          </InfoButton>
        )}
      </h2>
      {person.periods.length ? (
        <Table label="年 5 日">
          <TableHead {...columns}>
            <Th>期間</Th>
            <Th>必要</Th>
            <Th>取得</Th>
            <Th>残り</Th>
            <Th>状態</Th>
          </TableHead>
          {[...person.periods].reverse().map((p) => (
            <TableRow key={p.start} {...columns} className="min-h-11">
              <Td className="max-md:col-span-3">
                {formatPeriod(p.start, p.through)}
                {p.check && "・確認"}
              </Td>
              <Td label="必要">{p.required} 日</Td>
              <Td label="取得">{p.taken} 日</Td>
              <Td label="残り">{p.remaining} 日</Td>
              <Td
                className={
                  "max-md:col-span-3 " + (p.status === "期限切れで不足" ? "text-danger" : "")
                }
              >
                {p.status}
              </Td>
            </TableRow>
          ))}
        </Table>
      ) : (
        <p className="text-sm text-muted">対象外</p>
      )}
    </section>
  );
}

function Grants({ person }: { person: Person }) {
  return (
    <section className="grid gap-2">
      <h2 className="font-bold">付与</h2>
      {person.grants.length ? (
        <Table label="付与">
          <TableHead {...grants}>
            <Th>基準日</Th>
            <Th>付与</Th>
            <Th>残り</Th>
            <Th>期限</Th>
            <Th>取消</Th>
          </TableHead>
          {[...person.grants].reverse().map((g) => (
            <TableRow key={g.id} {...grants} className="min-h-11">
              <Td className="max-md:col-span-3">
                {formatDate(g.baseOn)}
                {g.openingUsed > 0 && (
                  <span className="block text-xs text-muted">導入前取得 {g.openingUsed} 日</span>
                )}
                {g.memo && <span className="block break-all text-xs text-muted">{g.memo}</span>}
              </Td>
              <Td label="付与">{g.days ? g.days + " 日" : "付与なし"}</Td>
              <Td label="残り">{g.days ? leaveAmount(g.remaining, g.remainingMinutes) : "—"}</Td>
              <Td label="期限" className="max-md:col-span-2">
                {g.days ? formatDate(g.expiresOn) : "—"}
              </Td>
              <Td className="text-right">
                <Cancel employeeId={person.id} grantId={g.id} date={g.baseOn} />
              </Td>
            </TableRow>
          ))}
        </Table>
      ) : (
        <p className="text-sm text-muted">付与はありません</p>
      )}
    </section>
  );
}

function Uses({ person, today }: { person: Person; today: string }) {
  const approved = new Map(
    person.approved.flatMap((row) => row.dates.map((date) => [date, row.id] as const)),
  );
  return (
    <section className="grid gap-2">
      <h2 className="font-bold">取得</h2>
      {person.history.length ? (
        <Table label="取得">
          <TableHead {...uses}>
            <Th>日付</Th>
            <Th>日数</Th>
            <Th>引いた付与</Th>
            <Th>取消</Th>
          </TableHead>
          {[...person.history].reverse().map((h) => (
            <TableRow key={h.date} {...uses} className="min-h-11">
              <Td className="max-md:col-span-2">
                {shortDate(h.date, true)}
                {h.date > today && <span className="ml-1 text-xs text-muted">予定</span>}
                <span className="ml-1 text-xs text-muted">{h.date.slice(0, 4)}年</span>
              </Td>
              <Td>{h.days === 0.5 ? "半日" : leaveAmount(h.days, h.minutes)}</Td>
              <Td className="max-md:col-span-2" label="引いた付与">
                {h.allocations.map((a) => (
                  <span className="block" key={a.baseOn}>
                    {formatDate(a.baseOn)}・{leaveAmount(a.days, a.minutes)}
                  </span>
                ))}
                {(h.shortage > 0 || h.shortageMinutes > 0) && (
                  <span className="block text-danger">
                    前借り {leaveAmount(h.shortage, h.shortageMinutes)}
                  </span>
                )}
              </Td>
              <Td className="text-right">
                {approved.has(h.date) ? (
                  <Link
                    className="inline-flex min-h-11 items-center"
                    href={"/me/leave/" + approved.get(h.date)}
                  >
                    申請
                  </Link>
                ) : (
                  <Cancel employeeId={person.id} date={h.date} />
                )}
              </Td>
            </TableRow>
          ))}
        </Table>
      ) : (
        <p className="text-sm text-muted">取得はありません</p>
      )}
    </section>
  );
}

function OtherLeaves({ rows }: { rows: Person["otherLeaves"] }) {
  if (!rows.length) return null;
  const columns = { columns: "minmax(0,1fr) minmax(0,2fr)" };
  const title = "特別休暇・振替・代休";
  return (
    <section className="grid min-w-0 gap-2">
      <h2 className="font-bold">{title}</h2>
      <Table label={title}>
        <TableHead {...columns}>
          <Th>種類</Th>
          <Th>日付</Th>
        </TableHead>
        {rows.map(({ id, name, dates, workOn }) => (
          <TableRow key={id} {...columns} className="relative min-h-11 hover:bg-surface-2">
            <Td>
              <Link
                href={"/me/leave/" + id}
                className="block break-all font-bold after:absolute after:inset-0"
              >
                {name}
              </Link>
            </Td>
            <Td>
              {dates.length > 1 && !workOn
                ? formatPeriod(dates[0]!, dates.at(-1)!) + "・" + dates.length + " 日"
                : dates.map((d) => (
                    <span key={d} className="block">
                      {formatDate(d)}
                      {workOn && (d === workOn ? " 勤務" : " 休み")}
                    </span>
                  ))}
            </Td>
          </TableRow>
        ))}
      </Table>
    </section>
  );
}

export default async function LeaveDetail({ params }: { params: Promise<{ employeeId: string }> }) {
  const { employeeId } = await params;
  const { rows, today, attendanceEnabled, hourlyLeaveEnabled, specialTypes } =
    await leaveData(employeeId);
  const person = rows[0];
  if (!person) notFound();
  return (
    <>
      <WorkforceHeader
        title="有給休暇"
        section="leave"
        meta={<span className="break-all">{person.name}</span>}
        back={{ href: "/leave", label: "有給休暇" }}
        actions={
          <PersonActions
            person={person}
            today={today}
            hourly={person.active && hourlyLeaveEnabled}
            attendance={person.active && attendanceEnabled && person.recordsAttendance}
            types={person.active ? specialTypes?.filter((t) => t.active) : []}
          />
        }
      />
      <div className="grid min-w-0 gap-5 break-words">
        <Metrics wide values={[...balanceMetrics(person), ["次の付与", nextGrant(person)]]} />
        {!attendanceEnabled && (
          <section className="grid gap-2">
            <h2 className="font-bold">所定労働</h2>
            <EmployeeSettings
              employeeId={person.id}
              terms={person.terms}
              individual={person.individual}
              recordsAttendance={person.recordsAttendance}
              leaveOnly
            />
          </section>
        )}
        <OtherLeaves rows={person.otherLeaves ?? []} />
        <Periods person={person} />
        <Grants person={person} />
        <Uses person={person} today={today} />
      </div>
    </>
  );
}
