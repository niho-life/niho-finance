import {
  getSettingsSummary,
  todayInJapan,
  countActiveRules,
  countActiveRecurringItems,
  getRecordsPolicy,
  loadHandover,
} from "@niho-finance/db";
import { CONSUMPTION_TAX_METHOD_LABELS } from "@niho-finance/ledger";
import { formatPeriod, formatDate } from "@/lib/format";
import { payrollVisibility } from "@/lib/authz";
import { booksPath } from "@/lib/books-paths";
import type { Feature } from "./types";
/** A company that starts at its founding may have nothing to bring over: no count for it. */
function handoverSummary(handover: Awaited<ReturnType<typeof loadHandover>>): string {
  if (!handover) return "";
  if (handover.left === 0) return "済み";
  return handover.facts.founding ? "" : `残り ${handover.left} 件`;
}

export const booksSettings: NonNullable<Feature["settings"]> = async (prisma) => {
  const { payrollDetail } = await payrollVisibility();
  const [summary, activeRules, policy, recurringCount, handover] = await Promise.all([
    getSettingsSummary(prisma, { today: todayInJapan() }),
    countActiveRules(prisma),
    getRecordsPolicy(prisma),
    countActiveRecurringItems(prisma),
    loadHandover(prisma, { payroll: payrollDetail }),
  ]);
  const { counts, fiscalYear } = summary;
  const sections = [
    {
      group: "company" as const,
      label: "会計期間",
      href: "/settings/fiscal-years",
      summary: fiscalYear
        ? `第${fiscalYear.no}期 ${formatPeriod(fiscalYear.startDate, fiscalYear.endDate)} · ${CONSUMPTION_TAX_METHOD_LABELS[fiscalYear.consumptionTax]}`
        : "未登録",
    },
    {
      group: "company" as const,
      label: "勘定科目",
      href: "/settings/accounts",
      summary: String(counts.accounts),
    },
    {
      group: "company" as const,
      label: "税区分",
      href: "/settings/tax-categories",
      summary: String(counts.taxCategories),
    },
    {
      group: "payments" as const,
      label: "口座",
      href: "/settings/wallets",
      summary: String(counts.wallets),
    },
    {
      group: "partners" as const,
      label: "取引先",
      href: "/settings/partners",
      summary: String(counts.partners),
    },
    {
      group: "company" as const,
      label: "セグメント",
      href: "/settings/segments",
      summary: String(counts.segments),
    },
    {
      group: "records" as const,
      label: "タグ",
      href: "/settings/memo-tags",
      summary: String(counts.memoTags),
    },
    {
      group: "records" as const,
      label: "ルール",
      href: "/settings/rules",
      summary: `有効 ${activeRules} 件`,
    },
    {
      group: "payments" as const,
      label: "定期取引",
      href: "/settings/recurring",
      summary: recurringCount > 0 ? `有効 ${recurringCount.toLocaleString("ja-JP")} 件` : "0",
    },
    {
      group: "records" as const,
      label: "証憑の規程",
      href: "/settings/documents-policy",
      summary: policy.effectiveOn ? `施行日 ${formatDate(policy.effectiveOn)}` : "未制定",
    },
    {
      group: "records" as const,
      label: "ほかの会計ソフトからの引き継ぎ",
      href: "/settings/handover",
      summary: handoverSummary(handover),
    },
  ];
  return {
    companyName: summary.companyName,
    sections: sections.map((section) => ({
      ...section,
      booksOnly: booksPath(new URL(section.href, "https://example.invalid")),
    })),
  };
};
