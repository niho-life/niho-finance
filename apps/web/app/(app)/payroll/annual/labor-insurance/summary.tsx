import { formatYen } from "@niho-finance/ledger";
import {
  add,
  formatRational,
  mul,
  ratio,
  type LaborYear,
  type Rational,
} from "@niho-finance/payroll";
import Link from "next/link";
import { formatDate } from "@/lib/format";

type Totals = Omit<LaborYear, "persons">;
const yen = (amount: bigint) => `${formatYen(amount)} 円`;
const rate = (value: Rational) => formatRational(mul(value, ratio(1000n)), 2);

function Premium({ value, final }: { value: Totals; final: boolean }) {
  const premium = final ? value.final : value.estimate;
  const rates = final ? value.previousRates : value.rates;
  const rows: [string, bigint, Rational, bigint][] = [
    ["労災保険", premium.laborBase, rates.workersRate, premium.workers],
    ["雇用保険", premium.employmentBase, rates.employmentRate, premium.employment],
  ];
  if (final)
    rows.push(["一般拠出金", premium.laborBase, value.contributionRate, value.contribution]);
  return (
    <div className="space-y-2">
      <h3 className="font-bold">
        {final ? "確定保険料" : "概算保険料"} <span className="num">{yen(premium.total)}</span>
      </h3>
      <table className="w-full table-fixed text-right text-sm">
        <thead className="text-xs text-muted">
          <tr>
            <th scope="col" className="w-[26%] py-1 text-left">
              区分
            </th>
            <th scope="col">賃金総額（千円）</th>
            <th scope="col" className="w-[20%]">
              料率（‰）
            </th>
            <th scope="col">保険料（円）</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([label, base, r, amount]) => (
            <tr key={label} className="border-t border-border">
              <th scope="row" className="py-1.5 text-left font-normal">
                {label}
              </th>
              <td className="num break-all">{formatYen(base / 1000n)}</td>
              <td className="num">{rate(r)}</td>
              <td className="num break-all">{formatYen(amount)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {premium.combined && (
        <p className="text-sm text-muted">
          合算料率 {rate(add(rates.workersRate, rates.employmentRate))} ‰
        </p>
      )}
    </div>
  );
}
export function RenewalSummary({
  result,
  problems,
  declaredMissing,
  delta,
  version,
  ratesChanged,
}: {
  result: Totals | null;
  problems: { message: string; href: string }[];
  declaredMissing: boolean;
  delta: { labor: bigint; employment: bigint } | null;
  version: number;
  ratesChanged: boolean;
}) {
  return (
    <>
      <section className="space-y-3">
        <h2 className="font-extrabold">納付額</h2>
        {problems.map(({ message, href }) => (
          <p role="alert" key={message}>
            <Link className="underline" href={href}>
              {message}
            </Link>
          </p>
        ))}
        {result && declaredMissing && (
          <p role="alert">
            <a href="#declared" className="underline">
              申告済概算保険料が未入力
            </a>
          </p>
        )}
        {result && !declaredMissing && (
          <div className="grid gap-3 sm:grid-cols-3">
            {result.payments.map((p, index) => (
              <div key={p.dueDate} className="rounded-lg border border-border p-3">
                <p className="text-sm">
                  第 {index + 1} 期 · {formatDate(p.dueDate)}
                </p>
                <p className="num break-all text-xl font-extrabold">{yen(p.amount)}</p>
              </div>
            ))}
          </div>
        )}
        {ratesChanged && <p role="status">保存後の料率変更</p>}
        {delta && (
          <p role="status">
            保存額との差額（第 {version} 版） 労災 {yen(delta.labor)} ・雇用 {yen(delta.employment)}
          </p>
        )}
      </section>
      {result && (
        <section className="space-y-4">
          <h2 className="font-extrabold">申告書の記入額</h2>
          <Premium value={result} final />
          <Premium value={result} final={false} />
          <dl className="grid grid-cols-2 gap-2 text-sm">
            {[
              ["常時使用労働者数", `${result.workers} 人`],
              ["被保険者数", `${result.insured} 人`],
              ["申告済概算保険料", declaredMissing ? "未入力" : yen(result.declared)],
              ["不足額", declaredMissing ? "—" : yen(result.shortage)],
              ["充当額", declaredMissing ? "—" : yen(result.credit)],
              ["還付額", declaredMissing ? "—" : yen(result.refund)],
            ].map(([label, value]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd className="num break-all font-bold">{value}</dd>
              </div>
            ))}
          </dl>
        </section>
      )}
    </>
  );
}
