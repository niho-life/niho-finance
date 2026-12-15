import { listYearEndSubmissions, taxYearForDate, todayInJapan } from "@niho-finance/db";
import { dateParts } from "@niho-finance/ledger";
import Link from "next/link";
import { db } from "@/lib/data";
import { PayrollHeader } from "../_components/payroll-header";

export const metadata = { title: "給与の年次" };

export default async function PayrollAnnualPage() {
  const { year, month } = dateParts(todayInJapan());
  const submissions = await listYearEndSubmissions(await db(), year);
  const confirmed = submissions.filter(({ status }) => status === "accepted").length;
  const residentYear = taxYearForDate(new Date()) + (month === 5 ? 1 : 0);
  const items = [
    {
      href: `/payroll/year-end?year=${year}`,
      label: `年末調整 · ${year} 年分`,
      detail: submissions.length
        ? `確認済み ${confirmed} / 依頼済み ${submissions.length} 人`
        : "申告の依頼と精算",
    },
    {
      href: "/payroll/annual/resident-tax",
      label: "住民税",
      detail: `${residentYear} 年度 · 6 月から翌年 5 月`,
    },
    {
      href: "/payroll/annual/filings",
      label: "算定基礎・年度更新",
      detail: "算定基礎・月額変更・労働保険の届出資料",
    },
    {
      href: `/payroll/statements?year=${month <= 3 ? year - 1 : year}`,
      label: "法定調書",
      detail: "源泉徴収票・給与支払報告書など",
    },
    { href: "/payroll/bonus", label: "賞与", detail: "賞与の計算・確定・明細の公開" },
  ];

  return (
    <>
      <PayrollHeader title="給与" section="annual" />
      <ul className="grid max-w-[640px] gap-2">
        {items.map(({ href, label, detail }) => (
          <li key={href}>
            <Link
              href={href}
              className="flex items-center justify-between gap-3 rounded-card border border-border bg-surface px-4 py-3 hover:bg-surface-2"
            >
              <span>
                <span className="block text-sm font-bold">{label}</span>
                <span className="mt-1 block text-xs text-muted">{detail}</span>
              </span>
              <span aria-hidden="true" className="text-muted">
                ›
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </>
  );
}
