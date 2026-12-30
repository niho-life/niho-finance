import { getChatSettings } from "@niho-finance/db";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/ui/page-header";
import { requirePageRole } from "@/lib/authz";
import { db } from "@/lib/data";
import { ChatForm } from "./chat-form";

export const metadata = { title: "チャットへの通知" };

export default async function ChatPage() {
  await requirePageRole("owner");
  const settings = await getChatSettings(await db());
  if (!settings.enabled) redirect("/settings/features");
  return (
    <>
      <PageHeader title="チャットへの通知" back={{ href: "/settings", label: "設定" }} />
      <ChatForm settings={settings} />
    </>
  );
}
