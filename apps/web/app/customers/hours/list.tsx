"use client";
import Link from "next/link";
import { useState, useTransition, type ReactNode } from "react";
import { formatHours, type CalendarDate } from "@niho-finance/ledger";
import type { HoursMonth } from "@niho-finance/db";
import { formatAmountDisplay as yen, formatMonth } from "@/lib/format";
import { Button, ButtonLink } from "@/components/ui/button";
import { Input, Select, FormField, Textarea } from "@/components/ui/form";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useToast } from "@/components/ui/toast";
import { CustomerSheet } from "../fields";
import { closeAction, dealAction, closingWarningsAction } from "./actions";

type Deal = HoursMonth["deals"][number];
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
function Closing({ data }: { data: HoursMonth }) {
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
type Row = { id: string; values: ReactNode[] };
function align(label: string) {
  return label === "顧客" ? "text-left" : "text-right";
}
function Rows({ labels, rows }: { labels: string[]; rows: Row[] }) {
  return (
    <>
      <table className="hidden w-full table-fixed text-sm tabular-nums xl:table">
        <thead>
          <tr>
            {labels.map((label, i) => (
              <th
                key={label}
                className={i === 0 ? "w-1/4 text-left" : "whitespace-nowrap " + align(label)}
              >
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id} className="border-t border-border">
              {r.values.map((value, i) => (
                <td
                  key={labels[i]}
                  className={i ? "py-2 pl-2 tabular-nums " + align(labels[i]!) : "py-2 pr-2"}
                >
                  {value}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <div className="xl:hidden">
        {rows.map((r) => (
          <section key={r.id} className="border-t border-border py-3">
            {r.values[0]}
            <dl>
              {r.values.slice(1).map((value, i) => (
                <div
                  key={labels[i + 1]}
                  className="flex flex-wrap items-center justify-between gap-2 py-1"
                >
                  <dt className="whitespace-nowrap text-muted">{labels[i + 1]}</dt>
                  <dd className="min-w-0 text-right tabular-nums">{value}</dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
      {!rows.length && <p>記録がありません</p>}
    </>
  );
}
export function HoursList({
  data,
  view,
  all = false,
}: {
  data: HoursMonth;
  view: "person" | "deal";
  all?: boolean;
}) {
  const { month } = data;
  const deals = view === "deal";
  const shown = data.deals.filter((d) => all || d.open || d.minutes > 0);
  const rows: Row[] = deals
    ? shown.map((d) => ({
        id: d.id,
        values: [
          <Link
            className="inline-flex min-h-11 items-center font-bold text-primary-ink"
            href={"/customers/hours/deals/" + d.id}
          >
            {d.title}
          </Link>,
          d.customerName,
          formatHours(d.minutes),
          d.plannedMinutes === null ? "—" : formatHours(d.plannedMinutes),
          d.cost === null ? (d.minutes ? "時間単価がありません" : "—") : yen(d.cost),
          <DealEditor deal={d} />,
        ],
      }))
    : [
        ...data.people.map((p) => ({
          id: p.id,
          values: [
            <Link
              className="inline-flex min-h-11 items-center font-bold text-primary-ink"
              href={"/customers/hours/" + p.id + "?month=" + month}
            >
              {p.name}
            </Link>,
            formatHours(p.project),
            formatHours(p.internal),
            formatHours(p.total),
            ...(data.attendance
              ? [p.worked === null ? "—" : formatHours(p.worked), p.missing?.length ?? "—"]
              : []),
          ],
        })),
        ...data.unregistered.map((p) => ({
          id: p.id,
          values: [
            <>
              {p.name}
              <p>利用者の登録がありません</p>
            </>,
            "—",
            "—",
            "—",
            formatHours(p.worked),
            p.missing.length,
          ],
        })),
      ];
  return (
    <div className="min-w-0 space-y-4 [overflow-wrap:anywhere]">
      <div className="flex flex-wrap items-center gap-2">
        <form className="flex min-w-0 gap-2">
          <input type="hidden" name="view" value={view} />
          <Input
            className="min-h-11 w-40 min-w-0"
            type="month"
            name="month"
            aria-label="対象月"
            defaultValue={month}
            required
          />
          <Button type="submit" className="min-h-11">
            表示
          </Button>
        </form>
        <ButtonLink className="min-h-11" href="/customers/hours/settings">
          設定を開く
        </ButtonLink>
        <ButtonLink className="min-h-11" href="/me/hours">
          工数を記録
        </ButtonLink>
        <Closing key={month + data.closed} data={data} />
      </div>
      <nav className="flex gap-3">
        {(["person", "deal"] as const).map((v) => (
          <Link
            key={v}
            href={"?month=" + month + "&view=" + v}
            className="inline-flex min-h-11 items-center aria-[current=page]:font-bold aria-[current=page]:text-primary-ink"
            aria-current={view === v ? "page" : undefined}
          >
            {v === "person" ? "人ごと" : "案件ごと"}
          </Link>
        ))}
      </nav>
      <Rows
        labels={
          deals
            ? ["案件", "顧客", "時間", "予定の工数", "人件費（円）", "工数の対象"]
            : [
                "利用者",
                "案件の合計",
                "社内業務の合計",
                "合計",
                ...(data.attendance ? ["勤務時間", "未入力の日"] : []),
              ]
        }
        rows={rows}
      />
      {deals && (all || shown.length < data.deals.length) && (
        <ButtonLink
          className="min-h-11"
          href={"?month=" + month + "&view=deal" + (all ? "" : "&all=1")}
        >
          {all ? "対象の案件だけを表示" : "対象外の案件も表示"}
        </ButtonLink>
      )}
    </div>
  );
}
