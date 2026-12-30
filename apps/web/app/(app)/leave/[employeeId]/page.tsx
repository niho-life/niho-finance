import { notFound } from "next/navigation";
import { PageHeader } from "@/components/ui/page-header";
import { leaveData } from "../data";
import { PersonActions, Cancel } from "../forms";

export const metadata = { title: "有給休暇の詳細" };
export default async function LeaveDetail({ params }: { params: Promise<{ employeeId: string }> }) {
  const { employeeId } = await params;
  const { rows, today } = await leaveData(employeeId);
  const person = rows[0];
  if (!person) notFound();
  return (
    <>
      <PageHeader
        title={person.name}
        back={{ href: "/leave", label: "有給休暇" }}
        actions={<PersonActions person={person} today={today} />}
      />
      <div className="grid gap-5 break-words">
        <h2 className="text-lg font-bold">残日数 {person.remaining} 日</h2>
        <section className="grid gap-2">
          <h2 className="font-bold">年 5 日</h2>
          {!person.periods.length && <p>対象外</p>}
          {person.periods.map((p) => (
            <div key={p.start} className="rounded-xl bg-surface p-3">
              <p>
                {p.start} 〜 {p.through}
              </p>
              <p>
                必要 {p.required} 日・取得済み {p.taken} 日・残り {p.remaining} 日
              </p>
              <strong>
                {p.status} {p.check && "確認"}
              </strong>
            </div>
          ))}
        </section>
        <section className="grid gap-2">
          <h2 className="font-bold">付与</h2>
          {person.grants.map((g) => (
            <div
              key={g.id}
              className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-surface p-3"
            >
              <div>
                <p>
                  基準日 {g.baseOn}・付与 {g.days} 日・残り {g.remaining} 日
                </p>
                <p>
                  期限 {g.expiresOn} {g.openingUsed > 0 && "・導入前取得 " + g.openingUsed + " 日"}
                </p>
                {g.memo && <p className="break-all">{g.memo}</p>}
              </div>
              <Cancel id={g.id} baseOn={g.baseOn} />
            </div>
          ))}
        </section>
        <section className="grid gap-2">
          <h2 className="font-bold">取得</h2>
          {person.history.map((h) => (
            <div key={h.date} className="rounded-xl bg-surface p-3">
              <strong>
                {h.date}・{h.days === 1 ? "1 日" : "半日"}
              </strong>
              {h.allocations.map((a) => (
                <p key={a.baseOn}>
                  基準日 {a.baseOn}・{a.days} 日
                </p>
              ))}
              {h.shortage > 0 && <p className="text-danger">前借り {h.shortage} 日</p>}
            </div>
          ))}
        </section>
      </div>
    </>
  );
}
