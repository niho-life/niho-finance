import Link from "next/link";
import { PageHeader } from "@/components/ui/page-header";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/form";
import { leaveData, type Person } from "./data";
import { ListActions } from "./forms";

export const metadata = { title: "有給休暇" };

function Progress({ person }: { person: Person }) {
  const period = person.periods.at(-1);
  if (!period) return <>対象外</>;
  const [, month, day] = period.through.split("-");
  return (
    <>
      {period.status}・{Number(month)} 月 {Number(day)} 日まで {period.check && "確認"}
    </>
  );
}

export default async function LeavePage() {
  const data = await leaveData();
  const year = Number(data.today.slice(0, 4));
  const years = new Set([
    year,
    ...data.rows.flatMap((r) => [
      ...r.grants.map((g) => Number(g.baseOn.slice(0, 4))),
      ...r.history.map((h) => Number(h.date.slice(0, 4))),
    ]),
  ]);
  for (const row of data.rows)
    for (const grant of row.grants) {
      const last = Math.min(year, Number(grant.expiresOn.slice(0, 4)));
      for (let y = Number(grant.baseOn.slice(0, 4)); y <= last; y++) years.add(y);
    }
  return (
    <>
      <PageHeader title="有給休暇" actions={<ListActions data={data} />} />
      <div className="grid gap-3">
        {data.rows.map((row) => (
          <Link
            key={row.id}
            href={"/leave/" + row.id}
            className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 rounded-xl border border-border bg-surface p-3 text-sm hover:bg-surface-2 md:grid-cols-[minmax(0,1fr)_auto_1fr_1fr_1fr]"
          >
            <strong className="break-all">{row.name}</strong>
            <strong>残日数 {row.remaining} 日</strong>
            <span className="col-span-2 md:order-last md:col-span-1">
              <span className="text-muted">年 5 日 </span>
              <Progress person={row} />
            </span>
            <span className="col-span-2 md:col-span-1">
              {row.missingHire
                ? "入社日が未登録"
                : row.proposal
                  ? "次の付与 " + row.proposal.baseOn + "・" + row.proposal.days + " 日"
                  : "—"}
            </span>
            <span className="col-span-2 md:col-span-1">期限 90 日以内 {row.expiring} 日</span>
            {row.shortages.length > 0 && (
              <span className="col-span-full text-danger">
                前借り {row.shortages.map((s) => s.date + "・" + s.days + " 日").join("、")}
              </span>
            )}
          </Link>
        ))}
      </div>
      <form className="mt-6 flex flex-wrap items-center gap-2" action="/leave/export">
        <label className="flex items-center gap-2">
          管理簿
          <Select name="year" defaultValue={year}>
            {[...years]
              .sort((a, b) => b - a)
              .map((y) => (
                <option key={y} value={y}>
                  {y} 年
                </option>
              ))}
          </Select>
        </label>
        <Button type="submit" name="format" value="csv">
          CSV を出力する
        </Button>
        <Button type="submit" name="format" value="pdf">
          PDF を出力する
        </Button>
      </form>
    </>
  );
}
