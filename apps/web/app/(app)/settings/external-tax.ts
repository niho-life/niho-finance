import { updateExternalTax, SettingsError } from "@niho-finance/db";

import { prisma, by, write, nothing } from "./write";
export function updateCompanyTax(form: FormData) {
  return write(async () => {
    const consumptionTax = form.get("consumptionTax");
    if (consumptionTax !== "general" && consumptionTax !== "exempt")
      throw new SettingsError("消費税を選んでください", { field: "consumptionTax" });
    await updateExternalTax(prisma(), consumptionTax, await by());
  }, nothing);
}
