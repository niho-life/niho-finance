import { describe, expect, it } from "vitest";
import { createUser, resolveExpenseApprover, setDefaultExpenseApprover, updateUser } from "../src";
import { hasTestDatabase } from "./support/database";
import { testPrisma } from "./support/prisma";

describe.skipIf(!hasTestDatabase)("approval settings", () => {
  it("records the default and refuses to set it until a separate owner is assigned", async () => {
    const db = testPrisma();
    const actor = "owner@example.com";
    const owner = await db.user.findUniqueOrThrow({ where: { email: actor } });
    const fallback = await createUser(
      db,
      { email: "fallback@example.com", role: "owner" },
      { actor },
    );
    const claimant = await createUser(db, { email: "submitter@example.com" }, { actor });
    await expect(setDefaultExpenseApprover(db, fallback.id, actor)).rejects.toThrow(
      "承認者を先に決めてください",
    );
    await updateUser(db, { id: fallback.id, managerId: owner.id }, { actor });
    await setDefaultExpenseApprover(db, fallback.id, actor);
    expect(await resolveExpenseApprover(db, claimant.id)).toBe(fallback.id);
    expect(await resolveExpenseApprover(db, fallback.id)).toBe(owner.id);
    expect(
      await db.auditLog.count({
        where: { entityId: fallback.id, action: "user.expense_approver" },
      }),
    ).toBe(1);
  });
});
