import { expect, it } from "vitest";
import { invoiceItemValues } from "../components/invoice-item-values";
const item = {
  name: "保守",
  code: "A",
  unitPrice: "1000",
  pricesIncludeTax: false,
  unit: "月",
  taxCategoryCode: "sales_10",
  isActive: true,
};
const line = { unitPrice: "", unit: "", taxCategoryCode: "sales_10" };
const options = { taxDate: "2027-03-31", pricesIncludeTax: false };

it("税抜・税込を小数2桁で正確に換算し、端数は空欄にする", () => {
  expect(invoiceItemValues(item, line, options)?.values.unitPrice).toBe("1000");
  for (const [taxCategoryCode, unitPrice, expected] of [
    ["sales_10", "1100", "1000"],
    ["sales_8r", "108.54", "100.5"],
    ["sales_exempt", "1000", "1000"],
    ["sales_10", "-110", "-100"],
  ] as const) {
    expect(
      invoiceItemValues(
        { ...item, taxCategoryCode, unitPrice, pricesIncludeTax: true },
        line,
        options,
      )?.values.unitPrice,
    ).toBe(expected);
  }
  expect(invoiceItemValues({ ...item, pricesIncludeTax: true }, line, options)).toEqual({
    values: { ...line, unit: "月" },
    notice: "登録は税込 1,000 円",
  });
  expect(
    invoiceItemValues({ ...item, unitPrice: "0.01" }, line, { ...options, pricesIncludeTax: true })
      ?.values.unitPrice,
  ).toBe("");
  expect(
    invoiceItemValues(item, line, { ...options, pricesIncludeTax: true })?.values.unitPrice,
  ).toBe("1100");
});

it("単価を手で入れた行を保ち、前の品目のままなら入れ替える", () => {
  const previous = invoiceItemValues(item, line, options)!;
  const next = { ...item, unitPrice: "30", unit: "個", taxCategoryCode: "sales_8r" };
  expect(invoiceItemValues(next, previous.values, options)).toBeUndefined();
  expect(
    invoiceItemValues(next, { ...previous.values, unit: "式" }, { ...options, previous }),
  ).toBeUndefined();
  expect(invoiceItemValues(next, previous.values, { ...options, previous })?.values).toEqual({
    unitPrice: "30",
    unit: "個",
    taxCategoryCode: "sales_8r",
  });
  expect(
    invoiceItemValues({ ...next, unitPrice: null, pricesIncludeTax: null }, previous.values, {
      ...options,
      previous,
    })?.values.unitPrice,
  ).toBe("");
});

it("仕入の書類は単価を使わず、日付で選べない税区分だけを保つ", () => {
  const food = { ...item, taxCategoryCode: "sales_1r" };
  expect(invoiceItemValues(food, line, options)?.values).toEqual({
    unitPrice: "1000",
    unit: "月",
    taxCategoryCode: "sales_10",
  });
  expect(
    invoiceItemValues(food, line, { ...options, taxDate: "2027-04-01", supplier: true })?.values,
  ).toEqual({ unitPrice: "", unit: "月", taxCategoryCode: "sales_1r" });
});
