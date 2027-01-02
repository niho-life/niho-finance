"use client";
import type { loadLaborRenewal } from "@niho-finance/db";
import { formatYen, parseYenInput, type CalendarDate } from "@niho-finance/ledger";
import {
  calculateLaborYear,
  yearMonthLabel,
  type LaborChoices,
  type LaborYear,
} from "@niho-finance/payroll";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button, ButtonLink } from "@/components/ui/button";
import { Checkbox, FormField, Input, Select } from "@/components/ui/form";
import { useToast } from "@/components/ui/toast";
import { saveRenewalAction } from "./actions";
import { RenewalSummary } from "./summary";
import { Payment } from "./payment";

type State = Awaited<ReturnType<typeof loadLaborRenewal>>;
type Correction = { labor: string; employment: string; reason: string };
const yen = (value: bigint) => formatYen(value) + " 円";
function WageField({
  id,
  label,
  value,
  set,
}: {
  id: string;
  label: string;
  value: string;
  set: (text: string) => void;
}) {
  return (
    <FormField htmlFor={id} label={label}>
      <Input
        className="max-w-60"
        id={id}
        inputMode="numeric"
        value={value}
        onChange={(e) => set(e.target.value)}
      />
    </FormField>
  );
}

function Person({
  person,
  correction,
  change,
}: {
  person: LaborYear["persons"][number];
  correction: Correction | undefined;
  change: (next: Correction | undefined) => void;
}) {
  const id = person.employeeId;
  const fallback = person.months.filter((row) => row.fallback).map((row) => row.month);
  return (
    <details className="border-b border-border py-2">
      <summary className="cursor-pointer">
        <span className="inline-grid w-[90%] grid-cols-3 gap-1 align-top text-sm">
          <span className="break-words">{person.name}</span>
          <span className="num break-all text-right">{yen(person.labor)}</span>
          <span className="num break-all text-right">{yen(person.employment)}</span>
        </span>
      </summary>
      <div className="space-y-2 py-3 text-sm">
        {fallback.length > 0 && (
          <p className="text-muted">
            締め日未登録・支給月で集計
            {fallback.length < person.months.length &&
              ` ${Array.from(new Set(fallback)).map(yearMonthLabel).join("、")}`}
          </p>
        )}
        {person.months.map((row, index) => (
          <div key={index} className="flex flex-wrap justify-between gap-1">
            <span>
              {yearMonthLabel(row.month)} {row.prior ? "導入前 " : ""}
              {row.bonus ? "賞与" : "給与"} {row.insured || person.officer ? "" : "雇用保険対象外"}
            </span>
            <span className="num ml-auto break-all">{yen(row.amount)}</span>
          </div>
        ))}
        {person.officer && (
          <>
            <Checkbox
              label="兼務役員の対象額を指定する"
              checked={Boolean(correction)}
              onChange={(e) =>
                change(
                  e.target.checked
                    ? {
                        labor: String(person.labor),
                        employment: String(person.employment),
                        reason: "",
                      }
                    : undefined,
                )
              }
            />
            {correction && (
              <div className="grid gap-2 sm:grid-cols-2">
                <WageField
                  id={id + "-labor"}
                  label="労災保険対象額（円）"
                  value={correction.labor}
                  set={(labor) => change({ ...correction, labor })}
                />
                <WageField
                  id={id + "-employment"}
                  label="雇用保険対象額（円）"
                  value={correction.employment}
                  set={(employment) => change({ ...correction, employment })}
                />
                <FormField label="調整理由" htmlFor={id + "-reason"} required>
                  <Input
                    maxLength={300}
                    id={id + "-reason"}
                    value={correction.reason}
                    onChange={(e) => change({ ...correction, reason: e.target.value })}
                  />
                </FormField>
              </div>
            )}
          </>
        )}
      </div>
    </details>
  );
}

