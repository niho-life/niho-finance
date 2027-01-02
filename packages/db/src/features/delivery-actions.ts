import { availableCompanyFeatures } from "../company-features";
import { SALE_SEND_LIMIT } from "@niho-finance/ledger";
import type { UserRole } from "../prisma";
import type { Db } from "../audit";
import type { ActionItem } from "../action-center";

export interface MailDeliveryStatus {
  stopped: { id: string; purpose: string }[];
  customerReady: boolean;
  customerStopped: boolean;
}

export async function mailDeliveryActions(db: Db, role: UserRole, status: MailDeliveryStatus) {
  if (role !== "owner" && role !== "accountant") return [];
  if (!status.stopped.length && !status.customerReady) return [];
  const held = await db.documentMailSchedule.findMany({
    where: { status: "pending", heldAt: { not: null } },
    orderBy: [{ heldAt: "asc" }, { id: "asc" }],
    select: { invoiceId: true, receiptId: true },
  });
  const items: ActionItem[] = status.stopped.map((row) => ({
    key: "mail-stopped:" + row.id,
    category: "record",
    kind: "problem",
    date: null,
    title: "送信メールが止まっています",
    status: "停止中",
    tone: "danger",
    detail: [
      row.purpose === "customer" ? "取引先へ送るメール" : "社内への知らせ",
      role === "accountant" ? "管理者に連絡してください" : "",
      status.customerStopped && row.purpose === "customer" && held.length
        ? `送付予約 ${held.length} 件が待っています`
        : "",
    ]
      .filter(Boolean)
      .join("　"),
    label: role === "owner" ? "設定を開く" : "",
    ...(role === "owner" && { href: "/settings/mail" }),
  }));
  if (
    status.customerReady &&
    held.length &&
    availableCompanyFeatures().some((feature) => feature.key === "invoicing")
  ) {
    const company = await db.company.findFirst({
      orderBy: { createdAt: "asc" },
      select: { invoicingEnabled: true },
    });
    if (!company?.invoicingEnabled) return items;
    for (const type of ["invoice", "receipt"] as const) {
      const ids = held
        .flatMap((row) => {
          const id = type === "receipt" ? row.receiptId : row.invoiceId;
          return id ? [id] : [];
        })
        .slice(0, SALE_SEND_LIMIT);
      if (!ids.length) continue;
      const query = new URLSearchParams();
      if (type === "receipt") query.set("type", "receipt");
      for (const id of ids) query.append("id", id);
      query.set("schedule", "1");
      items.push({
        key: "mail-held:" + type,
        category: "sales",
        kind: "problem",
        date: null,
        title: `止まっていた間の送付予約 ${ids.length} 件`,
        status: "内容を確認",
        label: "送付内容を確認",
        href: "/sales/send?" + query.toString(),
        ...(type === "receipt" && { salesDocumentType: "receipt", detail: "領収書" }),
      });
    }
  }
  return items;
}
