import type { Prisma } from "./prisma";
export function asObject(value: unknown): Prisma.JsonObject | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value : undefined;
}

export function stripYearEndAddresses(json: Prisma.JsonObject): Prisma.JsonObject {
  const result = { ...json };
  const recipient = asObject(json.recipient);
  if (recipient) {
    const { address: _address, ...safe } = recipient;
    result.recipient = safe;
  }
  const previousEmployer = asObject(json.previousEmployer);
  const payer = asObject(previousEmployer?.payer);
  if (previousEmployer && payer) {
    const { address: _address, ...safe } = payer;
    result.previousEmployer = { ...previousEmployer, payer: safe };
  }
  return result;
}

/** Remove historic address text from the audit screen and export while preserving the stored row. */
export function redactYearEndAuditPayload(value: Prisma.JsonValue): Prisma.JsonValue {
  const payload = asObject(value);
  const declarations = asObject(payload?.declarations);
  return payload && declarations
    ? { ...payload, declarations: stripYearEndAddresses(declarations) }
    : value;
}
