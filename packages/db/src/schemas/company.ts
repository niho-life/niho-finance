import { z } from "zod";

import { optionalText } from "../schema-fields";
export const invoiceBuildingNameSchema = z.object({
  buildingName: optionalText("建物名・部署名", 100).refine(
    (value) => value === null || !/[\r\n\u2028\u2029]/.test(value),
    "建物名・部署名は1行で入力してください",
  ),
});
