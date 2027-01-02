// Requires features: customers
import { describe, it, expect } from "vitest";
import {
  Prisma,
  createIntegration,
  issueIntegrationKey,
  createUser,
  setCompanyFeature,
  mergeCustomers,
  undoCustomerMerge,
  eraseCustomer,
  deleteCustomer,
  createCustomer,
  saveCustomerRecord,
  syncOwnChanges,
  newId,
  type Tx,
} from "@niho-finance/db";
import { hasTestDatabase } from "../../db/test/support/database";
import { testPrisma } from "../../db/test/support/prisma";
import { runUserOperation } from "../src/run";
import { testApi, newIntegration, setExternalApi } from "./support/api";

const owner = { actor: "owner@example.com" };
const scopes = ["customers:read", "customers:write"];
const customer = { kind: "company", name: "架空商店" };
const rollback = new Error("rollback");
async function scenario(
  fn: (tx: Tx, api: ReturnType<typeof testApi>, key: string) => Promise<void>,
) {
  await expect(
    testPrisma().$transaction(
      async (tx) => {
        await setCompanyFeature(tx, "externalApi", true, owner);
        await setCompanyFeature(tx, "customers", true, owner);
        async function key(name: string, permissions: string[]) {
          const id = await createIntegration(tx, { name, scopes: permissions }, owner);
          return issueIntegrationKey(tx, id, owner);
        }
        const api = testApi(tx);
        api.useKey(await key("架空の連携", scopes));
        await fn(tx, api, await key("架空の別の連携", ["customers:write"]));
        throw rollback;
      },
      { timeout: 60000 },
    ),
  ).rejects.toBe(rollback);
}
const base = "/customers";
describe.skipIf(!hasTestDatabase)("顧客・案件の API", () => {
  it("権限・機能・従業員と固定経路", () =>
    scenario(async (tx, api, key) => {
      expect((await api.call("GET", base, { key })).status).toBe(403);
      expect((await api.call("GET", base + "?name=架空")).status).toBe(400);
      const wrong = await api.call("PATCH", base + "/records", { body: {} });
      expect(wrong.status).toBe(405);
      expect(wrong.headers.get("Allow")).toBe("GET, POST");
      await syncOwnChanges(tx, {});
      const email = newId() + "@example.com";
      const person = await tx.employee.create({
        data: {
          id: newId(),
          name: "架空の従業員",
          kind: "employee",
          birthDate: new Date("1990-01-01"),
          basePay: 300000n,
          socialInsured: false,
          employmentInsured: false,
          taxColumn: "kou",
        },
      });
      const user = await createUser(
        tx,
        { email, role: "employee", customerAccess: true, employeeId: person.id },
        owner,
      );
      const identity = { email, role: "employee" as const, customerAccess: true };
      await expect(
        runUserOperation(tx, identity, "customers.list", {}, null),
      ).resolves.toMatchObject({ status: 200 });
      await expect(runUserOperation(tx, identity, "partners.list", {}, null)).rejects.toMatchObject(
        { code: "insufficient_scope" },
      );
      await expect(
        runUserOperation(tx, { ...identity, customerAccess: false }, "customers.list", {}, null),
      ).rejects.toMatchObject({ code: "insufficient_scope" });
      const row = await createCustomer(tx, customer, owner);
      await expect(
        runUserOperation(
          tx,
          identity,
          "customers.records.create",
          { customerId: row.id, content: "問い合わせ", recordedById: user.id },
          "own-record",
        ),
      ).resolves.toMatchObject({ status: 201 });
      const other = await tx.user.findUniqueOrThrow({ where: { email: owner.actor } });
      await expect(
        runUserOperation(
          tx,
          identity,
          "customers.records.create",
          { customerId: row.id, content: "問い合わせ", recordedById: other.id },
          "other-record",
        ),
      ).rejects.toThrow("本人");
      await tx.company.updateMany({ data: { customersEnabled: false } });
      expect((await api.call("GET", base)).body.code).toBe("feature_disabled");
    }));
  it("全操作・部分更新・番号・予定担当と記録の所有者", () =>
    scenario(async (tx, api, key) => {
      const user = await tx.user.findUniqueOrThrow({ where: { email: owner.actor } });
      const call = async (method: string, path: string, body?: unknown, status = 200) => {
        const result = await api.call(method, base + path, { body });
        expect(result.status, method + " " + path + " " + JSON.stringify(result.body)).toBe(status);
        return result.body;
      };
      const first = await call(
        "POST",
        "",
        {
          ...customer,
          assigneeEmail: owner.actor,
          phone: "03-0000-0000",
          externalId: "C-1",
          contacts: [{ name: "架空担当" }],
        },
        201,
      );
      const path = "/" + first.id;
      expect(await call("GET", path)).toMatchObject({
        contacts: [{ name: "架空担当" }],
        assignee: { id: user.id },
      });
      expect(await call("PATCH", path, { phone: null, externalId: "C-2" })).toMatchObject({
        phone: null,
        name: customer.name,
        externalId: "C-2",
      });
      expect((await call("PATCH", path, { expectedRevision: 1, name: "架空別名" }, 409)).code).toBe(
        "conflict",
      );
      expect((await call("POST", "", { ...customer, externalId: "C-2" }, 409)).code).toBe(
        "duplicate_external_id",
      );
      const contact = await call("POST", path + "/contacts", { name: "架空の窓口" }, 201);
      const at = await tx.customer.findUniqueOrThrow({ where: { id: first.id } });
      const contactPath = path + "/contacts/" + contact.id;
      await call("PATCH", contactPath, { role: "窓口" });
      expect(
        (await call("GET", "?externalId=C-2&updatedFrom=" + at.updatedAt.toISOString())).items,
      ).toHaveLength(1);
      await call("POST", contactPath + "/delete", {});
      const second = await call("PUT", "/external/C-3", customer);
      await call("PUT", "/external/C-3", { memo: "追記" });
      const page = await call("GET", "?limit=1");
      expect(page.next).toBe(page.items[0]!.id);
      expect((await call("GET", "?limit=1&after=" + page.next)).items[0]!.id).not.toBe(page.next);
      const stages = await call("GET", "/stages");
      const deal = await call(
        "POST",
        "/deals",
        { customerExternalId: "C-2", title: "架空案件", externalId: "D-1", amount: 500 },
        201,
      );
      const dealPath = "/deals/" + deal.id;
      expect(await call("GET", dealPath)).toMatchObject({ stage: { kind: "open" } });
      await call("PATCH", dealPath, { amount: null, externalId: "D-2" });
      await call("PUT", "/deals/external/D-2", { title: "架空の変更" });
      await call("PUT", "/deals/external/D-3", { title: "架空の追加", customerId: first.id });
      const won = stages.items.find((stage) => "kind" in stage && stage.kind === "won")!;
      await call("POST", dealPath + "/stage", { stageId: won.id });
      expect((await call("GET", "/deals?status=won&externalId=D-2")).items).toHaveLength(1);
      const record = {
        customerId: first.id,
        dealExternalId: "D-2",
        content: "架空の受付",
        externalId: "R-1",
        recordedById: user.id,
      };
      const r = await call("POST", "/records", record, 201);
      const recordPath = "/records/" + r.id;
      expect(await call("GET", recordPath)).toMatchObject({
        recordedBy: { id: user.id },
        integration: "架空の連携",
      });
      await call("POST", "/records", record, 409);
      await call("POST", "/records", { ...record, recordedByEmail: owner.actor }, 400);
      await call(
        "POST",
        "/records",
        { customerId: first.id, content: "架空の相談", recordedByEmail: owner.actor },
        201,
      );
      await call("PATCH", recordPath, { content: "架空の修正", dealId: null });
      expect((await call("GET", "/records?customerExternalId=C-2")).items).toHaveLength(2);
      expect(
        (await api.call("PATCH", base + recordPath, { key, body: { content: "別の修正" } })).status,
      ).toBe(422);
      const human = await saveCustomerRecord(
        tx,
        { customerId: first.id, content: "架空の記録" },
        owner,
      );
      await call("POST", "/records/" + human.id + "/delete", {}, 422);
      await call("POST", recordPath + "/delete", {});
      expect(
        (await tx.customerRecord.findUniqueOrThrow({ where: { id: r.id } })).deletedAt,
      ).not.toBeNull();
      await call("GET", recordPath, undefined, 404);
      const task = {
        customerId: first.id,
        dealId: deal.id,
        dueOn: "2027-01-10",
        externalId: "T-1",
      };
      const t = await call("POST", "/tasks", task, 201);
      const taskPath = "/tasks/" + t.id;
      expect(await call("GET", taskPath)).toMatchObject({
        content: "連絡",
        assignee: { id: user.id },
      });
      await call("POST", "/tasks", task, 409);
      await call("POST", "/tasks", { customerId: second.id, dueOn: task.dueOn }, 400);
      await call("PATCH", taskPath, { content: "架空の予定", dealId: null });
      await call("POST", taskPath + "/complete", {});
      expect((await call("GET", "/tasks?status=done&customerId=" + first.id)).items).toHaveLength(
        1,
      );
      await call("POST", taskPath + "/reopen", {});
      await call("POST", taskPath + "/delete", {});
      const changes = await tx.changeEvent.findMany({ where: { entityId: first.id } });
      expect(changes.map((c) => c.name)).toEqual(["customer.created"]);
      const audit = await tx.auditLog.findMany({
        where: { entityId: { in: [first.id, deal.id, r.id, t.id] } },
      });
      expect(JSON.stringify(audit)).not.toMatch(/架空商店|架空の受付|架空の予定|架空案件/);
    }));
  it("問い合わせの照合・追記・再送", () =>
    scenario(async (tx, api) => {
      const body = {
        ...customer,
        name: "株式会社架空商店",
        assigneeEmail: owner.actor,
        phone: "03-0000-0000",
        contact: { name: "架空の窓口" },
        record: { content: "問い合わせ" },
        task: { dueOn: "2027-01-10" },
      };
      const once = newId();
      const imports = await tx.customerImport.count();
      const first = await api.call("POST", base + "/intake", { once, body });
      expect(first.status).toBe(200);
      for (const field of ["contactId", "recordId", "taskId"])
        expect(Reflect.get(first.body, field)).toEqual(expect.any(String));
      expect(first.body).toMatchObject({ created: true });
      expect(first.body.id).toBeTruthy();
      expect((await api.call("POST", base + "/intake", { once, body })).body).toEqual(first.body);
      const again = await api.call("POST", base + "/intake", {
        body: { ...body, name: "架空商店", phone: "03-0000-1111", address: "架空町" },
      });
      expect(again.body).toMatchObject({ id: first.body.id, created: false });
      expect(Object.keys(again.body).sort()).toEqual([
        "contactId",
        "created",
        "id",
        "recordId",
        "taskId",
      ]);
      expect(await tx.customer.findUniqueOrThrow({ where: { id: first.body.id } })).toMatchObject({
        address: "架空町",
        phone: body.phone,
      });
      expect(await tx.customerRecord.count({ where: { customerId: first.body.id } })).toBe(2);
      expect(
        (await api.call("POST", base + "/intake", { body: { ...body, name: "架空別商店" } })).body,
      ).toMatchObject({ created: true });
      expect(await tx.customerImport.count()).toBe(imports);
    }));
  it("統合を戻してから消去しても、統合中の API 応答から連絡先を再取得できない", () =>
    scenario(async (tx, api) => {
      const create = async (name: string) => {
        const result = await api.call("POST", base, {
          body: { ...customer, name, contacts: [{ name: name + "の担当" }] },
        });
        expect(result.status).toBe(201);
        return result.body.id as string;
      };
      const a = await create("架空甲");
      const b = await create("架空乙");
      const revision = async (id: string) => ({
        id,
        expectedRevision: (await tx.customer.findUniqueOrThrow({ where: { id } })).revision,
      });
      const merge = await mergeCustomers(
        tx,
        { a: await revision(a), b: await revision(b), choices: { name: "a" } },
        owner,
      );
      const path = base + "/" + merge.intoId;
      const request = { body: { memo: "統合中の更新" }, once: "merged-response" };
      const saved = await api.call("PATCH", path, request);
      expect(saved.status).toBe(200);
      const sourceContact = merge.intoId === a ? "架空乙の担当" : "架空甲の担当";
      expect(saved.body).toMatchObject({
        contacts: expect.arrayContaining([expect.objectContaining({ name: sourceContact })]),
      });
      const undone = await undoCustomerMerge(tx, merge.id, owner);
      const source = await tx.customer.findUniqueOrThrow({ where: { id: undone.fromId } });
      await eraseCustomer(
        tx,
        { id: source.id, name: source.name, expectedRevision: source.revision },
        owner,
      );
      const replay = await api.call("PATCH", path, request);
      expect(replay.headers.get("Idempotency-Replayed")).toBe("true");
      expect(replay.body).toEqual({ id: merge.intoId });
    }));
  it("統合の番号と取消、消去後の応答と控え", () =>
    scenario(async (tx, api) => {
      const put = (n: string, body: unknown) => api.call("PUT", base + "/external/" + n, { body });
      const a = (await put("A", customer)).body;
      const b = (await put("B", customer)).body;
      const pair = async () => {
        const row = async (id: string) => ({
          id,
          expectedRevision: (await tx.customer.findUniqueOrThrow({ where: { id } })).revision,
        });
        return mergeCustomers(tx, { a: await row(a.id), b: await row(b.id), choices: {} }, owner);
      };
      const merge = await pair();
      const source = merge.intoId === a.id ? b : a;
      expect((await api.call("GET", base + "/" + source.id)).body.id).toBe(merge.intoId);
      expect((await put(source.externalId!, { memo: "追記" })).body.id).toBe(merge.intoId);
      await undoCustomerMerge(tx, merge.id, owner);
      expect((await put(source.externalId!, {})).body.id).toBe(source.id);
      await pair();
      const customerId = merge.intoId;
      const ids = [a.id, b.id];
      for (const [path, body] of [
        ["/" + customerId + "/contacts", { name: "架空担当" }],
        ["/deals", { customerId, title: "架空案件" }],
        ["/records", { customerId, content: "架空の記録" }],
        ["/tasks", { customerId, assigneeEmail: owner.actor, dueOn: "2027-01-10" }],
      ] as const) {
        const answer = await api.call("POST", base + path, { body });
        expect(answer.status).toBe(201);
        ids.push(answer.body.id);
      }
      await tx.ownValue.createMany({
        data: [
          { target: "customer", targetId: customerId, values: { area: "東" } },
          { target: "deal", targetId: ids[3]!, values: { source: "架空" } },
        ],
      });
      const row = await tx.customer.findUniqueOrThrow({ where: { id: customerId } });
      expect(
        await eraseCustomer(
          tx,
          { id: customerId, name: row.name, expectedRevision: row.revision },
          owner,
        ),
      ).toMatchObject({ own: 2 });
      expect(await tx.ownValue.count({ where: { targetId: { in: ids } } })).toBe(0);
      expect(
        await tx.integrationRequest.count({
          where: { entityId: { in: ids }, response: { not: Prisma.DbNull } },
        }),
      ).toBe(0);
      expect((await put("B", customer)).body).toMatchObject({
        code: "conflict",
        detail: "この顧客の個人情報は消去されています",
      });
      expect((await api.call("GET", base + "/" + customerId)).status).toBe(404);
      expect(
        await tx.changeEvent.count({ where: { entityId: customerId, name: "customer.erased" } }),
      ).toBe(1);
      const deleted = await createCustomer(tx, customer, owner);
      await deleteCustomer(tx, { id: deleted.id, expectedRevision: deleted.revision }, owner);
      expect((await api.call("GET", base + "/" + deleted.id)).status).toBe(404);
    }));
  it("同時の問い合わせで顧客は一つ、記録は二つ", async () => {
    const db = testPrisma();
    const company = await db.company.findFirstOrThrow();
    await setExternalApi(db, true);
    await setCompanyFeature(db, "customers", true, owner);
    try {
      const api = testApi(db);
      api.useKey((await newIntegration(db, "架空の受付", scopes)).key);
      const body = { ...customer, name: "架空商店" + newId(), record: { content: "問い合わせ" } };
      const responses = await Promise.all(
        [1, 2].map(() => api.call("POST", base + "/intake", { body })),
      );
      expect(responses.map((r) => r.status)).toEqual([200, 200]);
      const id = responses[0]!.body.id;
      expect(responses[1]!.body.id).toBe(id);
      expect(await db.customerRecord.count({ where: { customerId: id } })).toBe(2);
      await db.customerRecord.deleteMany({ where: { customerId: id } });
      await db.customer.delete({ where: { id } });
    } finally {
      await setCompanyFeature(db, "customers", company.customersEnabled, owner);
      await setExternalApi(db, company.externalApiEnabled);
    }
  });
});
