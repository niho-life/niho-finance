"use client";
import Link from "next/link";
import { useState, useTransition } from "react";
import { formatHours, type CalendarDate } from "@niho-finance/ledger";
import type { HoursReport } from "@niho-finance/db";
import { formatAmountDisplay as yen, formatMonth } from "@/lib/format";
import { Button, ButtonLink } from "@/components/ui/button";
import { Input, Select, FormField, Textarea } from "@/components/ui/form";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useToast } from "@/components/ui/toast";
import { Sheet } from "@/components/ui/sheet";
import { Segmented } from "@/components/ui/segmented";
import { CustomerSheet } from "../fields";
import { closeAction, dealAction, closingWarningsAction } from "./actions";

type Deal = HoursReport["deals"][number];
function monthLabel(month: string) {
  return formatMonth((month + "-01") as CalendarDate);
}
function priorMonth(month: string) {
  const [year, m] = month.split("-").map(Number) as [number, number];
  return m === 1 ? `${year - 1}-12` : `${year}-${String(m - 1).padStart(2, "0")}`;
}
function DealEditor({ deal }: { deal: Deal }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <span className="mr-2 whitespace-nowrap">{deal.open ? "対象" : "対象外"}</span>
      <Button
        className="min-h-11 px-2"
        aria-label={deal.title + " の工数の対象を変更"}
        onClick={() => setOpen(true)}
      >
        変更
      </Button>
      {open && (
        <CustomerSheet title="工数の対象" close={() => setOpen(false)} save={dealAction}>
          <input type="hidden" name="dealId" value={deal.id} />
          <input type="hidden" name="hoursRevision" value={deal.revision} />
          <FormField label="工数の対象" htmlFor="isOpen">
            <Select
              className="min-h-11"
              id="isOpen"
              name="isOpen"
              defaultValue={deal.isOpen === null ? "auto" : deal.isOpen ? "yes" : "no"}
            >
              <option value="auto">自動</option>
              <option value="yes">対象にする</option>
              <option value="no">対象にしない</option>
            </Select>
          </FormField>
          <FormField label="予定の工数" htmlFor="plannedHours">
            <Input
              className="min-h-11"
              id="plannedHours"
              name="plannedHours"
              defaultValue={deal.plannedMinutes === null ? "" : formatHours(deal.plannedMinutes)}
            />
          </FormField>
        </CustomerSheet>
      )}
    </>
  );
}
function Closing({ data }: { data: HoursReport }) {
  const { month, closed, today } = data;
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [pending, start] = useTransition();
  const [error, setError] = useState("");
  const toast = useToast();
  const reopen = !!closed && month <= closed.slice(0, 7);
  const label = monthLabel(month) + (reopen ? "からの確定を戻す" : "までを確定");
  const [missing, setMissing] = useState<{ name: string; count: number }[]>([]);
  function show() {
    setError("");
    if (reopen) {
      setOpen(true);
      return;
    }
    start(async () => {
      const result = await closingWarningsAction(month);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setMissing(result.data);
      setOpen(true);
    });
  }
  return (
    <>
      {closed && (
        <span className="whitespace-nowrap">{monthLabel(closed.slice(0, 7))}まで確定済み</span>
      )}
      {month < today.slice(0, 7) && (
        <Button className="min-h-11" disabled={pending} onClick={show}>
          {label}
        </Button>
      )}
      {error && !open && <p role="alert">{error}</p>}
      <ConfirmDialog
        open={open}
        title={label}
        confirmLabel={label}
        onCancel={() => {
          setOpen(false);
          setError("");
        }}
        pending={pending}
        error={error}
        confirmDisabled={reopen && !reason.trim()}
        onConfirm={() =>
          start(async () => {
            const result = await closeAction({
              month: reopen ? priorMonth(month) : month,
              reason,
              expectedClosed: closed,
            });
            if (!result.ok) {
              setError(result.error);
              return;
            }
            setOpen(false);
            setReason("");
            setError("");
            toast(reopen ? "確定を戻しました" : "工数を確定しました");
          })
        }
      >
        {reopen ? (
          <>
            <p>
              {monthLabel(month)}からの工数を直せるようになります。
              {monthLabel(priorMonth(month))}までは確定のままです。
            </p>
            <label>
              理由
              <Textarea
                className="min-h-11"
                maxLength={500}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
            </label>
          </>
        ) : (
          <>
            <p>確定した月の工数と単価は変更できません。</p>
            {missing.length > 0 && (
              <p>
                未入力の日が {missing.reduce((n, p) => n + p.count, 0)} 日あります（
                {missing.map((p) => p.name + " " + p.count + " 日").join("、")}）。
              </p>
            )}
          </>
        )}
      </ConfirmDialog>
    </>
  );
}

