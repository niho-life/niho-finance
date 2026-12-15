import { loadCorporateFiling } from "@niho-finance/db";
import { ButtonLink } from "@/components/ui/button";
import { InfoButton } from "@/components/ui/info-button";
import { db } from "@/lib/data";
import { CorporateFilingForm } from "./filing-form";
import { FilingValues } from "./values";

export async function FilingPanel({ fiscalYearId, no }: { fiscalYearId: string; no: number }) {
  const { filing, inputs } = await loadCorporateFiling(await db(), fiscalYearId);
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
      <section id="filing-interim" className="grid gap-2">
        <h3 className="font-bold">予定申告</h3>
        <FilingValues sections={filing.intermediate} />
      </section>
    </section>
  );
}
