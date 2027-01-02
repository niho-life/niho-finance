import { z } from "zod";

import { idField, enumField } from "../schema-fields";
/** 個人 / 法人 / 未確認 of a partner (報酬の支払調書, §12.2). */
export const PARTNER_INDIVIDUAL_CHOICES = ["individual", "corporation", "unknown"] as const;

export const partnerIndividualSchema = z
  .object({
    id: idField("取引先"),
    choice: enumField("個人か法人か", PARTNER_INDIVIDUAL_CHOICES),
  })
  .transform((value) => ({
    id: value.id,
    isIndividual:
      value.choice === "individual" ? true : value.choice === "corporation" ? false : null,
  }));
export type PartnerIndividualInput = z.input<typeof partnerIndividualSchema>;
