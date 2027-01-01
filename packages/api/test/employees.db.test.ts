import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  createUser,
  integrationActor,
  registerFirstOwner,
  setUserEmployeeLink,
  updateIntegration,
} from "@niho-finance/db";
import { hasTestDatabase } from "../../db/test/support/database";
import { testPrisma } from "../../db/test/support/prisma";
import { newIntegration, testApi, setExternalApi } from "./support/api";

describe.skipIf(!hasTestDatabase)("API: 従業員名簿", () => {
  it("同時登録、ログイン、変更、退職と取り消し、監査", async () => {
    const db = testPrisma();
    const previous = await db.company.findFirstOrThrow();
    const actor = "owner@example.com";
    if ((await db.user.count()) === 0) await registerFirstOwner(db, actor, { actor });
    const owner = await db.user.findFirstOrThrow({ where: { role: "owner", isActive: true } });
    const scopes = ["employees:read", "employees:write"];
    await setExternalApi(db, true);
    const integration = await newIntegration(db, "架空の名簿", scopes);
    const api = testApi(db);
    api.useKey(integration.key);
    const externalId = randomUUID();
    const path = "/employees/external/" + externalId;
    const person = { name: "架空の社員", kind: "employee", hiredOn: "2026-04-01" };
    const email = randomUUID() + "@example.test";
    const ids: string[] = [];
    try {
      const answers = await Promise.all([
        api.call("PUT", path, { body: person }),
        api.call("PUT", path, { body: person }),
      ]);
      for (const answer of answers) expect(answer.status).toBe(200);
      const id = answers[0].body.id;
      ids.push(id);
      expect(answers[1].body.id).toBe(id);
      expect(await db.employee.count({ where: { id } })).toBe(1);
      expect(
        await db.externalReference.count({
          where: { integrationId: integration.id, externalId, removedAt: null },
        }),
      ).toBe(1);
      expect(
        (await api.call("POST", "/employees", { body: { ...person, externalId } })).body.code,
      ).toBe("duplicate_external_id");
      const login = { body: { email }, once: randomUUID() };
      const created = await api.call("PATCH", "/employees/" + id, login);
      expect(created.body).toMatchObject({ ...person, email });
      expect(await db.user.findUniqueOrThrow({ where: { email } })).toMatchObject({
        employeeId: id,
        role: "employee",
      });
      for (const value of [owner.email, email.toUpperCase()]) {
        expect(
          (await api.call("POST", "/employees", { body: { ...person, email: value } })).status,
        ).toBe(422);
      }
      expect(
        (await api.call("PATCH", "/employees/" + id, { body: { email: "other@example.test" } }))
          .status,
      ).toBe(422);
      expect((await api.call("PUT", path, { body: { ...person, email } })).body).toMatchObject({
        id,
        email,
      });
      const changed = await api.call("PUT", path, {
        body: { name: "架空の変更", leftOn: "2026-12-01" },
      });
      expect(changed.body).toMatchObject({ id, name: "架空の変更", leftOn: "2026-12-01" });
      expect(await db.user.findUniqueOrThrow({ where: { email } })).toMatchObject({
        isActive: true,
        employeeId: id,
      });
      expect(
        (await api.call("PATCH", "/employees/" + id, { body: { leftOn: null } })).body,
      ).toMatchObject({ leftOn: null });
      expect(
        (
          await api.call(
            "GET",
            "/employees?externalId=" + externalId + "&updatedFrom=2026-01-01T00:00:00Z",
          )
        ).body.items,
      ).toHaveLength(1);
      expect((await api.call("GET", "/employees/" + id)).body).toMatchObject({ email });
      const other = await api.call("POST", "/employees", { body: person });
      expect(other.status).toBe(201);
      ids.push(other.body.id);
      const accountant = await createUser(
        db,
        {
          email: randomUUID() + "@example.test",
          name: "架空の経理",
          role: "accountant",
          employeeId: other.body.id,
        },
        { actor },
      );
      const since = new Date().toISOString();
      await setUserEmployeeLink(
        db,
        { id: accountant.id, employeeId: null, expectedEmployeeId: other.body.id },
        { actor },
      );
      expect((await api.call("GET", "/employees?updatedFrom=" + since)).body.items).toEqual([
        expect.objectContaining({ id: other.body.id, email: null }),
      ]);
      await db.user.update({ where: { id: accountant.id }, data: { isActive: false } });
      const audit = await db.auditLog.findMany({ where: { entityId: id, entity: "employee" } });
      expect(audit.filter((row) => row.action === "employee.create")).toHaveLength(1);
      expect(audit.length).toBeGreaterThan(1);
      expect(audit.every((row) => row.actor === integrationActor(integration.id))).toBe(true);
      await updateIntegration(
        db,
        { id: integration.id, name: "架空の名簿", scopes: ["employees:write"] },
        { actor },
      );
      expect((await api.call("PATCH", "/employees/" + id, login)).body).not.toHaveProperty("email");
    } finally {
      await db.user.updateMany({ where: { email }, data: { isActive: false } });
      await db.employee.updateMany({ where: { id: { in: ids } }, data: { isActive: false } });
      await setExternalApi(db, previous.externalApiEnabled);
    }
  });
});
