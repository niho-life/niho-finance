import { describe, expect, it } from "vitest";
import {
  createUser,
  resolveExpenseApprover,
  resolveRequestApproval,
  setDefaultExpenseApprover,
  updateUser,
} from "../src";
import { hasTestDatabase } from "./support/database";
import { testPrisma } from "./support/prisma";

describe.skipIf(!hasTestDatabase)("approval settings", () => {
  it("records the default and finds another eligible owner without changing the default", async () => {
    const db = testPrisma();
    const actor = "owner@example.com";
    const owner = await db.user.findUniqueOrThrow({ where: { email: actor } });
    const fallback = await createUser(
      db,
      { email: "fallback@example.com", role: "owner" },
      { actor },
    );
    const claimant = await createUser(
      db,
      { email: "submitter@example.com", role: "accountant" },
      { actor },
    );
    await setDefaultExpenseApprover(db, fallback.id, actor);
    expect(await resolveRequestApproval(db, fallback.id)).toEqual({
      kind: "approval",
      approverId: owner.id,
    });
    await updateUser(db, { id: fallback.id, managerId: owner.id }, { actor });
    expect(await resolveExpenseApprover(db, claimant.id)).toBe(fallback.id);
    expect(await resolveExpenseApprover(db, fallback.id)).toBe(owner.id);
    expect(
      await db.auditLog.count({
        where: { entityId: fallback.id, action: "user.expense_approver" },
      }),
    ).toBe(1);
  });
});
