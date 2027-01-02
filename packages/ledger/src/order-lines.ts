import { formatQuantity, parseQuantity } from "./invoice-price";

export type OrderLine =
  | { id: string; kind: "text"; name: string }
  | {
      id: string;
      kind: "amount";
      name: string;
      quantity: string;
      unit: string | null;
      unitPrice: string;
      taxCategoryCode: string;
      amount: string;
    };
export type OrderDocument = {
  status: string;
  docType: string;
  issueDate: Date;
  deliveryDate: Date | null;
  lines: { orderLineId?: string; quantity?: string }[];
};
export function orderProgress(lines: OrderLine[], documents: OrderDocument[]) {
  const rows = lines.flatMap((line) =>
    line.kind === "text"
      ? []
      : [
          {
            line,
            ordered: parseQuantity(line.quantity)!,
            delivery: 0n,
            deliveryDraft: 0n,
            billed: 0n,
            billingDraft: 0n,
          },
        ],
  );
  const byId = new Map(rows.map((row) => [row.line.id, row]));
  for (const doc of documents) {
    if (doc.status === "void" || !["invoice", "delivery"].includes(doc.docType)) continue;
    const key =
      doc.docType === "invoice"
        ? doc.status === "draft"
          ? "billingDraft"
          : "billed"
        : doc.status === "draft"
          ? "deliveryDraft"
          : "delivery";
    for (const line of doc.lines) {
      const row = byId.get(line.orderLineId ?? "");
      if (row) row[key] += parseQuantity(line.quantity ?? "") ?? 0n;
    }
  }
  const progress = rows.map((row) => {
    const delivered = row.delivery > row.billed ? row.delivery : row.billed;
    const deliveryRemaining = row.ordered - row.delivery - row.deliveryDraft;
    const billingRemaining = row.ordered - row.billed - row.billingDraft;
    const pending = row.delivery - row.billed - row.billingDraft;
    return {
      ...row,
      delivered,
      deliveryRemaining,
      billingRemaining,
      pending: pending > 0n ? pending : 0n,
    };
  });
  const dates = documents.flatMap((doc) =>
    doc.docType === "delivery" &&
    !["void", "draft"].includes(doc.status) &&
    doc.lines.some((line) => progress.some((r) => r.pending > 0n && r.line.id === line.orderLineId))
      ? [doc.deliveryDate ?? doc.issueDate]
      : [],
  );
  const revenueDate = dates.sort((a, b) => b.getTime() - a.getTime())[0] ?? null;
  function status(key: "delivered" | "billed", label: string) {
    return !rows.length
      ? "—"
      : progress.every((r) => r[key] === 0n)
        ? "未" + label
        : progress.every((r) => r[key] >= r.ordered)
          ? label + "済み"
          : "一部" + label;
  }
  return {
    rows: progress,
    revenueDate,
    deliveryStatus: status("delivered", "納品"),
    billingStatus: status("billed", "請求"),
  };
}
export type OrderProgress = ReturnType<typeof orderProgress>;
export function orderQuantities(progress: OrderProgress, type: "delivery" | "invoice") {
  const pending = progress.rows.some((row) => row.pending > 0n);
  return progress.rows.map((row) => ({
    id: row.line.id,
    ordered: formatQuantity(row.ordered),
    remaining: formatQuantity(type === "delivery" ? row.deliveryRemaining : row.billingRemaining),
    quantity: formatQuantity(
      type === "delivery" ? row.deliveryRemaining : pending ? row.pending : row.billingRemaining,
    ),
  }));
}
export type OrderQuantity = ReturnType<typeof orderQuantities>[number];
/**
 * 受注につながる納品書の行から、請求の残りまでの数量を取り、`remaining` を減らす。受注に無い行（送料など）は
 * 数量で残りを数えられないので、`extras` のときだけ、そのまま取る（31 §2.2）。
 */
export function takeOrderLines<
  T extends { kind: "amount" | "text"; orderLineId?: string; quantity: string },
>(lines: readonly T[], remaining: Map<string, bigint>, extras: boolean) {
  let partial = false;
  const taken = lines.flatMap((line) => {
    if (line.kind === "text") return [line];
    if (!line.orderLineId) {
      if (!extras) partial = true;
      return extras ? [line] : [];
    }
    const limit = remaining.get(line.orderLineId) ?? 0n;
    const quantity = parseQuantity(line.quantity) ?? 0n;
    const take = quantity < limit ? quantity : limit;
    if (take < quantity) partial = true;
    if (take <= 0n) return [];
    remaining.set(line.orderLineId, limit - take);
    return [{ ...line, quantity: formatQuantity(take) }];
  });
  return { lines: taken, partial, ordered: taken.some((line) => line.orderLineId) };
}
export function orderPercentage(row: OrderQuantity, percentage: string) {
  if (!/^(?:[1-9][0-9]?|100)$/.test(percentage)) return null;
  const quantity = ((parseQuantity(row.ordered) ?? 0n) * BigInt(percentage)) / 100n;
  const limit = parseQuantity(row.remaining) ?? 0n;
  return formatQuantity(quantity > limit ? limit : quantity);
}
