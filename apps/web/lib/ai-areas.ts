import type { AiArea } from "@niho-finance/db";

/** The names of the areas an AI may read, in the order of the screens (45-ai §2). */
export const AI_AREA_LABELS: Record<AiArea, { label: string; note?: string }> = {
  sales: { label: "売上と請求" },
  payables: { label: "支払" },
  books: { label: "帳簿の集計", note: "売上・費用・利益と現預金の合計（給与を含む）" },
  customers: { label: "顧客と案件", note: "電話・メール・住所は除く" },
  hours: { label: "工数" },
  requests: { label: "自分の申請", note: "経費・休暇・勤怠の修正・稟議" },
  library: { label: "資料" },
};

export function aiAreaNames(areas: readonly string[]) {
  return Object.entries(AI_AREA_LABELS)
    .flatMap(([area, { label }]) => (areas.includes(area) ? [label] : []))
    .join("・");
}
