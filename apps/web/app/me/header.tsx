import { PageHeader, type PageHeaderProps } from "@/components/ui/page-header";
import { selfServiceIdentity } from "@/lib/authz";
import { hasSelfServiceYearEndRequest } from "@/lib/data";
import { SelfServiceNav } from "./nav";

export async function SelfServiceHeader(props: PageHeaderProps) {
  const user = await selfServiceIdentity("payroll");
  return (
    <>
      <PageHeader {...props} />
      {user.role === "owner" || user.role === "accountant" ? (
        <SelfServiceNav
          inline
          payrollOnly={false}
          hasEmployee={Boolean(user.employeeId)}
          hasYearEndRequest={await hasSelfServiceYearEndRequest(user.employeeId)}
        />
      ) : null}
    </>
  );
}
