import { listProfileChanges } from "@niho-finance/db";
import { PageHeader } from "@/components/ui/page-header";
import { requirePageRole } from "@/lib/authz";
import { db } from "@/lib/data";
import { ReviewProfileChange } from "./review";

export default async function EmployeeProfileChangesPage() {
  await requirePageRole("accountant");
  const requests = await listProfileChanges(await db());
  return (
    <>
      <PageHeader title="登録情報の変更届" back={{ href: "/payroll/employees", label: "従業員" }} />
      {requests.length ? (
        <ul className="divide-y divide-border border-y border-border">
          {requests.map(({ employee, employeeId, changeRequestId }) =>
            changeRequestId ? (
              <li
                key={employeeId}
                className="flex flex-wrap items-center justify-between gap-2 py-3"
              >
                <strong>{employee.name}</strong>
                <ReviewProfileChange id={changeRequestId} name={employee.name} />
              </li>
            ) : null,
          )}
        </ul>
      ) : (
        <p className="text-sm text-muted">確認待ちの変更届はありません</p>
      )}
    </>
  );
}
