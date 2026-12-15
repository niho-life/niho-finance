import { loadConsumptionFiling, loadCorporateFiling } from "@niho-finance/db";
import { ButtonLink } from "@/components/ui/button";
import { InfoButton } from "@/components/ui/info-button";
import { db } from "@/lib/data";
import { ConsumptionFilingForm, CorporateFilingForm } from "./filing-form";
import { FilingValues } from "./values";

export async function FilingPanel({ fiscalYearId, no }: { fiscalYearId: string; no: number }) {
  const prisma = await db();
  const [{ filing, inputs }, consumption] = await Promise.all([
    loadCorporateFiling(prisma, fiscalYearId),
    loadConsumptionFiling(prisma, fiscalYearId),
  ]);
  const tax = consumption?.filing;
  if (!filing) return null;
  return (
    <section id="filing" className="mt-5 grid gap-3">
      <h2 className="flex items-center gap-1 text-lg font-bold">
        申告に入力する値
        <InfoButton label="申告に入力する値">
          金額は円です。値を押すとコピーできます。帳簿・申告の入力と、対象年度の記載要領を確かめてください。
        </InfoButton>
      </h2>
      <div className="flex flex-wrap items-center gap-2">
        <ButtonLink href="/settings/company#filing-shareholders" variant="secondary" size="sm">
          株主名簿を開く
        </ButtonLink>
        <div className="flex flex-wrap gap-2 text-sm">
          <a href={`/closing/filing-export?fy=${no}`} className="text-primary underline">
            法人税の転記値（CSV）
          </a>
          <a
            href={`/closing/filing-export?fy=${no}&kind=corporate-tax-adjustments`}
            className="text-primary underline"
          >
            申告調整（CSV）
          </a>
          <a
            href={`/closing/filing-export?fy=${no}&kind=eltax-inputs`}
            className="text-primary underline"
          >
            地方税の転記値（CSV）
          </a>
        </div>
      </div>
      <CorporateFilingForm fiscalYearId={fiscalYearId} inputs={inputs} />
      <FilingValues sections={filing.sections} />
      {tax && consumption ? (
        <section id="consumption-filing" className="grid gap-2">
          <h3 className="font-bold">消費税の申告</h3>
          <div className="flex flex-wrap gap-3 text-sm">
            <a
              href={`/closing/filing-export?fy=${no}&kind=consumption-tax-return`}
              className="text-primary underline"
            >
              消費税の転記値（CSV）
            </a>
            <span className="text-muted">{tax.summary.methodLabel}</span>
          </div>
          {tax.issues.length ? (
            <ul className="list-disc pl-5 text-sm text-warn">
              {tax.issues.map((issue) => (
                <li key={issue}>{issue}</li>
              ))}
            </ul>
          ) : null}
          {tax.unclassified.length ? (
            <details className="text-sm">
              <summary className="cursor-pointer">事業区分が未入力の明細</summary>
              <ul>
                {tax.unclassified.map((row) => (
                  <li key={`${row.entryNo}/${row.lineNo}`}>
                    No.{row.entryNo} 第{row.lineNo}行 {row.description}
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
          <ConsumptionFilingForm
            fiscalYearId={fiscalYearId}
            inputs={consumption.inputs}
            simple={tax.summary.method === "simplified"}
          />
          <FilingValues sections={tax.sections} />
        </section>
      ) : null}
      <section id="filing-interim" className="grid gap-2">
        <h3 className="font-bold">予定申告</h3>
        <FilingValues
          sections={tax ? [...filing.intermediate, tax.interimSection] : filing.intermediate}
        />
      </section>
    </section>
  );
}