type Person = HoursReport["people"][number];
type Detail = { name: string; key: string; rows: Person["rows"] };
function Filter({
  label,
  name,
  options,
  selected,
}: {
  label: string;
  name: string;
  options: { id: string; name: string }[];
  selected: string[];
}) {
  const [count, setCount] = useState(selected.length);
  return (
    <details
      className="min-w-0"
      name="hours-filter"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.currentTarget.open = false;
          e.currentTarget.querySelector("summary")?.focus();
        }
      }}
    >
      <summary className="flex min-h-11 cursor-pointer items-center rounded-lg border border-border px-3 font-bold">
        {label} {count ? count + " 件" : "すべて"}
      </summary>
      <div className="absolute inset-x-4 z-20 max-h-72 overflow-auto md:right-0 md:left-auto md:w-60 rounded-lg border border-border bg-surface p-2">
        {options.map((o) => (
          <label key={o.id} className="flex min-h-11 items-center gap-2">
            <input
              className="size-5 shrink-0"
              type="checkbox"
              name={name}
              value={o.id}
              defaultChecked={selected.includes(o.id)}
              onChange={(e) => setCount(count + (e.target.checked ? 1 : -1))}
            />
            {o.name}
          </label>
        ))}
      </div>
    </details>
  );
}
const sticky = "sticky left-0 z-10 w-28 min-w-28 bg-surface text-left md:w-52 md:min-w-52";
const sum = "w-20 min-w-20 bg-surface text-right md:sticky md:left-52 md:z-10";
function cells(
  data: HoursReport,
  values: Record<string, number>,
  missing: string[],
  show: (key: string) => void,
) {
  return data.columns.map(({ key, off }) => {
    const minutes = values[key];
    const empty = missing.some((d) => d.startsWith(key));
    return (
      <td key={key} className={off ? "bg-surface-2" : ""}>
        {minutes ? (
          <button
            className="min-h-11 w-full text-right text-primary-ink hover:underline"
            onClick={() => show(key)}
            aria-label={key + " " + formatHours(minutes) + "の内訳"}
          >
            {formatHours(minutes)}
          </button>
        ) : null}
        {empty && <span className="block text-center text-muted">未入力</span>}
      </td>
    );
  });
}
function ReportTable({ data, by }: { data: HoursReport; by: "person" | "deal" }) {
  const [detail, setDetail] = useState<Detail | null>(null);
  const deals = by === "deal";
  const work = !deals && data.attendance;
  const rows = deals ? data.deals : data.people;
  const totals = data.columns.map(({ key }) => rows.reduce((n, r) => n + (r.columns[key] ?? 0), 0));
  const hours = (n: number | null) => (n === null ? "—" : formatHours(n));
  return (
    <>
      <div className="max-w-full overflow-x-auto">
        <table className="w-max table-fixed text-sm tabular-nums [&_td]:px-2 [&_td]:py-1 [&_th]:px-2 [&_th]:py-2">
          <thead>
            <tr>
              <th className={sticky}>{deals ? "案件" : "利用者"}</th>
              <th className={sum}>合計</th>
              {deals ? (
                <>
                  <th>予定の工数</th>
                  <th>人件費（円）</th>
                  <th>工数の対象</th>
                </>
              ) : work ? (
                <>
                  <th>勤務時間</th>
                  <th>未入力の日</th>
                </>
              ) : null}
              {data.columns.map(({ key, off }) => (
                <th
                  key={key}
                  className={"w-20 whitespace-nowrap text-right " + (off ? "bg-surface-2" : "")}
                >
                  {data.unit === "day" ? Number(key.slice(-2)) + "日" : key.replace("-", "/")}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {deals
              ? data.deals.map((d) => (
                  <tr key={d.id} className="border-t border-border">
                    <th className={sticky}>
                      <Link
                        className="inline-flex min-h-11 items-center text-primary-ink"
                        href={"/customers/hours/deals/" + d.id}
                      >
                        {d.title}
                      </Link>
                      <p className="font-normal">{d.customerName}</p>
                    </th>
                    <td className={sum}>{hours(d.minutes)}</td>
                    <td className="text-right">{hours(d.plannedMinutes)}</td>
                    <td className="text-right">
                      {d.cost === null ? "時間単価がありません" : yen(d.cost)}
                    </td>
                    <td>
                      <DealEditor deal={d} />
                    </td>
                    {cells(data, d.columns, [], (key) =>
                      setDetail({
                        key,
                        name: d.title,
                        rows: data.people.flatMap((p) =>
                          p.rows
                            .filter((r) => r.key === "d:" + d.id && r.date.startsWith(key))
                            .map((r) => ({ ...r, title: p.name })),
                        ),
                      }),
                    )}
                  </tr>
                ))
              : data.people.map((p) => (
                  <tr key={p.id} className="border-t border-border">
                    <th className={sticky}>
                      <Link
                        className="inline-flex min-h-11 items-center text-primary-ink"
                        href={"/customers/hours/" + p.id + "?month=" + data.month}
                      >
                        {p.name}
                      </Link>
                    </th>
                    <td className={sum}>{hours(p.total)}</td>
                    {work && (
                      <>
                        <td className="text-right">{hours(p.worked)}</td>
                        <td className="text-right">{p.missing?.length ?? "—"}</td>
                      </>
                    )}
                    {cells(data, p.columns, p.missing ?? [], (key) =>
                      setDetail({
                        key,
                        name: p.name,
                        rows: p.rows.filter((r) => r.date.startsWith(key)),
                      }),
                    )}
                  </tr>
                ))}
            {work &&
              data.unregistered.map((p) => (
                <tr key={p.id} className="border-t border-border">
                  <th className={sticky}>
                    {p.name}
                    <p className="font-normal">利用者の登録がありません</p>
                  </th>
                  <td className={sum}>—</td>
                  <td className="text-right">{hours(p.worked)}</td>
                  <td className="text-right">{p.missing.length}</td>
                  {cells(data, {}, p.missing, () => {})}
                </tr>
              ))}
          </tbody>
          <tfoot>
            <tr className="border-t border-border font-bold">
              <th className={sticky}>合計</th>
              <td className={sum}>{hours(totals.reduce((a, b) => a + b, 0))}</td>
              {deals || work ? <td colSpan={deals ? 3 : 2} /> : null}
              {totals.map((n, i) => (
                <td key={data.columns[i]!.key} className="px-2 text-right">
                  {n ? hours(n) : ""}
                </td>
              ))}
            </tr>
          </tfoot>
        </table>
      </div>
      <Sheet
        open={!!detail}
        onClose={() => setDetail(null)}
        title={detail && detail.name + " " + detail.key.replaceAll("-", "/") + " 内訳"}
      >
        {detail?.rows.map((r, i) => (
          <section key={i} className="border-b border-border py-2">
            <div className="flex items-center justify-between gap-2">
              {!deals && r.key.startsWith("d:") ? (
                <Link
                  className="inline-flex min-h-11 items-center text-primary-ink"
                  href={"/customers/hours/deals/" + r.key.slice(2)}
                >
                  {r.title}
                </Link>
              ) : (
                <span>{r.title}</span>
              )}
              <span className="shrink-0 tabular-nums">{hours(r.minutes)}</span>
            </div>
            {data.unit === "month" && <p>{r.date.replaceAll("-", "/")}</p>}
            {r.note && <p>{r.note}</p>}
          </section>
        ))}
      </Sheet>
    </>
  );
}
export function HoursList({ data, by }: { data: HoursReport; by: "person" | "deal" }) {
  const { month, unit } = data;
  const params = new URLSearchParams({ month, by, unit });
  for (const id of data.userIds) params.append("user", id);
  for (const id of data.dealIds) params.append("deal", id);
  const href = (patch: Record<string, string>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) next.set(k, v);
    return "?" + next.toString();
  };
  return (
    <div className="min-w-0 space-y-4 [overflow-wrap:anywhere]">
      <div className="flex flex-wrap items-center gap-3">
        <Segmented
          label="行"
          options={[
            { label: "人ごと", href: href({ by: "person" }), current: by === "person" },
            { label: "案件ごと", href: href({ by: "deal" }), current: by === "deal" },
          ]}
        />
        <Segmented
          label="列"
          options={[
            { label: "日別", href: href({ unit: "day" }), current: unit === "day" },
            { label: "月別", href: href({ unit: "month" }), current: unit === "month" },
          ]}
        />
        <div className="flex flex-wrap items-center gap-2 md:ml-auto">
          <Closing key={month + data.closed} data={data} />
        </div>
      </div>
      <form
        className="relative flex flex-wrap items-center gap-2"
        key={"filter?" + params.toString()}
      >
        <input type="hidden" name="by" value={by} />
        <input type="hidden" name="unit" value={unit} />
        <ButtonLink className="min-h-11" href={href({ month: priorMonth(month) })}>
          前へ
        </ButtonLink>
        <Input
          className="min-h-11 w-40 min-w-0"
          type="month"
          name="month"
          aria-label="対象月"
          defaultValue={month}
          required
        />
        <ButtonLink
          className="min-h-11"
          href={href({
            month: new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 1))
              .toISOString()
              .slice(0, 7),
          })}
        >
          次へ
        </ButtonLink>
        <Filter label="利用者" name="user" options={data.peopleOptions} selected={data.userIds} />
        <Filter
          label="案件"
          name="deal"
          options={data.dealOptions.map((d) => ({
            id: d.id,
            name: d.title + " / " + d.customerName,
          }))}
          selected={data.dealIds}
        />
        <Button type="submit" className="min-h-11">
          表示
        </Button>
      </form>
      <ReportTable key={"table?" + params.toString()} data={data} by={by} />
    </div>
  );
}
