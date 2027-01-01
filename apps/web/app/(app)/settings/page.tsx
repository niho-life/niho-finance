import {
  COMPANY_FEATURES,
  countActiveIntegrations,
  countActiveRecurringItems,
  countActiveRules,
  countActiveEntryTemplates,
  countUsers,
  getChatSettings,
  getDefaultExpenseApprover,
  getPreapprovalSettings,
  getRecordsPolicy,
  getSettingsSummary,
  loadHandover,
  requiredFeature,
  todayInJapan,
} from "@niho-finance/db";
import { CONSUMPTION_TAX_METHOD_LABELS } from "@niho-finance/ledger";
import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/components/ui/page-header";
import { booksPath } from "@/lib/books-paths";
import { currentUser, payrollVisibility } from "@/lib/authz";
import { db, loadCompanyFeatures } from "@/lib/data";
import { formatAmountDisplay, formatDate, formatPeriod } from "@/lib/format";
import { CHAT_SERVICES } from "./chat/services";
import { featureSettings } from "./feature-settings";

export const metadata: Metadata = { title: "設定" };

interface Section {
  label: string;
  /** `null` while the section is not built (S5–S8). */
  href: string | null;
  summary: string;
}

/** A company that starts at its founding may have nothing to bring over: no count for it. */
function handoverSummary(handover: Awaited<ReturnType<typeof loadHandover>>): string {
  if (!handover) return "";
  if (handover.left === 0) return "済み";
  return handover.facts.founding ? "" : `残り ${handover.left} 件`;
}

