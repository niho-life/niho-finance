import { PageHeader } from "@/components/ui/page-header";
import { requirePageRole } from "@/lib/authz";
import { db } from "@/lib/data";
import { mailSettings } from "./settings";
import { MailForm } from "./mail-form";

export const metadata = { title: "送信メール" };
export default async function MailPage() {
  await requirePageRole("owner");
  const settings = await mailSettings(await db());
  return (
    <>
      <PageHeader title="送信メール" back={{ href: "/settings", label: "設定" }} />
      <MailForm settings={settings} />
    </>
  );
}
