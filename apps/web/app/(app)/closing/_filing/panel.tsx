import { CompletionButton } from "../../calendar/_components/completion-button";
import { loadFilingWorkflow } from "@niho-finance/db";
import { ButtonLink } from "@/components/ui/button";
import { InfoButton } from "@/components/ui/info-button";
import { db } from "@/lib/data";
import { ConsumptionFilingForm, CorporateFilingForm } from "./filing-form";
import { FilingValues } from "./values";
import { FilingWorkflow } from "./workflow";
import { FilingMethodForm } from "./workflow-controls";

export async function FilingPanel({ fiscalYearId, no }: { fiscalYearId: string; no: number }) {
  const prisma = await db();
  const [workflow, interim] = await Promise.all([
    loadFilingWorkflow(prisma, fiscalYearId),
    prisma.calendarItem.findFirst({
      where: { fiscalYearId, ruleKey: "annual.interim-return" },
      select: { id: true, title: true, completedAt: true },
    }),
  ]);
  if (!workflow) return null;
  const { corporate: filing, inputs, consumption: tax, consumptionInputs, overview } = workflow;
  const hasPreviousPeriod = Boolean(workflow.statements.previousFiscalYear);
  const controls = (
    <div className="grid gap-3">
      <FilingWorkflow workflow={workflow} anchor={workflow.progress.method === "self"} />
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
      <CorporateFilingForm
        fiscalYearId={fiscalYearId}
        inputs={inputs}
        mealEntries={filing.mealEntries}
        hasPreviousPeriod={hasPreviousPeriod}
      />
      <FilingValues sections={[...filing.sections, overview]} />
      <a
        href={`/closing/filing-export?fy=${no}&kind=corporate-business-overview`}
        className="text-sm text-primary underline"
      >
        法人事業概況説明書（CSV）
      </a>
      {tax && consumptionInputs ? (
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
            inputs={consumptionInputs}
            simple={tax.summary.method === "simplified"}
            classificationLines={tax.classificationLines}
          />
          <FilingValues sections={tax.sections} />
        </section>
      ) : null}
    </div>
  );

  return (
    <section id="filing" className="mt-5 grid gap-3">
      <FilingMethodForm
        key={workflow.progress.method}
        yearId={fiscalYearId}
        method={workflow.progress.method}
      />
      {workflow.progress.method === "tax_accountant" ? (
        <>
          <div id="filing-procedure" className="grid gap-2 rounded-card border border-border p-3">
            <h2 className="text-lg font-bold">税理士への受け渡し</h2>
            <p className="text-sm">
              受信通知 {workflow.receipts.filter((receipt) => receipt.document).length} /{" "}
              {workflow.receipts.length} 件 · 納付 {workflow.progress.paid ? "記録済み" : "未確認"}
            </p>
            <div>
              <ButtonLink href={`/settings/export/package?fy=${no}`} size="sm" variant="primary">
                受け渡しパッケージを作る
              </ButtonLink>
            </div>
          </div>
          <details>
            <summary className="mb-3 cursor-pointer text-sm font-bold">
              検算・申告の手順と受信通知を開く
            </summary>
            {controls}
          </details>
        </>
      ) : (
        controls
      )}
      {hasPreviousPeriod ? (
        <section id="filing-interim" className="grid gap-2">
          <h3 className="font-bold">予定申告</h3>
          {interim ? (
            <CompletionButton
              id={interim.id}
              title={interim.title}
              completed={interim.completedAt !== null}
              filing
            />
          ) : null}
          <FilingValues
            sections={tax ? [...filing.intermediate, tax.interimSection] : filing.intermediate}
          />
        </section>
      ) : null}
    </section>
  );
}
