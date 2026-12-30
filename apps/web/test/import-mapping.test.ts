import { describe, expect, it } from "vitest";
import { genericCsvConfigSchema } from "@niho-finance/db";
import { mappingDraftOf, mappingPayload } from "../app/(app)/imports/_lib/mapping";

describe("汎用の列対応", () => {
  it.each([
    { columns: { date: 0, description: 1, amount: 2 }, invertSign: true },
    { columns: { date: 0, description: 1, amount: 2 }, ignoredDirectionColumns: [0, 3] },
    {
      columns: { date: 0, month: 1, day: 2, description: 3, amount: 4, direction: 5 },
      directionValues: { deposit: ["１"], withdrawal: ["2"], ignore: ["合計"] },
    },
    { columns: { date: 0, description: 1, withdrawal: 2, deposit: 3 }, order: "desc" },
  ])("保存した設定を画面から再保存できる", (input) => {
    const saved = genericCsvConfigSchema.parse(input);
    expect(genericCsvConfigSchema.parse(mappingPayload(mappingDraftOf(saved)))).toEqual(saved);
  });
});
