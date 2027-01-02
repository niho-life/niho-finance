import {
  availableCompanyFeatures,
  countActiveIntegrations,
  countUsers,
  getChatSettings,
  getDefaultExpenseApprover,
  requiredFeature,
} from "@niho-finance/db";
import { features as declarations } from "@/features";
import { getCompany } from "@niho-finance/db";
import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/components/ui/page-header";

import { currentUser } from "@/lib/authz";
import { db, loadCompanyFeatures } from "@/lib/data";

import { mailSummary } from "./mail/settings";
import { CHAT_SERVICES } from "./chat/services";
import { manifest } from "@/.own/runtime";
import { featureSettings } from "./feature-settings";

export const metadata: Metadata = { title: "設定" };

/** The index of the settings: one row per section with its summary (10 §4). */
export default async function SettingsPage() {
  const prisma = await db();
  const [users, approver, features, user, chat, integrationCount] = await Promise.all([
    countUsers(prisma),
    getDefaultExpenseApprover(prisma),
    loadCompanyFeatures(),
    currentUser(),
    getChatSettings(prisma),
    countActiveIntegrations(prisma),
  ]);
  const extras = await Promise.all(
    declarations.flatMap((feature) =>
      feature.settings ? [feature.settings(prisma, features)] : [],
    ),
  );
  const companyName = extras.find((extra) => extra.companyName !== undefined)?.companyName;
  const title = companyName === undefined ? (await getCompany(prisma))?.name : companyName;
  const installed = availableCompanyFeatures();
  const off = installed.filter(
    (feature) =>
      !features[feature.key] && (features.books || requiredFeature(feature)?.key !== "books"),
  );
  const visible = featureSettings(features, user.state !== "unregistered" && user.role === "owner");
  const sections = [
    ...(visible.customers
      ? [{ label: "案件のフェーズ", href: visible.customers, summary: "名前・並び順" }]
      : []),
    ...(manifest && user.state !== "unregistered" && user.role === "owner"
      ? [{ label: "会社専用の部分", href: "/settings/own", summary: manifest.version }]
      : []),
    {
      label: "使う機能",
      href: "/settings/features",
      summary: off.length ? `オフ: ${off.map(({ label }) => label).join("、")}` : "すべてオン",
    },
    ...(visible.mail
      ? [{ label: "送信メール", href: visible.mail, summary: await mailSummary(prisma) }]
      : []),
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
            label: "外部連携",
            href: visible.externalApi,
            summary: integrationCount > 0 ? `利用中 ${integrationCount} 件` : "未登録",
          },
        ]
      : []),
    {
      label: "会社情報",
      href: "/settings/company",
      summary: companyName === undefined ? "名前・住所" : "名前・住所・登録番号",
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
      label: "書き出しとバックアップ",
      href: "/settings/export",
      summary: features.books
        ? "仕訳・証憑・バックアップ"
        : declarations.some((feature) => feature.ExportSettings)
          ? "証憑一式・全データ"
          : "全データ",
    },
  ];

  const added = extras
    .flatMap((extra) => extra.sections)
    .filter((section) => features.books || !section.booksOnly);
  const rows = (group: (typeof added)[number]["group"]) =>
    added.filter((section) => section.group === group);
  const base = (...labels: string[]) =>
    labels.flatMap((label) => sections.filter((section) => section.label === label));
  const groups = [
    { label: "会社と会計", sections: [...base("使う機能", "会社情報"), ...rows("company")] },
    {
      label: "取引先と支払",
      sections: [...base("案件のフェーズ"), ...rows("partners"), ...rows("payments")],
    },
    {
      label: "人と権限",
      sections: [
        ...(!features.payroll && (features.payables || features.expenseRequests)
          ? [{ label: "従業員", href: "/employees", summary: "従業員の登録と振込先" }]
          : []),
        ...base("利用者"),
      ],
    },
    {
      label: "記録と連携",
      sections: [
        ...base("送信メール", "チャットへの通知", "外部連携", "監査ログ"),
        ...(installed.some((feature) => feature.key === "books") ? [] : base("会社専用の部分")),
        ...rows("records"),
        ...base("書き出しとバックアップ"),
      ],
    },
  ].filter((group) => group.sections.length);

  return (
    <>
      <PageHeader title="設定" meta={title} />
      <div className="grid gap-6 md:grid-cols-2">
        {groups.map((group) => (
          <section key={group.label}>
            <h2 className="mb-1 text-sm font-semibold text-muted">{group.label}</h2>
            <ul>
              {group.sections.map((section) => {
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
