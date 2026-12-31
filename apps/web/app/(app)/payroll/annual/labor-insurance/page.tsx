import { loadLaborRenewal, todayInJapan } from "@niho-finance/db";
import { dateParts } from "@niho-finance/ledger";
import { notFound, redirect } from "next/navigation";
import { requirePageRole } from "@/lib/authz";
import { db, loadCompanyFeatures } from "@/lib/data";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/form";
import { PayrollHeader } from "../../_components/payroll-header";
import { RenewalEditor } from "./editor";
import { RenewalSummary } from "./summary";

export const metadata = { title: "労働保険の年度更新" };

export default async function LaborInsurancePage({
  searchParams,
}: {
  searchParams: Promise<{ year?: string }>;
}) {
  await requirePageRole("payroll");
  const [features, query, prisma] = await Promise.all([loadCompanyFeatures(), searchParams, db()]);
  if (!features.payroll || !features.annualLaborRenewal) redirect("/payroll/annual");
  const today = todayInJapan();
  const now = dateParts(today);
  const year = query.year === undefined ? now.year - (now.month < 4 ? 1 : 0) : Number(query.year);
  if (!Number.isInteger(year) || year < 2000 || year > 9998) notFound();
  const [data, wallets] = await Promise.all([
    loadLaborRenewal(prisma, year),
    prisma.wallet.findMany({
      where: { isActive: true },
      select: { id: true, name: true },
      orderBy: { name: "asc" },
    }),
  ]);
  return (
    <>
      <PayrollHeader
        title="労働保険の年度更新"
        section="annual"
        back={{ href: "/payroll/annual", label: "給与 › 年次" }}
      />
      <form className="mb-6 flex flex-wrap items-center gap-2">
        <label htmlFor="renewal-year" className="text-sm font-bold">
          保険年度
        </label>
        <Input
          className="w-24"
          type="number"
          name="year"
          id="renewal-year"
          min={2000}
          max={9998}
          defaultValue={year}
        />
        <Button type="submit" size="sm">
          表示
        </Button>
      </form>
      {data.input ? (
        <RenewalEditor key={data.token} data={data} wallets={wallets} today={today} />
      ) : (
        <RenewalSummary {...data} />
      )}
    </>
  );
}
