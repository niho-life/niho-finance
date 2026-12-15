import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { auditPersonalDataAccess, createPersonalDataCipher } from "../src/crypto";
import { hasTestDatabase } from "./support/database";
import { testPrisma } from "./support/prisma";

describe.skipIf(!hasTestDatabase)("personal data storage", () => {
  it("round-trips encrypted data and keeps values out of audit rows", async () => {
    const db = testPrisma();
    const field = "employee_address";
    const target = { field, id: "fixture-personal-data" } as const;
    const actor = "fictional-accountant@example.com";
    const sample = "架空市 検証町 0-0";
    const cipher = createPersonalDataCipher(
      JSON.stringify({
        active: "test",
        keys: { test: randomBytes(32).toString("base64url") },
      }),
    );
    await db.$transaction(async (tx) => {
      await tx.$executeRaw`CREATE TEMP TABLE personal_data_fixture (encrypted text) ON COMMIT DROP`;
      await tx.$executeRaw`INSERT INTO personal_data_fixture VALUES (${cipher.encrypt(sample, target)})`;
      const [row] = await tx.$queryRaw<
        { encrypted: string }[]
      >`SELECT encrypted FROM personal_data_fixture`;
      if (!row) throw new Error("encrypted fixture not found");
      expect(row.encrypted).not.toContain(sample);
      expect(cipher.decrypt(row.encrypted, target)).toBe(sample);
      await auditPersonalDataAccess(tx, actor, "export", target);
      const audit = await tx.auditLog.findFirstOrThrow({ where: { entityId: target.id } });
      expect(audit).toMatchObject({
        actor,
        action: "personal_data.export",
        before: null,
        after: { field },
      });
      expect(JSON.stringify(audit)).not.toContain(sample);
      expect(JSON.stringify(audit)).not.toContain(row.encrypted);
    });
  });
});
