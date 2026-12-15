import { listServiceContracts } from "@niho-finance/db";
import Link from "next/link";
import { ButtonLink } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { authorize } from "@/lib/authz";
import { db } from "@/lib/data";
import { formatDate } from "@/lib/format";

export const metadata = { title: "業務委託の契約" };

export default async function ContractsPage() {
  await authorize("accountant", { registerFirstOwner: false });
  const contracts = await listServiceContracts(await db());
  return (
    <>
      <PageHeader
        title="業務委託の契約"
        back={{ href: "/expenses", label: "経費・支払" }}
        actions={
          <ButtonLink href="/payables/contracts/new" variant="primary" size="sm">
            契約を登録
          </ButtonLink>
        }
      />
      {contracts.length ? (
        <ul className="divide-y divide-border border-y border-border">
          {contracts.map((row) => (
            <li key={row.id}>
              <Link
                href={`/payables/contracts/${row.id}`}
                className="grid gap-1 px-2 py-3 hover:bg-surface-2 sm:grid-cols-[minmax(0,1fr)_12rem]"
              >
                <span className="min-w-0 break-words font-bold">
                  {row.partnerName}
                  <span className="ml-2 font-normal">{row.work}</span>
                </span>
                <span className="text-sm text-muted">
                  {formatDate(row.startsOn)} 〜 {formatDate(row.endsOn)}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted">契約はまだありません</p>
      )}
    </>
  );
}
