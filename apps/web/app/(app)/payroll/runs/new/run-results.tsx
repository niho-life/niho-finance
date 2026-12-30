import type { RunItemResultView } from "../../_lib/views";
export function Result({
  label,
  value,
  detail,
  strong = false,
}: {
  label: string;
  value: string | null;
  detail?: string | null;
  strong?: boolean;
}) {
  return (
    <div className="flex min-w-0 flex-col">
      <dt className="text-[11px] font-bold text-muted">{label}</dt>
      <dd className={`num text-[14px] ${strong ? "text-[16px] font-extrabold" : "font-bold"}`}>
        {value ?? "—"}
        {detail ? <span className="block text-[11px] font-normal text-muted">{detail}</span> : null}
      </dd>
    </div>
  );
}

export function Results({ result, stale }: { result: RunItemResultView | null; stale: boolean }) {
  return (
    <dl
      className={`grid grid-cols-2 gap-x-4 gap-y-2 rounded-lg bg-surface-2 px-3 py-2.5 sm:grid-cols-4 ${
        stale ? "opacity-60" : ""
      }`}
      aria-busy={stale}
    >
      <Result label="総支給（円）" value={result?.grossPay ?? null} />
      <Result
        label="社会保険（円）"
        value={result?.socialInsurance ?? null}
        detail={result?.socialInsuranceDetail}
      />
      <Result
        label="雇用保険（円）"
        value={result ? (result.employmentInsurance ?? "なし") : null}
      />
      <Result label="源泉の対象額（円）" value={result?.withholdingBase ?? null} />
      <Result
        label="源泉所得税（円）"
        value={result?.incomeTax ?? null}
        detail={result?.incomeTaxDetail}
      />
      <Result label="住民税（円）" value={result?.residentTax ?? null} />
      <Result label="控除計（円）" value={result?.totalDeductions ?? null} />
      <Result label="差引支給額（円）" value={result?.netPay ?? null} strong />
    </dl>
  );
}