/** The index of the settings: one row per section with its summary (10 §4). */
export default async function SettingsPage() {
  const prisma = await db();
  const { payrollDetail } = await payrollVisibility();
  const [
    summary,
    activeRules,
    templateCount,
    policy,
    users,
    recurringCount,
    expenseTypes,
    approver,
    features,
    preapproval,
    handover,
    user,
    chat,
    integrationCount,
  ] = await Promise.all([
    getSettingsSummary(prisma, { today: todayInJapan() }),
    countActiveRules(prisma),
    countActiveEntryTemplates(prisma),
    getRecordsPolicy(prisma),
    countUsers(prisma),
    countActiveRecurringItems(prisma),
    prisma.expenseItem.count({ where: { isActive: true } }),
    getDefaultExpenseApprover(prisma),
    loadCompanyFeatures(),
    getPreapprovalSettings(prisma),
    loadHandover(prisma, { payroll: payrollDetail }),
    currentUser(),
    getChatSettings(prisma),
    countActiveIntegrations(prisma),
  ]);
  const { counts, fiscalYear } = summary;
  const off = COMPANY_FEATURES.filter(
    (feature) =>
      !features[feature.key] && (features.books || requiredFeature(feature)?.key !== "books"),
  );
  const visible = featureSettings(features, user.state !== "unregistered" && user.role === "owner");
  const sections: Section[] = [
    {
      label: "使う機能",
      href: "/settings/features",
      summary: off.length ? `オフ: ${off.map(({ label }) => label).join("、")}` : "すべてオン",
    },
    ...(visible.chatNotifications
      ? [
          {
            label: "チャットへの通知",
            href: visible.chatNotifications,
            summary: chat.stopped
              ? "停止中"
              : chat.destination
                ? CHAT_SERVICES[chat.destination.service].name
                : "未登録",
          },
        ]
      : []),
    ...(visible.externalApi
      ? [
          {
            label: "連携",
            href: visible.externalApi,
            summary: integrationCount > 0 ? `利用中 ${integrationCount} 件` : "未登録",
          },
        ]
      : []),
    { label: "会社の情報", href: "/settings/company", summary: "名前・住所・登録番号" },
    {
      label: "会計期間",
      href: "/settings/fiscal-years",
      summary: fiscalYear
        ? `第${fiscalYear.no}期 ${formatPeriod(fiscalYear.startDate, fiscalYear.endDate)} · ${CONSUMPTION_TAX_METHOD_LABELS[fiscalYear.consumptionTax]}`
        : "未登録",
    },
    { label: "勘定科目", href: "/settings/accounts", summary: String(counts.accounts) },
    { label: "税区分", href: "/settings/tax-categories", summary: String(counts.taxCategories) },
    ...(visible.preapproval
      ? [
          {
            label: "申請",
            href: visible.preapproval,
            summary:
              preapproval.threshold === null
                ? "事前申請を求める金額は未設定"
                : `${formatAmountDisplay(preapproval.threshold)} 円以上は事前申請`,
          },
        ]
      : []),
    ...(visible.expenseRequests
      ? [
          {
            label: "経費の種類",
            href: visible.expenseRequests,
            summary: `${expenseTypes} 種類`,
          },
        ]
      : []),
    { label: "口座", href: "/settings/wallets", summary: String(counts.wallets) },
    { label: "取引先", href: "/settings/partners", summary: String(counts.partners) },
    { label: "セグメント", href: "/settings/segments", summary: String(counts.segments) },
    { label: "タグ", href: "/settings/memo-tags", summary: String(counts.memoTags) },
    {
      label: "取引テンプレート",
      href: "/settings/entry-templates",
      summary: `${templateCount} 件`,
    },
    { label: "ルール", href: "/settings/rules", summary: `有効 ${activeRules} 件` },
    {
      label: "定期取引",
      href: "/settings/recurring",
      summary: recurringCount > 0 ? `有効 ${recurringCount.toLocaleString("ja-JP")} 件` : "0",
    },
    {
      label: "証憑の規程",
      href: "/settings/documents-policy",
      summary: policy.effectiveOn ? `施行日 ${formatDate(policy.effectiveOn)}` : "未制定",
    },
    {
      label: "監査ログ",
      href: "/settings/audit-log",
      summary: "操作・通知・個人情報の閲覧",
    },
    {
      label: "利用者",
      href: "/settings/users",
      summary: `${users.active} 人 · 既定の承認者 ${approver?.name ?? "未設定"}`,
    },
    {
      label: "ほかの会計ソフトからの引き継ぎ",
      href: "/settings/handover",
      summary: handoverSummary(handover),
    },
    {
      label: "書き出しとバックアップ",
      href: "/settings/export",
      summary: features.books ? "freee・弥生" : "証憑一式・全データ",
    },
  ];

  const groups = [
    {
      label: "会社と会計",
      sections: ["使う機能", "会社の情報", "会計期間", "勘定科目", "税区分", "セグメント"],
    },
    { label: "取引先と支払", sections: ["取引先", "経費の種類", "申請", "口座", "定期取引"] },
    { label: "人と権限", sections: ["利用者"] },
    {
      label: "記録と連携",
      sections: [
        "チャットへの通知",
        "連携",
        "監査ログ",
        "タグ",
        "ルール",
        "証憑の規程",
        "ほかの会計ソフトからの引き継ぎ",
        "書き出しとバックアップ",
      ],
    },
  ];

  return (
    <>
      <PageHeader title="設定" meta={summary.companyName} />
      <div className="grid gap-6 md:grid-cols-2">
        {groups.map((group) => (
          <section key={group.label}>
            <h2 className="mb-1 text-sm font-semibold text-muted">{group.label}</h2>
            <ul>
              {group.sections
                .flatMap((label) =>
                  sections.filter(
                    (section) =>
                      section.label === label &&
                      (features.books ||
                        !section.href ||
                        !booksPath(new URL(section.href, "https://example.invalid"))),
                  ),
                )
                .map((section) => {
                  const content = (
                    <>
                      <span className="font-bold">{section.label}</span>
                      <span className="num ml-auto min-w-0 truncate text-right text-[12px] text-muted">
                        {section.summary}
                      </span>
                      <span aria-hidden="true" className="text-muted-2">
                        ›
                      </span>
                    </>
                  );
                  const row = "flex min-h-12 items-center gap-3 border-b border-border px-1 py-3";
                  return (
                    <li key={section.label}>
                      {section.href ? (
                        <Link href={section.href} className={`${row} hover:bg-black/[0.02]`}>
                          {content}
                        </Link>
                      ) : (
                        <span aria-disabled="true" className={`${row} opacity-45`}>
                          {content}
                        </span>
                      )}
                    </li>
                  );
                })}
            </ul>
          </section>
        ))}
      </div>
    </>
  );
}
