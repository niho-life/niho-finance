import { ALL_DEPRECIATION_METHODS } from "@niho-finance/ledger";
import { z } from "zod";

import {
  requiredText,
  optionalText,
  requiredDate,
  optionalDate,
  optionalIntegerInRange,
  idField,
  optionalIdField,
  enumField,
} from "../schema-fields";
import { optionalPositiveYen, optionalNonNegativeYen } from "./fields";
export const carriedAssetFields = {
  carriedAccumulated: optionalNonNegativeYen("期首の償却累計額"),
  carriedRevisedBase: optionalPositiveYen("改定取得価額"),
  monthsBefore: optionalIntegerInRange("経過月数", 0, 120000),
  annualAmount: optionalNonNegativeYen("年額"),
};
export const fixedAssetFields = {
  ...carriedAssetFields,
  name: requiredText("名称", 100),
  inServiceDate: optionalDate("使い始めた日"),
  method: enumField("償却方法", ALL_DEPRECIATION_METHODS),
  /** Checked against the method by `checkDepreciationChoice` (2–50 for 定額・定率). */
  usefulLifeYears: optionalIntegerInRange("耐用年数", 0, 999),
  segmentId: optionalIdField("セグメント"),
  note: optionalText("メモ", 500),
};

const expenseAssetCommon = z.object({
  accountId: idField("固定資産の科目"),
  name: fixedAssetFields.name,
  inServiceDate: requiredDate("使い始めた日"),
});

export const expenseAssetDecisionSchema = z.discriminatedUnion("kind", [
  expenseAssetCommon.extend({ kind: z.literal("special"), confirmed: z.literal(true) }),
  expenseAssetCommon.extend({ kind: z.literal("lump") }),
  expenseAssetCommon.extend({
    kind: z.literal("life"),
    life: optionalIntegerInRange("耐用年数", 2, 50),
  }),
  z
    .object({
      kind: z.literal("keep"),
      reason: z.enum(["bulk", "repair", "other"]),
      other: optionalText("消耗品の理由", 200),
    })
    .refine((value) => value.reason !== "other" || value.other !== null, {
      message: "消耗品の理由を入力してください",
    }),
]);

export type ExpenseAssetDecision = z.input<typeof expenseAssetDecisionSchema>;
