import { personalDataCipher } from "./crypto";
import { yearEndDeclarationSchema } from "./schemas/payroll";
import type { YearEndSubmission } from "./prisma";

export function cipherKey(id: string) {
  return { field: "year_end_submission" as const, id };
}

export function decryptDeclaration(row: Pick<YearEndSubmission, "id" | "encrypted">) {
  if (!row.encrypted) return null;
  return yearEndDeclarationSchema.parse(
    JSON.parse(personalDataCipher().decrypt(row.encrypted, cipherKey(row.id))),
  );
}
