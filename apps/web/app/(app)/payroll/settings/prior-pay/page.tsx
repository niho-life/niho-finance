import { listEmployees, loadPriorPay, loadPriorPayPeople, todayInJapan } from "@niho-finance/db";
import { features as declarations } from "@/features";
import { redirect } from "next/navigation";
import { requirePageRole } from "@/lib/authz";
import { db, loadCompanyFeatures } from "@/lib/data";
import { PayrollHeader } from "../../_components/payroll-header";
import { PriorPayImport } from "./import-form";
import { PriorPayManual } from "./manual-form";
import { PeopleTable } from "./people-table";

export const metadata = { title: "導入前の給与" };

export default async function PriorPayPage({
  searchParams,
}: {
  searchParams: Promise<{ employee?: string }>;
}) {
  await requirePageRole("payroll");
  const prisma = await db();
  const { payroll } = await loadCompanyFeatures();
  if (!payroll) redirect("/settings/features");
  const { employee: id } = await searchParams;
  const person = id ? (await listEmployees(prisma)).find((e) => e.id === id) : undefined;
  if (!person) {
    return (
      <>
        <PayrollHeader
          section="settings"
          title="導入前の給与"
          back={
            declarations.some((feature) => feature.bookSetup)
              ? { href: "/settings/handover", label: "引き継ぎ" }
              : { href: "/payroll/settings", label: "設定" }
          }
        />
        <div className="space-y-8">
          <PriorPayImport />
          <section className="space-y-3">
            <h2 className="font-bold">登録状況</h2>
            <PeopleTable people={await loadPriorPayPeople(prisma)} />
          </section>
        </div>
      </>
    );
  }
  const rows = await loadPriorPay(prisma, { employeeId: person.id });
  const [hiredYear, hiredMonth] = (person.hiredOn ?? "").split("-");
  return (
    <>
      <PayrollHeader
        section="settings"
        title="導入前の給与"
        meta={person.name}
        back={{ href: "/payroll/settings/prior-pay", label: "導入前の給与" }}
      />
      <PriorPayManual
        key={person.id}
        employeeId={person.id}
        defaults={{
          cells: {
            taxColumn: person.taxColumn === "otsu" ? "乙" : "甲",
            ...(person.taxColumn === "otsu" ? {} : { dependents: String(person.dependents) }),
          },
          startMonth: hiredYear === todayInJapan().slice(0, 4) ? Number(hiredMonth) : 1,
        }}
        rows={rows.map(({ history: _history, ...row }) => row)}
      />
    </>
  );
}
