import { loadTransferOptions } from "@niho-finance/db";
import { notFound, redirect } from "next/navigation";
import { PageHeader } from "@/components/ui/page-header";
import { authorize } from "@/lib/authz";
import { db } from "@/lib/data";
import { features } from "@/features";
import { formatDate, formatYenDisplay } from "@/lib/format";
import { TransferSelection, TransferToggle } from "./selection";

export const metadata = { title: "振込ファイル" };

export default async function PayrollTransferPage({
  searchParams,
}: PageProps<"/payables/transfers">) {
  const params = await searchParams;
  const runId = typeof params.run === "string" ? params.run : null;
  const kind = params.bonus === "1" ? "bonus" : "payroll";
  if (!runId) {
    await authorize("accountant", { registerFirstOwner: false });
    redirect(features.some((feature) => feature.PaymentsPage) ? "/expenses?queue=due" : "/payroll");
  }
  await authorize("payroll", { registerFirstOwner: false });
  if (!/^[A-Z0-9]{26}$/.test(runId)) notFound();
  const options = await loadTransferOptions(await db(), kind, runId, undefined, {
    payrollDetail: true,
  });
  const path = kind === "bonus" ? "/payroll/bonus" : "/payroll/runs";
  return (
    <>
      <PageHeader
        title={kind === "bonus" ? "賞与の振込" : "給与の振込"}
        back={{ href: `${path}/${runId}`, label: "支給の詳細" }}
      />
      {options.rows.length ? (
        <TransferSelection kind={kind} runId={runId} options={options}>
          <ul className="divide-y divide-border border-y border-border">
            {options.rows.map((row) => (
              <li
                key={row.ref}
                className="grid gap-1 p-2 text-sm sm:grid-cols-[minmax(0,1fr)_8rem_12rem]"
              >
                <span className="min-w-0 break-words font-semibold">{row.label}</span>
                <span>
                  {formatYenDisplay(row.amount)} 円 · {formatDate(row.dueOn)}
                </span>
                <TransferToggle refs={[row.ref]} label={row.label} />
              </li>
            ))}
          </ul>
        </TransferSelection>
      ) : (
        <p className="text-sm text-muted">振込できる支給はありません</p>
      )}
    </>
  );
}
