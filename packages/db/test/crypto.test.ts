import { randomBytes } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { auditPersonalDataAccess, createPersonalDataCipher } from "../src/crypto";
import type { Db } from "../src/audit";

const target = { field: "employee_bank_account", id: "example-employee" } as const;
const sample = "架空の振込先 0123456";
const key = () => randomBytes(32).toString("base64url");
const keys = { original: key(), current: key() };
const keyset = (active: string) => JSON.stringify({ active, keys });

describe("personal data encryption", () => {
  it("stores only authenticated ciphertext and uses a new nonce on every write", () => {
    const cipher = createPersonalDataCipher(keyset("current"));
    const encrypted = cipher.encrypt(sample, target);
    expect(encrypted).not.toContain(sample);
    expect(encrypted).not.toContain("0123456");
    expect(cipher.encrypt(sample, target)).not.toBe(encrypted);
    expect(cipher.decrypt(encrypted, target)).toBe(sample);
    expect(cipher.decrypt(cipher.encrypt("", target), target)).toBe("");
  });

  it("rejects altered, swapped and invalid inputs without including them in errors", () => {
    const cipher = createPersonalDataCipher(keyset("current"));
    const encrypted = cipher.encrypt(sample, target);
    const wrongTarget = { ...target, id: "other-employee" };
    const malformed = encrypted.replace(/\.[^.]+$/, ".AAAA");
    const error = "個人情報の暗号化設定または保存内容を確認してください";
    expect(() => cipher.decrypt(encrypted, wrongTarget)).toThrow(error);
    expect(() => cipher.decrypt(malformed, target)).toThrow(error);
    expect(() => cipher.decrypt(sample, target)).toThrow(error);
    expect(() => createPersonalDataCipher(sample)).toThrow(error);
  });

  it("reads previous keys during rotation and writes using the active key", () => {
    const original = createPersonalDataCipher(keyset("original")).encrypt(sample, target);
    const current = createPersonalDataCipher(keyset("current"));
    expect(current.decrypt(original, target)).toBe(sample);
    const rotated = current.rotate(original, target);
    const withoutOldKey = createPersonalDataCipher(
      JSON.stringify({
        active: "current",
        keys: { current: keys.current },
      }),
    );
    expect(withoutOldKey.decrypt(rotated, target)).toBe(sample);
    expect(() => withoutOldKey.decrypt(original, target)).toThrow();
  });

  it("logs only the actor, access type and target metadata", async () => {
    const create = vi.fn();
    const db = { auditLog: { create } } as unknown as Db;
    await auditPersonalDataAccess(db, "accountant@example.com", "view", target);
    const calls = JSON.stringify(create.mock.calls);
    expect(calls).not.toContain(sample);
    expect(calls).not.toContain("0123456");
    expect(create.mock.calls[0]?.[0] as unknown).toMatchObject({
      data: {
        actor: "accountant@example.com",
        action: "personal_data.view",
        entity: "personal_data",
        entityId: target.id,
        after: { field: target.field },
      },
    });
  });
});
