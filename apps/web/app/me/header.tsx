import { PageHeader, type PageHeaderProps } from "@/components/ui/page-header";
import { selfServiceIdentity } from "@/lib/authz";
import { loadSelfServiceAccess } from "@/lib/self-service";
import { SelfServiceNav } from "./nav";

export async function SelfServiceHeader(props: PageHeaderProps) {
  const user = await selfServiceIdentity("payroll");
  return (
    <>
      <PageHeader {...props} />
      {user.role === "owner" || user.role === "accountant" ? (
        <SelfServiceNav inline access={await loadSelfServiceAccess(user.employeeId, false)} />
      ) : null}
    </>
  );
}