export function RenewalEditor({
  data,
  wallets,
  today,
}: {
  data: State;
  wallets: { id: string; name: string }[];
  today: CalendarDate;
}) {
  const input = data.input!;
  const initial = data.result!;
  const router = useRouter();
  const toast = useToast();
  const [pending, start] = useTransition();
  const [error, setError] = useState("");
  const [dirty, setDirty] = useState(false);
  const [declared, setDeclared] = useState(data.declaredMissing ? "" : String(input.declared));
  const [forecast, setForecast] = useState(
    input.forecast
      ? { labor: String(input.forecast.labor), employment: String(input.forecast.employment) }
      : null,
  );
  const [refund, setRefund] = useState(input.refund);
  const [installments, setInstallments] = useState(input.installments);
  const [corrections, setCorrections] = useState<Record<string, Correction | undefined>>(() =>
    Object.fromEntries(
      input.adjustments.map((a) => [
        a.employeeId,
        { labor: String(a.labor), employment: String(a.employment), reason: a.reason },
      ]),
    ),
  );
  const declaredAmount = parseYenInput(declared);
  let choices: LaborChoices | null = null;
  let result: LaborYear | null = null;
  let problem = "";
  try {
    const amount = (text: string) => {
      const parsed = parseYenInput(text);
      if (parsed === null) throw new RangeError("対象額を円の整数で入力してください");
      return parsed;
    };
    const adjustments = Object.entries(corrections).flatMap(([employeeId, row]) =>
      row
        ? [
            {
              employeeId,
              labor: amount(row.labor),
              employment: amount(row.employment),
              reason: row.reason,
            },
          ]
        : [],
    );
    choices = {
      declared: declaredAmount ?? 0n,
      refund,
      installments,
      adjustments,
      forecast: forecast
        ? { labor: amount(forecast.labor), employment: amount(forecast.employment) }
        : null,
    };
    result = calculateLaborYear({ ...input, ...choices });
  } catch (error) {
    problem = error instanceof RangeError ? error.message : "賃金総額を確認してください";
  }
  const sameForecast =
    result && result.labor === result.laborWages && result.employment === result.employmentWages;
  const saved = data.version > 0 && !data.changed && !data.ratesChanged && !dirty;
  const persons = result?.persons ?? initial.persons;
  const gaps = (result ?? initial).missing;
  const missing = persons.filter((p) => p.months.some((row) => row.fallback));
  return (
    <div className="min-w-0 max-w-3xl space-y-6">
      <RenewalSummary
        {...data}
        result={result}
        declaredMissing={declaredAmount === null}
        problems={[
          ...(gaps.length
            ? [
                {
                  message: `${gaps.map((month) => Number(month.slice(5))).join("・")} 月の賃金の記録なし`,
                  href: "/payroll/settings/prior-pay",
                },
              ]
            : []),
          ...(problem
            ? [
                {
                  message: problem,
                  href: forecast && !problem.includes("兼務役員") ? "#forecast-labor" : "#wages",
                },
              ]
            : []),
        ]}
      />
      <fieldset
        disabled={pending}
        className="min-w-0 space-y-3"
        onChange={() => {
          setDirty(true);
          setError("");
        }}
      >
        <legend className="font-extrabold">入力</legend>
        <WageField
          id="declared"
          label={`申告済概算保険料（円）${data.previous !== null ? "・前年の記録 " + yen(data.previous) : ""}`}
          value={declared}
          set={setDeclared}
        />
        <div className="flex flex-wrap items-center gap-2">
          <span>
            見込賃金総額
            {!forecast
              ? " · 前年度と同額"
              : sameForecast
                ? " · 前年度の 50〜200% のため前年度の額で計算"
                : ""}
          </span>
          <Button
            size="sm"
            onClick={() => {
              setDirty(true);
              setForecast(
                forecast
                  ? null
                  : {
                      labor: String((result ?? initial).laborWages),
                      employment: String((result ?? initial).employmentWages),
                    },
              );
            }}
          >
            {forecast ? "前年度と同額に戻す" : "見込額を変更する"}
          </Button>
        </div>
        {forecast && (
          <div className="grid gap-2 sm:grid-cols-2">
            <WageField
              id="forecast-labor"
              label="労災保険（円）"
              value={forecast.labor}
              set={(labor) => setForecast({ ...forecast, labor })}
            />
            <WageField
              id="forecast-employment"
              label="雇用保険（円）"
              value={forecast.employment}
              set={(employment) => setForecast({ ...forecast, employment })}
            />
          </div>
        )}
        {result && declaredAmount !== null && result.credit + result.refund > 0n && (
          <FormField htmlFor="surplus" label="超過額の処理">
            <Select
              className="max-w-60"
              id="surplus"
              value={refund ? "refund" : "credit"}
              onChange={(e) => setRefund(e.target.value === "refund")}
            >
              <option value="credit">概算保険料に充当</option>
              <option value="refund">還付</option>
            </Select>
          </FormField>
        )}
        {result?.canSplit && (
          <Checkbox
            label="延納（3期）"
            checked={installments}
            onChange={(e) => setInstallments(e.target.checked)}
          />
        )}
      </fieldset>
      <section id="wages" className="space-y-2">
        <h2 className="font-extrabold">賃金の内訳</h2>
        {missing.length > 0 && (
          <p className="text-sm text-muted">締め日未登録・支給月で集計 {missing.length} 人</p>
        )}
        <div className="ml-[1em] grid w-[90%] grid-cols-3 gap-1 text-xs font-bold">
          <span>氏名</span>
          <span className="text-right">労災保険</span>
          <span className="text-right">雇用保険</span>
        </div>
        {persons.map((p) => (
          <Person
            key={p.employeeId}
            person={p}
            correction={corrections[p.employeeId]}
            change={(row) => {
              setCorrections({ ...corrections, [p.employeeId]: row });
              setDirty(true);
            }}
          />
        ))}
        {saved && (
          <div className="flex flex-wrap gap-2">
            {["csv", "pdf"].map((format) => (
              <ButtonLink
                size="sm"
                key={format}
                href={`/payroll/annual/labor-insurance/export?year=${data.year}&version=${data.version}&format=${format}`}
              >
                {format.toUpperCase()}を書き出す
              </ButtonLink>
            ))}
          </div>
        )}
      </section>
      <section className="space-y-3">
        {saved && <h2 className="font-extrabold">納付の仕訳</h2>}
        {(error || problem) && (
          <p role="alert" className="text-danger">
            {error || problem}
          </p>
        )}
        {!saved && (
          <Button
            variant="primary"
            disabled={pending || !result || !choices || declaredAmount === null}
            onClick={() =>
              start(async () => {
                const reply = await saveRenewalAction(data.year, data.token, choices!);
                if (!reply.ok) {
                  setError(reply.error);
                  return;
                }
                toast(`年度更新を保存しました（第 ${reply.data} 版）`);
                router.refresh();
              })
            }
          >
            年度更新を保存する
          </Button>
        )}
        {saved && result && data.carried === "partial" && result.declared > 0n && (
          <p role="alert">
            <Link className="underline" href={`?year=${data.year - 1}`}>
              {data.year - 1} 年度の納付の仕訳の登録・訂正が先
            </Link>
          </p>
        )}
        {saved &&
          result &&
          result.payments.map((payment, index) => (
            <Payment
              key={index}
              payment={payment}
              year={data.year}
              version={data.version}
              period={index + 1}
              posted={data.posted.find((row) => row.period === index + 1)}
              wallets={wallets}
              today={today}
              askDeclared={index === 0 && result.declared > 0n && data.carried === "none"}
              blocked={
                index === 0
                  ? result.declared > 0n && data.carried === "partial"
                  : !data.posted.some((row) => row.period === index && !row.outdated)
              }
            />
          ))}
      </section>
    </div>
  );
}
