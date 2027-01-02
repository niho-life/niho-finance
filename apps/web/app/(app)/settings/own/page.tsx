import { PageHeader } from "@/components/ui/page-header";
import { notFound } from "next/navigation";
import { requirePageRole } from "@/lib/authz";
import { release, ownError, refreshApproval } from "@/lib/own/declaration";
import { formatDateTime } from "@/lib/format";
import { getPrismaClient, webhookHistory } from "@niho-finance/db";
import { DeliveryRows } from "../integrations/[id]/webhook-panel";
import { pendingReview } from "@/lib/own/approval";
import { Approve } from "./approve";
import { ReviewRows } from "./rows";
import { Retry } from "./retry";

export const metadata = { title: "会社専用の部分" };

export default async function OwnSettings() {
  await requirePageRole("owner");
  await refreshApproval();
  const own = release();
  const error = ownError();
  if (!own && !error) notFound();
  const db = getPrismaClient();
  const pending = own && (await pendingReview(db, own.hash));
  const { rows, stoppedCount } = await webhookHistory(db, "own");
  return (
    <section className="space-y-4">
      <PageHeader
        title="会社専用の部分"
        back={{ href: "/settings", label: "設定" }}
        meta={own ? `版 ${own.manifest.version}${pending ? " · 承認待ち" : ""}` : "処理停止"}
        actions={own && pending ? <Approve hash={own.hash} digest={pending.digest} /> : null}
      />
      {error && <p role="alert">{error}</p>}
      {own && pending && <ReviewRows manifest={own.manifest} rows={pending.added} />}
      <h2 className="text-[15px] font-bold">処理結果</h2>
      {own && !pending && stoppedCount > 0 && <Retry count={stoppedCount} />}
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
