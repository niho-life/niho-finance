import { parseYenInput } from "@niho-finance/ledger";
import { z } from "zod";
import { fromText, ok, problem, requiredDate, positiveYen } from "./schema-fields";
const taxYen = (label: string) =>
  fromText(label, (text) => {
    const amount = parseYenInput(text);
    return amount === null || amount < 0n
      ? problem(`${label}は 0 円以上の整数で入力してください`)
      : ok(amount.toString());
  });

const localAuthority = z.object({
  name: z.string().trim().max(100),
  perCapitaAnnual: taxYen("均等割"),
  corporateTaxRateBp: z
    .number({ error: "法人税割は小数 1 位までの割合で入力してください" })
    .int()
    .min(0)
    .max(10000)
    .multipleOf(10),
});

export const localTaxSchema = z
  .object({
    prefecture: localAuthority,
    municipality: localAuthority,
  })
  .refine(({ prefecture, municipality }) => !!prefecture.name === !!municipality.name, {
    message: "都道府県と市区町村の名前を一緒に入力してください",
  });

const taxPeriod = z.object({
  startDate: requiredDate("開始日"),
  endDate: requiredDate("終了日"),
});

export const preBookTaxSchema = z.object({
  years: z
    .array(
      taxPeriod.extend({
        no: z.number().int().positive(),
        sales: taxYen("課税売上高"),
        specificSales: taxYen("最初の 6 か月の課税売上高"),
        payroll: taxYen("給与支払額")
          .nullish()
          .transform((value) => value ?? null),
      }),
    )
    .max(2),
  losses: z
    .array(
      taxPeriod.extend({
        amount: positiveYen("控除未済額").transform(String),
      }),
    )
    .max(10),
});
export type PreBookTax = z.output<typeof preBookTaxSchema>;
