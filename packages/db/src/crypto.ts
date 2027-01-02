import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { z } from "zod";
import { appendAuditLog, type Db } from "./audit";

const ALGORITHM = "aes-256-gcm";
const VERSION = "v1";
const IV_LENGTH = 12;
const TAG_LENGTH = 16;
const KEY_ID = /^[a-zA-Z0-9_-]{1,32}$/;
const ENCODED = /^[a-zA-Z0-9_-]*$/;
const MESSAGE = "個人情報の暗号化設定または保存内容を確認してください";

type PersonalDataField =
  | "invoice_page_url"
  | "webhook_secret"
  | "mail_sender"
  | "chat_destination"
  | "audit_log_export"
  | "employee_address"
  | "employee_bank_account"
  | "employee_profile"
  | "employee_onboarding"
  | "labor_roster"
  | "labor_notice"
  | "retirement_payment"
  | "partner_bank_account"
  | "workflow_attachment"
  | "preapproval_attachment"
  | "transfer_batch"
  | "year_end_submission"
  | "payroll_year_end_addresses";

interface PersonalDataTarget {
  field: PersonalDataField;
  /** Stable employee, address-history row, or partner ID. */
  id: string;
}

const keysetSchema = z.object({
  active: z.string().regex(KEY_ID),
  keys: z.record(z.string().regex(KEY_ID), z.string()),
});

function decode(encoded: string, bytes?: number): Buffer {
  if (!ENCODED.test(encoded)) throw new Error(MESSAGE);
  const result = Buffer.from(encoded, "base64url");
  if (
    result.toString("base64url") !== encoded ||
    (bytes !== undefined && result.length !== bytes)
  ) {
    throw new Error(MESSAGE);
  }
  return result;
}

function context(keyId: string, { field, id }: PersonalDataTarget): Buffer {
  return Buffer.from(JSON.stringify([VERSION, keyId, field, id]), "utf8");
}

/** Key bytes are kept in this server-side closure. Errors never include the input or the key. */
export function createPersonalDataCipher(encodedKeyset: string) {
  try {
    const config = keysetSchema.parse(JSON.parse(encodedKeyset));
    const keys = new Map(Object.entries(config.keys).map(([id, key]) => [id, decode(key, 32)]));
    const active = keys.get(config.active);
    if (!active) throw new Error(MESSAGE);
    const encryptionKey = active;

    function encrypt(plaintext: string, target: PersonalDataTarget): string {
      try {
        const nonce = randomBytes(IV_LENGTH);
        const cipher = createCipheriv(ALGORITHM, encryptionKey, nonce, {
          authTagLength: TAG_LENGTH,
        });
        cipher.setAAD(context(config.active, target));
        const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
        const parts = [nonce, ciphertext, cipher.getAuthTag()].map((part) =>
          part.toString("base64url"),
        );
        return [VERSION, config.active, ...parts].join(".");
      } catch {
        throw new Error(MESSAGE);
      }
    }

    function decrypt(envelope: string, target: PersonalDataTarget): string {
      try {
        const [version, keyId, nonce, ciphertext, tag, ...rest] = envelope.split(".");
        if (
          version !== VERSION ||
          !keyId ||
          nonce === undefined ||
          ciphertext === undefined ||
          tag === undefined ||
          rest.length > 0
        )
          throw new Error(MESSAGE);
        const key = keys.get(keyId);
        if (!key) throw new Error(MESSAGE);
        const decipher = createDecipheriv(ALGORITHM, key, decode(nonce, IV_LENGTH), {
          authTagLength: TAG_LENGTH,
        });
        decipher.setAAD(context(keyId, target));
        decipher.setAuthTag(decode(tag, TAG_LENGTH));
        return Buffer.concat([decipher.update(decode(ciphertext)), decipher.final()]).toString(
          "utf8",
        );
      } catch {
        throw new Error(MESSAGE);
      }
    }

    return {
      encrypt,
      decrypt,
      rotate: (envelope: string, target: PersonalDataTarget): string =>
        encrypt(decrypt(envelope, target), target),
    };
  } catch {
    throw new Error(MESSAGE);
  }
}

export function personalDataCipher() {
  return createPersonalDataCipher(process.env.NIHO_FINANCE_PERSONAL_DATA_KEYS ?? "");
}

/** Call before returning the decrypted value. The caller checks row-level access first. */
export async function auditPersonalDataAccess(
  db: Db,
  actor: string,
  operation: "view" | "export" | "purge",
  target: PersonalDataTarget,
): Promise<void> {
  await appendAuditLog(db, {
    actor,
    action: `personal_data.${operation}`,
    entity: "personal_data",
    entityId: target.id,
    after: { field: target.field },
  });
}
