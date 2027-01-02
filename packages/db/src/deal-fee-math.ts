// Requires features: deal-profit
import { formatYen } from "@niho-finance/ledger";

export function parseDealFeeRate(text: string) {
  if (!/^\d+(?:\.\d{1,2})?$/.test(text)) return null;
  const [whole, fraction = ""] = text.split(".");
  const bp = Number(whole + fraction.padEnd(2, "0"));
  return bp >= 1 && bp <= 10000 ? bp : null;
}

export function dealFeeAmount(base: bigint, rateBp: number): bigint {
  return (base * BigInt(rateBp)) / 10000n;
}

export function dealFeeState(
  result: {
    baseAmount: bigint;
    cancelledAt: Date | null;
    billedAmount: bigint | null;
    billedRateBp: number | null;
    invoice: { status: string } | null;
  },
  rateBp: number,
) {
  const { cancelledAt, invoice, billedAmount } = result;
  const active = invoice && invoice.status !== "void";
  const state = cancelledAt
    ? "cancelled"
    : !active
      ? "unbilled"
      : invoice.status === "draft"
        ? "draft"
        : "billed";
  // 発行した後に料率を変えても、請求した成果の額は変えない。取り消された間も、戻ったときのために保つ。
  const issued = active && invoice.status !== "draft";
  const appliedRateBp = issued ? (result.billedRateBp ?? rateBp) : rateBp;
  const amount = cancelledAt ? 0n : dealFeeAmount(result.baseAmount, appliedRateBp);
  let reviewReason = null;
  if (active && billedAmount !== null && billedAmount !== amount) {
    reviewReason = cancelledAt
      ? "成果が取り消されました"
      : `金額が変わりました（¥${formatYen(billedAmount)} → ¥${formatYen(amount)}）`;
  }
  return { amount, appliedRateBp, state, reviewReason };
}

export function dealFeeLineName(
  fee: { rateBp: number; itemName: string; baseName: string },
  result: { label: string | null; baseAmount: bigint },
) {
  const digits = String(fee.rateBp).padStart(3, "0");
  const rate = (digits.slice(0, -2) + "." + digits.slice(-2)).replace(/\.?0+$/, "");
  const name = result.label ? `${fee.itemName} ${result.label}` : fee.itemName;
  const detail = `${formatYen(result.baseAmount)}円 × ${rate}%`;
  const full = `${name}（${fee.baseName} ${detail}）`;
  return full.length <= 200 ? full : `${name}（${detail}）`;
}
