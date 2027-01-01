import {
  hasOnboardingRequest,
  listOwnProfileChanges,
  ownEmployeeProfile,
  resolveExpenseApprover,
  SettingsError,
} from "@niho-finance/db";
import { redirect } from "next/navigation";
import type { SelfServiceHeader } from "@/app/me/header";
import { selfServiceIdentity } from "@/lib/authz";
import { loadSelfServiceAccess } from "@/lib/self-service";
import { ProfileChangeFields } from "./change-fields";
import { requestProfileChangeAction, searchProfileBankAction } from "./actions";
import { OwnProfileChanges } from "./change-list";
import { db } from "@/lib/data";

export async function PayrollProfile({ Header }: { Header: typeof SelfServiceHeader }) {
  const user = await selfServiceIdentity();
  const prisma = await db();
  if (await hasOnboardingRequest(prisma, user.id)) redirect("/me/onboarding");
  const { payrollReady } = await loadSelfServiceAccess(user.employeeId, false);
  const employeeId = payrollReady ? user.employeeId : null;
  const [profile, approverId, changes] = await Promise.all([
    employeeId ? ownEmployeeProfile(prisma, employeeId, user.email) : null,
    resolveExpenseApprover(prisma, user.id).catch((error: unknown) => {
      if (error instanceof SettingsError) return null;
      throw error;
    }),
    employeeId ? listOwnProfileChanges(prisma, employeeId, user.email) : [],
  ]);
  const approver = approverId
    ? await prisma.user.findUnique({
        where: { id: approverId },
        select: { name: true },
      })
    : null;
  const fields = [
    ["住所", profile?.address],
    ["振込先", profile?.bank],
    ["承認者", approver ? (approver.name ?? "設定済み") : null],
  ];
  return (
    <>
      <Header
        title="登録情報"
        actions={
          employeeId ? (
            <ProfileChangeFields
              save={requestProfileChangeAction}
              searchBank={searchProfileBankAction}
              employee
            />
          ) : null
        }
      />
      {profile?.pending ? <p className="mb-3 font-bold text-sm">変更届 · 確認待ち</p> : null}
      <dl className="max-w-xl divide-y divide-border border-y border-border text-sm">
        {fields.map(([label, value]) => (
          <div key={label} className="grid grid-cols-[6em_minmax(0,1fr)] py-3">
            <dt className="text-muted">{label}</dt>
            <dd className="break-words">{value ?? "未設定"}</dd>
          </div>
        ))}
      </dl>
      {changes.length ? <OwnProfileChanges changes={changes} /> : null}
    </>
  );
}
