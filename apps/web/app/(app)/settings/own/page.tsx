import { PageHeader } from "@/components/ui/page-header";
import { notFound } from "next/navigation";
import { requirePageRole } from "@/lib/authz";
import { release } from "@/lib/own/declaration";
import { formatDateTime } from "@/lib/format";
import { getPrismaClient, webhookHistory } from "@niho-finance/db";
import { DeliveryRows } from "../integrations/[id]/webhook-panel";
import { Retry } from "./retry";

export const metadata = { title: "会社専用の部分" };

export default async function OwnSettings() {
  await requirePageRole("owner");
  const manifest = release()?.manifest;
  if (!manifest) notFound();
  const { rows, stoppedCount } = await webhookHistory(getPrismaClient(), "own");
  return (
    <section className="space-y-4">
      <PageHeader
        title="会社専用の部分"
        back={{ href: "/settings", label: "設定" }}
        meta={`版 ${manifest.version} · 番号 ${manifest.contract}`}
      />
      <h2 className="text-[15px] font-bold">処理結果</h2>
      {stoppedCount > 0 && <Retry count={stoppedCount} />}
      {rows.length ? (
        <DeliveryRows
          rows={rows.map((row) => ({
            ...row,
            date: formatDateTime(row.attemptedAt ?? row.occurredAt),
          }))}
        />
      ) : (
        <p>処理結果はありません</p>
      )}
    </section>
  );
}
