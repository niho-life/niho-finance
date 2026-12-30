import {
  isCalendarDate,
  isTaxCategoryCode,
  SIDES,
  type CalendarDate,
  type EntryTemplateBody,
} from "@niho-finance/ledger";
import { z } from "zod";

const id = z.string().trim().min(1).max(64);
const maxYen = ((1n << 63n) - 1n).toString();
const yen = z
  .string()
  .regex(/^(0|[1-9][0-9]{0,18})$/)
  .refine((value) => value.length < maxYen.length || value <= maxYen);

export const entryTemplateBodySchema = z
  .strictObject({
    description: z.string().trim().min(1).max(200),
    /** The entry's method and date: they tell whether the saved amounts can be used as they are. */
    accountingMethod: z.enum(["tax_inclusive", "tax_exclusive"]),
    entryDate: z.custom<CalendarDate>((value) => isCalendarDate(value)),
    lines: z
      .array(
        z
          .strictObject({
            side: z.enum(SIDES),
            accountId: id,
            subAccountId: id.nullable(),
            taxCategoryCode: z.string().refine(isTaxCategoryCode),
            partnerId: id.nullable(),
            segmentId: id.nullable(),
            description: z.string().max(200).nullable(),
            amount: yen.refine((value) => value !== "0").nullable(),
            taxAmount: yen.nullable(),
          })
          .refine((line) => (line.amount === null) === (line.taxAmount === null)),
      )
      .min(2)
      .max(20),
  })
  .refine(({ lines }) => SIDES.every((side) => lines.some((line) => line.side === side)));

export function parseEntryTemplateBody(json: unknown): EntryTemplateBody | null {
  const result = entryTemplateBodySchema.safeParse(json);
  return result.success ? result.data : null;
}
