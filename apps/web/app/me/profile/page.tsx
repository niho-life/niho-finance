import { hasOnboardingRequest, ownEmployeeProfile } from "@niho-finance/db";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/ui/page-header";
import { selfServiceIdentity } from "@/lib/authz";
import { db } from "@/lib/data";

export default async function SelfServiceProfile() {
  const user = await selfServiceIdentity();
  const prisma = await db();
  if (await hasOnboardingRequest(prisma, user.id)) redirect("/me/onboarding");
  const profile = user.employeeId ? await ownEmployeeProfile(prisma, user.employeeId) : null;
  const manager = user.managerId
    ? await (
        await db()
      ).user.findFirst({ where: { id: user.managerId, isActive: true }, select: { name: true } })
    : null;
  return (
    <>
      <PageHeader title="登録情報" />
      <dl className="divide-y divide-border border-y border-border text-sm">
        <div className="grid grid-cols-[7em_minmax(0,1fr)] py-3">
          <dt className="text-muted">名前</dt>
          <dd className="break-words">{user.name ?? "未設定"}</dd>
        </div>
        <div className="grid grid-cols-[7em_minmax(0,1fr)] py-3">
          <dt className="text-muted">承認者</dt>
          <dd className="break-words">{manager?.name ?? "未設定"}</dd>
        </div>
        {profile?.address ? (
          <div className="grid grid-cols-[7em_minmax(0,1fr)] py-3">
            <dt className="text-muted">住所</dt>
            <dd className="break-words">{profile.address}</dd>
          </div>
        ) : null}
        {profile?.bank ? (
          <div className="grid grid-cols-[7em_minmax(0,1fr)] py-3">
            <dt className="text-muted">振込先</dt>
            <dd className="break-words">{profile.bank}</dd>
          </div>
        ) : null}
      </dl>
    </>
  );
}
