import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  saveMailCandidate,
  recordMailTest,
  changeMailSender,
  recordMailAuth,
  readMailPassword,
  mailDeliveryActions,
} from "../src";
import { backupTableSpecs, exportBackupSnapshot, readSnapshotTables } from "../src/backup";
import { hasTestDatabase } from "./support/database";
import { testPrisma } from "./support/prisma";
const actor = "owner@example.com";
const secret = "fictional-password";
const rollback = new Error("rollback");
function form(values: Record<string, string> = {}) {
  const data = new FormData();
  for (const [key, value] of Object.entries({
    purpose: "customer",
    kind: "smtp",
    host: "smtp.example.com",
    port: "587",
    username: "fictional-user",
    fromAddress: "sender@example.com",
    password: secret,
    ...values,
  }))
    data.set(key, value);
  return data;
}

describe.skipIf(!hasTestDatabase)("mail settings", () => {
  beforeEach(() =>
    vi.stubEnv(
      "NIHO_FINANCE_PERSONAL_DATA_KEYS",
      JSON.stringify({ active: "test", keys: { test: Buffer.alloc(32, 1).toString("base64url") } }),
    ),
  );
  afterEach(() => vi.unstubAllEnvs());
  it("keeps a secret only for the same server and user and confirms the recipient", async () => {
    await expect(
      testPrisma().$transaction(
        async (tx) => {
          const first = await saveMailCandidate(tx, form(), actor);
          await recordMailTest(tx, first.id, "sent");
          await expect(
            changeMailSender(tx, "activate", "customer", first.id, "other@example.com"),
          ).rejects.toThrow("試しのメールを受け取った人が切り替えてください");
          await changeMailSender(tx, "activate", "customer", first.id, actor);
          for (const changed of [{ host: "other.example.com" }, { username: "another" }] as Record<
            string,
            string
          >[]) {
            await expect(
              saveMailCandidate(tx, form({ ...changed, password: "" }), actor),
            ).rejects.toThrow("パスワードを入れてください");
          }
          const candidate = await saveMailCandidate(tx, form({ password: "" }), actor);
          expect(candidate.passwordCipher).not.toBe(first.passwordCipher);
          expect(readMailPassword(candidate)).toBe(secret);
          await expect(
            changeMailSender(tx, "activate", "customer", first.id, actor),
          ).rejects.toThrow("設定が変わりました");
          await recordMailTest(tx, candidate.id, "sent");
          await changeMailSender(tx, "activate", "customer", candidate.id, actor);
          await recordMailAuth(tx, first.id, false);
          await recordMailAuth(tx, candidate.id, false);
          await recordMailAuth(tx, candidate.id, true);
          for (let n = 1; n <= 3; n++) {
            await recordMailAuth(tx, candidate.id, false);
            const active = await tx.mailSender.findUniqueOrThrow({ where: { id: candidate.id } });
            expect(active.authFailures).toBe(n);
            expect(active.stopReason).toBe(n === 3 ? "auth" : null);
          }
          const audit = await tx.auditLog.findMany({
            where: { action: { startsWith: "company.mail." } },
          });
          expect(JSON.stringify(audit)).not.toContain(secret);
          expect(JSON.stringify(audit)).not.toContain("fictional-user");
          expect(
            audit.filter((row) => row.action === "company.mail.stop" && row.actor === "system"),
          ).toHaveLength(1);
          const pending = await saveMailCandidate(
            tx,
            form({
              purpose: "internal",
              kind: "google",
              host: "unused",
              port: "0",
              username: actor,
              fromAddress: "",
              password: "abcd efgh ijkl mnop",
            }),
            actor,
          );
          expect(readMailPassword(pending)).toBe("abcdefghijklmnop");
          await recordMailTest(tx, pending.id, "sent");
          const backup = await exportBackupSnapshot(tx);
          expect(JSON.stringify(backup.tables.mail_sender)).not.toContain(secret);
          const restored = readSnapshotTables(backup, backupTableSpecs()).get("mail_sender")!;
          expect(restored.find((row) => row.id === candidate.id)).toMatchObject({
            stopReason: "restored",
            passwordCipher: candidate.passwordCipher,
          });
          expect(restored.find((row) => row.id === pending.id)).toMatchObject({ testResult: null });
          const status = {
            stopped: [{ id: candidate.id, purpose: "customer" }],
            customerReady: false,
            customerStopped: true,
          };
          expect(await mailDeliveryActions(tx, "owner", status)).toMatchObject([
            { href: "/settings/mail", tone: "danger" },
          ]);
          const accountant = await mailDeliveryActions(tx, "accountant", status);
          expect(accountant[0]?.detail).toContain("管理者に連絡してください");
          expect(accountant[0]?.href).toBeUndefined();
          expect(await mailDeliveryActions(tx, "employee", status)).toEqual([]);
          expect(await mailDeliveryActions(tx, "viewer", status)).toEqual([]);
          throw rollback;
        },
        { timeout: 60000 },
      ),
    ).rejects.toBe(rollback);
  });
});
