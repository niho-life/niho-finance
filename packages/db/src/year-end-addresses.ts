import { z } from "zod";
import { appendAuditLog, toAuditJson, type Db } from "./audit";
import { personalDataCipher } from "./crypto";
import type { PayrollYearEndDeclaration, Prisma } from "./prisma";
import { lockSettings, runInTransaction } from "./transaction";

const addressPayload = z.object({ recipient: z.string(), payer: z.string() });
type YearEndAddresses = z.infer<typeof addressPayload>;

function asObject(value: unknown): Prisma.JsonObject | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value : undefined;
}

function addressOf(value: unknown): string | undefined {
  const address = asObject(value)?.address;
  if (address === undefined || address === null) return undefined;
  if (typeof address !== "string") throw new Error("年末調整の住所の保存形式を確認してください");
  return address;
}

function legacyAddresses(json: Prisma.JsonObject) {
  return {
    recipient: addressOf(json.recipient),
    payer: addressOf(asObject(json.previousEmployer)?.payer),
  };
}

function stripYearEndAddresses(json: Prisma.JsonObject): Prisma.JsonObject {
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

function target(id: string) {
  return { id, field: "payroll_year_end_addresses" } as const;
}

function encrypt(id: string, addresses: YearEndAddresses): string | null {
  if (!addresses.recipient && !addresses.payer) return null;
  return personalDataCipher().encrypt(JSON.stringify(addresses), target(id));
}

function decrypt(id: string, envelope: string): YearEndAddresses {
  try {
    const plaintext = personalDataCipher().decrypt(envelope, target(id));
    return addressPayload.parse(JSON.parse(plaintext));
  } catch {
    throw new Error("年末調整の住所の保存形式と個人情報の鍵を確認してください");
  }
}

export function storeYearEndDeclaration(id: string, value: unknown) {
  const json = toAuditJson(value) as Prisma.JsonObject;
  const { recipient = "", payer = "" } = legacyAddresses(json);
  return {
    declarations: stripYearEndAddresses(json) as Prisma.InputJsonObject,
    addressesEncrypted: encrypt(id, { recipient, payer }),
  };
}

export function restoreYearEndAddresses(row: PayrollYearEndDeclaration): Prisma.JsonValue {
  if (!row.addressesEncrypted) return row.declarations;
  const json = asObject(row.declarations);
  if (!json) throw new Error("年末調整の申告の保存形式を確認してください");
  const { recipient, payer } = decrypt(row.id, row.addressesEncrypted);
  const recipientFields = asObject(json.recipient);
  const employer = asObject(json.previousEmployer);
  const payerFields = asObject(employer?.payer);
  return {
    ...json,
    ...(recipientFields ? { recipient: { ...recipientFields, address: recipient } } : {}),
    ...(employer && payerFields
      ? { previousEmployer: { ...employer, payer: { ...payerFields, address: payer } } }
      : {}),
  };
}

/** Backfill after the new writers are deployed. No address values leave this transaction. */
export async function migrateYearEndAddresses(db: Db, actor: string): Promise<number> {
  let total = 0;
  const batchSize = 50;
  for (;;) {
    const count = await runInTransaction(db, async (tx) => {
      await lockSettings(tx, "payroll");
      const candidates = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM payroll_year_end_declaration
        WHERE declarations #> '{recipient,address}' IS NOT NULL
           OR declarations #> '{previousEmployer,payer,address}' IS NOT NULL
        ORDER BY id LIMIT ${batchSize}
      `;
      const rows = await tx.payrollYearEndDeclaration.findMany({
        where: { id: { in: candidates.map(({ id }) => id) } },
      });
      for (const row of rows) {
        const json = asObject(row.declarations);
        if (!json) throw new Error("年末調整の申告の保存形式を確認してください");
        const legacy = legacyAddresses(json);
        const saved = row.addressesEncrypted ? decrypt(row.id, row.addressesEncrypted) : null;
        await tx.payrollYearEndDeclaration.update({
          where: { id: row.id },
          data: {
            declarations: stripYearEndAddresses(json),
            addressesEncrypted: encrypt(row.id, {
              recipient: legacy.recipient ?? saved?.recipient ?? "",
              payer: legacy.payer ?? saved?.payer ?? "",
            }),
            updatedAt: row.updatedAt,
          },
        });
        await appendAuditLog(tx, {
          actor,
          action: "payroll_year_end_declaration.encrypt_addresses",
          entity: "payroll_year_end_declaration",
          entityId: row.id,
          after: { year: row.year, employeeId: row.employeeId },
        });
      }
      return rows.length;
    });
    total += count;
    if (count < batchSize) return total;
  }
}
