import type { Metadata } from "next";
import { PageHeader } from "@/components/ui/page-header";
import { currentUser } from "@/lib/authz";
import { db } from "@/lib/data";
import { FeatureList } from "./feature-list";
import { loadFeatureRows } from "./rows";

export const metadata: Metadata = { title: "使う機能" };

export default async function FeatureSettingsPage() {
  const [features, user] = await Promise.all([loadFeatureRows(await db()), currentUser()]);
  return (
    <>
      <PageHeader title="使う機能" back={{ href: "/settings", label: "設定" }} />
      <FeatureList
        features={features}
        canEdit={user.state !== "unregistered" && user.role === "owner"}
      />
    </>
  );
}
