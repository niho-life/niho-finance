import { getOwnOnboarding } from "@niho-finance/db";
import { redirect } from "next/navigation";
import { ButtonLink } from "@/components/ui/button";
import { SelfServiceHeader } from "@/app/me/header";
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
        <SelfServiceHeader title="入社の入力" />
        <p className="mb-4 text-sm">提出済み · 確認待ち</p>
        <ButtonLink href="/me/expenses">申請へ</ButtonLink>
      </>
    );
  }
  return <OnboardingForm initial={onboarding} />;
}
