import { getOwnOnboarding } from "@niho-finance/db";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/ui/page-header";
import { selfServiceIdentity } from "@/lib/authz";
import { db } from "@/lib/data";
import { OnboardingForm } from "./onboarding-form";

export default async function OnboardingPage() {
  const user = await selfServiceIdentity();
  const onboarding = await getOwnOnboarding(await db(), user.id);
  if (!onboarding) redirect("/me/profile");
  if (onboarding.status === "submitted") {
    return (
      <>
        <PageHeader title="入社の入力" />
        <p className="text-sm">提出しました。経理が内容を確認します。</p>
      </>
    );
  }
  return <OnboardingForm initial={onboarding} />;
}
