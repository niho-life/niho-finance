import {
  getRecordsPolicy,
  listDocumentRetentionYears,
  summarizeApiUsage,
  todayInJapan,
} from "@niho-finance/db";
import { dateParts, type CalendarDate } from "@niho-finance/ledger";
import { estimatedCostPerDocumentNanoUsd, formatUsd } from "@niho-finance/reader";
import type { Metadata } from "next";
import { PageHeader } from "@/components/ui/page-header";
import { db } from "@/lib/data";
import { loadBranding } from "@/lib/branding";
import { POLICY_VERSION, renderPolicyBlocks, type PolicyBlock } from "@/lib/documents/policy";
import { formatDate } from "@/lib/format";
import { readerStatus } from "@/lib/reader/config";
import { japanMonthRange } from "@/lib/reader/month";
import { PolicyForm } from "./policy-form";
import { PrintButton } from "./print-button";
import { RetentionForm } from "./retention-form";

export const metadata: Metadata = { title: "証憑の規程" };

/** `2026年11月10日` (the Western calendar, as the text is written). */
function japaneseDate(date: CalendarDate): string {
  const { year, month, day } = dateParts(date);
  return `${year}年${month}月${day}日`;
}

/** 一 / 二 … : the items of an article, indented under it. */
const ITEM = /^[一二三四五六七八九十]+ /;

function PolicyText({ blocks }: { blocks: readonly PolicyBlock[] }) {
  return (
    <article
      data-print-root
      className="flex flex-col gap-2 rounded-card border border-border px-5 py-6 text-[14px] leading-relaxed md:px-8"
    >
      {blocks.map((block, index) => {
        const key = `${block.type}-${index}`;
        switch (block.type) {
          case "title":
            return (
              <h2 key={key} className="text-[18px] font-extrabold leading-snug">
                {block.text}
              </h2>
            );
          case "version":
            return (
              <p key={key} className="text-[12px] text-muted">
                {block.text}
              </p>
            );
          case "chapter":
            return (
              <h3 key={key} className="mt-4 text-[15px] font-extrabold">
                {block.text}
              </h3>
            );
          case "heading":
            return (
              <p key={key} className="mt-2 font-bold">
                {block.text}
              </p>
            );
          case "paragraph":
            return (
              <p key={key} className={ITEM.test(block.text) ? "pl-4" : undefined}>
                {block.text}
              </p>
            );
        }
      })}
    </article>
  );
}

/**
 * 設定 › 証憑の規程 (13 §5): the state (未制定 / 制定済み), the form (施行日・責任者), how the system
 * backs the policy, and the whole text with the company and the people filled in, printable.
 */
export default async function DocumentsPolicyPage() {
  const prisma = await db();
  const [policy, retentionYears, usage] = await Promise.all([
    getRecordsPolicy(prisma),
    listDocumentRetentionYears(prisma),
    summarizeApiUsage(prisma, { service: "reader", ...japanMonthRange(todayInJapan()) }),
  ]);
  const reader = readerStatus();
  const costPerDocument =
    reader.model === null ? null : formatUsd(estimatedCostPerDocumentNanoUsd(reader.model));
  const blocks = renderPolicyBlocks(
    {
      company: policy.companyName,
      manager: policy.manager,
      operator: policy.operator,
      effectiveOn: policy.effectiveOn ? japaneseDate(policy.effectiveOn) : null,
    },
    (await loadBranding()).name,
  );
  const inForce = policy.effectiveOn !== null;
  const outdated = inForce && policy.version !== POLICY_VERSION;
  const state = inForce
    ? [
        "制定済み",
        `施行日 ${formatDate(policy.effectiveOn)}`,
        `版 ${policy.version ?? "—"}`,
        `管理責任者 ${policy.manager ?? "—"}`,
        `処理責任者 ${policy.operator ?? "—"}`,
      ].join(" · ")
    : "未制定";

  return (
    <>
      <PageHeader title="証憑の規程" back={{ href: "/settings", label: "設定" }} />
      <div className="mb-4 flex flex-col gap-2">
        <p
          className={`rounded-lg px-3.5 py-2.5 text-[14px] break-words ${
            inForce ? "bg-surface-2" : "bg-surface-2 font-bold"
          }`}
        >
          {state}
        </p>
        {outdated ? (
          <p className="rounded-lg bg-warn-soft px-3.5 py-2.5 text-[14px] text-warn">
            規程の文面が更新されています。読み直して施行日を入れ直してください
          </p>
        ) : null}
      </div>
      <PolicyForm
        key={`${policy.effectiveOn ?? ""}|${policy.manager ?? ""}|${policy.operator ?? ""}|${policy.version ?? ""}`}
        values={{
          effectiveOn: policy.effectiveOn ?? "",
          manager: policy.manager ?? "",
          operator: policy.operator ?? "",
        }}
        representative={policy.representative}
      />

      {retentionYears.length > 0 ? (
        <section aria-labelledby="document-retention" className="mt-8 print:hidden">
          <h2 id="document-retention" className="mb-2 text-[15px] font-extrabold">
            保存期限
          </h2>
          {retentionYears.map((year) => (
            <RetentionForm key={year.id} year={year} />
          ))}
        </section>
      ) : null}

      <section aria-labelledby="document-reading-usage" className="mt-8 print:hidden">
        <h2 id="document-reading-usage" className="mb-2 text-[15px] font-extrabold">
          読み取りの利用状況
        </h2>
        <ul className="overflow-hidden rounded-card border border-border">
          <li className="grid gap-x-4 gap-y-0.5 border-b border-border px-3.5 py-2.5 text-[14px] md:grid-cols-[180px_minmax(0,1fr)]">
            <span className="font-bold">今月の読み取り</span>
            <span className="num">
              {usage.count.toLocaleString("ja-JP")} 件 · 約 {formatUsd(usage.costNanoUsd)}
            </span>
          </li>
          <li className="grid gap-x-4 gap-y-0.5 px-3.5 py-2.5 text-[14px] md:grid-cols-[180px_minmax(0,1fr)]">
            <span className="font-bold">一件あたりの目安</span>
            <span className="num">
              {costPerDocument === null
                ? "読み取りを設定すると表示されます"
                : `約 ${costPerDocument}`}
            </span>
          </li>
        </ul>
      </section>

      <section aria-labelledby="policy-text" className="mt-8">
        <div className="mb-2 flex items-center gap-3">
          <h2 id="policy-text" className="text-[15px] font-extrabold">
            全文
          </h2>
          <span className="ml-auto">
            <PrintButton />
          </span>
        </div>
        <PolicyText blocks={blocks} />
      </section>
    </>
  );
}
